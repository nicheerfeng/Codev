use super::*;
use super::super::{bridge::Wire, server, tests::attach_runtime};

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reference_search_is_scoped_and_not_limited_to_the_ui_page() {
    let dir = tempfile::tempdir().unwrap();
    let host = Host::open(dir.path().join("host"), dir.path().join("web")).unwrap();
    let port = server::start_local(host.clone()).await.unwrap();
    let ws = host.workspace(dir.path().to_str().unwrap()).unwrap();
    let from = host.create(&ws.id, "pi", "review").unwrap();
    let to = host.create(&ws.id, "acp:codex", "design").unwrap();
    let (runtime, _rx) = attach_runtime(&host, &from, Wire::Pi);
    let file = dir.path().join("source.jsonl");
    let mut lines = vec![];
    for i in 0..210 {
        let value = if i == 0 { "早期 WSL 决策" } else { "other" };
        lines.push(json!({"type":"response_item","payload":{"type":"message","role":"assistant",
            "content":[{"type":"output_text","text":value}]}}).to_string());
    }
    lines.push(json!({"type":"response_item","payload":{"type":"function_call_output","output":"hidden WSL"}}).to_string());
    tokio::fs::write(&file, lines.join("\n")).await.unwrap();
    host.update(&to, None, |v| {
        v.binding.temporary = false;
        v.binding.native_session_path = Some(file.to_string_lossy().into_owned());
    });
    let plain = json!({"text":format!("codev://session/{to}")});
    assert_eq!(host.prepare_references(&from, &plain).await.unwrap().as_ref(), &plain);
    let raw = json!({"text":"why?", "sessionRefs":[{"id":to,"title":"stale"}]});
    let payload = host.prepare_references(&from, &raw).await.unwrap();
    let prompt = text(&payload, "text");
    assert!(prompt.contains(&format!("[design](codev://session/{to})")));
    assert!(!prompt.contains("早期") && !prompt.contains(&runtime.references.key));
    let ask = |args: &[&str]| {
        let args = args.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let key = runtime.references.key.clone();
        tokio::task::spawn_blocking(move || cli::request(port, &key, &args))
    };
    assert!(ask(&["info", &to]).await.unwrap().is_err());
    host.update(&from, None, |v| v.state = "working".into());
    let mut queued = payload.clone().into_owned();
    queued["queue"] = json!(true);
    host.accept_prompt(&from, queued).unwrap();
    let view = host.view(&from).unwrap();
    assert_eq!(json!(view)["queue"][0]["text"], "why?");
    assert!(ask(&["info", &to]).await.unwrap().is_err());
    host.update(&from, None, |v| v.queue.clear());
    runtime.references.grant(&payload);
    assert!(ask(&["info", &format!("codev://session/{to}")]).await.unwrap().is_ok());
    let tail = ask(&["tail", &to, "--limit", "1"]).await.unwrap().unwrap();
    assert!(tail.contains("other") && !tail.contains("hidden"));
    let hits = ask(&["search", &to, "wsl"]).await.unwrap().unwrap();
    assert!(hits.contains("早期") && !hits.contains("hidden"));
    let page = ask(&["read", &to, "--around", "codex:0", "--context", "1"]).await.unwrap().unwrap();
    assert!(page.contains("other"));
    assert!(ask(&["tail", &from]).await.unwrap().is_err());
    host.turn_finished(&from, &runtime);
    assert!(ask(&["info", &to]).await.unwrap().is_err());
    host.close_all();
}
