use super::{
    cli::{parse_cli_request, AgentCommand},
    Service,
};
use serde_json::json;

#[test]
fn parses_spawn_with_stdin_json_and_defaults() {
    let args = vec![
        "spawn".into(),
        "--name".into(),
        "scout".into(),
        "--stdin-json".into(),
    ];
    let cmd = parse_cli_request(
        &args,
        Some(json!({
            "prompt": "Find auth bugs\nline 2",
            "maxCostUsd": 0.75
        })),
    )
    .unwrap();
    match cmd {
        AgentCommand::Spawn {
            name,
            prompt,
            max_cost_usd,
            ..
        } => {
            assert_eq!(name, "scout");
            assert_eq!(prompt, "Find auth bugs\nline 2");
            assert_eq!(max_cost_usd, Some(0.75));
        }
        _ => panic!("expected Spawn"),
    }
}

#[test]
fn rejects_invalid_flags_and_missing_args() {
    assert!(parse_cli_request(&["spawn".into(), "--name".into(), "x".into()], None).is_err());
    assert!(parse_cli_request(&["wait".into()], None).is_err());
    assert!(parse_cli_request(
        &[
            "send".into(),
            "scout".into(),
            "--mode".into(),
            "invalid".into(),
            "--message".into(),
            "hi".into(),
        ],
        None
    )
    .is_err());
    assert!(parse_cli_request(&["unknown".into()], None).is_err());
    assert!(parse_cli_request(&["rename".into(), "scout".into()], None).is_err());
}

#[test]
fn parses_all_subcommands() {
    assert!(matches!(
        parse_cli_request(&["models".into(), "--harness".into(), "pi-rust".into()], None).unwrap(),
        AgentCommand::Models { harness: Some(h) } if h == "pi-rust"
    ));
    assert!(matches!(
        parse_cli_request(&["list".into(), "--include-archived".into()], None).unwrap(),
        AgentCommand::List {
            include_archived: true
        }
    ));
    assert!(matches!(
        parse_cli_request(
            &[
                "read".into(),
                "scout".into(),
                "--run-seq".into(),
                "2".into(),
                "--limit".into(),
                "10".into(),
            ],
            None
        )
        .unwrap(),
        AgentCommand::Read {
            run_seq: Some(2),
            limit: 10,
            ..
        }
    ));
    assert!(matches!(
        parse_cli_request(
            &[
                "wait".into(),
                "scout".into(),
                "--timeout".into(),
                "5000".into()
            ],
            None
        )
        .unwrap(),
        AgentCommand::Wait {
            timeout_ms: 5000,
            ..
        }
    ));
    assert!(matches!(
        parse_cli_request(&["stop".into(), "scout".into()], None).unwrap(),
        AgentCommand::Stop { target, tree: false } if target == "scout"
    ));
    assert!(matches!(
        parse_cli_request(&["stop".into(), "--tree".into(), "trace-1".into()], None).unwrap(),
        AgentCommand::Stop { target, tree: true } if target == "trace-1"
    ));
    assert!(matches!(
        parse_cli_request(
            &[
                "mail".into(),
                "send".into(),
                "peer-1".into(),
                "--wake".into(),
                "--request-id".into(),
                "r1".into(),
                "--message".into(),
                "hello".into(),
            ],
            None
        )
        .unwrap(),
        AgentCommand::MailSend { target, wake: true, request_id: Some(r), .. }
            if target == "peer-1" && r == "r1"
    ));
    assert!(matches!(
        parse_cli_request(&["mail".into(), "inbox".into(), "--unread".into()], None).unwrap(),
        AgentCommand::MailInbox {
            unread_only: true,
            ..
        }
    ));
    assert!(matches!(
        parse_cli_request(
            &[
                "rename".into(),
                "scout".into(),
                "--name".into(),
                "scout_v2".into(),
                "--role".into(),
                "reviewer".into(),
            ],
            None
        )
        .unwrap(),
        AgentCommand::Rename { target, name, role: Some(r) }
            if target == "scout" && name == "scout_v2" && r == "reviewer"
    ));
    assert!(matches!(
        parse_cli_request(&["rename".into(), "scout".into(), "scout_v3".into()], None).unwrap(),
        AgentCommand::Rename { target, name, role: None }
            if target == "scout" && name == "scout_v3"
    ));
    assert!(matches!(
        parse_cli_request(&["wait".into(), "scout".into()], None).unwrap(),
        AgentCommand::Wait {
            timeout_ms: 30_000,
            ..
        }
    ));
    assert!(matches!(
        parse_cli_request(
            &["archive".into(), "scout".into(), "--unarchive".into()],
            None
        )
        .unwrap(),
        AgentCommand::Archive {
            unarchive: true,
            ..
        }
    ));
}

