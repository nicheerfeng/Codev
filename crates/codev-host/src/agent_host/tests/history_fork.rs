use super::*;

#[tokio::test]
async fn pi_error_turn_preserves_context_queue_and_routes_error_to_notice() {
    let dir = TempDir::new().expect("tmp");
    let host = test_host(&dir);
    let ws_dir = dir.path().join("repo");
    std::fs::create_dir_all(&ws_dir).unwrap();
    let ws = host.workspace(&ws_dir.to_string_lossy()).unwrap();
    let sid = host.create(&ws.id, "pi", "error-preserve").unwrap();
    let (runtime, _rx) = attach_runtime(&host, &sid, Wire::Pi);

    host.handle_frame(&sid, &runtime, json!({"type": "agent_start"}));
    host.handle_frame(
        &sid,
        &runtime,
        json!({
            "type": "message_end",
            "message": {
                "role": "assistant",
                "content": [{"type": "text", "text": "ok"}],
                "usage": {"input": 100, "output": 50, "cacheRead": 25, "cacheWrite": 25, "totalTokens": 200},
                "stopReason": "stop"
            }
        }),
    );
    host.handle_frame(&sid, &runtime, json!({"type": "agent_end"}));

    // Queue a follow-up while starting next failing turn
    host.update(&sid, Some(&runtime.instance), |v| {
        v.state = "working".into();
        v.capabilities.supports_queue = true;
    });
    host.accept_prompt(&sid, json!({ "text": "keep-in-queue", "queue": true }))
        .unwrap();

    host.handle_frame(&sid, &runtime, json!({"type": "agent_start"}));
    host.handle_frame(
        &sid,
        &runtime,
        json!({"type": "message_start", "message": {"role": "assistant", "content": []}}),
    );
    host.handle_frame(
        &sid,
        &runtime,
        json!({
            "type": "message_end",
            "message": {
                "role": "assistant",
                "content": [],
                "stopReason": "error",
                "errorMessage": "400: max_output_tokens out of range",
                "usage": {"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "totalTokens": 0}
            }
        }),
    );
    host.handle_frame(&sid, &runtime, json!({"type": "agent_end"}));
    assert_eq!(host.view(&sid).unwrap().state, "working");
    host.handle_frame(&sid, &runtime, json!({"type": "agent_settled", "aborted": false}));
    tokio::time::sleep(std::time::Duration::from_millis(40)).await;

    let view = host.view(&sid).unwrap();
    assert_eq!(view.state, "idle");
    assert_eq!(view.context["tokens"], json!(200), "error turn 0-usage must not overwrite context");
    assert_eq!(view.error.as_deref(), Some("400: max_output_tokens out of range"));
    assert_eq!(view.messages.iter().filter(|m| m.role == "assistant").count(), 1, "empty-content error must not inject transcript message");
    assert_eq!(view.queue.len(), 1, "failed turn must pause auto-drain and preserve queue");

    let desktop = Principal {
        id: "desktop".into(),
        desktop: true,
    };
    host.dispatch(
        &desktop,
        Command {
            request_id: "clear-err".into(),
            operation: "session.error.clear".into(),
            session_id: Some(sid.clone()),
            instance_id: None,
            payload: json!({}),
        },
    )
    .await
    .unwrap();
    assert!(host.view(&sid).unwrap().error.is_none());

    host.runtime_failed(&sid, &runtime, "disconnected");
    assert_eq!(host.view(&sid).unwrap().queue.len(), 1, "runtime_failed must preserve queued messages");
}

#[test]
fn pi_history_skips_zero_error_usage_and_empty_error_messages() {
    let dir = TempDir::new().expect("tmp");
    let pi_file = dir.path().join("pi-error-tail.jsonl");
    let lines = [
        json!({"type":"session","id":"s1"}),
        json!({"type":"message","id":"u1","parentId":null,"message":{"role":"user","content":[{"type":"text","text":"hi"}]}}),
        json!({"type":"message","id":"a1","parentId":"u1","message":{"role":"assistant","content":[{"type":"text","text":"done"}],"stopReason":"stop","usage":{"input":1000,"output":200,"totalTokens":1200}}}),
        json!({"type":"message","id":"u2","parentId":"a1","message":{"role":"user","content":[{"type":"text","text":"继续"}]}}),
        json!({"type":"message","id":"a2","parentId":"u2","message":{"role":"assistant","content":[],"stopReason":"error","errorMessage":"400: invalid","usage":{"input":0,"output":0,"totalTokens":0}}}),
    ];
    std::fs::write(
        &pi_file,
        lines.iter().map(|v| v.to_string()).collect::<Vec<_>>().join("\n"),
    )
    .unwrap();

    let (msgs, _) = history::read_pi(&pi_file, None).unwrap();
    assert_eq!(msgs.len(), 3, "empty-content error record must not render as assistant message");
    assert!(!msgs.iter().any(|m| m.text.contains("400: invalid")));

    let (_, tail_usage) = history::pi_tail_summary(&pi_file);
    assert_eq!(
        tail_usage.as_ref().and_then(|u| u.get("totalTokens")),
        Some(&json!(1200))
    );
    assert_eq!(history::pi_tail_error(&pi_file).as_deref(), Some("400: invalid"));
}

#[tokio::test]
async fn antigravity_disables_official_login_and_strips_legacy_desktop_sessions() {
    let dir = TempDir::new().expect("tmp");
    let host = test_host(&dir);
    let ws_dir = dir.path().join("repo");
    std::fs::create_dir_all(&ws_dir).unwrap();
    let ws = host.workspace(&ws_dir.to_string_lossy()).unwrap();
    let sid = host.create(&ws.id, "acp:antigravity", "agy-no-login").unwrap();

    // 1. Activating empty ("Google 官方登录") is rejected for acp:antigravity
    let activate_err = crate::agent_host::providers::activate(&host, "acp:antigravity", "")
        .await
        .unwrap_err();
    assert!(activate_err.contains("第三方中转"));

    // 2. Resolving session provider without configured relay rejects instead of falling back to OAuth
    let resolve_err = crate::agent_host::providers::agy_for_session(&host, &sid, false)
        .err()
        .expect("expected error when no relay provider configured");
    assert!(resolve_err.contains("第三方中转"));

    // 3. Legacy cached desktop session is removed on apply_native_history while CLI session stays
    let desktop_sid = host.create(&ws.id, "acp:antigravity", "legacy-desktop").unwrap();
    host.update(&desktop_sid, None, |v| {
        v.binding.imported = true;
        v.binding.native_session_path = Some("C:/Users/demo/.gemini/antigravity/conversations/d1.db".into());
    });
    host.persist(&desktop_sid).unwrap();
    host.apply_native_history(vec![]).unwrap();
    assert!(host.view(&desktop_sid).is_err(), "legacy desktop session must be pruned");
    assert!(host.view(&sid).is_ok(), "fresh CLI session remains intact");
}

#[tokio::test]
async fn chat_workspace_keeps_files_after_discard_and_delete() {
    let dir = TempDir::new().expect("tmp");
    let host = test_host(&dir);
    let desktop = Principal { id: "desktop".into(), desktop: true };

    // 1. session.create with kind=chat creates a hidden chat workspace under chat-sessions without eagerly making the folder
    let created = host
        .dispatch(
            &desktop,
            Command {
                request_id: "chat-create-1".into(),
                operation: "session.create".into(),
                session_id: None,
                instance_id: None,
                payload: json!({ "kind": "chat", "harnessId": "pi", "connect": false }),
            },
        )
        .await
        .unwrap();
    let sid = created["id"].as_str().unwrap().to_string();
    let wid = created["workspaceId"].as_str().unwrap().to_string();
    assert!(host.is_chat_session(&sid));
    let ws = lock(&host.state).workspaces.get(&wid).unwrap().clone();
    assert_eq!(ws.kind, "chat");
    assert_eq!(ws.title, "聊天");
    assert!(ws.cwd.contains("chat-sessions"));
    assert!(!std::path::Path::new(&ws.cwd).exists(), "scratch dir must be lazy until runtime starts");

    // Discard retires the workspace record, never the user's files.
    std::fs::create_dir_all(&ws.cwd).unwrap();
    let draft = std::path::Path::new(&ws.cwd).join("draft.txt");
    std::fs::write(&draft, "draft").unwrap();
    host.dispatch(
        &desktop,
        Command {
            request_id: "chat-discard-1".into(),
            operation: "session.discard_empty".into(),
            session_id: Some(sid.clone()),
            instance_id: None,
            payload: json!({}),
        },
    )
    .await
    .unwrap();
    assert!(host.view(&sid).is_err());
    assert!(!lock(&host.state).workspaces.contains_key(&wid));
    assert_eq!(std::fs::read_to_string(&draft).unwrap(), "draft");

    // Explicit deletion also preserves the working directory and its contents.
    let live = host.create_chat_session("acp:antigravity", "Live Chat").unwrap();
    let live_wid = host.view(&live).unwrap().binding.workspace_id;
    let live_cwd = lock(&host.state).workspaces.get(&live_wid).unwrap().cwd.clone();
    std::fs::create_dir_all(&live_cwd).unwrap();
    let output = std::path::Path::new(&live_cwd).join("output.txt");
    std::fs::write(&output, "keep").unwrap();
    host.dispatch(
        &desktop,
        Command {
            request_id: "chat-del-1".into(),
            operation: "session.delete".into(),
            session_id: Some(live.clone()),
            instance_id: None,
            payload: json!({}),
        },
    )
    .await
    .unwrap();
    assert!(host.view(&live).is_err());
    assert!(!lock(&host.state).workspaces.contains_key(&live_wid));
    assert_eq!(std::fs::read_to_string(&output).unwrap(), "keep");
}

#[tokio::test]
async fn bot_bind_clears_temporary_and_discard_empty_self_heals_legacy_bot() {
    let dir = TempDir::new().expect("tmp");
    let host = test_host(&dir);
    let desktop = Principal { id: "desktop".into(), desktop: true };

    let created = host
        .dispatch(
            &desktop,
            Command {
                request_id: "bot-bind-temp-create".into(),
                operation: "session.create".into(),
                session_id: None,
                instance_id: None,
                payload: json!({ "kind": "chat", "harnessId": "pi", "connect": false }),
            },
        )
        .await
        .unwrap();
    let sid = created["id"].as_str().unwrap().to_string();
    let wid = created["workspaceId"].as_str().unwrap().to_string();
    assert!(host.view(&sid).unwrap().binding.temporary);

    host.dispatch(
        &desktop,
        Command {
            request_id: "bot-bind-temp-bind".into(),
            operation: "bot.bind".into(),
            session_id: None,
            instance_id: None,
            payload: json!({
                "role": "chief",
                "workspaceId": wid,
                "sessionId": sid,
                "displayName": "总管家",
            }),
        },
    )
    .await
    .unwrap();

    let bound = host.view(&sid).unwrap();
    assert!(bound.binding.pinned);
    assert!(!bound.binding.temporary);

    // Simulate a legacy stuck Bot session with temporary=true
    host.update(&sid, None, |v| v.binding.temporary = true);
    let _ = host.persist(&sid);
    let err = host
        .dispatch(
            &desktop,
            Command {
                request_id: "bot-bind-temp-discard".into(),
                operation: "session.discard_empty".into(),
                session_id: Some(sid.clone()),
                instance_id: None,
                payload: json!({}),
            },
        )
        .await
        .unwrap_err();
    assert!(err.contains("不能作为空会话清理"));
    assert!(!host.view(&sid).unwrap().binding.temporary);
}

#[tokio::test]
async fn compact_live_images_codex_input_image_and_session_image_read_work() {
    let dir = tempfile::tempdir().unwrap();
    let repo = dir.path().join("repo");
    std::fs::create_dir_all(&repo).unwrap();
    let host = test_host(&dir);
    let desktop = Principal { desktop: true, id: "desktop".into() };
    let ws = host.workspace(repo.to_string_lossy().as_ref()).unwrap();

    // 1. Live view compaction preserves thumbnailData & uri instead of stripping >256KB image to unavailable
    let sid = host.create(&ws.id, "acp:antigravity", "Img Session").unwrap();
    let huge = "A".repeat(300 * 1024);
    let thumb = "THUMB_B64".to_string();
    let local_png = repo.join("sample.png");
    let png_bytes = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR";
    std::fs::write(&local_png, png_bytes).unwrap();
    let local_uri = local_png.to_string_lossy().replace('\\', "/");

    host.update(&sid, None, |v| {
        v.messages.push(Message {
            id: "u-img".into(),
            kind: "message".into(),
            role: "user".into(),
            text: "check".into(),
            images: vec![json!({
                "type": "image",
                "id": "img-1",
                "mimeType": "image/png",
                "data": huge,
                "thumbnailData": thumb,
                "uri": local_uri,
            })],
            ..Message::default()
        });
    });
    let view = host.view(&sid).unwrap();
    let stored = &view.messages[0].images[0];
    assert_eq!(stored["data"], json!("THUMB_B64"));
    assert_eq!(stored["thumbnailData"], json!("THUMB_B64"));
    assert_eq!(stored["uri"], json!(local_uri));
    assert!(stored.get("unavailable").is_none());

    // prompt_wire_images keeps only type/data/mimeType
    let wire = history::prompt_wire_images(&[json!({
        "type": "image",
        "id": "i1",
        "mimeType": "image/png",
        "data": "RAW",
        "thumbnailData": "THUMB",
        "uri": local_uri,
    })]);
    assert_eq!(wire, vec![json!({ "type": "image", "mimeType": "image/png", "data": "RAW" })]);

    // 2. session.image.read returns base64 for allowed session file and rejects outside unreferenced path
    let read_res = host.dispatch(&desktop, Command {
        request_id: "img-read-1".into(),
        operation: "session.image.read".into(),
        session_id: Some(sid.clone()),
        instance_id: None,
        payload: json!({ "uri": local_uri }),
    }).await.unwrap();
    assert_eq!(read_res["mimeType"], json!("image/png"));
    assert_eq!(read_res["data"], json!(crate::util::base64_encode(png_bytes)));

    let outside = dir.path().join("outside.png");
    std::fs::write(&outside, png_bytes).unwrap();
    let blocked = host.dispatch(&desktop, Command {
        request_id: "img-read-2".into(),
        operation: "session.image.read".into(),
        session_id: Some(sid.clone()),
        instance_id: None,
        payload: json!({ "uri": outside.to_string_lossy().to_string() }),
    }).await;
    assert!(blocked.is_err());

    // 3. Codex JSONL input_image with huge inline data:image/...;base64,... sets native-history URI and lazy-reads full data
    let big_b64 = "iVBORw0KGgo=".to_string() + &"B".repeat(270 * 1024);
    let codex_file = dir.path().join("codex-rollout.jsonl");
    let codex_row = json!({
        "timestamp": "2026-11-30T10:00:00Z",
        "type": "response_item",
        "payload": {
            "type": "message",
            "role": "user",
            "content": [
                { "type": "input_text", "text": "look at codex image" },
                { "type": "input_image", "image_url": format!("data:image/png;base64,{big_b64}") }
            ]
        }
    });
    std::fs::write(&codex_file, format!("{codex_row}\n")).unwrap();
    let (codex_msgs, _) = history::read_codex(&codex_file, None).unwrap();
    assert_eq!(codex_msgs.len(), 1);
    assert_eq!(codex_msgs[0].images[0]["uri"], json!("native-history:0:1"));
    assert!(codex_msgs[0].images[0].get("unavailable").is_none());

    let resolved_codex = history::read_native_history_image(&codex_file, "native-history:0:1").unwrap();
    assert_eq!(resolved_codex["mimeType"], json!("image/png"));
    assert_eq!(resolved_codex["data"], json!(big_b64));
}

#[tokio::test]
async fn pi_rust_isolates_profile_syncs_models_and_discovers_skills_and_mcp() {
    let dir = TempDir::new().unwrap();
    let data = dir.path();
    let profile = crate::agent_host::pi_rust_install::ensure_profile(data).unwrap();
    assert_eq!(profile, crate::agent_host::pi_rust_install::profile_dir(data));
    let settings: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(profile.join("settings.json")).unwrap())
            .unwrap();
    assert_eq!(settings, json!({ "packages": [] }));

    let src_models = data.join("pi-source-models.json");
    let custom = r#"{"providers":{"demo":{"apiKey":"sk-1","models":[{"id":"m1"}]}}}"#;
    std::fs::write(&src_models, custom).unwrap();
    crate::agent_host::pi_rust_install::sync_models_from(data, Some(&src_models)).unwrap();
    assert_eq!(
        std::fs::read_to_string(profile.join("models.json")).unwrap(),
        custom
    );
    crate::agent_host::pi_rust_install::sync_models_from(data, None).unwrap();
    assert_eq!(
        std::fs::read_to_string(profile.join("models.json")).unwrap(),
        "{\"providers\":{}}\n"
    );

    let ws_dir = dir.path().join("repo");
    std::fs::create_dir_all(&ws_dir).unwrap();
    let sid = uuid::Uuid::new_v4().to_string();
    let binding = SessionBinding {
        id: sid.clone(),
        workspace_id: "w1".into(),
        harness_id: crate::agent_host::pi_rust_install::ID.into(),
        title: "Rust".into(),
        title_is_placeholder: false,
        updated_at: 1,
        archived: false,
        pinned: false,
        read_only: false,
        imported: false,
        temporary: false,
        native_session_id: Some(sid.clone()),
        native_session_path: None,
        preferences: SessionPreferences::default(),
        subagent: None,
        tmp_fork: None,
    };
    let cwd = crate::agent_host::metadata::display_path(&ws_dir);
    let expected_profile = crate::agent_host::metadata::display_path(&profile);

    let (untrusted_args, untrusted_env) =
        crate::agent_host::pi_rust::launch_args(data, &binding, &cwd, false).unwrap();
    for flag in ["--no-approve", "--no-extensions", "--no-mcp", "--no-prompt-templates", "--no-themes"] {
        assert!(
            untrusted_args.iter().any(|arg| arg == flag),
            "missing isolated flag {flag}"
        );
    }
    assert!(!untrusted_args.iter().any(|arg| arg == "--no-skills"));
    assert!(!untrusted_args.iter().any(|arg| arg == "builtin:mcp"));
    assert_eq!(
        untrusted_env
            .iter()
            .find(|(k, _)| *k == "PI_CODING_AGENT_DIR")
            .and_then(|(_, v)| v.as_deref()),
        Some(expected_profile.as_str())
    );

    std::fs::write(profile.join("mcp.json"), "{\"mcpServers\":{}}\n").unwrap();
    let (mcp_args, _) = crate::agent_host::pi_rust::launch_args(data, &binding, &cwd, false).unwrap();
    assert!(mcp_args.iter().any(|arg| arg == "--no-approve"));
    assert!(mcp_args.iter().any(|arg| arg == "--no-extensions"));
    assert!(!mcp_args.iter().any(|arg| arg == "--no-skills"));
    assert!(!mcp_args.iter().any(|arg| arg == "--no-mcp"));
    assert!(mcp_args.windows(2).any(|pair| pair == ["-e", "builtin:mcp"]));
    std::fs::remove_file(profile.join("mcp.json")).unwrap();

    let (trusted_args, trusted_env) =
        crate::agent_host::pi_rust::launch_args(data, &binding, &cwd, true).unwrap();
    assert!(trusted_args.iter().any(|arg| arg == "--approve"));
    assert!(!trusted_args.iter().any(|arg| arg == "--no-extensions"));
    assert!(!trusted_args.iter().any(|arg| arg == "--no-skills"));
    assert!(!trusted_args.iter().any(|arg| arg == "--no-mcp"));
    assert_eq!(
        trusted_env
            .iter()
            .find(|(k, _)| *k == "PI_CODING_AGENT_DIR")
            .and_then(|(_, v)| v.as_deref()),
        Some(expected_profile.as_str())
    );
}

