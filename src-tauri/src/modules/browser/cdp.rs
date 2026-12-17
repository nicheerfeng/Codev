use super::*;
use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
use windows::core::HSTRING;

struct Page {
    view: tauri::Webview,
    permit: Permit,
}

impl Page {
    async fn call(&self, name: &'static str, args: Value) -> Result<Value, String> {
        self.permit.check()?;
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
            unsafe {
                let _ = core.CallDevToolsProtocolMethod(&HSTRING::from(name), &HSTRING::from(args), &callback);
            }
        }).map_err(|e| e.to_string())?;
        let raw = rx.await.map_err(|_| format!("WebView2 无法执行 {name}"))??;
        self.permit.check()?;
        serde_json::from_str(&raw).map_err(|e| e.to_string())
    }

    async fn evaluate(&self, context: i64, args: Value) -> Result<Value, String> {
        let script = format!("{}({})", include_str!("page.js"), args);
        let mut data = self.call("Runtime.evaluate", json!({
            "contextId":context, "returnByValue":true, "expression":script
        })).await?;
        let value = data["result"]["value"].take();
        if let Some(error) = value["error"].as_str() { return Err(error.to_string()); }
        if value.is_null() { return Err("页面执行失败或已跳转，请重新 snapshot".into()); }
        Ok(value)
    }

    async fn perform(&self, task: &str, action: Action) -> Result<Value, String> {
        let frame = self.call("Page.getFrameTree", json!({})).await?;
        let frame = &frame["frameTree"]["frame"];
        let url = frame["url"].as_str().ok_or("页面尚未加载")?;
        safe_url(url)?;
        match action {
            Action::Screenshot => {
                let mut image = self.call("Page.captureScreenshot", json!({"format":"jpeg","quality":82})).await?;
                return Ok(json!({"jpeg":image["data"].take()}));
            }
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
        let world = self.call("Page.createIsolatedWorld", json!({
            "frameId":frame["id"], "worldName":"codev-browser"
        })).await?;
        let context = world["executionContextId"].as_i64().ok_or("无法建立网页隔离环境")?;
        let (op, target) = match &action {
            Action::Snapshot => return self.evaluate(context, json!({"op":"snapshot","task":task})).await,
            Action::Scroll(n) => return self.evaluate(context, json!({"op":"scroll","delta":n})).await,
            Action::Click(t) => ("click", t),
            Action::Fill(t, _) => ("fill", t),
            Action::Enter(t) => ("enter", t),
            _ => return Err("无效网页操作".into()),
        };
        let point = self.evaluate(context, json!({"op":op,"target":target,"task":task})).await?;
        tokio::time::sleep(Duration::from_millis(165)).await;
        let current = self.evaluate(context, json!({"op":"check","target":target,"task":task,"focus":op!="click"})).await?;
        if current != point { return Err("目标已移动，请重新 snapshot".into()); }
        match action {
            Action::Click(_) => {
                for kind in ["mousePressed","mouseReleased"] {
                    self.call("Input.dispatchMouseEvent", json!({"type":kind,"button":"left",
                        "x":point["x"],"y":point["y"],"clickCount":1})).await?;
                }
            }
            Action::Fill(_, text) => {
                self.call("Input.insertText", json!({"text":text})).await?;
            }
            Action::Enter(_) => {
                for kind in ["keyDown","keyUp"] {
                    self.call("Input.dispatchKeyEvent", json!({"type":kind,"key":"Enter","code":"Enter",
                        "windowsVirtualKeyCode":13,"text":if kind=="keyDown" {"\r"} else {""}})).await?;
                }
            }
            _ => unreachable!(),
        }
        Ok(json!({"dispatched":true}))
    }
}

pub(super) async fn perform(app: &tauri::AppHandle, task: &BrowserTask, action: Action, permit: Permit) -> Result<Value,String> {
    let tab = task.active.ok_or("没有选中的页面")?;
    let view = child(app, tab)?;
    Page { view, permit }.perform(&task.id, action).await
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
        item["active"] = json!(Some(tab.id)==task.active);
        tabs.push(item);
    }
    Ok(json!({"session":task.id,"active":task.active,"paused":task.paused,"tabs":tabs}))
}
