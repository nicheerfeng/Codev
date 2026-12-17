use super::*;
use crate::agent_host::{bridge::Wire, server, tests::attach_runtime};
use serde_json::json;

struct Fake;
impl DesktopBrowser for Fake {
    fn publish(&self, _: Vec<BrowserTask>) {}
    fn validate(&self, _: i64, _: &str) -> Result<(), String> { Ok(()) }
    fn execute(&self, task: BrowserTask, action: Action, permit: Permit) -> Response {
        Box::pin(async move {
            permit.check()?;
            Ok(match action {
                Action::New(_) => json!({"tabId":7+task.tabs.len()}),
                Action::Navigate(url) => json!({"navigated":url}),
                Action::Tabs => json!({"session":task.id,"active":task.active,"tabs":task.tabs}),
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
    host.browser.focused(7);
    assert_eq!(ask(&["tabs"]).await.unwrap().unwrap()["active"],7);
    ask(&["close","7"]).await.unwrap().unwrap();
    assert_eq!(ask(&["tabs"]).await.unwrap().unwrap()["active"],8);
    ask(&["handoff"]).await.unwrap().unwrap();
    host.turn_finished(&id, &r);
    host.start_browser(&id, &r, &json!({"tabId":6,"url":"https://example.org"}), None, &mut String::new()).await.unwrap();
    assert!(ask(&["snapshot"]).await.unwrap().is_err());
    host.browser.control(&session, BrowserControl::Resume).unwrap();
    assert!(ask(&["close","6"]).await.unwrap().is_err());
    host.browser.closed(6);
    host.browser.closed(8);
    assert_eq!(host.browser.session(&id).as_ref(),Some(&session));
    host.browser.control(&session, BrowserControl::Takeover).unwrap();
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
    for (desktop,payload) in [
        (true, json!({"text":"start","browser":{"tabId":null}})),
        (true, json!({"text":"continue"})),
        (false, json!({"text":"remote","browserSession":"forged"})),
    ] {
        let principal = Principal { id: if desktop {"desktop"} else {"device"}.into(), desktop };
        host.dispatch(&principal,Command {
            request_id:new_id(),operation:"session.prompt".into(),session_id:Some(id.clone()),instance_id:None,payload
        }).await.unwrap();
        let req = tokio::task::block_in_place(|| rx.recv_timeout(Duration::from_secs(5))).unwrap();
        assert_eq!(req["method"],"session/prompt");
        let text = req["params"]["prompt"][0]["text"].as_str().unwrap();
        assert_eq!(text.contains("<codev-browser>"),desktop);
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