#[test]
fn write_pi_branch_until_preserves_selected_assistant_turn_and_excludes_later_turns() {
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("source.jsonl");
    let dest = dir.path().join("branch.jsonl");
    let lines = [
        json!({"type":"session","version":3,"id":"orig-id","timestamp":"2026-12-02T00:00:00.000Z","cwd":"D:/repo"}),
        json!({"type":"message","id":"u1","parentId":serde_json::Value::Null,"message":{"role":"user","content":[{"type":"text","text":"第一问"}]}}),
        json!({"type":"label","id":"lbl1","parentId":"u1","targetId":"u1","label":"mark"}),
        json!({"type":"message","id":"a1","parentId":"lbl1","message":{"role":"assistant","content":[{"type":"text","text":"第一答"}]}}),
        json!({"type":"message","id":"u2","parentId":"a1","message":{"role":"user","content":[{"type":"text","text":"第二问"}]}}),
        json!({"type":"message","id":"a2","parentId":"u2","message":{"role":"assistant","content":[{"type":"text","text":"第二答"}]}}),
    ];
    std::fs::write(
        &source,
        lines
            .iter()
            .map(serde_json::Value::to_string)
            .collect::<Vec<_>>()
            .join("\n")
            + "\n",
    )
    .unwrap();

    assert_eq!(crate::agent_host::history::pi_entry_is_user(&source, "u1"), Some(true));
    assert_eq!(crate::agent_host::history::pi_entry_is_user(&source, "a1"), Some(false));
    assert_eq!(crate::agent_host::history::pi_entry_is_user(&source, "missing"), None);

    crate::agent_host::history::write_pi_branch_until(&source, &dest, "a1", "branch-1", Some("分支标题")).unwrap();
    let written = std::fs::read_to_string(&dest).unwrap();
    let parsed: Vec<serde_json::Value> = written
        .lines()
        .map(|l| serde_json::from_str::<serde_json::Value>(l).unwrap())
        .collect();
    assert_eq!(parsed[0]["id"], "branch-1");
    assert_eq!(
        parsed[0]["parentSession"],
        crate::agent_host::metadata::display_path(&source)
    );
    let ids: Vec<&str> = parsed[1..]
        .iter()
        .filter_map(|v| v["id"].as_str())
        .collect();
    assert!(ids.contains(&"u1"));
    assert!(ids.contains(&"a1"));
    assert!(!ids.contains(&"lbl1"));
    assert!(!ids.contains(&"u2"));
    assert!(!ids.contains(&"a2"));
    let a1 = parsed.iter().find(|v| v["id"] == "a1").unwrap();
    assert_eq!(a1["parentId"], "u1");
    let info = parsed.last().unwrap();
    assert_eq!(info["type"], "session_info");
    assert_eq!(info["name"], "分支标题");
    assert_eq!(info["parentId"], "a1");
}

