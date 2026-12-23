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
    assert!(svc.mark_injected("p1", "inst1"));
    assert!(!svc.mark_injected("p1", "inst1"));
    svc.clear_session("p1");
    assert!(svc.mark_injected("p1", "inst1"));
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
