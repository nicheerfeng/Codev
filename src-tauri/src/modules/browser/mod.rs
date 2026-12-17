//! Only the trusted main webview may create tabs for, or take control of, a task.
use super::agent_host::AgentHostState;
use codev_host::agent_host::browser::{BrowserControl, BrowserTask};
use tauri::{Manager, State};

#[cfg(windows)]
mod cdp;
#[cfg(windows)]
use {
    super::web::child_webview_label,
    codev_host::agent_host::browser::{Action, BrowserOpen, DesktopBrowser, Permit, Response},
    serde_json::{json, Value},
    std::{collections::HashMap, sync::Mutex, time::Duration},
    tauri::Emitter,
    tokio::sync::oneshot,
};

#[cfg(windows)]
type Requests = Mutex<HashMap<String, oneshot::Sender<i64>>>;

#[derive(Default)]
pub struct BrowserWindows {
    #[cfg(windows)]
    requests: Requests,
}

fn trusted(view: &tauri::Webview) -> Result<(), String> {
    (view.label() == "main").then_some(()).ok_or_else(|| "仅允许主窗口管理浏览任务".into())
}

#[tauri::command]
pub fn browser_tasks(webview: tauri::Webview, state: State<'_, AgentHostState>) -> Result<Vec<BrowserTask>, String> {
    trusted(&webview)?;
    Ok(state.core().map(|host| host.browser.list()).unwrap_or_default())
}

#[tauri::command]
pub fn browser_control(webview: tauri::Webview, state: State<'_, AgentHostState>, id: String, command: BrowserControl) -> Result<(), String> {
    trusted(&webview)?;
    state.core().ok_or("主机未启动")?.browser.control(&id, command)
}

#[tauri::command]
pub fn browser_tab_ready(webview: tauri::Webview, state: State<'_, BrowserWindows>, request: String, tab_id: i64) -> Result<(), String> {
    trusted(&webview)?;
    #[cfg(windows)]
    if let Some(tx) = state.requests.lock().unwrap().remove(&request) {
        let _ = tx.send(tab_id);
    }
    #[cfg(not(windows))]
    let _ = (state, request, tab_id);
    Ok(())
}

pub fn closed(app: &tauri::AppHandle, tab: i64) {
    if let Some(host) = app.state::<AgentHostState>().core() { host.browser.closed(tab); }
}

#[cfg(windows)]
pub struct Browser(pub tauri::AppHandle);

#[cfg(windows)]
fn safe_url(raw: &str) -> Result<(), String> {
    let url = url::Url::parse(raw).map_err(|_| "无效网页地址")?;
    if !matches!(url.scheme(), "http" | "https") ||
        matches!(url.host_str(), Some("tauri.localhost" | "asset.localhost" | "ipc.localhost")) ||
        (cfg!(debug_assertions) && url.port() == Some(1420)) {
        return Err("此页面不可用于浏览器联动".into());
    }
    Ok(())
}

#[cfg(windows)]
fn child(app: &tauri::AppHandle, id: i64) -> Result<tauri::Webview, String> {
    app.get_webview(&child_webview_label(id)).ok_or_else(|| "网页标签不可用".into())
}

#[cfg(windows)]
impl DesktopBrowser for Browser {
    fn publish(&self, tasks: Vec<BrowserTask>) {
        let _ = self.0.emit_to("main", "codev:browser-tasks", tasks);
    }

    fn validate(&self, tab: i64, url: &str) -> Result<(), String> {
        safe_url(url)?;
        let current = child(&self.0, tab)?.url().map_err(|e| e.to_string())?;
        if current.as_str() != url { return Err("网页已变化，请重新选择".into()); }
        Ok(())
    }

    fn execute(&self, task: BrowserTask, action: Action, permit: Permit) -> Response {
        let app = self.0.clone();
        Box::pin(async move {
            permit.check()?;
            let close = matches!(action,Action::Close(_));
            let (url, tab_id) = match action {
                Action::Tabs => return cdp::tabs(&app,&task,permit).await,
                // Removing the workspace tab also prunes its native child WebView.
                Action::Close(id) => (None, Some(id)),
                Action::New(url) => { safe_url(&url)?; (Some(url), None) }
                Action::Switch(id) => { child(&app, id)?; (None, Some(id)) }
                other => return cdp::perform(&app, &task, other, permit).await,
            };
            let request = codev_host::agent_host::protocol::new_id();
            let event = BrowserOpen { request: request.clone(), url, tab_id, close };
            let state = app.state::<BrowserWindows>();
            let (tx, rx) = oneshot::channel();
            state.requests.lock().unwrap().insert(request.clone(), tx);
            let result = async {
                app.emit_to("main", "codev:browser-open", event).map_err(|e| e.to_string())?;
                let id = tokio::time::timeout(Duration::from_secs(6), rx).await
                    .map_err(|_| "工作台未响应")?.map_err(|_| "网页创建中断")?;
                if id < 0 || tab_id.is_some_and(|expected| expected != id) { return Err("无法打开网页".to_string()); }
                if close {
                    for _ in 0..60 {
                        if child(&app, id).is_err() { return Ok(json!({"closed":true,"tabId":id})); }
                        tokio::time::sleep(Duration::from_millis(50)).await;
                    }
                    return Err("标签尚未完成关闭，请重新查看页面列表".into());
                }
                if tab_id.is_some() { return Ok(json!({"tabId":id})); }
                for _ in 0..120 {
                    permit.check()?;
                    if child(&app, id).is_ok_and(|v| v.url().is_ok_and(|url| safe_url(url.as_str()).is_ok())) {
                        let mut info = cdp::details(&app,id,permit.clone()).await.unwrap_or_else(|_|json!({}));
                        info["tabId"] = json!(id);
                        return Ok(info);
                    }
                    tokio::time::sleep(Duration::from_millis(80)).await;
                }
                Err("网页未就绪，请检查网络并保持网页可见".into())
            }.await;
            state.requests.lock().unwrap().remove(&request);
            result
        })
    }
}

#[tauri::command]
pub fn browser_focus(webview: tauri::Webview, state: State<'_, AgentHostState>, tab_id: i64) -> Result<(), String> {
    trusted(&webview)?;
    if let Some(host) = state.core() { host.browser.focused(tab_id); }
    Ok(())
}

#[cfg(windows)]
pub(super) fn observe(app: &tauri::AppHandle, tab: i64, builder: tauri::webview::WebviewBuilder<tauri::Wry>) -> tauri::webview::WebviewBuilder<tauri::Wry> {
    use tauri::webview::NewWindowResponse;
    let app = app.clone();
    builder.on_document_title_changed(move |view, title| {
        if let Some(host) = view.state::<AgentHostState>().core() {
            host.browser.page_changed(tab, None, Some(title), None);
        }
    }).on_new_window(move |url,_| {
        let Some(host) = app.state::<AgentHostState>().core() else { return NewWindowResponse::Allow };
        let Some(grant) = host.browser.popup(tab) else { return NewWindowResponse::Allow };
        if safe_url(url.as_str()).is_ok() {
            tauri::async_runtime::spawn(async move {
                if let Err(error) = host.browser.open_popup(tab,grant,url.to_string()).await {
                    log::warn!("Browser popup: {error}");
                }
            });
        }
        NewWindowResponse::Deny
    })
}