#[test]
fn pairing_lifecycle_emits_host_devices_changed_and_tracks_challenge() {
    let dir = tempfile::tempdir().unwrap();
    let host = Host::open(dir.path().join("host"), dir.path().join("web")).unwrap();
    let mut events = host.events.subscribe();

    lock(&host.auth).challenge = Some(crate::agent_host::auth::PairingChallenge {
        nonce: "nonce-123".into(),
        code: "654321".into(),
        expires: crate::agent_host::protocol::now() + 300,
        attempts: 0,
    });
    assert_eq!(host.device_snapshot().unwrap()["hasActiveChallenge"], true);

    let claim_secret = "a".repeat(32);
    let requested = host
        .request_device(
            "100.64.0.1",
            json!({
                "nonce": "nonce-123",
                "code": "654321",
                "claimSecret": claim_secret,
                "deviceName": "我的手机",
            }),
        )
        .unwrap();
    let request_id = requested["requestId"].as_str().unwrap().to_string();

    let ev1 = events.try_recv().unwrap();
    assert_eq!(ev1.kind, "host.devices.changed");
    assert_eq!(ev1.payload["hasActiveChallenge"], false);
    assert_eq!(ev1.payload["pending"].as_array().unwrap().len(), 1);
    assert_eq!(ev1.payload["pending"][0]["name"], "我的手机");

    host.decide_device(&request_id, true).unwrap();
    let ev2 = events.try_recv().unwrap();
    assert_eq!(ev2.kind, "host.devices.changed");
    assert_eq!(ev2.payload["pending"].as_array().unwrap().len(), 0);

    let claimed = host
        .claim_device(
            "100.64.0.1",
            json!({
                "requestId": request_id,
                "claimSecret": claim_secret,
            }),
        )
        .unwrap();
    assert_eq!(claimed["status"], "approved");

    let ev3 = events.try_recv().unwrap();
    assert_eq!(ev3.kind, "host.devices.changed");
    let devices = ev3.payload["devices"].as_array().unwrap();
    assert_eq!(devices.len(), 1);
    assert_eq!(devices[0]["name"], "我的手机");
    assert_eq!(devices[0]["revoked"], false);
}

