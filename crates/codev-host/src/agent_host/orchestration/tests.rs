use super::{
    cli::{parse_cli_request, AgentCommand},
    Service,
};
use crate::agent_host::protocol::SubagentAccessMode;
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
            "access": "workspace_write",
            "maxCostUsd": 0.75
        })),
    )
    .unwrap();
    match cmd {
        AgentCommand::Spawn {
            name,
            prompt,
            access,
            max_cost_usd,
            ..
        } => {
            assert_eq!(name, "scout");
            assert_eq!(prompt, "Find auth bugs\nline 2");
            assert_eq!(access, Some(SubagentAccessMode::WorkspaceWrite));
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
            &["wait".into(), "scout".into(), "--timeout".into(), "5000".into()],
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
        AgentCommand::Stop { target } if target == "scout"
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
        AgentCommand::Wait { timeout_ms: 30_000, .. }
    ));
    assert!(matches!(
        parse_cli_request(&["archive".into(), "scout".into(), "--unarchive".into()], None).unwrap(),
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
}

#[test]
fn pi_rust_concurrency_precheck_handles_empty_id_gracefully() {
    let dir = tempfile::tempdir().unwrap();
    let host = crate::agent_host::coordinator::Host::open(dir.path().to_path_buf(), dir.path().to_path_buf()).unwrap();
    // With no active pi-rust runtimes, pre-checking with empty id must succeed cleanly.
    assert!(host.check_pi_rust_provider_concurrency("", Some("openai")).is_ok());
    assert!(host.check_pi_rust_provider_concurrency("", None).is_ok());
    assert_eq!(host.orchestration_settings().max_per_parent, 30);
    assert_eq!(host.orchestration_settings().max_depth, 2);
    assert!(!host.orchestration_settings().allow_subagent_browser);
    let mut s = host.orchestration_settings();
    s.max_depth = 99;
    assert_eq!(host.set_orchestration_settings(s).unwrap().max_depth, 5);
}
