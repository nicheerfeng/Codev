use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Mutex as StdMutex;
use std::time::Duration;
use tauri::{Emitter, Manager, State, WebviewUrl};
use tokio::sync::Mutex as AsyncMutex;
use url::Url;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebProbeResult {
    pub reachable: bool,
    pub status: Option<u16>,
    pub final_url: Option<String>,
    pub frame_blocked: bool,
    pub block_reason: Option<String>,
    pub x_frame_options: Option<String>,
    pub frame_ancestors: Option<String>,
    pub network_error: Option<String>,
}

/// 解析响应头中的 `Content-Security-Policy` `frame-ancestors` 指令，判断是否禁止被 iframe 嵌入。
fn parse_frame_ancestors_directive(csp_headers: &[String]) -> Option<String> {
    for raw in csp_headers {
        for directive in raw.split(';') {
            let trimmed = directive.trim();
            if trimmed.len() < "frame-ancestors".len() {
                continue;
            }
            let prefix = &trimmed[.."frame-ancestors".len()];
            if !prefix.eq_ignore_ascii_case("frame-ancestors") {
                continue;
            }
            let rest = trimmed["frame-ancestors".len()..].trim();
            if rest.is_empty() || trimmed.as_bytes().get("frame-ancestors".len()).is_some_and(|b| !b.is_ascii_whitespace()) {
                continue;
            }
            return Some(rest.to_string());
        }
    }
    None
}

/// 判断 `X-Frame-Options` 或 `frame-ancestors` 是否会阻止在 Tauri iframe 中加载目标页面。
pub(crate) fn evaluate_frame_policy(
    x_frame_options: Option<&str>,
    csp_headers: &[String],
    target_origin: &str,
) -> (bool, Option<String>, Option<String>, Option<String>) {
    let xfo_clean = x_frame_options
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    let ancestors = parse_frame_ancestors_directive(csp_headers);

    if let Some(ref directive) = ancestors {
        let tokens: Vec<String> = directive
            .split_whitespace()
            .map(|token| token.to_ascii_lowercase())
            .collect();
        let allowed = tokens.iter().any(|token| {
            token == "*"
                || token == "http:"
                || token == "https:"
                || token == "http://tauri.localhost"
                || token == "https://tauri.localhost"
                || token == "tauri.localhost"
                || token == "http://localhost:1420"
                || token == "http://localhost:*"
                || token == "http://127.0.0.1:*"
        });
        if !allowed {
            let summary = format!("CSP frame-ancestors {directive}");
            return (
                true,
                Some(summary),
                xfo_clean,
                Some(directive.clone()),
            );
        }
        return (false, None, xfo_clean, Some(directive.clone()));
    }

    if let Some(ref xfo) = xfo_clean {
        let upper = xfo.to_ascii_uppercase();
        if upper.contains("DENY") {
            return (
                true,
                Some(format!("X-Frame-Options: {xfo}")),
                Some(xfo.clone()),
                None,
            );
        }
        if upper.contains("SAMEORIGIN") {
            // 宿主 origin 为 tauri.localhost / localhost:1420，跨端口或跨域名均会被 SAMEORIGIN 拦截。
            return (
                true,
                Some(format!("X-Frame-Options: {xfo}（源站 {target_origin} 与 Codev 不同源）")),
                Some(xfo.clone()),
                None,
            );
        }
        if upper.starts_with("ALLOW-FROM") {
            return (
                true,
                Some(format!("X-Frame-Options: {xfo}")),
                Some(xfo.clone()),
                None,
            );
        }
    }

    (false, None, xfo_clean, None)
}