#[test]
fn wait_guard_cleans_up_on_drop_and_tracks_idempotency() {
    let svc = Service::default();
    assert!(!svc.is_parent_waiting("p1", "c1"));
    {
        let _guard = svc.register_wait("p1", &["c1".into()]);
        assert!(svc.is_parent_waiting("p1", "c1"));
    }
    assert!(!svc.is_parent_waiting("p1", "c1"));
    svc.put_idempotent("p1", "req-1", json!({"sessionId": "c1"}));
    assert_eq!(
        svc.get_idempotent("p1", "req-1"),
        Some(json!({"sessionId": "c1"}))
    );
    for i in 0..600 {
        svc.put_idempotent("p1", &format!("bulk-{i}"), json!(i));
    }
    assert!(
        svc.get_idempotent("p1", "bulk-0").is_none(),
        "超过容量后应淘汰最早插入的键"
    );
    assert!(
        svc.get_idempotent("p1", "bulk-599").is_some(),
        "最新插入的键必须保留，不得整表清空"
    );
    let retained = (0..600)
        .filter(|i| svc.get_idempotent("p1", &format!("bulk-{i}")).is_some())
        .count();
    assert!(
        retained > 300,
        "淘汰应只丢弃最旧的一半，实际保留 {retained}"
    );
}

#[test]
fn orchestration_defaults_and_depth_limits() {
    let dir = tempfile::tempdir().unwrap();
    let host = crate::agent_host::coordinator::Host::open(
        dir.path().to_path_buf(),
        dir.path().to_path_buf(),
    )
    .unwrap();
    assert_eq!(host.orchestration_settings().max_per_parent, 30);
    assert_eq!(host.orchestration_settings().max_depth, 2);
    assert!(!host.orchestration_settings().allow_subagent_browser);
    assert!(!host.orchestration_settings().allow_cross_workspace_mail);
    let mut s = host.orchestration_settings();
    s.max_depth = 99;
    assert_eq!(host.set_orchestration_settings(s).unwrap().max_depth, 5);
}

#[test]
fn wait_cycle_detection_and_yielding_work() {
    let svc = Service::default();
    let _g1 = svc.register_wait_edges("a", &["b".into()]).unwrap();
    let _g2 = svc.register_wait_edges("b", &["c".into()]).unwrap();
    let err = svc.register_wait_edges("c", &["a".into()]).err().unwrap();
    assert!(err.contains("WAIT_CYCLE_DETECTED"));
    drop(_g2);
    // After releasing b->c, c->a is acyclic again.
    assert!(svc.register_wait_edges("c", &["a".into()]).is_ok());

    assert!(!svc.is_yielding("a"));
    {
        let _y = svc.enter_yield("a");
        assert!(svc.is_yielding("a"));
    }
    assert!(!svc.is_yielding("a"));
}

#[test]
fn parses_spawn_fork_flags_and_stdin_json() {
    let cmd = parse_cli_request(
        &[
            "spawn".into(),
            "--fork".into(),
            "--name".into(),
            "scout".into(),
            "--prompt".into(),
            "investigate".into(),
        ],
        None,
    )
    .unwrap();
    assert!(matches!(
        cmd,
        AgentCommand::Spawn {
            fork: true,
            entry_id: None,
            ..
        }
    ));

    let short = parse_cli_request(
        &[
            "spawn".into(),
            "-fork".into(),
            "--entry-id".into(),
            "a1".into(),
            "--name".into(),
            "scout2".into(),
            "--prompt".into(),
            "investigate".into(),
        ],
        None,
    )
    .unwrap();
    assert!(matches!(
        short,
        AgentCommand::Spawn {
            fork: true,
            entry_id: Some(ref e),
            ..
        } if e == "a1"
    ));

    let from_stdin = parse_cli_request(
        &["spawn".into(), "--stdin-json".into()],
        Some(json!({
            "name": "scout3",
            "prompt": "branch",
            "fork": true,
            "entryId": "e9"
        })),
    )
    .unwrap();
    assert!(matches!(
        from_stdin,
        AgentCommand::Spawn {
            fork: true,
            entry_id: Some(ref e),
            ..
        } if e == "e9"
    ));

    let err = parse_cli_request(
        &[
            "spawn".into(),
            "--name".into(),
            "bad".into(),
            "--entry-id".into(),
            "a1".into(),
            "--prompt".into(),
            "nope".into(),
        ],
        None,
    )
    .unwrap_err();
    assert!(err.contains("--fork"));
}

