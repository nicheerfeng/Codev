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

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn workspace_session_read_and_manage_respect_switches_and_boundaries() {
    let dir = tempfile::tempdir().unwrap();
    let other_dir = tempfile::tempdir().unwrap();
    let host = Host::open(dir.path().join("host"), dir.path().join("web")).unwrap();
    let port = server::start_local(host.clone()).await.unwrap();
    let ws = host.workspace(dir.path().to_str().unwrap()).unwrap();
    let other_ws = host.workspace(other_dir.path().to_str().unwrap()).unwrap();
    let caller = host.create(&ws.id, "pi", "main").unwrap();
    let peer = host.create(&ws.id, "pi", "Old Thread").unwrap();
    let foreign = host.create(&other_ws.id, "pi", "Foreign Thread").unwrap();
    host.update(&caller, None, |v| v.binding.temporary = false);
    host.update(&peer, None, |v| v.binding.temporary = false);
    host.update(&foreign, None, |v| v.binding.temporary = false);
    let (runtime, _rx) = attach_runtime(&host, &caller, Wire::Pi);
    host.update(&caller, None, |v| v.state = "working".into());
    let ask = |args: &[&str]| {
        let args = args.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let key = runtime.references.key.clone();
        tokio::task::spawn_blocking(move || cli::request(port, &key, &args))
    };

    // Both switches default to false: list & manage must be denied.
    assert!(ask(&["list"]).await.unwrap().is_err());
    assert!(ask(&["rename", &peer, "Nope"]).await.unwrap().is_err());

    // Enable workspace read only.
    let mut settings = host.orchestration_settings();
    settings.workspace_session_read = true;
    host.set_orchestration_settings(settings.clone()).unwrap();

    let list = ask(&["list"]).await.unwrap().unwrap();
    assert!(list.contains(&peer) && !list.contains(&foreign));
    assert!(ask(&["info", &peer]).await.unwrap().is_ok());
    assert!(ask(&["info", &foreign]).await.unwrap().is_err());
    assert!(ask(&["archive", &peer]).await.unwrap().is_err());

    // Enable workspace manage.
    settings.workspace_session_manage = true;
    host.set_orchestration_settings(settings).unwrap();

    // Rename accepts Unicode titles, cross-workspace rejected.
    let renamed = ask(&["rename", &peer, "旧线程调研"]).await.unwrap().unwrap();
    assert!(renamed.contains("旧线程调研"));
    assert!(ask(&["rename", &foreign, "Hack"]).await.unwrap().is_err());

    // Attach marks adopted = true; detach cleanly restores subagent = None.
    let attached = ask(&["attach", &peer, "--name", "old_peer", "--role", "notes"])
        .await
        .unwrap()
        .unwrap();
    assert!(attached.contains("\"adopted\":true"));
    assert_eq!(
        host.view(&peer)
            .unwrap()
            .binding
            .subagent
            .as_ref()
            .map(|m| m.origin_parent_session_id.as_str()),
        Some(caller.as_str())
    );
    let detached = ask(&["detach", &peer]).await.unwrap().unwrap();
    assert!(detached.contains("\"detached\":true"));
    assert!(host.view(&peer).unwrap().binding.subagent.is_none());

    // Scheme A delete: soft-archives only, does not remove DB record; cannot delete self.
    assert!(ask(&["delete", &caller]).await.unwrap().is_err());
    let deleted = ask(&["delete", &peer]).await.unwrap().unwrap();
    assert!(deleted.contains("\"softDeleted\":true"));
    let peer_view = host.view(&peer).unwrap();
    assert!(peer_view.binding.archived);

    // True archive: attach and detach MUST preserve archived = true.
    let attached_archived = ask(&["attach", &peer, "--name", "kept_arch"]).await.unwrap().unwrap();
    assert!(attached_archived.contains("\"attached\":true"));
    assert!(host.view(&peer).unwrap().binding.archived);
    let detached_archived = ask(&["detach", &peer]).await.unwrap().unwrap();
    assert!(detached_archived.contains("\"detached\":true"));
    assert!(host.view(&peer).unwrap().binding.archived);
    host.archive_session(&peer, false).unwrap();

    // max_depth default = 2 (root + single subagent layer): cannot attach grandchild until raised.
    let grandchild = host.create(&ws.id, "pi", "Grandchild").unwrap();
    host.update(&grandchild, None, |v| v.binding.temporary = false);
    host.attach_subagent(&peer, &caller, Some("child_a"), None).unwrap();
    assert!(host.attach_subagent(&grandchild, &peer, Some("grand_a"), None).is_err());
    let mut raised = host.orchestration_settings();
    raised.max_depth = 3;
    host.set_orchestration_settings(raised).unwrap();
    assert!(host.attach_subagent(&grandchild, &peer, Some("grand_a"), None).is_ok());
    assert_eq!(host.view(&grandchild).unwrap().binding.subagent.as_ref().unwrap().depth, 2);
    host.detach_or_promote_session(&grandchild).unwrap();
    host.detach_or_promote_session(&peer).unwrap();

    // Subagent fork keeps sibling metadata with _fork suffix and deduplicated numbers.
    host.attach_subagent(&peer, &caller, Some("scout"), Some("research".into()))
        .unwrap();
    let forked = host.create(&ws.id, "pi", "scout · 分叉").unwrap();
    let source_meta = host.view(&peer).unwrap().binding.subagent.unwrap();
    let forked_view = host.attach_forked_subagent(&source_meta, &forked).unwrap();
    let forked_meta = forked_view.binding.subagent.unwrap();
    assert_eq!(forked_meta.agent_name, "scout_fork");
    assert_eq!(forked_meta.origin_parent_session_id, caller);
    assert_eq!(forked_meta.run_seq, 0);

    // Chained fork of a forked subagent stays scout_fork2 (never scout_fork_fork).
    let forked2 = host.create(&ws.id, "pi", "scout · 分叉*2").unwrap();
    let forked2_view = host.attach_forked_subagent(&forked_meta, &forked2).unwrap();
    let forked2_meta = forked2_view.binding.subagent.unwrap();
    assert_eq!(forked2_meta.agent_name, "scout_fork2");

    // Repeated fork titles collapse into `· 分叉`, `· 分叉*2`, `· 分叉*3`.
    {
        use crate::agent_host::session_ops::{next_fork_title, parse_fork_title};
        assert_eq!(parse_fork_title("任务"), ("任务", 0));
        assert_eq!(parse_fork_title("任务 · 分叉"), ("任务", 1));
        assert_eq!(parse_fork_title("任务 · 分叉*3"), ("任务", 3));
        assert_eq!(parse_fork_title("任务 · 分叉 · 分叉"), ("任务", 2));
        assert_eq!(parse_fork_title(" · 分叉"), (" · 分叉", 0));

        let peer_binding = host.view(&peer).unwrap().binding;
        let state = crate::agent_host::bridge::lock(&host.state);
        assert_eq!(next_fork_title(&state, &peer_binding), "旧线程调研 · 分叉");
    }

    // Spawned subagent titled "<name> (<role>)" strips redundant (<role>) and deduplicates.
    let spawned_sub = host.create(&ws.id, "pi", "scout (research)").unwrap();
    host.update(&spawned_sub, None, |v| {
        v.binding.title = "scout (research)".into();
        v.binding.subagent = Some(crate::agent_host::protocol::SubagentMeta {
            origin_parent_session_id: caller.clone(),
            root_session_id: caller.clone(),
            depth: 1,
            agent_name: "scout".into(),
            agent_role: Some("research".into()),
            run_seq: 1,
            completed_seq: 0,
            delivered_seq: 0,
            pending_summary: None,
            last_request_id: None,
            last_outcome: None,
            max_cost_usd: None,
            promoted: false,
            adopted: false,
            trace_id: None,
        });
    });
    assert_eq!(
        {
            let spawned_binding = host.view(&spawned_sub).unwrap().binding;
            let state = crate::agent_host::bridge::lock(&host.state);
            crate::agent_host::session_ops::next_fork_title(&state, &spawned_binding)
        },
        "scout · 分叉*3"
    );

    let plain = host.create(&ws.id, "pi", "设计方案").unwrap();
    let plain_binding = host.view(&plain).unwrap().binding;
    assert_eq!(
        {
            let state = crate::agent_host::bridge::lock(&host.state);
            crate::agent_host::session_ops::next_fork_title(&state, &plain_binding)
        },
        "设计方案 · 分叉"
    );
    let f1 = host.create(&ws.id, "pi", "设计方案 · 分叉").unwrap();
    let f1_binding = host.view(&f1).unwrap().binding;
    assert_eq!(
        {
            let state = crate::agent_host::bridge::lock(&host.state);
            crate::agent_host::session_ops::next_fork_title(&state, &f1_binding)
        },
        "设计方案 · 分叉*2"
    );
    let legacy = host.create(&ws.id, "pi", "设计方案 · 分叉 · 分叉").unwrap();
    let legacy_binding = host.view(&legacy).unwrap().binding;
    assert_eq!(
        {
            let state = crate::agent_host::bridge::lock(&host.state);
            crate::agent_host::session_ops::next_fork_title(&state, &legacy_binding)
        },
        "设计方案 · 分叉*3"
    );

    // Strip helper strips <codev-workspace-sessions>, display_body also strips leading <codev-run>.
    assert_eq!(
        body("hi\n\n<codev-workspace-sessions>\nentry\n</codev-workspace-sessions>"),
        "hi"
    );
    assert_eq!(
        body("<codev-run seq=\"1\"/>\n你好\n\n<codev-agent>\nentry\n</codev-agent>"),
        "<codev-run seq=\"1\"/>\n你好"
    );
    assert_eq!(
        display_body("<codev-run seq=\"1\"/>\n你好\n\n<codev-agent>\nentry\n</codev-agent>"),
        "你好"
    );
    assert_eq!(display_body("<codev-run seq=\"2\"/>\r\nhello"), "hello");
    assert_eq!(
        body("hi\n\n<codev cli=\"C:/codev.exe\">\n- cron: test\n</codev>"),
        "hi"
    );
    assert_eq!(
        display_body("<codev-cron id=\"c1\" title=\"日报\"/>\n生成今日进展"),
        "生成今日进展"
    );
    host.close_all();
}

#[tokio::test]
async fn prepare_codev_capabilities_skips_duplicate_post_compaction() {
    let dir = tempfile::tempdir().unwrap();
    let host = Host::open(dir.path().join("host"), dir.path().join("web")).unwrap();
    let mut s = host.orchestration_settings();
    s.workspace_session_read = true;
    host.set_orchestration_settings(s).unwrap();
    let ws = host.workspace(dir.path().to_str().unwrap()).unwrap();
    let sid = host.create(&ws.id, "pi", "ws-dedup").unwrap();
    let (rt, _rx) = attach_runtime(&host, &sid, Wire::Pi);
    host.update(&sid, Some(&rt.instance), |v| {
        v.messages.push(crate::agent_host::protocol::Message {
            id: "u1".into(),
            kind: "message".into(),
            role: "user".into(),
            text: "hi\n\n<codev cli=\"codev.exe\">\n- session: existing\n</codev>".into(),
            ..Default::default()
        });
    });
    let mut msg = "next".to_string();
    host.prepare_codev_capabilities(&sid, &rt, &mut msg, false).await.unwrap();
    assert_eq!(msg, "next", "must not duplicate <codev cli=...> already in history");
    host.close_all();
}