fn inspect_response(response: &ureq::Response, fallback_url: &str) -> WebProbeResult {
    let status = response.status();
    let final_url = response.get_url().to_string();
    let target_origin = Url::parse(&final_url)
        .ok()
        .map(|u| u.origin().ascii_serialization())
        .unwrap_or_else(|| fallback_url.to_string());

    let xfo = response.header("x-frame-options").map(str::to_string);
    let csp_headers: Vec<String> = response
        .all("content-security-policy")
        .into_iter()
        .map(str::to_string)
        .collect();

    let (frame_blocked, block_reason, x_frame_options, frame_ancestors) =
        evaluate_frame_policy(xfo.as_deref(), &csp_headers, &target_origin);

    WebProbeResult {
        reachable: true,
        status: Some(status),
        final_url: Some(final_url),
        frame_blocked,
        block_reason,
        x_frame_options,
        frame_ancestors,
        network_error: None,
    }
}

fn call_probe_once(agent: &ureq::Agent, method: &str, url: &str) -> Result<ureq::Response, String> {
    match agent.request(method, url).set("User-Agent", "Codev").call() {
        Ok(resp) => Ok(resp),
        Err(ureq::Error::Status(_code, resp)) => Ok(resp),
        Err(ureq::Error::Transport(err)) => Err(err.to_string()),
    }
}

fn probe_url_blocking(raw_url: &str) -> Result<WebProbeResult, String> {
    let parsed = Url::parse(raw_url.trim()).map_err(|e| format!("无效的 URL：{e}"))?;
    match parsed.scheme() {
        "http" | "https" => {}
        other => return Err(format!("仅支持 http/https 协议，不支持 {other}:")),
    }
    let url_str = parsed.as_str();
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(3))
        .timeout_read(Duration::from_secs(4))
        .timeout_write(Duration::from_secs(3))
        .build();

    let head_result = call_probe_once(&agent, "HEAD", url_str);
    let response = match head_result {
        Ok(resp) => {
            // 部分服务器或动态 Web 路由不支持 HEAD（405/501）或只在 GET 返回完整安全头，回退 GET 读取响应头后立即丢弃 body。
            let status = resp.status();
            let has_policy = resp.header("x-frame-options").is_some()
                || resp.header("content-security-policy").is_some();
            if status == 405 || status == 501 || (status >= 400 && !has_policy) {
                match call_probe_once(&agent, "GET", url_str) {
                    Ok(get_resp) => get_resp,
                    Err(_) => resp,
                }
            } else {
                resp
            }
        }
        Err(head_err) => match call_probe_once(&agent, "GET", url_str) {
            Ok(get_resp) => get_resp,
            Err(get_err) => {
                let message = if get_err.is_empty() { head_err } else { get_err };
                return Ok(WebProbeResult {
                    reachable: false,
                    status: None,
                    final_url: None,
                    frame_blocked: false,
                    block_reason: None,
                    x_frame_options: None,
                    frame_ancestors: None,
                    network_error: Some(message),
                });
            }
        },
    };

    Ok(inspect_response(&response, url_str))
}

/// 探测目标网页是否可达，以及响应头是否禁止被 iframe 嵌入（如 X-Frame-Options / CSP frame-ancestors）。
#[tauri::command]
pub async fn web_probe_url(url: String) -> Result<WebProbeResult, String> {
    tauri::async_runtime::spawn_blocking(move || probe_url_blocking(&url))
        .await
        .map_err(|error| error.to_string())?
}

fn validate_http_url(raw_url: &str) -> Result<Url, String> {
    let parsed = Url::parse(raw_url.trim()).map_err(|e| format!("无效的 URL：{e}"))?;
    match parsed.scheme() {
        "http" | "https" => Ok(parsed),
        other => Err(format!("仅支持 http/https 协议，不支持 {other}:")),
    }
}

#[cfg(windows)]
mod clip;