#[tokio::test]
async fn spawn_fork_validates_harness_and_models_reports_supports_fork() {
    let dir = tempfile::tempdir().unwrap();
    let ws_dir = dir.path().join("ws");
    std::fs::create_dir_all(&ws_dir).unwrap();
    let host = crate::agent_host::coordinator::Host::open(
        dir.path().to_path_buf(),
        dir.path().to_path_buf(),
    )
    .unwrap();
    let ws = host.workspace(ws_dir.to_str().unwrap()).unwrap();

    let pi_parent = host.create(&ws.id, "pi", "Parent Pi").unwrap();
    host.update(&pi_parent, None, |v| {
        v.binding.preferences.model_provider = Some("demo".into());
        v.binding.preferences.model_id = Some("fast-model".into());
        v.binding.preferences.thinking_level = Some("low".into());
    });

    // handle_models exposes currentSession, supportsFork, and sanitized per-harness models.
    let models_val = super::dispatch::handle_models(&host, &pi_parent, ws_dir.clone(), None)
        .await
        .unwrap();
    assert_eq!(models_val["currentSession"]["sessionId"], pi_parent);
    assert_eq!(models_val["currentSession"]["harnessId"], "pi");
    assert_eq!(models_val["currentSession"]["model"], "demo/fast-model");
    assert_eq!(models_val["currentSession"]["thinking"], "low");

    let serialized = models_val.to_string();
    assert!(!serialized.contains("baseUrl"));
    assert!(!serialized.contains("hasKey"));

    let harnesses = models_val["harnesses"].as_array().unwrap();
    for h in harnesses {
        assert!(h.get("supportsFork").and_then(|v| v.as_bool()).is_some());
        assert!(h.get("models").and_then(|v| v.as_array()).is_some());
    }
    if let Some(agy) = harnesses.iter().find(|h| h["id"] == "acp:antigravity") {
        assert_eq!(agy["supportsFork"], false);
    }
    if let Some(pi_rust) = harnesses.iter().find(|h| h["id"] == "pi-rust") {
        assert_eq!(pi_rust["supportsFork"], true);
    }

    // Filtering by a non-Pi harness keeps top-level Pi models empty.
    let agy_only = super::dispatch::handle_models(
        &host,
        &pi_parent,
        ws_dir.clone(),
        Some("acp:antigravity".into()),
    )
    .await
    .unwrap();
    assert_eq!(agy_only["models"].as_array().unwrap().len(), 0);

    // Cross-harness --fork is rejected.
    let cross_err = super::spawn::handle_spawn(
        &host,
        &pi_parent,
        &ws.id,
        ws_dir.clone(),
        "child_cross".into(),
        None,
        None,
        Some("pi-rust".into()),
        None,
        None,
        None,
        None,
        true,
        None,
        "do work".into(),
    )
    .await
    .unwrap_err();
    assert!(
        cross_err.contains("相同的代理"),
        "unexpected error: {cross_err}"
    );

    // Unsupported live-fork parent harness (acp:antigravity) is rejected.
    let agy_parent = host
        .create(&ws.id, "acp:antigravity", "Parent Agy")
        .unwrap();
    let agy_err = super::spawn::handle_spawn(
        &host,
        &agy_parent,
        &ws.id,
        ws_dir.clone(),
        "child_agy".into(),
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        true,
        None,
        "do work".into(),
    )
    .await
    .unwrap_err();
    assert!(
        agy_err.contains("暂不支持运行中分叉"),
        "unexpected error: {agy_err}"
    );

    // Parent with no native messages yet fails cleanly in fork_session_raw.
    let empty_err = host.fork_session_raw(&pi_parent, "child", None, false).await.unwrap_err();
    assert!(
        empty_err.contains("尚未写入可分叉的原生消息"),
        "unexpected error: {empty_err}"
    );

    host.close_all();
}

