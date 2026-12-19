use super::*;
use crate::agent_host::{bridge::Wire, server, tests::attach_runtime};
use serde_json::json;

struct Fake;
impl DesktopBrowser for Fake {
    fn publish(&self, _: Vec<BrowserTask>) {}
    fn validate(&self, _: i64, url: &str) -> Result<String, String> { Ok(url.to_string()) }
    fn execute(&self, task: BrowserTask, action: Action, permit: Permit) -> Response {
        Box::pin(async move {
            permit.check()?;
            Ok(match action {
                Action::New(_) => json!({"tabId":7+task.tabs.len()}),
                Action::Navigate(url) => json!({"navigated":url}),
                Action::Prepare(_) => json!({"policy":"allow","origin":"https://example.org","name":"发布","signature":"publish"}),
                Action::Click(_) | Action::Mouse(MouseAction::Click { .. }) => {
                    permit.mark_dispatched();
                    json!({"dispatched":true,"effects":{"outcome":"unverified"}})
                },
                Action::Find(q) => json!({"text": q.text, "role": q.role, "selector": q.selector}),
                Action::WaitFor(c) => json!({"satisfied": true, "gone": c.gone, "timeout": c.timeout_ms}),
                Action::Viewport(sz) => json!({"viewport": sz}),
                Action::Screenshot { annotate } => json!({"annotate": annotate}),
                Action::Hover(t) => json!({"hovered": t}),
                Action::Key(k) => json!({"key": k.raw, "modifiers": k.modifiers, "vk": k.vk}),
                Action::Mouse(MouseAction::Move { x, y }) => json!({"moved": [x, y]}),
                Action::Mouse(MouseAction::Wheel { delta_x, delta_y, .. }) => json!({"wheel": [delta_x, delta_y]}),
                Action::Tabs => json!({"session":task.id,"workingTab":task.working_tab,"tabs":task.tabs}),
                _ => json!({}),
            })
        })
    }
}

#[tokio::test(flavor="multi_thread", worker_threads=2)]
async fn thread_keeps_tabs_but_only_runs_during_authorized_turns() {
    let dir = tempfile::tempdir().unwrap();
    let host = Host::open(dir.path().join("host"), dir.path().join("web")).unwrap();
    host.browser.install(Arc::new(Fake));
    let port = server::start_local(host.clone()).await.unwrap();
    let ws = host.workspace(dir.path().to_str().unwrap()).unwrap();
    let id = host.create(&ws.id, "pi", "browse").unwrap();
    let (r, _rx) = attach_runtime(&host, &id, Wire::Pi);
    host.update(&id, None, |v| v.state = "working".into());
    let ask = |a: &[&str]| {
        let args = a.iter().map(|v| v.to_string()).collect::<Vec<_>>();
        let key = r.references.key.clone();
        tokio::task::spawn_blocking(move || cli::request(port, &key, &args))
    };
    assert!(ask(&["tabs"]).await.unwrap().is_err());
    host.start_browser(&id, &r, &json!({"tabId":null}), None, &mut String::new()).await.unwrap();
    assert!(ask(&["open","file:///private"]).await.unwrap().is_err());
    ask(&["open","https://example.org"]).await.unwrap().unwrap();
    let session = host.browser.session(&id).unwrap();
    let old = lock(&host.browser.tasks)[&id].permit.clone();
    host.turn_finished(&id, &r);
    assert!(old.check().is_err());
    assert!(ask(&["tabs"]).await.unwrap().is_err());
    host.start_browser(&id, &r, &Value::Null, Some(&session), &mut String::new()).await.unwrap();
    let page = ask(&["open","https://example.org/docs"]).await.unwrap().unwrap();
    assert_eq!(page["navigated"],"https://example.org/docs");
    let tabs = ask(&["tabs"]).await.unwrap().unwrap();
    assert_eq!(tabs["session"],session);
    assert_eq!(tabs["tabs"].as_array().unwrap().len(),1);
    assert!(ask(&["switch","8"]).await.unwrap().is_err());
    ask(&["new","https://example.org/other"]).await.unwrap().unwrap();
    assert_eq!(ask(&["tabs"]).await.unwrap().unwrap()["workingTab"],8);
    host.browser.control(&session, BrowserControl::Target(7)).unwrap();
    assert_eq!(ask(&["tabs"]).await.unwrap().unwrap()["workingTab"],7);
    ask(&["close","7"]).await.unwrap().unwrap();
    assert_eq!(ask(&["tabs"]).await.unwrap().unwrap()["workingTab"],8);
    // Autonomous clicks (including repeated clicks when outcome is unverified) succeed without approval gate or uncertain lock.
    ask(&["click", "@send"]).await.unwrap().unwrap();
    ask(&["click", "@send"]).await.unwrap().unwrap();
    // Soft handoff auto-resumes when the working tab finishes navigating to a new page.
    ask(&["handoff", "完成登录"]).await.unwrap().unwrap();
    assert!(host.browser.list()[0].paused);
    assert_eq!(host.browser.list()[0].handoff.as_deref(), Some("完成登录"));
    host.browser.page_changed(8, Some("https://example.org/dashboard".into()), Some("控制台".into()), Some(false));
    assert!(!host.browser.list()[0].paused);
    assert!(host.browser.list()[0].handoff.is_none());
    // Explicit user Pause does NOT auto-resume on navigation; requires explicit Resume.
    host.browser.control(&session, BrowserControl::Pause).unwrap();
    host.browser.page_changed(8, Some("https://example.org/other".into()), None, Some(false));
    assert!(host.browser.list()[0].paused);
    host.turn_finished(&id, &r);
    host.start_browser(&id, &r, &json!({"tabId":6,"url":"https://example.org"}), None, &mut String::new()).await.unwrap();
    assert!(ask(&["snapshot"]).await.unwrap().is_err());
    host.browser.control(&session, BrowserControl::Resume).unwrap();
    ask(&["close","6"]).await.unwrap().unwrap();
    host.browser.closed(8);
    assert_eq!(host.browser.session(&id).as_ref(),Some(&session));
    host.browser.control(&session, BrowserControl::End).unwrap();
    host.start_browser(&id,&r,&Value::Null,Some(&session),&mut String::new()).await.unwrap();
    assert!(ask(&["tabs"]).await.unwrap().is_err());
    host.close_all();
}