#[test]
fn tail_window_readers_handle_large_entries_branched_pi_pagination_and_codex_fork_meta() {
    let dir = tempfile::tempdir().unwrap();
    let pi_file = dir.path().join("large-pi.jsonl");

    // 1) > 32 KB single assistant tail entry must still backfill source_event_id.
    let big_thinking = "思".repeat(12_000); // 36,000+ UTF-8 bytes
    let big_entries = [
        json!({"type":"session","id":"pi-big","cwd":dir.path()}),
        json!({"type":"message","id":"u-1","parentId":null,"message":{"role":"user","content":"问题"}}),
        json!({
            "type":"message",
            "id":"a-big",
            "parentId":"u-1",
            "message":{
                "role":"assistant",
                "content":[{"type":"thinking","thinking":big_thinking},{"type":"text","text":"最终结论"}],
                "usage":{"input":100,"output":50,"totalTokens":150}
            }
        }),
    ];
    std::fs::write(
        &pi_file,
        big_entries
            .iter()
            .map(serde_json::Value::to_string)
            .collect::<Vec<_>>()
            .join("\n"),
    )
    .unwrap();
    let (tail_entries, tail_usage) = crate::agent_host::history::pi_tail_summary(&pi_file);
    assert!(
        tail_entries.iter().any(|(id, role, text)| id == "a-big" && role == "assistant" && text == "最终结论"),
        "entries exceeding 32KB window must still be parsed cleanly"
    );
    assert!(tail_usage.is_some());

    // 2) > 2 MB Pi JSONL with abandoned side branch + anchor_entry_id backward pagination.
    let paged_file = dir.path().join("paged-pi.jsonl");
    let mut lines = vec![json!({"type":"session","id":"pi-paged","cwd":dir.path()}).to_string()];
    let filler = "x".repeat(10_500);
    let mut parent: Option<String> = None;
    for i in 0..240usize {
        let id = format!("m-{i}");
        let role = if i % 2 == 0 { "user" } else { "assistant" };
        lines.push(
            json!({
                "type":"message",
                "id":id,
                "parentId":parent,
                "message":{"role":role,"content":[{"type":"text","text":format!("msg-{i}-{filler}")}]}
            })
            .to_string(),
        );
        parent = Some(format!("m-{i}"));
        if i == 100 {
            lines.push(
                json!({
                    "type":"message",
                    "id":"abandoned-branch",
                    "parentId":"m-99",
                    "message":{"role":"assistant","content":[{"type":"text","text":"废弃分支消息"}]}
                })
                .to_string(),
            );
        }
    }
    std::fs::write(&paged_file, lines.join("\n")).unwrap();
    assert!(std::fs::metadata(&paged_file).unwrap().len() > 2 * 1024 * 1024);

    let (page1, off1) = crate::agent_host::history::read_pi_page(&paged_file, None, None).unwrap();
    assert_eq!(page1.len(), 200);
    assert!(off1 > 0);
    assert!(page1[0].text.starts_with("msg-40-"));
    assert!(page1.last().unwrap().text.starts_with("msg-239-"));
    assert!(!page1.iter().any(|m| m.text.contains("废弃分支消息")));

    let anchor = page1[0].source_event_id.as_deref().unwrap();
    let (page2, off2) = crate::agent_host::history::read_pi_page(&paged_file, Some(off1), Some(anchor)).unwrap();
    assert_eq!(page2.len(), 40);
    assert_eq!(off2, 0);
    assert!(page2[0].text.starts_with("msg-0-"));
    assert!(page2.last().unwrap().text.starts_with("msg-39-"));

    // 3) Codex fork metadata computes deterministic sha256 fingerprint + occurrence.
    let codex_msgs = vec![
        Message { id: "c1".into(), kind: "message".into(), role: "assistant".into(), text: "相同回复".into(), source_event_id: Some("codex:1".into()), ..Message::default() },
        Message { id: "c2".into(), kind: "message".into(), role: "user".into(), text: "继续".into(), source_event_id: Some("codex:2".into()), ..Message::default() },
        Message { id: "c3".into(), kind: "message".into(), role: "assistant".into(), text: "相同回复".into(), source_event_id: Some("codex:3".into()), ..Message::default() },
    ];
    let (meta, target_idx) = crate::agent_host::acp::build_codex_fork_meta(&codex_msgs, "codex:3").unwrap();
    assert_eq!(target_idx, 2);
    let fork = &meta["jetbrains"]["air"]["fork"];
    assert_eq!(fork["version"], 1);
    assert_eq!(fork["messageId"], "c3");
    assert_eq!(fork["messageOccurrence"], 2);
    assert_eq!(
        fork["messageFingerprint"],
        format!("sha256:{}", crate::agent_host::auth::hash("相同回复"))
    );
}