#[derive(Clone, Debug, Deserialize)]
pub struct WebChildHole {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    radius: f64,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct WebChildOverlay {
    holes: Vec<WebChildHole>,
    modal: bool,
    #[serde(default, rename = "clipOnly")]
    clip_only: bool,
}

#[derive(Clone)]
struct TrackedChildView {
    overlay: WebChildOverlay,
    last_load: Option<WebChildLoadPayload>,
    bounds: WebChildBounds,
    visible: bool,
}

/// 串行化主窗口内嵌子 WebView 的创建、显隐与销毁，并记住期望的可见几何状态，
/// 以便主窗口从最小化或 Alt+Tab 切回后立即恢复原生子视图与 Z-order。
#[derive(Default)]
pub struct WebChildState {
    op_lock: AsyncMutex<()>,
    tracked: StdMutex<HashMap<String, TrackedChildView>>,
}

impl WebChildState {
    fn record_sync(&self, label: &str, bounds: Option<WebChildBounds>, visible: bool, overlay: &WebChildOverlay) {
        let mut map = self.tracked.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(valid_bounds) = bounds.filter(|b| b.is_valid()) {
            let entry = map.entry(label.to_owned()).or_insert(TrackedChildView {
                bounds: valid_bounds, visible, last_load: None, overlay: WebChildOverlay::default(),
            });
            entry.overlay = overlay.clone();
            entry.bounds = valid_bounds;
            entry.visible = visible;
        } else if let Some(entry) = map.get_mut(label) {
            entry.visible = visible;
        }
    }

    fn remove_label(&self, label: &str) {
        let mut map = self.tracked.lock().unwrap_or_else(|e| e.into_inner());
        map.remove(label);
    }

    fn retain_labels(&self, live_labels: &std::collections::HashSet<String>) {
        let mut map = self.tracked.lock().unwrap_or_else(|e| e.into_inner());
        map.retain(|label, _| live_labels.contains(label));
    }

