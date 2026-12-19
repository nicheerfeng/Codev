use super::*;
use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
use windows::core::HSTRING;

pub(super) struct Page {
    pub(super) view: tauri::Webview,
    pub(super) permit: Permit,
}

impl Page {
    pub(super) async fn call(&self, name: &'static str, args: Value) -> Result<Value, String> {
        self.permit.check()?;
        let mutating = matches!(name, "Input.insertText" | "Page.navigate" | "Page.reload" | "Page.navigateToHistoryEntry")
            || (name == "Input.dispatchKeyEvent" && args["type"] == "keyDown")
            || (name == "Input.dispatchMouseEvent" && args["type"] == "mousePressed");
        let (tx, rx) = tokio::sync::oneshot::channel();
        let permit = self.permit.clone();
        let args = args.to_string();
        self.view.with_webview(move |platform| {
            if permit.check().is_err() || tx.is_closed() { return; }
            // WebView2 COM calls must stay on the window thread. Never block its message pump.
            let Ok(core) = (unsafe { platform.controller().CoreWebView2() }) else { return };
            let callback = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |status, output| {
                let _ = tx.send(status.map(|_| output).map_err(|e| e.to_string()));
                Ok(())
            }));
            if mutating { permit.mark_dispatched(); }
            if let Err(error) = unsafe { core.CallDevToolsProtocolMethod(&HSTRING::from(name), &HSTRING::from(args), &callback) } {
                log::warn!("WebView2 {name}: {error}");
            }
        }).map_err(|e| e.to_string())?;
        let raw = rx.await.map_err(|_| format!("WebView2 无法执行 {name}"))??;
        self.permit.check()?;
        serde_json::from_str(&raw).map_err(|e| e.to_string())
    }

    // Cleanup only: a cancelled drag must not turn into a click on the next document.
    pub(super) fn cancel_press(&self) {
        let _ = self.view.with_webview(|platform| unsafe {
            let Ok(core) = platform.controller().CoreWebView2() else { return };
            let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(())));
            let _ = core.CallDevToolsProtocolMethod(&HSTRING::from("Input.cancelDragging"), &HSTRING::from("{}"), &done);
            let up = r#"{"type":"mouseReleased","button":"left","buttons":0,"x":-1,"y":-1,"clickCount":0}"#;
            let _ = core.CallDevToolsProtocolMethod(&HSTRING::from("Input.dispatchMouseEvent"), &HSTRING::from(up), &done);
        });
    }

    pub(super) async fn evaluate(&self, context: i64, mut args: Value) -> Result<Value, String> {
        args["generation"] = json!(self.permit.generation());
        let script = format!("{}({},{})", include_str!("page.js"), args, include_str!("observation.js"));
        self.script(context, script).await
    }

    async fn script(&self, context: i64, script: String) -> Result<Value, String> {
        let mut data = self.call("Runtime.evaluate", json!({
            "contextId":context, "returnByValue":true, "expression":script, "awaitPromise":true
        })).await?;
        let value = data["result"]["value"].take();
        if let Some(error) = value["error"].as_str() { return Err(error.to_string()); }
        if value.is_null() { return Err("页面执行失败或已跳转，请重新 snapshot".into()); }
        Ok(value)
    }

    pub(super) async fn context(&self) -> Result<i64,String> {
        let tree = self.call("Page.getFrameTree", json!({})).await?;
        let frame = &tree["frameTree"]["frame"];
        safe_url(frame["url"].as_str().ok_or("页面尚未加载")?)?;
        self.call("Page.createIsolatedWorld", json!({"frameId":frame["id"],"worldName":"codev-browser"})).await?
            ["executionContextId"].as_i64().ok_or_else(|| "无法建立网页隔离环境".into())
    }

    async fn effects(&self, action: &str) -> Result<Value,String> {
        let mut last = Value::Null;
        let mut stable = 0;
        for _ in 0..32 {
            tokio::time::sleep(Duration::from_millis(75)).await;
            self.permit.check()?;
            let Ok(ctx) = self.context().await else { continue };
            let Ok(probe) = self.evaluate(ctx,json!({"op":"probe"})).await else { continue };
            stable = if probe["ready"] == true && probe == last { stable + 1 } else { 0 };
            last = probe;
            if stable >= 2 {
                if let Ok(mut effects) = self.evaluate(ctx,json!({"op":"effects","action":action})).await {
                    effects["settled"] = json!(true);
                    return Ok(effects);
                }
            }
        }
        Ok(json!({"outcome":"loading","settled":false}))
    }

    async fn perform(&self, tab_id: i64, action_id: &str, action: Action) -> Result<Value, String> {
        let frame = self.call("Page.getFrameTree", json!({})).await?;
        let frame = &frame["frameTree"]["frame"];
        let url = frame["url"].as_str().ok_or("页面尚未加载")?.to_string();
        safe_url(&url)?;
        match action {
            Action::Screenshot { annotate } => return self.capture_screenshot(tab_id, annotate).await,
            Action::Viewport(size) => return self.set_viewport(tab_id, size).await,
            Action::WaitFor(cond) => return self.wait_for(&cond).await,
            Action::Navigate(url) => {
                safe_url(&url)?;
                let result = self.call("Page.navigate", json!({"url":url})).await?;
                if let Some(error) = result["errorText"].as_str() { return Err(error.to_string()); }
                return Ok(json!({"navigated":true}));
            }
            Action::Back | Action::Forward => {
                let history = self.call("Page.getNavigationHistory", json!({})).await?;
                let index = history["currentIndex"].as_i64().ok_or("无历史记录")? + if matches!(action,Action::Back) {-1} else {1};
                let entry = &history["entries"][index as usize];
                safe_url(entry["url"].as_str().ok_or("没有可跳转的历史记录")?)?;
                return self.call("Page.navigateToHistoryEntry",json!({"entryId":entry["id"]})).await;
            }
            Action::Reload => return self.call("Page.reload", json!({})).await,
            _ => {}
        }
        let context = self.context().await?;
        let prepare = matches!(action, Action::Prepare(_));
        let action = match action { Action::Prepare(a) => *a, other => other };
        match &action {
            Action::Find(query) => return self.find_controls(tab_id, context, &url, query).await,
            Action::Reveal(t) => {
                let _ = self.bind_ref_in_context(tab_id, context, t).await?;
                return self.evaluate(context, json!({"op":"reveal","target":t})).await;
            }
            Action::Delta => return self.evaluate(context, json!({"op":"delta"})).await,
            Action::Inspect(t) => {
                let _ = self.bind_ref_in_context(tab_id, context, t).await?;
                return self.evaluate(context, json!({"op":"inspect","target":t})).await;
            }
            Action::Snapshot => return self.build_ax_snapshot(tab_id, context, &url).await,
            _ => self.input(tab_id, context, action_id, action, prepare).await,
        }
    }
}