#[tokio::test]
async fn acp_offline_sessions_prefill_models_and_thinking_and_accept_offline_selection() {
    let dir = TempDir::new().unwrap();
    let host = test_host(&dir);
    let ws = host.workspace(&dir.path().to_string_lossy()).unwrap();
    let desktop = Principal { id: "desktop".into(), desktop: true };

    lock(&host.store)
        .set_preference(
            "providers:acp:antigravity",
            &json!({
                "active": "agy-p1",
                "items": [{
                    "id": "agy-p1",
                    "name": "魔方-gemini",
                    "baseUrl": "https://relay.example",
                    "model": "gemini-4-hydrogen-GLOBALAI_GEMINI",
                    "models": [
                        "gemini-4-hydrogen-GLOBALAI_GEMINI",
                        "gemini-4-hydrogen-BBWW_GEMINI_DIRECT_2"
                    ]
                }]
            }),
        )
        .unwrap();
    lock(&host.store)
        .set_preference(
            "providers:acp:codex",
            &json!({
                "active": "codex-p1",
                "items": [{
                    "id": "codex-p1",
                    "name": "Codex Relay",
                    "baseUrl": "https://codex.example/v1",
                    "model": "gpt-5.3-codex",
                    "models": [
                        "gpt-5.3-codex",
                        "gpt-5.4"
                    ]
                }]
            }),
        )
        .unwrap();

    // 1. session.create with connect=false prefills agy models and thinking levels immediately.
    let agy_created = host
        .dispatch(
            &desktop,
            Command {
                request_id: "agy-create-offline".into(),
                operation: "session.create".into(),
                session_id: None,
                instance_id: None,
                payload: json!({
                    "workspaceId": ws.id,
                    "harnessId": "acp:antigravity",
                    "connect": false,
                }),
            },
        )
        .await
        .unwrap();
    let agy_sid = agy_created["id"].as_str().unwrap().to_string();
    assert!(agy_created["instanceId"].is_null());
    assert_eq!(agy_created["capabilities"]["supportsModelSelection"], json!(true));
    assert_eq!(agy_created["capabilities"]["supportsThinking"], json!(true));
    assert_eq!(agy_created["capabilities"]["supportsImages"], json!(true));
    assert_eq!(agy_created["thinkingLevels"], json!(["low", "medium", "high", "xhigh"]));
    assert_eq!(agy_created["thinkingLevel"], json!("medium"));
    assert_eq!(agy_created["model"]["id"], json!("gemini-4-hydrogen-GLOBALAI_GEMINI"));
    assert_eq!(agy_created["model"]["name"], json!("Gemini 4 Hydrogen"));
    assert_eq!(agy_created["model"]["provider"], json!("魔方-gemini"));
    assert_eq!(agy_created["models"].as_array().unwrap().len(), 2);

    // 2. Offline model + thinking selection updates view and persists preferences without spawning runtime.
    host.dispatch(
        &desktop,
        Command {
            request_id: "agy-model-offline".into(),
            operation: "session.model".into(),
            session_id: Some(agy_sid.clone()),
            instance_id: None,
            payload: json!({
                "provider": "魔方-gemini",
                "modelId": "gemini-4-hydrogen-BBWW_GEMINI_DIRECT_2",
            }),
        },
    )
    .await
    .unwrap();
    host.dispatch(
        &desktop,
        Command {
            request_id: "agy-think-offline".into(),
            operation: "session.thinking".into(),
            session_id: Some(agy_sid.clone()),
            instance_id: None,
            payload: json!({ "level": "high" }),
        },
    )
    .await
    .unwrap();
    let agy_view = host.view(&agy_sid).unwrap();
    assert!(agy_view.instance_id.is_none());
    assert_eq!(
        agy_view.model.as_ref().unwrap()["id"],
        json!("gemini-4-hydrogen-BBWW_GEMINI_DIRECT_2")
    );
    assert_eq!(agy_view.thinking_level, "high");
    assert_eq!(
        agy_view.binding.preferences.model_id.as_deref(),
        Some("gemini-4-hydrogen-BBWW_GEMINI_DIRECT_2")
    );
    assert_eq!(
        agy_view.binding.preferences.thinking_level.as_deref(),
        Some("high")
    );

    // 3. session.create with connect=false for acp:codex also prefills models and thinking levels.
    let codex_created = host
        .dispatch(
            &desktop,
            Command {
                request_id: "codex-create-offline".into(),
                operation: "session.create".into(),
                session_id: None,
                instance_id: None,
                payload: json!({
                    "workspaceId": ws.id,
                    "harnessId": "acp:codex",
                    "connect": false,
                }),
            },
        )
        .await
        .unwrap();
    assert!(codex_created["instanceId"].is_null());
    assert_eq!(codex_created["capabilities"]["supportsModelSelection"], json!(true));
    assert_eq!(codex_created["capabilities"]["supportsThinking"], json!(true));
    assert_eq!(codex_created["capabilities"]["supportsImages"], json!(true));
    assert_eq!(codex_created["model"]["id"], json!("gpt-5.3-codex"));
    assert_eq!(codex_created["model"]["provider"], json!("Codex Relay"));

    // 4. Reopened historical unconnected session gets prefilled on session.open.
    let raw_hist = host.create(&ws.id, "acp:antigravity", "Historical").unwrap();
    let raw_view = host.view(&raw_hist).unwrap();
    assert!(raw_view.models.is_empty());
    assert!(raw_view.capabilities.supports_images);
    let opened = host
        .dispatch(
            &desktop,
            Command {
                request_id: "agy-open-offline".into(),
                operation: "session.open".into(),
                session_id: Some(raw_hist.clone()),
                instance_id: None,
                payload: json!({ "loadHistory": false }),
            },
        )
        .await
        .unwrap();
    assert_eq!(opened["capabilities"]["supportsModelSelection"], json!(true));
    assert_eq!(opened["capabilities"]["supportsThinking"], json!(true));
    assert_eq!(opened["capabilities"]["supportsImages"], json!(true));
    assert_eq!(opened["models"].as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn antigravity_supports_whole_session_fork_and_rejects_partial_entry_or_empty_sessions() {
    assert!(crate::agent_host::driver::driver_for("acp:antigravity").supports_native_fork());
    assert!(crate::agent_host::registry::baseline_capabilities("acp:antigravity", "acp").supports_fork);

    let dir = TempDir::new().unwrap();
    let host = test_host(&dir);
    let ws = host.workspace(&dir.path().to_string_lossy()).unwrap();
    let desktop = Principal { id: "desktop".into(), desktop: true };

    // 1. Legacy desktop path must be rejected immediately.
    let legacy_id = host.create(&ws.id, "acp:antigravity", "Legacy Agy").unwrap();
    host.update(&legacy_id, None, |v| {
        v.binding.native_session_id = Some("native-legacy".into());
        v.binding.native_session_path = Some(
            "C:\\Users\\demo\\.gemini\\antigravity\\conversations\\legacy.db".into(),
        );
    });
    let err = host
        .dispatch(
            &desktop,
            Command {
                request_id: "agy-fork-legacy".into(),
                operation: "session.fork".into(),
                session_id: Some(legacy_id),
                instance_id: None,
                payload: json!({}),
            },
        )
        .await
        .unwrap_err();
    assert!(err.contains("Antigravity 桌面端会话"), "unexpected error: {err}");

    // 2. Partial entryId fork without step-N / offline antigravity step id must fail cleanly.
    let partial_id = host.create(&ws.id, "acp:antigravity", "Partial Agy").unwrap();
    host.update(&partial_id, None, |v| {
        v.binding.native_session_id = Some("native-partial".into());
        v.messages.push(Message {
            id: "a1".into(),
            kind: "message".into(),
            role: "assistant".into(),
            text: "reply".into(),
            ..Message::default()
        });
    });
    let err = host
        .dispatch(
            &desktop,
            Command {
                request_id: "agy-fork-entry".into(),
                operation: "session.fork".into(),
                session_id: Some(partial_id.clone()),
                instance_id: None,
                payload: json!({ "entryId": "a1" }),
            },
        )
        .await
        .unwrap_err();
    assert!(
        err.contains("分叉定位标识"),
        "unexpected error for entryId fork without step id: {err}"
    );

    // Valid step-N and offline antigravity:*:*:assistant ids produce _meta.jetbrains.air.fork.
    assert_eq!(
        crate::agent_host::acp::parse_antigravity_step_message_id("step-3").as_deref(),
        Some("step-3")
    );
    assert_eq!(
        crate::agent_host::acp::parse_antigravity_step_message_id("antigravity:conv-1:5:assistant").as_deref(),
        Some("step-5")
    );
    assert_eq!(crate::agent_host::acp::parse_antigravity_step_message_id("step--1"), None);
    assert_eq!(crate::agent_host::acp::parse_antigravity_step_message_id("step-abc"), None);
    assert_eq!(
        crate::agent_host::acp::parse_antigravity_step_message_id("antigravity:conv-1:5:user"),
        None
    );
    let agy_msgs = vec![
        Message {
            id: "live-msg".into(),
            kind: "message".into(),
            role: "assistant".into(),
            text: "live reply".into(),
            source_event_id: Some("step-3".into()),
            ..Message::default()
        },
        Message {
            id: "antigravity:conv-1:5:assistant".into(),
            kind: "message".into(),
            role: "assistant".into(),
            text: "offline reply".into(),
            source_event_id: Some("antigravity:conv-1:5:assistant".into()),
            ..Message::default()
        },
    ];
    let (meta_live, idx_live) =
        crate::agent_host::acp::build_antigravity_fork_meta(&agy_msgs, "step-3").unwrap();
    assert_eq!(idx_live, 0);
    assert_eq!(meta_live["jetbrains"]["air"]["fork"]["version"], json!(1));
    assert_eq!(meta_live["jetbrains"]["air"]["fork"]["messageId"], json!("step-3"));
    let (meta_offline, idx_offline) =
        crate::agent_host::acp::build_antigravity_fork_meta(&agy_msgs, "antigravity:conv-1:5:assistant")
            .unwrap();
    assert_eq!(idx_offline, 1);
    assert_eq!(meta_offline["jetbrains"]["air"]["fork"]["version"], json!(1));
    assert_eq!(meta_offline["jetbrains"]["air"]["fork"]["messageId"], json!("step-5"));

    // 3. Session without native_session_id must be rejected cleanly.
    let no_native_id = host.create(&ws.id, "acp:antigravity", "No Native").unwrap();
    let err = host
        .dispatch(
            &desktop,
            Command {
                request_id: "agy-fork-nonative".into(),
                operation: "session.fork".into(),
                session_id: Some(no_native_id),
                instance_id: None,
                payload: json!({}),
            },
        )
        .await
        .unwrap_err();
    assert!(
        err.contains("尚未写入可分叉的原生对话"),
        "unexpected error for missing native id: {err}"
    );

    // 4. Connected/loaded 0-turn session with no user/assistant messages must be rejected.
    let empty_loaded_id = host.create(&ws.id, "acp:antigravity", "Zero Turn").unwrap();
    host.update(&empty_loaded_id, None, |v| {
        v.binding.native_session_id = Some("native-empty".into());
        v.history_loaded = true;
    });
    let err = host
        .dispatch(
            &desktop,
            Command {
                request_id: "agy-fork-empty".into(),
                operation: "session.fork".into(),
                session_id: Some(empty_loaded_id),
                instance_id: None,
                payload: json!({}),
            },
        )
        .await
        .unwrap_err();
    assert!(
        err.contains("尚未写入可分叉的原生消息"),
        "unexpected error for empty loaded session: {err}"
    );
}

#[test]
fn antigravity_acp_frame_captures_step_message_id_when_present() {
    let dir = TempDir::new().unwrap();
    let host = test_host(&dir);
    let ws_dir = dir.path().join("repo");
    std::fs::create_dir_all(&ws_dir).unwrap();
    let ws = host.workspace(&ws_dir.to_string_lossy()).unwrap();
    let sid = host.create(&ws.id, "acp:antigravity", "agy-msg-id").unwrap();
    let (runtime, _rx) = attach_runtime(&host, &sid, Wire::Acp);

    // 1. Live chunks with messageId populate source_event_id.
    host.handle_acp_frame(
        &sid,
        &runtime,
        json!({
            "method": "session/update",
            "params": {
                "update": {
                    "sessionUpdate": "agent_thought_chunk",
                    "messageId": "step-7",
                    "content": { "type": "text", "text": "thinking..." }
                }
            }
        }),
    );
    host.handle_acp_frame(
        &sid,
        &runtime,
        json!({
            "method": "session/update",
            "params": {
                "update": {
                    "sessionUpdate": "agent_message_chunk",
                    "messageId": "step-7",
                    "content": { "type": "text", "text": "answer" }
                }
            }
        }),
    );
    let view = host.view(&sid).unwrap();
    assert_eq!(view.messages.len(), 1);
    assert_eq!(view.messages[0].source_event_id.as_deref(), Some("step-7"));

    // 2. Older agy without messageId leaves source_event_id as None on a fresh turn.
    host.handle_acp_frame(
        &sid,
        &runtime,
        json!({
            "method": "session/update",
            "params": {
                "update": {
                    "sessionUpdate": "tool_call",
                    "toolCallId": "tc-1",
                    "title": "read"
                }
            }
        }),
    );
    host.handle_acp_frame(
        &sid,
        &runtime,
        json!({
            "method": "session/update",
            "params": {
                "update": {
                    "sessionUpdate": "agent_message_chunk",
                    "content": { "type": "text", "text": "legacy reply" }
                }
            }
        }),
    );
    let view = host.view(&sid).unwrap();
    let legacy = view.messages.last().unwrap();
    assert_eq!(legacy.text, "legacy reply");
    assert_eq!(legacy.source_event_id, None);
}

#[tokio::test]
async fn remote_session_file_read_cannot_escape_workspace_even_with_permissive_policy() {
    let dir = TempDir::new().expect("tmp");
    let host = test_host(&dir);
    let ws_dir = dir.path().join("ws");
    let outside_file = dir.path().join("secret.txt");
    std::fs::create_dir_all(&ws_dir).unwrap();
    std::fs::write(ws_dir.join("inside.txt"), "inside-ok").unwrap();
    std::fs::write(&outside_file, "top-secret").unwrap();

    let ws = host.workspace(&ws_dir.to_string_lossy()).unwrap();
    let sid = host.create(&ws.id, "pi", "demo").unwrap();
    let remote = Principal {
        id: "phone-1".into(),
        desktop: false,
    };
    let desktop = Principal {
        id: "desktop".into(),
        desktop: true,
    };

    host.dispatch(
        &desktop,
        Command {
            request_id: "policy-set".into(),
            operation: "host.policy.set".into(),
            session_id: None,
            instance_id: None,
            payload: json!({
                "harnessId": "pi",
                "policy": {
                    "permission": "allow_all",
                    "read": "allow",
                    "write": "ask",
                    "allowOutsideWorkspace": true
                }
            }),
        },
    )
    .await
    .unwrap();

    let ok = host
        .dispatch(
            &remote,
            Command {
                request_id: "read-in".into(),
                operation: "session.file.read".into(),
                session_id: Some(sid.clone()),
                instance_id: None,
                payload: json!({ "path": "inside.txt" }),
            },
        )
        .await
        .unwrap();
    assert_eq!(ok["content"], "inside-ok");

    let err = host
        .dispatch(
            &remote,
            Command {
                request_id: "read-out".into(),
                operation: "session.file.read".into(),
                session_id: Some(sid),
                instance_id: None,
                payload: json!({ "path": outside_file.to_string_lossy() }),
            },
        )
        .await
        .unwrap_err();
    assert!(err.contains("超出绑定工作区"), "unexpected err: {err}");
}

#[test]
fn harness_driver_exposes_authoritative_capability_matrix() {
    let pi = crate::agent_host::driver::driver_for("pi");
    assert!(pi.wire() == Wire::Pi);
    let pi_caps = pi.baseline_capabilities();
    assert!(!pi_caps.auto_connect_on_create);
    assert!(pi_caps.supports_offline_model_config);
    assert!(!pi_caps.supports_workspace_skills);
    assert!(pi_caps.supports_slash_skill_invocation);
    assert!(!pi_caps.supports_background_steer_wait);
    assert!(pi_caps.supports_partial_fork);
    assert!(pi_caps.supports_live_fork);
    assert!(!pi_caps.is_desktop_only_managed);

    let pi_rust = crate::agent_host::driver::driver_for("pi-rust");
    assert!(pi_rust.wire() == Wire::Pi);
    let pr_caps = pi_rust.baseline_capabilities();
    assert!(pr_caps.is_desktop_only_managed);
    assert!(pr_caps.supports_live_fork);
    assert!(!pr_caps.supports_images);
    assert!(!pr_caps.supports_context_usage);

    let codex = crate::agent_host::driver::driver_for("acp:codex");
    assert!(codex.wire() == Wire::Acp);
    let codex_caps = codex.baseline_capabilities();
    assert!(codex_caps.auto_connect_on_create);
    assert!(codex_caps.supports_offline_model_config);
    assert!(!codex_caps.supports_slash_skill_invocation);
    assert!(codex_caps.supports_partial_fork);
    assert!(codex_caps.supports_live_fork);
    assert!(codex_caps.supports_thinking);

    let agy = crate::agent_host::driver::driver_for("acp:antigravity");
    assert!(agy.wire() == Wire::Acp);
    let agy_caps = agy.baseline_capabilities();
    assert!(agy_caps.auto_connect_on_create);
    assert!(agy_caps.supports_offline_model_config);
    assert!(agy_caps.supports_workspace_skills);
    assert!(agy_caps.supports_slash_skill_invocation);
    assert!(agy_caps.supports_background_steer_wait);
    assert!(agy_caps.supports_partial_fork);
    assert!(agy_caps.supports_live_fork);

    let generic = crate::agent_host::driver::driver_for("acp:custom");
    assert!(generic.wire() == Wire::Acp);
    let generic_caps = generic.baseline_capabilities();
    assert!(!generic_caps.auto_connect_on_create);
    assert!(!generic_caps.supports_offline_model_config);
    assert!(!generic_caps.supports_workspace_skills);
    assert!(generic_caps.supports_slash_skill_invocation);
    assert!(!generic_caps.supports_fork);
    assert!(!generic_caps.supports_live_fork);

    // Custom nativePi harness must inherit PiDriver capabilities rather than degrading to GenericAcpDriver.
    let custom_pi_caps = crate::agent_host::registry::baseline_capabilities("pi-custom", "nativePi");
    assert!(custom_pi_caps.supports_fork);
    assert!(custom_pi_caps.supports_live_fork);
    assert!(custom_pi_caps.supports_thinking);
    assert!(custom_pi_caps.supports_compaction);
    assert!(custom_pi_caps.supports_offline_model_config);
}

#[tokio::test]
async fn tmp_fork_promote_cascade_and_startup_purge() {
    let dir = tempfile::tempdir().unwrap();
    let project = dir.path().join("proj");
    std::fs::create_dir_all(&project).unwrap();
    let host = Host::open(dir.path().to_path_buf(), dir.path().to_path_buf()).unwrap();
    let ws = host.workspace(&project.to_string_lossy()).unwrap();
    let parent_a = host.create(&ws.id, "pi", "Parent A").unwrap();
    let parent_b = host.create(&ws.id, "pi", "Parent B").unwrap();
    let tmp_promote = host.create(&ws.id, "pi", "Parent A · 分叉").unwrap();
    let tmp_cascade = host.create(&ws.id, "pi", "Parent A · 分叉*2").unwrap();
    let tmp_restart = host.create(&ws.id, "pi", "Parent B · 分叉").unwrap();

    for (cid, pid) in [
        (&tmp_promote, &parent_a),
        (&tmp_cascade, &parent_a),
        (&tmp_restart, &parent_b),
    ] {
        host.update(cid, None, |v| {
            v.binding.tmp_fork = Some(TmpForkMeta {
                parent_session_id: pid.clone(),
                anchor_entry_id: Some("e1".into()),
                quoted_excerpt: Some("quoted".into()),
            });
        });
        host.persist(cid).unwrap();
    }

    // 1. Promote `tmp_promote` -> clears `tmp_fork`, survives cascade & restart.
    let (promoted, detached) = host.detach_or_promote_session(&tmp_promote).unwrap();
    assert!(!detached);
    assert!(promoted.binding.tmp_fork.is_none());

    // 2. Delete `parent_a` -> cascades to unpromoted `tmp_cascade`, keeps promoted `tmp_promote`.
    let del_cmd = Command {
        request_id: "req-del-parent-a".into(),
        operation: "session.delete".into(),
        session_id: Some(parent_a.clone()),
        instance_id: None,
        payload: json!({}),
    };
    let desktop = Principal {
        id: "desktop".into(),
        desktop: true,
    };
    host.dispatch(&desktop, del_cmd).await.unwrap();
    assert!(host.view(&parent_a).is_err());
    assert!(host.view(&tmp_cascade).is_err());
    assert!(host.view(&tmp_promote).is_ok());

    // 3. Reopen Host -> auto-purges unpromoted `tmp_restart`, keeps `parent_b` and `tmp_promote`.
    drop(host);
    let reopened = Host::open(dir.path().to_path_buf(), dir.path().to_path_buf()).unwrap();
    assert!(reopened.view(&parent_b).is_ok());
    assert!(reopened.view(&tmp_promote).is_ok());
    assert!(reopened.view(&tmp_restart).is_err());
}

#[tokio::test]
async fn tmp_fork_layered_file_cleanup_busy_delete_and_streaming_fallback() {
    let dir = tempfile::tempdir().unwrap();
    let project = dir.path().join("proj");
    std::fs::create_dir_all(&project).unwrap();
    let pi_dir = dir.path().join("pi-sessions");
    std::fs::create_dir_all(&pi_dir).unwrap();
    let exclusive_jsonl = pi_dir.join("tmp-exclusive.jsonl");
    let shared_jsonl = pi_dir.join("tmp-shared.jsonl");
    let external_db = pi_dir.join("codex-rollout.jsonl");
    std::fs::write(&exclusive_jsonl, "{}\n").unwrap();
    std::fs::write(&shared_jsonl, "{}\n").unwrap();
    std::fs::write(&external_db, "{}\n").unwrap();

    let host = Host::open(dir.path().to_path_buf(), dir.path().to_path_buf()).unwrap();
    let ws = host.workspace(&project.to_string_lossy()).unwrap();
    let desktop = Principal {
        id: "desktop".into(),
        desktop: true,
    };

    // 1. Exclusive pi tmp_fork deletes its .jsonl and skips hiddenNativeSessions.
    let pi_tmp = host.create(&ws.id, "pi", "Pi Tmp").unwrap();
    host.update(&pi_tmp, None, |v| {
        v.state = "working".into(); // Also verifies busy tmp_fork can be deleted directly.
        v.binding.native_session_id = Some("pi-tmp-native".into());
        v.binding.native_session_path = Some(exclusive_jsonl.to_string_lossy().into_owned());
        v.binding.tmp_fork = Some(TmpForkMeta {
            parent_session_id: "p1".into(),
            anchor_entry_id: None,
            quoted_excerpt: None,
        });
    });
    host.persist(&pi_tmp).unwrap();
    host.dispatch(
        &desktop,
        Command {
            request_id: "del-pi-tmp".into(),
            operation: "session.delete".into(),
            session_id: Some(pi_tmp.clone()),
            instance_id: None,
            payload: json!({}),
        },
    )
    .await
    .unwrap();
    assert!(!exclusive_jsonl.exists(), "exclusive pi tmp_fork jsonl should be removed");
    let hidden: Vec<String> = lock(&host.store)
        .preference("hiddenNativeSessions")
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();
    assert!(!hidden.contains(&"pi:pi-tmp-native".to_string()));

    // 2. Shared pi tmp_fork preserves the .jsonl and falls back to hiddenNativeSessions.
    let keeper = host.create(&ws.id, "pi", "Keeper").unwrap();
    host.update(&keeper, None, |v| {
        v.binding.native_session_id = Some("pi-keeper".into());
        v.binding.native_session_path = Some(shared_jsonl.to_string_lossy().into_owned());
    });
    host.persist(&keeper).unwrap();
    let shared_tmp = host.create(&ws.id, "pi", "Shared Tmp").unwrap();
    host.update(&shared_tmp, None, |v| {
        v.binding.native_session_id = Some("pi-shared-native".into());
        v.binding.native_session_path = Some(shared_jsonl.to_string_lossy().into_owned());
        v.binding.tmp_fork = Some(TmpForkMeta {
            parent_session_id: "p1".into(),
            anchor_entry_id: None,
            quoted_excerpt: None,
        });
    });
    host.persist(&shared_tmp).unwrap();
    host.dispatch(
        &desktop,
        Command {
            request_id: "del-shared-tmp".into(),
            operation: "session.delete".into(),
            session_id: Some(shared_tmp),
            instance_id: None,
            payload: json!({}),
        },
    )
    .await
    .unwrap();
    assert!(shared_jsonl.exists(), "shared jsonl must NOT be deleted");
    let hidden: Vec<String> = lock(&host.store)
        .preference("hiddenNativeSessions")
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();
    assert!(hidden.contains(&"pi:pi-shared-native".to_string()));

    // 3. ACP codex tmp_fork never deletes external rollout file; falls back to hiddenNativeSessions.
    let codex_tmp = host.create(&ws.id, "acp:codex", "Codex Tmp").unwrap();
    host.update(&codex_tmp, None, |v| {
        v.binding.native_session_id = Some("codex-tmp-native".into());
        v.binding.native_session_path = Some(external_db.to_string_lossy().into_owned());
        v.binding.tmp_fork = Some(TmpForkMeta {
            parent_session_id: "p1".into(),
            anchor_entry_id: None,
            quoted_excerpt: None,
        });
    });
    host.persist(&codex_tmp).unwrap();
    host.dispatch(
        &desktop,
        Command {
            request_id: "del-codex-tmp".into(),
            operation: "session.delete".into(),
            session_id: Some(codex_tmp),
            instance_id: None,
            payload: json!({}),
        },
    )
    .await
    .unwrap();
    assert!(external_db.exists(), "external ACP file must NOT be deleted");
    let hidden: Vec<String> = lock(&host.store)
        .preference("hiddenNativeSessions")
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();
    assert!(hidden.contains(&"acp:codex:codex-tmp-native".to_string()));

    // 4. Busy regular session is still rejected by session.delete.
    host.update(&keeper, None, |v| {
        v.state = "working".into();
    });
    let busy_err = host
        .dispatch(
            &desktop,
            Command {
                request_id: "del-busy-keeper".into(),
                operation: "session.delete".into(),
                session_id: Some(keeper.clone()),
                instance_id: None,
                payload: json!({}),
            },
        )
        .await
        .unwrap_err();
    assert!(busy_err.contains("运行中的会话不能删除"), "unexpected error: {busy_err}");

    // 5. tmp_fork with streaming entryId bypasses the in_progress rejection and falls back.
    let streaming_parent = host.create(&ws.id, "acp:antigravity", "Streaming Agy").unwrap();
    host.update(&streaming_parent, None, |v| {
        v.state = "working".into();
        v.binding.native_session_id = Some("native-agy-stream".into());
        v.history_loaded = true;
        v.messages.push(Message {
            id: "m-stream".into(),
            kind: "message".into(),
            role: "assistant".into(),
            text: "partial...".into(),
            status: "streaming".into(),
            streaming: true,
            source_event_id: Some("step-1".into()),
            ..Message::default()
        });
    });
    let tmp_err = host
        .dispatch(
            &desktop,
            Command {
                request_id: "fork-stream-tmp".into(),
                operation: "session.fork".into(),
                session_id: Some(streaming_parent.clone()),
                instance_id: None,
                payload: json!({ "entryId": "step-1", "tmpFork": true }),
            },
        )
        .await
        .unwrap_err();
    assert!(
        tmp_err.contains("首轮回复尚未完成"),
        "tmpFork should fall back instead of failing with in_progress error: {tmp_err}"
    );
    let regular_err = host
        .dispatch(
            &desktop,
            Command {
                request_id: "fork-stream-reg".into(),
                operation: "session.fork".into(),
                session_id: Some(streaming_parent),
                instance_id: None,
                payload: json!({ "entryId": "step-1" }),
            },
        )
        .await
        .unwrap_err();
    assert!(
        regular_err.contains("仍在生成中"),
        "regular fork should still reject in_progress entryId: {regular_err}"
    );

    // 6. Startup purge removes pi-rust session directory and skips hiddenNativeSessions.
    let pr_tmp = new_id();
    let pr_dir = dir
        .path()
        .join("agent-runtimes")
        .join("pi-rust")
        .join("sessions")
        .join(&pr_tmp);
    std::fs::create_dir_all(&pr_dir).unwrap();
    let pr_file = pr_dir.join(format!("fork_{pr_tmp}.jsonl"));
    std::fs::write(&pr_file, "{}\n").unwrap();
    let mut pr_binding = crate::agent_host::coordinator::new_session_binding(
        pr_tmp.clone(),
        &ws.id,
        "pi-rust",
        "Pi Rust Tmp",
    );
    pr_binding.native_session_id = Some(pr_tmp.clone());
    pr_binding.native_session_path = Some(pr_file.to_string_lossy().into_owned());
    pr_binding.tmp_fork = Some(TmpForkMeta {
        parent_session_id: "p1".into(),
        anchor_entry_id: None,
        quoted_excerpt: None,
    });
    lock(&host.store).save_session(&pr_binding).unwrap();
    drop(host);

    let reopened = Host::open(dir.path().to_path_buf(), dir.path().to_path_buf()).unwrap();
    assert!(!pr_dir.exists(), "pi-rust tmp_fork dir should be removed on startup");
    let hidden: Vec<String> = lock(&reopened.store)
        .preference("hiddenNativeSessions")
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();
    assert!(!hidden.contains(&format!("pi-rust:{pr_tmp}")));
}