#[tokio::test(flavor="multi_thread", worker_threads=2)]
async fn ordinary_desktop_followups_inherit_the_session_but_remote_messages_do_not() {
    use crate::agent_host::protocol::{Command,Principal};
    use std::time::Duration;
    let dir = tempfile::tempdir().unwrap();
    let host = Host::open(dir.path().join("host"), dir.path().join("web")).unwrap();
    host.browser.install(Arc::new(Fake));
    let ws = host.workspace(dir.path().to_str().unwrap()).unwrap();
    let id = host.create(&ws.id, "acp:codex", "browse").unwrap();
    let (runtime, rx) = attach_runtime(&host, &id, Wire::Acp);
    let mut browser = None;
    for (desktop, expect_prompt, payload) in [
        (true, true, json!({"text":"start","browser":{"tabId":null}})),
        // Subsequent turns in the same runtime inherit browser access without repeating the prompt block.
        (true, false, json!({"text":"continue"})),
        (false, false, json!({"text":"remote","browserSession":"forged"})),
    ] {
        let principal = Principal { id: if desktop {"desktop"} else {"device"}.into(), desktop };
        host.dispatch(&principal,Command {
            request_id:new_id(),operation:"session.prompt".into(),session_id:Some(id.clone()),instance_id:None,payload
        }).await.unwrap();
        let req = tokio::task::block_in_place(|| rx.recv_timeout(Duration::from_secs(5))).unwrap();
        assert_eq!(req["method"],"session/prompt");
        let text = req["params"]["prompt"][0]["text"].as_str().unwrap();
        assert_eq!(text.contains("<codev-browser>"), expect_prompt);
        let session = host.browser.session(&id).unwrap();
        assert_eq!(browser.get_or_insert(session.clone()), &session);
        assert_eq!(lock(&host.browser.tasks)[&id].instance.is_some(),desktop);
        runtime.bridge.resolve_test(req["id"].as_str().unwrap(),Ok(json!({"stopReason":"end_turn"})));
        tokio::time::timeout(Duration::from_secs(4),async {
            while host.view(&id).unwrap().busy() || lock(&host.browser.tasks)[&id].instance.is_some() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        }).await.unwrap();
    }
    host.close_all();
}