pub(super) async fn perform(app: &tauri::AppHandle, task: &BrowserTask, action: Action, permit: Permit) -> Result<Value,String> {
    let tab = task.working_tab.ok_or("没有选中的页面")?;
    let page = Page { view: child(app, tab)?, permit };
    let observe = matches!(action, Action::Click(_) | Action::DoubleClick(_) | Action::Hover(_) | Action::Drag(_,_) |
        Action::Fill(_,_) | Action::Enter(_) | Action::Key(_) | Action::Navigate(_) | Action::Scroll(_) |
        Action::Mouse(codev_host::agent_host::browser::MouseAction::Click { .. } | codev_host::agent_host::browser::MouseAction::Wheel { .. }) |
        Action::Back | Action::Forward | Action::Reload);
    let id = task.action_id.as_deref().ok_or("缺少动作编号")?;
    let mut result = page.perform(tab, id, action).await?;
    if observe { result["effects"] = page.effects(id).await?; }
    Ok(result)
}


pub(super) async fn excerpt(view: tauri::Webview, mode: String) -> Result<String, String> {
    let page = Page { view, permit: Permit::new() };
    let ctx = page.context().await?;
    let script = format!("{}({},{})", include_str!("excerpt.js"), json!(mode), include_str!("observation.js"));
    let value = tokio::time::timeout(Duration::from_secs(22), page.script(ctx, script)).await
        .map_err(|_| "选择已超时")??;
    Ok(value["text"].as_str().unwrap_or_default().chars().take(1800).collect())
}

pub(super) async fn details(app: &tauri::AppHandle, id: i64, permit: Permit) -> Result<Value,String> {
    let page = Page { view: child(app, id)?, permit };
    let history = page.call("Page.getNavigationHistory", json!({})).await?;
    let entries = history["entries"].as_array().ok_or("页面尚未就绪")?;
    let index = history["currentIndex"].as_u64().ok_or("没有历史记录")? as usize;
    let entry = entries.get(index).ok_or("没有当前页面")?;
    let url = entry["url"].as_str().ok_or("无效页面")?;
    safe_url(url)?;
    let mut url = url::Url::parse(url).map_err(|_| "无效页面")?;
    url.set_fragment(None);
    url.set_query(None);
    let _ = url.set_username("");
    let _ = url.set_password(None);
    Ok(json!({
        "id":id, "url":url.as_str(), "title":entry["title"].as_str().unwrap_or_default().chars().take(160).collect::<String>(),
        "canGoBack":index>0, "canGoForward":index+1<entries.len()
    }))
}

pub(super) async fn tabs(app:&tauri::AppHandle, task:&BrowserTask, permit:Permit) -> Result<Value,String> {
    let mut tabs = Vec::new();
    for tab in &task.tabs {
        permit.check()?;
        let mut item = details(app,tab.id,permit.clone()).await.unwrap_or_else(|_| json!({"id":tab.id,"unavailable":true}));
        item["owner"] = json!(tab.owner);
        item["loading"] = json!(tab.loading);
        item["working"] = json!(Some(tab.id)==task.working_tab);
        tabs.push(item);
    }
    Ok(json!({"session":task.id,"workingTab":task.working_tab,"paused":task.paused,"tabs":tabs}))
}
