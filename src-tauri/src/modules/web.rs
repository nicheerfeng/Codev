use serde::Serialize;
use std::time::Duration;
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
            // 部分服务器或 Shiny 路由不支持 HEAD（405/501）或只在 GET 返回完整安全头，回退 GET 读取响应头后立即丢弃 body。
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

#[cfg(test)]
mod tests {
    use super::{evaluate_frame_policy, parse_frame_ancestors_directive};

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
            evaluate_frame_policy(None, &csp, "https://shiny.example.com");
        assert!(blocked);
        assert_eq!(
            ancestors.as_deref(),
            Some("'self' https://portal.example.com")
        );
        assert!(reason.unwrap().contains("frame-ancestors"));

        let wildcard = vec!["frame-ancestors *".to_string()];
        let (blocked_wild, _, _, _) =
            evaluate_frame_policy(Some("DENY"), &wildcard, "https://shiny.example.com");
        assert!(!blocked_wild);
    }

    #[test]
    fn ignores_non_ancestors_csp_directives() {
        let csp = vec!["default-src 'self'; script-src 'unsafe-inline'".to_string()];
        assert_eq!(parse_frame_ancestors_directive(&csp), None);
    }
}