#[tokio::test(flavor="multi_thread", worker_threads=2)]
async fn parses_and_routes_selector_wait_viewport_annotate_and_mouse_commands() {
    let dir = tempfile::tempdir().unwrap();
    let host = Host::open(dir.path().join("host"), dir.path().join("web")).unwrap();
    host.browser.install(Arc::new(Fake));
    let port = server::start_local(host.clone()).await.unwrap();
    let ws = host.workspace(dir.path().to_str().unwrap()).unwrap();
    let id = host.create(&ws.id, "pi", "browse-ext").unwrap();
    let (r, _rx) = attach_runtime(&host, &id, Wire::Pi);
    host.update(&id, None, |v| v.state = "working".into());
    host.start_browser(&id, &r, &json!({"tabId":null}), None, &mut String::new()).await.unwrap();
    let ask = |a: &[&str]| {
        let args = a.iter().map(|v| v.to_string()).collect::<Vec<_>>();
        let key = r.references.key.clone();
        tokio::task::spawn_blocking(move || cli::request(port, &key, &args))
    };
    ask(&["open", "https://example.org"]).await.unwrap().unwrap();
    let found = ask(&["find", "--selector", "header button", "--role", "button"]).await.unwrap().unwrap();
    assert_eq!(found["selector"], "header button");
    assert_eq!(found["role"], "button");
    let waited = ask(&["wait-for", "--text", "已加载", "--timeout", "3000"]).await.unwrap().unwrap();
    assert_eq!(waited["satisfied"], true);
    assert_eq!(waited["timeout"], 3000);
    assert!(ask(&["wait-for"]).await.unwrap().is_err());
    let hovered = ask(&["hover", "@e1"]).await.unwrap().unwrap();
    assert_eq!(hovered["hovered"], "@e1");
    let vp = ask(&["viewport", "1440", "900"]).await.unwrap().unwrap();
    assert_eq!(vp["viewport"], json!([1440, 900]));
    let vp_reset = ask(&["viewport", "--reset"]).await.unwrap().unwrap();
    assert_eq!(vp_reset["viewport"], Value::Null);
    let shot = ask(&["screenshot", "--annotate"]).await.unwrap().unwrap();
    assert_eq!(shot["annotate"], true);
    let moved = ask(&["mouse", "move", "120", "240"]).await.unwrap().unwrap();
    assert_eq!(moved["moved"], json!([120.0, 240.0]));
    let wheel = ask(&["mouse", "wheel", "0", "300"]).await.unwrap().unwrap();
    assert_eq!(wheel["wheel"], json!([0, 300]));
    // Coordinate click executes autonomously without interactive review gate.
    assert!(ask(&["mouse", "click", "200", "150"]).await.unwrap().is_ok());
    assert!(ask(&["mouse", "click", "200", "150"]).await.unwrap().is_ok());
    // Generic key chords (including Ctrl+a, Escape, ArrowDown) route cleanly.
    let key = ask(&["key", "Ctrl+a"]).await.unwrap().unwrap();
    assert_eq!(key["key"], "Ctrl+a");
    assert_eq!(key["modifiers"], 2);
    assert_eq!(key["vk"], 65);
    assert!(ask(&["key", "Escape"]).await.unwrap().is_ok());
    // Bounded batch executes sequential steps and returns results.
    let batch = ask(&["batch", r#"[["hover","@e1"],["key","ArrowDown"],["click","@e1"]]"#]).await.unwrap().unwrap();
    assert_eq!(batch["status"], "completed");
    assert_eq!(batch["completedSteps"], 3);
    assert!(ask(&["batch", r#"[["open","https://example.org"]]"#]).await.unwrap().is_err());
    // Non-blocking progress hint appears after 3 consecutive unchanged actions without blocking execution.
    ask(&["click", "@same"]).await.unwrap().unwrap();
    ask(&["click", "@same"]).await.unwrap().unwrap();
    let third = ask(&["click", "@same"]).await.unwrap().unwrap();
    assert!(third["hint"].as_str().is_some_and(|h| h.contains("未产生页面变化")));
    host.close_all();
}