    /// 主窗口重新获焦、移动、缩放或从最小化恢复后，重申所有应显示的子 WebView 的边界与可见性，
    /// 避免 Windows 下主 WebView `set_bounds` 或最小化 `hide()` 导致子视图停留在隐藏态/被遮压。
    pub(crate) fn restore_visible_children(&self, app: &tauri::AppHandle) {
        let visible_entries: Vec<_> = {
            let map = self.tracked.lock().unwrap_or_else(|e| e.into_inner());
            map.iter()
                .filter(|(_, entry)| entry.visible && entry.bounds.is_valid())
                .map(|(label, entry)| (label.clone(), entry.bounds, entry.overlay.clone()))
                .collect()
        };

        for (label, rect, overlay) in visible_entries {
            let Some(webview) = app.get_webview(&label) else {
                continue;
            };
            #[cfg(windows)]
            super::browser::pointer::hide(&webview);
            let _ = webview.set_bounds(tauri::Rect {
                position: tauri::LogicalPosition::new(rect.x, rect.y).into(),
                size: tauri::LogicalSize::new(rect.width, rect.height).into(),
            });
            #[cfg(windows)]
            clip::apply(&webview, overlay);
            let _ = webview.show();
        }
    }
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebChildBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl WebChildBounds {
    fn is_valid(self) -> bool {
        self.x.is_finite()
            && self.y.is_finite()
            && self.width.is_finite()
            && self.height.is_finite()
            && self.width >= 8.0
            && self.height >= 8.0
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct WebChildNavigatedPayload {
    tab_id: i64,
    url: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebChildLoadPayload {
    tab_id: i64,
    url: String,
    state: &'static str,
}

pub(crate) fn child_webview_label(tab_id: i64) -> String {
    format!("web-child-{tab_id}")
}

fn is_allowed_child_scheme(url: &Url) -> bool {
    !matches!(url.scheme(), "file" | "tauri" | "ipc" | "asset")
}

/// 同步指定网页标签在主窗口中的原生子 WebView 实例、几何边界与显隐状态。
#[tauri::command]
pub async fn web_child_sync(
    app: tauri::AppHandle,
    state: State<'_, WebChildState>,
    tab_id: i64,
    url: String,
    bounds: Option<WebChildBounds>,
    visible: bool,
    overlay: Option<WebChildOverlay>,
) -> Result<Option<WebChildLoadPayload>, String> {
    sync_child(app, state.clone(), tab_id, url, bounds, visible, false, overlay.unwrap_or_default()).await?;
    let map = state.tracked.lock().unwrap_or_else(|e| e.into_inner());
    Ok(map.get(&child_webview_label(tab_id)).and_then(|v| v.last_load.clone()))
}

#[cfg(windows)]
pub(super) async fn prepare_background(app: tauri::AppHandle, tab_id: i64, url: String) -> Result<(), String> {
    let bounds = WebChildBounds { x: 0., y: 0., width: 1120., height: 760. };
    sync_child(app.clone(), app.state::<WebChildState>(), tab_id, url, Some(bounds), false, true, WebChildOverlay::default()).await
}

#[allow(clippy::too_many_arguments)]
async fn sync_child(
    app: tauri::AppHandle, state: State<'_, WebChildState>, tab_id: i64,
    url: String, bounds: Option<WebChildBounds>, visible: bool, background: bool,
    overlay: WebChildOverlay,
) -> Result<(), String> {
    let _guard = state.op_lock.lock().await;
    let label = child_webview_label(tab_id);
    if background && app.get_webview(&label).is_some() { return Ok(()); }

    let main_window = app
        .get_window("main")
        .ok_or_else(|| "主窗口不存在".to_string())?;
    let minimized = main_window.is_minimized().unwrap_or(false);
    let bounds_valid = bounds.is_some_and(WebChildBounds::is_valid);
    let should_show = visible && bounds_valid && !minimized;

    state.record_sync(&label, bounds, visible && bounds_valid, &overlay);

    if let Some(webview) = app.get_webview(&label) {
        #[cfg(windows)]
        if should_show && overlay.clip_only {
            clip::apply(&webview, overlay);
            return Ok(());
        }
        if let Some(rect) = bounds.filter(|b| b.is_valid()) {
            #[cfg(windows)]
            super::browser::pointer::hide(&webview);
            let _ = webview.set_bounds(tauri::Rect {
                position: tauri::LogicalPosition::new(rect.x, rect.y).into(),
                size: tauri::LogicalSize::new(rect.width, rect.height).into(),
            });
        }
        if should_show {
            #[cfg(windows)]
            clip::apply(&webview, overlay);
            let _ = webview.show();
        } else {
            #[cfg(windows)]
            super::browser::pointer::hide(&webview);
            let _ = webview.hide();
        }
        return Ok(());
    }

    if !should_show && !background {
        return Ok(());
    }

    let parsed = validate_http_url(&url)?;
    let rect = bounds.ok_or_else(|| "缺少有效的视口边界".to_string())?;

    let app_for_nav = app.clone();
    let app_for_load = app.clone();

    let builder = tauri::webview::WebviewBuilder::new(&label, WebviewUrl::External(parsed))
        .on_navigation(move |nav_url| {
            if !is_allowed_child_scheme(nav_url) {
                return false;
            }
            if matches!(nav_url.scheme(), "http" | "https") {
                let _ = app_for_nav.emit_to(
                    "main",
                    "codev:web-child-navigated",
                    WebChildNavigatedPayload {
                        tab_id,
                        url: nav_url.as_str().to_string(),
                    },
                );
            }
            true
        })
        .on_page_load(move |_wv, payload| {
            let load_url = payload.url();
            if !matches!(load_url.scheme(), "http" | "https") {
                return;
            }
            let load_state = match payload.event() {
                tauri::webview::PageLoadEvent::Started => "started",
                tauri::webview::PageLoadEvent::Finished => "finished",
            };
            if let Some(host) = app_for_load.state::<super::agent_host::AgentHostState>().core() {
                host.browser.page_changed(tab_id, Some(load_url.to_string()), None, Some(load_state=="started"));
            }
            let event = WebChildLoadPayload { tab_id, url: load_url.to_string(), state: load_state };
            if let Some(entry) = app_for_load.state::<WebChildState>().tracked.lock()
                .unwrap_or_else(|e| e.into_inner()).get_mut(&child_webview_label(tab_id)) {
                entry.last_load = Some(event.clone());
            }
            let _ = app_for_load.emit_to("main", "codev:web-child-load", event);
        });

    #[cfg(windows)]
    let app_for_input = app.clone();
    let builder = super::browser::observe(&app, tab_id, builder);
    let webview = main_window
        .add_child(
            builder,
            if background { tauri::LogicalPosition::new(-4096., -4096.) } else { tauri::LogicalPosition::new(rect.x, rect.y) },
            tauri::LogicalSize::new(rect.width, rect.height),
        )
        .map_err(|e| e.to_string())?;
    #[cfg(windows)]
    super::browser::pointer::watch_user_input(&webview, app_for_input, tab_id);

    if should_show {
        #[cfg(windows)]
        clip::apply(&webview, overlay);
        let _ = webview.show();
    } else {
        let _ = webview.hide();
    }
    Ok(())
}

/// 在已存在的原生子 WebView 中导航到新 URL（未创建时跳过）。
#[tauri::command]
pub async fn web_child_navigate(
    app: tauri::AppHandle,
    state: State<'_, WebChildState>,
    tab_id: i64,
    url: String,
) -> Result<(), String> {
    let _guard = state.op_lock.lock().await;
    let parsed = validate_http_url(&url)?;
    let label = child_webview_label(tab_id);
    if let Some(webview) = app.get_webview(&label) {
        webview.navigate(parsed).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// 刷新指定网页标签对应的原生子 WebView。
#[tauri::command]
pub async fn web_child_reload(
    app: tauri::AppHandle,
    state: State<'_, WebChildState>,
    tab_id: i64,
) -> Result<(), String> {
    let _guard = state.op_lock.lock().await;
    let label = child_webview_label(tab_id);
    if let Some(webview) = app.get_webview(&label) {
        webview.reload().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// 控制指定原生子 WebView 后退或前进历史记录。
#[tauri::command]
pub async fn web_child_history(
    app: tauri::AppHandle,
    state: State<'_, WebChildState>,
    tab_id: i64,
    direction: String,
) -> Result<(), String> {
    let _guard = state.op_lock.lock().await;
    let label = child_webview_label(tab_id);
    if let Some(webview) = app.get_webview(&label) {
        let script = if direction == "forward" {
            "window.history.forward()"
        } else {
            "window.history.back()"
        };
        webview.eval(script).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// 关闭并销毁指定网页标签对应的原生子 WebView。
#[tauri::command]
pub async fn web_child_close(
    app: tauri::AppHandle,
    state: State<'_, WebChildState>,
    tab_id: i64,
) -> Result<(), String> {
    let _guard = state.op_lock.lock().await;
    let label = child_webview_label(tab_id);
    state.remove_label(&label);
    super::browser::closed(&app, tab_id);
    if let Some(webview) = app.get_webview(&label) {
        #[cfg(windows)]
        super::browser::pointer::hide(&webview);
        let _ = webview.close();
    }
    Ok(())
}

/// 按当前存活的网页标签 ID 列表清理已被关闭或切换工作区遗留的原生子 WebView。
#[tauri::command]
pub async fn web_child_prune(
    app: tauri::AppHandle,
    state: State<'_, WebChildState>,
    live_tab_ids: Vec<i64>,
) -> Result<(), String> {
    let _guard = state.op_lock.lock().await;
    let live_labels: std::collections::HashSet<String> = live_tab_ids
        .into_iter()
        .map(child_webview_label)
        .collect();
    state.retain_labels(&live_labels);
    let stale: Vec<_> = app
        .webviews()
        .into_iter()
        .filter(|(label, _)| label.starts_with("web-child-") && !live_labels.contains(label))
        .map(|(_, webview)| webview)
        .collect();
    for webview in stale {
        #[cfg(windows)]
        super::browser::pointer::hide(&webview);
        if let Some(id) = webview.label().strip_prefix("web-child-").and_then(|s| s.parse().ok()) {
            super::browser::closed(&app, id);
        }
        let _ = webview.close();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        child_webview_label, evaluate_frame_policy, is_allowed_child_scheme,
        parse_frame_ancestors_directive, validate_http_url, WebChildBounds,
    };

    #[test]
    fn detects_xfo_sameorigin_and_deny() {
        let (blocked, reason, xfo, _) =
            evaluate_frame_policy(Some("SAMEORIGIN"), &[], "http://127.0.0.1:3838");
        assert!(blocked);
        assert_eq!(xfo.as_deref(), Some("SAMEORIGIN"));
        assert!(reason.unwrap().contains("SAMEORIGIN"));

        let (blocked_deny, _, _, _) =
            evaluate_frame_policy(Some("DENY"), &[], "https://example.com");
        assert!(blocked_deny);
    }

    #[test]
    fn allows_when_no_restriction_headers() {
        let (blocked, reason, xfo, ancestors) =
            evaluate_frame_policy(None, &[], "http://127.0.0.1:3838");
        assert!(!blocked);
        assert!(reason.is_none());
        assert!(xfo.is_none());
        assert!(ancestors.is_none());
    }

    #[test]
    fn csp_frame_ancestors_overrides_xfo() {
        let csp = vec!["default-src 'self'; frame-ancestors 'self' https://portal.example.com".to_string()];
        let (blocked, reason, _, ancestors) =
            evaluate_frame_policy(None, &csp, "https://app.example.com");
        assert!(blocked);
        assert_eq!(
            ancestors.as_deref(),
            Some("'self' https://portal.example.com")
        );
        assert!(reason.unwrap().contains("frame-ancestors"));

        let wildcard = vec!["frame-ancestors *".to_string()];
        let (blocked_wild, _, _, _) =
            evaluate_frame_policy(Some("DENY"), &wildcard, "https://app.example.com");
        assert!(!blocked_wild);
    }

    #[test]
    fn ignores_non_ancestors_csp_directives() {
        let csp = vec!["default-src 'self'; script-src 'unsafe-inline'".to_string()];
        assert_eq!(parse_frame_ancestors_directive(&csp), None);
    }

    #[test]
    fn validates_http_urls() {
        assert!(validate_http_url("http://127.0.0.1:8770/auth/login").is_ok());
        assert!(validate_http_url("https://app.example.com/project/demo").is_ok());
        assert!(validate_http_url("javascript:alert(1)").is_err());
        assert!(validate_http_url("file:///C:/a.html").is_err());
    }

    #[test]
    fn validates_child_webview_bounds_and_schemes() {
        assert_eq!(child_webview_label(42), "web-child-42");
        assert!(WebChildBounds {
            x: 100.0,
            y: 80.0,
            width: 800.0,
            height: 600.0,
        }
        .is_valid());
        assert!(!WebChildBounds {
            x: 0.0,
            y: 0.0,
            width: 4.0,
            height: 600.0,
        }
        .is_valid());
        assert!(!WebChildBounds {
            x: f64::NAN,
            y: 0.0,
            width: 400.0,
            height: 400.0,
        }
        .is_valid());

        assert!(is_allowed_child_scheme(&url::Url::parse("http://127.0.0.1:2341/").unwrap()));
        assert!(is_allowed_child_scheme(&url::Url::parse("https://app.example.com/").unwrap()));
        assert!(is_allowed_child_scheme(&url::Url::parse("about:blank").unwrap()));
        assert!(!is_allowed_child_scheme(&url::Url::parse("file:///C:/secret.txt").unwrap()));
        assert!(!is_allowed_child_scheme(&url::Url::parse("tauri://localhost").unwrap()));
        assert!(!is_allowed_child_scheme(&url::Url::parse("ipc://localhost").unwrap()));
        assert!(!is_allowed_child_scheme(&url::Url::parse("asset://localhost/a").unwrap()));
    }
}