#[tokio::test]
async fn prepare_orchestration_dedups_reinjects_after_compaction_and_scopes_leaf_subagent() {
    let dir = tempfile::tempdir().unwrap();
    let host = crate::agent_host::coordinator::Host::open(
        dir.path().to_path_buf(),
        dir.path().to_path_buf(),
    )
    .unwrap();
    let mut settings = host.orchestration_settings();
    settings.enabled = true;
    settings.workspace_session_read = true;
    host.set_orchestration_settings(settings).unwrap();
    let ws = host.workspace(dir.path().to_str().unwrap()).unwrap();
    let parent = host.create(&ws.id, "pi", "parent").unwrap();
    let (rt1, _rx1) =
        crate::agent_host::tests::attach_runtime(&host, &parent, crate::agent_host::bridge::Wire::Pi);

    // 1. Existing <codev cli="..."> in history skips re-injection on a fresh runtime instance.
    host.update(&parent, Some(&rt1.instance), |v| {
        v.messages.push(crate::agent_host::protocol::Message {
            id: "u1".into(),
            kind: "message".into(),
            role: "user".into(),
            text: "hi\n\n<codev cli=\"codev.exe\">\n- agent: existing\n</codev>".into(),
            ..Default::default()
        });
    });
    let mut msg = "next".to_string();
    host.prepare_codev_capabilities(&parent, &rt1, &mut msg, false).await.unwrap();
    assert_eq!(msg, "next", "must skip re-injection when <codev cli=...> already exists since compaction");

    // 2. After a compaction notice, a fresh runtime instance re-injects unified <codev cli="...">.
    host.injections.clear_session(&parent);
    let (rt2, _rx2) =
        crate::agent_host::tests::attach_runtime(&host, &parent, crate::agent_host::bridge::Wire::Pi);
    host.update(&parent, Some(&rt2.instance), |v| {
        v.messages.push(crate::agent_host::protocol::Message {
            id: "c1".into(),
            kind: "notice".into(),
            role: "system".into(),
            text: "此处已由 Pi 压缩上下文".into(),
            ..Default::default()
        });
    });
    let mut msg2 = "after compact".to_string();
    host.prepare_codev_capabilities(&parent, &rt2, &mut msg2, false).await.unwrap();
    assert!(msg2.contains("<codev cli=\""), "must re-inject unified block after compaction");
    assert!(msg2.contains("- agent: "));
    assert!(msg2.contains("- session: "));
    assert!(msg2.contains("- cron: "));
    assert!(!msg2.contains("SKILL.md"));

    // 3. Leaf subagent at max_depth receives compact mail-only line without spawn.
    let child = host.create(&ws.id, "pi", "leaf").unwrap();
    host.update(&child, None, |v| {
        v.binding.subagent = Some(crate::agent_host::protocol::SubagentMeta {
            origin_parent_session_id: parent.clone(),
            root_session_id: parent.clone(),
            depth: 1, // default max_depth = 2 -> leaf
            agent_name: "leaf".into(),
            agent_role: None,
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
    let (rt_child, _rx_child) =
        crate::agent_host::tests::attach_runtime(&host, &child, crate::agent_host::bridge::Wire::Pi);
    let mut child_msg = "task".to_string();
    host.prepare_codev_capabilities(&child, &rt_child, &mut child_msg, false).await.unwrap();
    assert!(child_msg.contains("已达最大递归层级"));
    assert!(child_msg.contains("agent mail"));

    host.close_all();
}

#[test]
fn parses_send_model_and_thinking_and_rejects_with_steer() {
    let cmd = parse_cli_request(
        &[
            "send".into(),
            "scout".into(),
            "--model".into(),
            "YY-google/gemini-4-neon".into(),
            "--thinking".into(),
            "high".into(),
            "--message".into(),
            "retry with new model".into(),
        ],
        None,
    )
    .unwrap();
    assert!(matches!(
        cmd,
        AgentCommand::Send {
            target,
            mode,
            model: Some(m),
            thinking: Some(th),
            ..
        } if target == "scout" && mode == "followup" && m == "YY-google/gemini-4-neon" && th == "high"
    ));

    let from_stdin = parse_cli_request(
        &["send".into(), "--stdin-json".into()],
        Some(json!({
            "target": "scout",
            "model": "openai/gpt-5",
            "thinking": "medium",
            "message": "continue"
        })),
    )
    .unwrap();
    assert!(matches!(
        from_stdin,
        AgentCommand::Send {
            model: Some(m),
            thinking: Some(th),
            ..
        } if m == "openai/gpt-5" && th == "medium"
    ));

    let err = parse_cli_request(
        &[
            "send".into(),
            "scout".into(),
            "--mode".into(),
            "steer".into(),
            "--model".into(),
            "openai/gpt-5".into(),
            "--message".into(),
            "nope".into(),
        ],
        None,
    )
    .unwrap_err();
    assert!(err.contains("steer"));
}
