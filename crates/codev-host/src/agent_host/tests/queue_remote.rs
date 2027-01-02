use super::*;

#[test]
fn pi_latest_completed_assistant_entry_skips_in_progress_turns_and_truncated_tail() {
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("live.jsonl");
    let dest = dir.path().join("branch.jsonl");
    let lines = [
        json!({"type":"session","version":3,"id":"orig-id","timestamp":"2026-12-02T00:00:00.000Z","cwd":"D:/repo"}).to_string(),
        json!({"type":"message","id":"u1","parentId":null,"message":{"role":"user","content":[{"type":"text","text":"turn 1"}]}}).to_string(),
        json!({"type":"message","id":"a1","parentId":"u1","message":{"role":"assistant","stopReason":"stop","content":[{"type":"text","text":"done 1"}]}}).to_string(),
        json!({"type":"message","id":"u2","parentId":"a1","message":{"role":"user","content":[{"type":"text","text":"turn 2"}]}}).to_string(),
        json!({"type":"message","id":"a2-tool","parentId":"u2","message":{"role":"assistant","stopReason":"toolUse","content":[{"type":"toolCall","id":"tc1","name":"bash","arguments":{}}]}}).to_string(),
        "{\"type\":\"message\",\"id\":\"partial-unflushed".to_string(),
    ];
    std::fs::write(&source, lines.join("\n")).unwrap();

    let latest = crate::agent_host::history::pi_latest_completed_assistant_entry(&source).unwrap();
    assert_eq!(latest.as_deref(), Some("a1"));

    crate::agent_host::history::write_pi_branch_until(&source, &dest, "a1", "branch-live", Some("实时分叉")).unwrap();
    let written = std::fs::read_to_string(&dest).unwrap();
    assert!(written.contains("done 1"));
    assert!(!written.contains("turn 2"));
    assert!(!written.contains("a2-tool"));

    // 0 completed turns returns None
    let only_user = dir.path().join("only_user.jsonl");
    let user_lines = [
        json!({"type":"session","version":3,"id":"u-only","timestamp":"2026-12-02T00:00:00.000Z","cwd":"D:/repo"}).to_string(),
        json!({"type":"message","id":"u1","parentId":null,"message":{"role":"user","content":[{"type":"text","text":"first"}]}}).to_string(),
        json!({"type":"message","id":"a1-aborted","parentId":"u1","message":{"role":"assistant","stopReason":"aborted","content":[{"type":"text","text":"half"}]}}).to_string(),
    ];
    std::fs::write(&only_user, user_lines.join("\n")).unwrap();
    assert_eq!(crate::agent_host::history::pi_latest_completed_assistant_entry(&only_user).unwrap(), None);

    // copy_pi_jsonl_complete_lines drops truncated tail
    let copied = dir.path().join("copied.jsonl");
    crate::agent_host::history::copy_pi_jsonl_complete_lines(&source, &copied).unwrap();
    let copied_text = std::fs::read_to_string(&copied).unwrap();
    assert!(!copied_text.contains("partial-unflushed"));
    assert!(copied_text.contains("a2-tool"));

    // Error retries + context_edit + empty assistant entries are skipped cleanly.
    let retry_file = dir.path().join("error_retries.jsonl");
    let retry_lines = [
        json!({"type":"session","version":3,"id":"retry-id","timestamp":"2026-12-02T00:00:00.000Z","cwd":"D:/repo"}).to_string(),
        json!({"type":"message","id":"u1","parentId":null,"message":{"role":"user","content":[{"type":"text","text":"nihao"}]}}).to_string(),
        json!({"type":"message","id":"a1","parentId":"u1","message":{"role":"assistant","stopReason":"stop","content":[{"type":"text","text":"你好！我是伊娃"}]}}).to_string(),
        json!({"type":"message","id":"u2","parentId":"a1","message":{"role":"user","content":[{"type":"text","text":"create subagent"}]}}).to_string(),
        json!({"type":"message","id":"e1","parentId":"u2","message":{"role":"assistant","stopReason":"error","errorMessage":"HTTP 503","content":[]}}).to_string(),
        json!({"type":"context_edit","id":"ce1","parentId":"e1","targetId":"e1","replacement":null}).to_string(),
        json!({"type":"message","id":"e2","parentId":"ce1","message":{"role":"assistant","stopReason":"error","errorMessage":"HTTP 503","content":[]}}).to_string(),
        json!({"type":"message","id":"a-empty","parentId":"e2","message":{"role":"assistant","stopReason":"stop","content":[]}}).to_string(),
    ];
    std::fs::write(&retry_file, retry_lines.join("\n")).unwrap();
    assert_eq!(
        crate::agent_host::history::pi_latest_completed_assistant_entry(&retry_file).unwrap().as_deref(),
        Some("a1")
    );
}

#[test]
fn pi_history_honors_context_edit_and_keeps_historical_empty_error_notice() {
    let dir = tempfile::tempdir().unwrap();
    let pi_file = dir.path().join("historical-error.jsonl");
    let lines = [
        json!({"type":"session","version":3,"id":"s-hist"}),
        json!({"type":"message","id":"u1","parentId":null,"message":{"role":"user","content":[{"type":"text","text":"first"}]}}),
        json!({"type":"message","id":"e1","parentId":"u1","message":{"role":"assistant","stopReason":"error","errorMessage":"HTTP 503 attempt 1","content":[]}}),
        json!({"type":"context_edit","id":"ce1","parentId":"e1","targetId":"e1","replacement":null}),
        json!({"type":"message","id":"e2","parentId":"ce1","message":{"role":"assistant","stopReason":"error","errorMessage":"HTTP 403 forbidden","content":[]}}),
        json!({"type":"message","id":"u2","parentId":"e2","message":{"role":"user","content":[{"type":"text","text":"retry now"}]}}),
        json!({"type":"message","id":"e-tail","parentId":"u2","message":{"role":"assistant","stopReason":"error","errorMessage":"HTTP 500 tail","content":[]}}),
    ];
    std::fs::write(
        &pi_file,
        lines.iter().map(|v| v.to_string()).collect::<Vec<_>>().join("\n"),
    )
    .unwrap();

    let (msgs, _) = history::read_pi(&pi_file, None).unwrap();
    assert!(!msgs.iter().any(|m| m.text.contains("HTTP 503 attempt 1")), "context_edit must remove superseded error notice");
    let hist_notice = msgs.iter().find(|m| m.id == "e2").expect("historical empty error must remain as notice");
    assert_eq!(hist_notice.kind, "notice");
    assert!(hist_notice.is_error);
    assert!(hist_notice.text.contains("HTTP 403 forbidden"));
    assert!(!msgs.iter().any(|m| m.text.contains("HTTP 500 tail")), "active tail error must remain suppressed in transcript");
}

#[test]
fn latest_completed_codex_assistant_entry_excludes_active_turn() {
    let messages = vec![
        Message {
            id: "u1".into(),
            kind: "message".into(),
            role: "user".into(),
            text: "first".into(),
            status: "completed".into(),
            ..Message::default()
        },
        Message {
            id: "a1".into(),
            kind: "message".into(),
            role: "assistant".into(),
            text: "completed reply".into(),
            status: "completed".into(),
            source_event_id: Some("evt-a1".into()),
            ..Message::default()
        },
        Message {
            id: "u2".into(),
            kind: "message".into(),
            role: "user".into(),
            text: "second".into(),
            status: "completed".into(),
            ..Message::default()
        },
        Message {
            id: "a2".into(),
            kind: "message".into(),
            role: "assistant".into(),
            text: "still typing...".into(),
            status: "streaming".into(),
            source_event_id: Some("evt-a2".into()),
            ..Message::default()
        },
    ];
    assert_eq!(
        crate::agent_host::acp::latest_completed_codex_assistant_entry(&messages).as_deref(),
        Some("evt-a1")
    );

    // 0 completed turns before active user message returns None
    let first_turn = vec![messages[2].clone(), messages[3].clone()];
    assert_eq!(crate::agent_host::acp::latest_completed_codex_assistant_entry(&first_turn), None);

    // Errored assistant message before last user message is skipped.
    let mut with_error = messages.clone();
    with_error.insert(
        2,
        Message {
            id: "a1-err".into(),
            kind: "message".into(),
            role: "assistant".into(),
            text: "failed reply".into(),
            is_error: true,
            status: "error".into(),
            source_event_id: Some("evt-err".into()),
            ..Message::default()
        },
    );
    assert_eq!(
        crate::agent_host::acp::latest_completed_codex_assistant_entry(&with_error).as_deref(),
        Some("evt-a1")
    );
}

#[tokio::test]
async fn live_fork_gates_enforce_capability_state_and_streaming_boundaries() {
    let dir = TempDir::new().unwrap();
    let host = test_host(&dir);
    let ws = host.workspace(&dir.path().to_string_lossy()).unwrap();
    let desktop = Principal { id: "desktop".into(), desktop: true };

    // 1. Antigravity while working must be rejected cleanly.
    let agy_id = host.create(&ws.id, "acp:antigravity", "Live Agy").unwrap();
    host.update(&agy_id, None, |v| {
        v.state = "working".into();
        v.binding.native_session_id = Some("native-agy".into());
    });
    let err = host
        .dispatch(
            &desktop,
            Command {
                request_id: "live-agy".into(),
                operation: "session.fork".into(),
                session_id: Some(agy_id),
                instance_id: None,
                payload: json!({}),
            },
        )
        .await
        .unwrap_err();
    assert!(err.contains("运行中分叉"), "unexpected error: {err}");

    // 2. Pi & Codex while starting or compacting must be rejected.
    for (harness, bad_state) in [
        ("pi", "starting"),
        ("pi", "compacting"),
        ("acp:codex", "starting"),
        ("acp:codex", "compacting"),
    ] {
        let sid = host.create(&ws.id, harness, "Busy Gate").unwrap();
        host.update(&sid, None, |v| {
            v.state = bad_state.into();
            v.binding.native_session_id = Some("native-x".into());
        });
        let err = host
            .dispatch(
                &desktop,
                Command {
                    request_id: format!("gate-{harness}-{bad_state}"),
                    operation: "session.fork".into(),
                    session_id: Some(sid),
                    instance_id: None,
                    payload: json!({}),
                },
            )
            .await
            .unwrap_err();
        assert!(err.contains("启动或压缩中"), "unexpected error for {harness}/{bad_state}: {err}");
    }

    // 3. Pi while working with no completed assistant entry yet returns clear error.
    let pi_file = dir.path().join("pi-turn1.jsonl");
    std::fs::write(
        &pi_file,
        [
            json!({"type":"session","version":3,"id":"p1","timestamp":"2026-12-02T00:00:00.000Z","cwd":"D:/repo"}).to_string(),
            json!({"type":"message","id":"u1","parentId":null,"message":{"role":"user","content":[{"type":"text","text":"hello"}]}}).to_string(),
        ]
        .join("\n"),
    )
    .unwrap();
    let pi_id = host.create(&ws.id, "pi", "Live Pi Turn 1").unwrap();
    host.update(&pi_id, None, |v| {
        v.state = "working".into();
        v.binding.native_session_path = Some(pi_file.to_string_lossy().into_owned());
        v.messages.push(Message {
            id: "u1".into(),
            kind: "message".into(),
            role: "user".into(),
            text: "hello".into(),
            status: "completed".into(),
            ..Message::default()
        });
        v.messages.push(Message {
            id: "a1".into(),
            kind: "message".into(),
            role: "assistant".into(),
            text: "typing".into(),
            status: "streaming".into(),
            source_event_id: Some("evt-live".into()),
            ..Message::default()
        });
    });
    let err = host
        .dispatch(
            &desktop,
            Command {
                request_id: "live-pi-turn1".into(),
                operation: "session.fork".into(),
                session_id: Some(pi_id.clone()),
                instance_id: None,
                payload: json!({}),
            },
        )
        .await
        .unwrap_err();
    assert!(err.contains("首轮回复尚未完成"), "unexpected error: {err}");

    // 4. Explicit entryId pointing at a streaming message must be rejected.
    let err = host
        .dispatch(
            &desktop,
            Command {
                request_id: "live-pi-streaming".into(),
                operation: "session.fork".into(),
                session_id: Some(pi_id),
                instance_id: None,
                payload: json!({ "entryId": "evt-live" }),
            },
        )
        .await
        .unwrap_err();
    assert!(err.contains("仍在生成中"), "unexpected error: {err}");
}

#[tokio::test]
async fn session_open_does_not_drop_unflushed_streaming_deltas_for_other_clients() {
    let dir = TempDir::new().expect("tmp");
    let host = test_host(&dir);
    let ws_dir = dir.path().join("repo");
    std::fs::create_dir_all(&ws_dir).unwrap();
    let ws = host.workspace(&ws_dir.to_string_lossy()).unwrap();
    let sid = host.create(&ws.id, "acp:antigravity", "multi-client").unwrap();
    let (runtime, _rx) = attach_runtime(&host, &sid, Wire::Acp);
    host.flush();
    let mut events = host.events.subscribe();

    // Streaming delta arrives before flush.
    host.handle_acp_frame(
        &sid,
        &runtime,
        json!({"method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"delta-1"}}}}),
    );

    // Another client (e.g. mobile reconnecting) opens the same session before flush runs.
    let remote = Principal {
        id: "phone".into(),
        desktop: false,
    };
    let _ = host
        .dispatch(
            &remote,
            Command {
                request_id: "open-remote".into(),
                operation: "session.open".into(),
                session_id: Some(sid.clone()),
                instance_id: None,
                payload: json!({ "loadHistory": false }),
            },
        )
        .await
        .unwrap();

    // Flushing must still publish the streaming delta to connected desktop subscribers.
    host.flush();
    let ev = events.try_recv().expect("desktop must still receive session.patch");
    assert_eq!(ev.kind, "session.patch");
    assert_eq!(ev.payload["messageUpserts"][0]["text"], json!("delta-1"));
}

#[tokio::test]
async fn new_session_starts_temporary_and_clears_on_accept_prompt() {
    let dir = tempfile::tempdir().unwrap();
    let host = test_host(&dir);
    let ws_dir = dir.path().join("repo");
    std::fs::create_dir_all(&ws_dir).unwrap();
    let ws = host.workspace(&ws_dir.to_string_lossy()).unwrap();
    let sid = host.create(&ws.id, "acp:codex", "").unwrap();
    let created = host.view(&sid).unwrap();
    assert!(created.binding.temporary);
    assert_eq!(crate::agent_host::coordinator::summary(&created)["temporary"], json!(true));
    let _ = attach_runtime(&host, &sid, Wire::Acp);

    host.accept_prompt(&sid, json!({ "text": "hello world", "images": [] }))
        .unwrap();
    let updated = host.view(&sid).unwrap();
    assert!(!updated.binding.temporary);
    assert_eq!(crate::agent_host::coordinator::summary(&updated)["temporary"], json!(false));

    let saved = lock(&host.store).sessions().unwrap();
    let persisted = saved.iter().find(|s| s.id == sid).unwrap();
    assert!(!persisted.temporary);
}

#[tokio::test]
async fn pi_cancel_with_empty_queue_does_not_pause_future_queued_prompts() {
    let dir = TempDir::new().expect("tmp");
    let host = test_host(&dir);
    let ws_dir = dir.path().join("repo");
    std::fs::create_dir_all(&ws_dir).unwrap();
    let ws = host.workspace(&ws_dir.to_string_lossy()).unwrap();
    let sid = host.create(&ws.id, "pi", "cancel-empty-queue").unwrap();
    let (runtime, rx) = attach_runtime(&host, &sid, Wire::Pi);

    let model = json!({"provider": "openai", "id": "gpt-5", "name": "GPT-5"});
    host.update(&sid, Some(&runtime.instance), |v| {
        v.state = "working".into();
        v.model = Some(model.clone());
        v.active_model = Some(model.clone());
        v.runtime_models = vec![model.clone()];
        v.models = vec![model.clone()];
        v.capabilities.supports_queue = true;
    });

    let responder = runtime.bridge.clone();
    let (tx_prompt, rx_prompt) = tokio::sync::oneshot::channel::<String>();
    std::thread::spawn(move || {
        let mut tx_prompt = Some(tx_prompt);
        while let Ok(req) = rx.recv() {
            let req_id = req["id"].as_str().unwrap_or("").to_string();
            let method = req["type"].as_str().unwrap_or("");
            match method {
                "clear_queue" => responder.resolve_test(&req_id, Ok(json!({"steering": [], "followUp": []}))),
                "abort" => responder.resolve_test(&req_id, Ok(json!({}))),
                "prompt" => {
                    let msg = req["message"].as_str().unwrap_or("").to_string();
                    responder.resolve_test(&req_id, Ok(json!({"disposition": "handled"})));
                    if msg.starts_with("after-cancel-queued") {
                        if let Some(tx) = tx_prompt.take() {
                            let _ = tx.send(msg);
                        }
                    }
                }
                _ => responder.resolve_test(&req_id, Ok(json!({}))),
            }
        }
    });

    // Cancel a turn while queue is empty: must NOT leave queue_paused = true.
    let desktop = Principal { id: "desktop".into(), desktop: true };
    host.dispatch(
        &desktop,
        Command {
            request_id: "cancel-empty".into(),
            operation: "session.cancel".into(),
            session_id: Some(sid.clone()),
            instance_id: None,
            payload: json!({}),
        },
    )
    .await
    .unwrap();
    assert!(!host.view(&sid).unwrap().queue_paused);

    // Start a subsequent turn and enqueue a follow-up message.
    host.handle_frame(&sid, &runtime, json!({"type": "agent_start"}));
    host.accept_prompt(&sid, json!({"text": "after-cancel-queued", "queue": true}))
        .unwrap();
    assert_eq!(host.view(&sid).unwrap().queue.len(), 1);
    assert!(!host.view(&sid).unwrap().queue_paused);

    // When the turn settles, the queued message must auto-dispatch without manual flush.
    host.handle_frame(&sid, &runtime, json!({"type": "agent_settled", "aborted": false}));
    let dispatched = tokio::time::timeout(std::time::Duration::from_secs(3), rx_prompt)
        .await
        .expect("queued prompt should auto-dispatch after agent_settled")
        .expect("prompt text");
    assert!(
        dispatched.starts_with("after-cancel-queued"),
        "got: {dispatched}"
    );
}

#[tokio::test]
async fn pi_manual_compact_allows_queuing_without_blocking_and_auto_dispatches_on_finish() {
    let dir = TempDir::new().expect("tmp");
    let host = test_host(&dir);
    let ws_dir = dir.path().join("repo");
    std::fs::create_dir_all(&ws_dir).unwrap();
    let ws = host.workspace(&ws_dir.to_string_lossy()).unwrap();
    let sid = host.create(&ws.id, "pi", "compact-queue").unwrap();
    let (runtime, rx) = attach_runtime(&host, &sid, Wire::Pi);

    let model = json!({"provider": "openai", "id": "gpt-5", "name": "GPT-5"});
    host.update(&sid, Some(&runtime.instance), |v| {
        v.state = "idle".into();
        v.model = Some(model.clone());
        v.active_model = Some(model.clone());
        v.runtime_models = vec![model.clone()];
        v.models = vec![model.clone()];
        v.capabilities.supports_queue = true;
        v.capabilities.supports_compaction = true;
    });

    let responder = runtime.bridge.clone();
    let (tx_compact_started, rx_compact_started) = tokio::sync::oneshot::channel::<String>();
    let (tx_release_compact, rx_release_compact) = std::sync::mpsc::channel::<()>();
    let (tx_prompt, rx_prompt) = tokio::sync::oneshot::channel::<String>();
    std::thread::spawn(move || {
        let mut tx_compact_started = Some(tx_compact_started);
        let mut tx_prompt = Some(tx_prompt);
        while let Ok(req) = rx.recv() {
            let req_id = req["id"].as_str().unwrap_or("").to_string();
            let method = req["type"].as_str().unwrap_or("");
            match method {
                "compact" => {
                    if let Some(tx) = tx_compact_started.take() {
                        let _ = tx.send(req_id.clone());
                    }
                    let _ = rx_release_compact.recv();
                    responder.resolve_test(&req_id, Ok(json!({"tokensBefore":800,"estimatedTokensAfter":120})));
                }
                "get_state" => responder.resolve_test(&req_id, Ok(json!({"isStreaming": false, "isCompacting": false, "model": {"provider": "openai", "id": "gpt-5", "name": "GPT-5"}}))),
                "get_available_models" => responder.resolve_test(&req_id, Ok(json!({"models": [{"provider": "openai", "id": "gpt-5", "name": "GPT-5"}]}))),
                "get_available_thinking_levels" => responder.resolve_test(&req_id, Ok(json!({"levels": ["medium"]}))),
                "get_commands" => responder.resolve_test(&req_id, Ok(json!({"commands": []}))),
                "get_messages" => responder.resolve_test(&req_id, Ok(json!({"messages": []}))),
                "prompt" => {
                    let msg = req["message"].as_str().unwrap_or("").to_string();
                    responder.resolve_test(&req_id, Ok(json!({"disposition": "handled"})));
                    if let Some(tx) = tx_prompt.take() {
                        let _ = tx.send(msg);
                    }
                }
                _ => responder.resolve_test(&req_id, Ok(json!({}))),
            }
        }
    });

    let desktop = Principal { id: "desktop".into(), desktop: true };
    let host_for_compact = host.clone();
    let sid_for_compact = sid.clone();
    let desktop_for_compact = desktop.clone();
    let compact_task = tokio::spawn(async move {
        host_for_compact
            .dispatch(
                &desktop_for_compact,
                Command {
                    request_id: "compact-1".into(),
                    operation: "session.compact".into(),
                    session_id: Some(sid_for_compact),
                    instance_id: None,
                    payload: json!({"instructions": ""}),
                },
            )
            .await
    });

    // Wait until compact RPC is actively in-flight.
    tokio::time::timeout(std::time::Duration::from_secs(3), rx_compact_started)
        .await
        .expect("compact RPC should start")
        .expect("compact req id");
    assert_eq!(host.view(&sid).unwrap().state, "compacting");

    // Queue a prompt WHILE compacting — must return promptly without blocking on runtime.gate.
    tokio::time::timeout(
        std::time::Duration::from_secs(2),
        host.dispatch(
            &desktop,
            Command {
                request_id: "prompt-while-compacting".into(),
                operation: "session.prompt".into(),
                session_id: Some(sid.clone()),
                instance_id: None,
                payload: json!({"text": "run-after-compact", "queue": true, "images": []}),
            },
        ),
    )
    .await
    .expect("session.prompt must not block while compacting")
    .expect("queued prompt should be accepted while compacting");

    assert_eq!(host.view(&sid).unwrap().queue.len(), 1);
    assert!(!host.view(&sid).unwrap().queue_paused);

    // Pi Rust emits compaction_end before returning the manual RPC response.
    host.handle_frame(&sid, &runtime, json!({"type":"compaction_end", "reason":"manual", "result":{"estimatedTokensAfter":120}}));
    assert_eq!(host.view(&sid).unwrap().state, "compacting");
    assert_eq!(host.view(&sid).unwrap().queue.len(), 1);
    tx_release_compact.send(()).unwrap();
    compact_task.await.unwrap().expect("compact should succeed");

    let dispatched = tokio::time::timeout(std::time::Duration::from_secs(3), rx_prompt)
        .await
        .expect("queued prompt should auto-dispatch after manual compact finishes")
        .expect("prompt text");
    assert!(
        dispatched.starts_with("run-after-compact"),
        "got: {dispatched}"
    );
    let view = host.view(&sid).unwrap();
    assert_eq!(view.context["tokens"], 120);
    assert_eq!(view.messages.iter().filter(|m| m.text == dispatched).count(), 1);
}

#[tokio::test]
async fn pi_queue_steer_projects_until_native_echo_and_restores_rejected_item() {
    let dir = TempDir::new().unwrap();
    let host = test_host(&dir);
    let ws = host.workspace(&dir.path().to_string_lossy()).unwrap();
    let sid = host.create(&ws.id, "pi", "queue").unwrap();
    let (runtime, rx) = attach_runtime(&host, &sid, Wire::Pi);
    host.handle_frame(&sid, &runtime, json!({"type":"agent_start"}));
    for fail in [false, true] {
        host.accept_prompt(&sid, json!({"queue":true,"text":"next"})).unwrap();
        let item = host.view(&sid).unwrap().queue[0].clone();
        let send = host.steer_pi(&sid, &runtime, &item, true);
        let respond = async {
            tokio::task::yield_now().await;
            let req = rx.try_recv().unwrap();
            let view = host.view(&sid).unwrap();
            assert!(view.queue.is_empty());
            assert_eq!(view.messages.last().unwrap().id, item["id"]);
            runtime.bridge.resolve_test(req["id"].as_str().unwrap(), if fail {
                Err("rejected".into())
            } else { Ok(json!({"disposition":"queued"})) });
        };
        let (result, _) = tokio::join!(biased; send, respond);
        assert_eq!(result.is_err(), fail);
        if fail {
            assert_eq!(host.view(&sid).unwrap().queue, vec![item]);
        } else {
            host.handle_frame(&sid, &runtime, json!({"type":"queue_update","steering":["next"]}));
            assert_eq!(host.view(&sid).unwrap().messages[0].status, "queued");
            host.handle_frame(&sid, &runtime, json!({"type":"message_end","message":{"role":"user","content":"next"}}));
        }
        let messages = host.view(&sid).unwrap().messages;
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0].raw_kind, "confirmed_user");
    }
}

#[tokio::test]
async fn pi_steer_succeeds_even_when_queue_paused_is_true() {
    let dir = TempDir::new().unwrap();
    let host = test_host(&dir);
    let ws = host.workspace(&dir.path().to_string_lossy()).unwrap();
    let sid = host.create(&ws.id, "pi", "queue-paused-steer").unwrap();
    let (runtime, rx) = attach_runtime(&host, &sid, Wire::Pi);
    let model = json!({"provider": "openai", "id": "gpt-5", "name": "GPT-5"});
    host.update(&sid, Some(&runtime.instance), |v| {
        v.state = "working".into();
        v.queue_paused = true;
        v.model = Some(model.clone());
        v.active_model = Some(model.clone());
        v.runtime_models = vec![model.clone()];
        v.models = vec![model];
        v.capabilities.supports_queue = true;
        v.capabilities.supports_live_steer = true;
    });
    host.accept_prompt(&sid, json!({"queue": true, "text": "urgent"})).unwrap();
    let item = host.view(&sid).unwrap().queue[0].clone();
    host.update(&sid, Some(&runtime.instance), |v| {
        v.queue_paused = true;
    });
    let desktop = Principal { id: "desktop".into(), desktop: true };
    let send = host.dispatch(
        &desktop,
        Command {
            request_id: "steer-paused".into(),
            operation: "session.queue.steer".into(),
            session_id: Some(sid.clone()),
            instance_id: None,
            payload: json!({"id": item["id"]}),
        },
    );
    let respond = async {
        tokio::task::yield_now().await;
        let req = rx.try_recv().unwrap();
        assert_eq!(req["type"], "steer");
        assert_eq!(req["message"], "urgent");
        runtime
            .bridge
            .resolve_test(req["id"].as_str().unwrap(), Ok(json!({"disposition": "queued"})));
    };
    let (result, _) = tokio::join!(biased; send, respond);
    assert_eq!(result.unwrap(), json!({"steered": true}));
    let view = host.view(&sid).unwrap();
    assert!(view.queue.is_empty());
    assert!(!view.queue_paused);
    assert_eq!(view.messages.last().unwrap().raw_kind, "pending_steer");
}

#[tokio::test]
async fn codex_acp_steering_rpc_injects_immediately_and_falls_back_on_prompt_required() {
    let dir = TempDir::new().unwrap();
    let host = test_host(&dir);
    let ws = host.workspace(&dir.path().to_string_lossy()).unwrap();
    let sid = host.create(&ws.id, "acp:codex", "codex-steer").unwrap();
    let (runtime, rx) = attach_runtime(&host, &sid, Wire::Acp);
    runtime
        .acp_state()
        .unwrap()
        .supports_prompt_steer
        .store(true, std::sync::atomic::Ordering::Release);
    runtime
        .acp_state()
        .unwrap()
        .supports_steering_rpc
        .store(true, std::sync::atomic::Ordering::Release);
    host.update(&sid, Some(&runtime.instance), |v| {
        v.state = "working".into();
        v.capabilities.supports_queue = true;
        v.capabilities.supports_live_steer = true;
    });
    host.accept_prompt(&sid, json!({"queue": true, "text": "course-correct"})).unwrap();
    let item = host.view(&sid).unwrap().queue[0].clone();
    let desktop = Principal { id: "desktop".into(), desktop: true };

    // Case 1: _session/steering succeeds directly.
    let send = host.dispatch(
        &desktop,
        Command {
            request_id: "codex-steer-1".into(),
            operation: "session.queue.steer".into(),
            session_id: Some(sid.clone()),
            instance_id: None,
            payload: json!({"id": item["id"]}),
        },
    );
    let respond = async {
        tokio::task::yield_now().await;
        let req = rx.try_recv().unwrap();
        assert_eq!(req["method"], "_session/steering");
        assert_eq!(req["params"]["_meta"]["steering"]["idleBehavior"], "promptRequired");
        runtime
            .bridge
            .resolve_test(req["id"].as_str().unwrap(), Ok(json!({"outcome": "injected"})));
    };
    let (result, _) = tokio::join!(biased; send, respond);
    assert_eq!(result.unwrap(), json!({"steered": true}));
    assert!(host.view(&sid).unwrap().queue.is_empty());
    assert_eq!(host.view(&sid).unwrap().messages.last().unwrap().raw_kind, "pending_steer");

    // Case 2: _session/steering returns promptRequired -> falls back to concurrent session/prompt.
    host.accept_prompt(&sid, json!({"queue": true, "text": "fallback-steer"})).unwrap();
    let item2 = host.view(&sid).unwrap().queue[0].clone();
    let (tx_prompt, rx_prompt) = tokio::sync::oneshot::channel::<String>();
    let bridge = runtime.bridge.clone();
    std::thread::spawn(move || {
        let mut tx = Some(tx_prompt);
        while let Ok(req) = rx.recv() {
            let id = req["id"].as_str().unwrap_or("").to_string();
            let method = req["method"].as_str().unwrap_or("");
            if method == "_session/steering" {
                bridge.resolve_test(&id, Ok(json!({"outcome": "promptRequired"})));
            } else if method == "session/prompt" {
                let text = req["params"]["prompt"][0]["text"].as_str().unwrap_or("").to_string();
                if let Some(sender) = tx.take() {
                    let _ = sender.send(text);
                }
                bridge.resolve_test(&id, Ok(json!({})));
                break;
            }
        }
    });
    let res2 = host
        .dispatch(
            &desktop,
            Command {
                request_id: "codex-steer-2".into(),
                operation: "session.queue.steer".into(),
                session_id: Some(sid.clone()),
                instance_id: None,
                payload: json!({"id": item2["id"]}),
            },
        )
        .await
        .unwrap();
    assert_eq!(res2, json!({"steered": true}));
    let dispatched = tokio::time::timeout(std::time::Duration::from_secs(3), rx_prompt)
        .await
        .expect("should fall back to session/prompt")
        .unwrap();
    assert!(dispatched.contains("fallback-steer"));
}

#[tokio::test]
async fn codex_acp_queue_steer_injects_via_concurrent_prompt_when_no_rpc() {
    let dir = TempDir::new().unwrap();
    let host = test_host(&dir);
    let ws = host.workspace(&dir.path().to_string_lossy()).unwrap();
    let sid = host.create(&ws.id, "acp:codex", "codex-concurrent-steer").unwrap();
    let (runtime, rx) = attach_runtime(&host, &sid, Wire::Acp);
    runtime
        .acp_state()
        .unwrap()
        .supports_prompt_steer
        .store(true, std::sync::atomic::Ordering::Release);
    host.update(&sid, Some(&runtime.instance), |v| {
        v.state = "working".into();
        v.capabilities.supports_queue = true;
        v.capabilities.supports_live_steer = true;
    });
    host.accept_prompt(&sid, json!({"queue": true, "text": "immediate-concurrent"})).unwrap();
    let item = host.view(&sid).unwrap().queue[0].clone();
    let (tx_prompt, rx_prompt) = tokio::sync::oneshot::channel::<String>();
    let bridge = runtime.bridge.clone();
    std::thread::spawn(move || {
        while let Ok(req) = rx.recv() {
            if req["method"] == "session/prompt" {
                let text = req["params"]["prompt"][0]["text"].as_str().unwrap_or("").to_string();
                let _ = tx_prompt.send(text);
                bridge.resolve_test(req["id"].as_str().unwrap(), Ok(json!({})));
                break;
            }
        }
    });
    let desktop = Principal { id: "desktop".into(), desktop: true };
    let res = host
        .dispatch(
            &desktop,
            Command {
                request_id: "codex-concurrent".into(),
                operation: "session.queue.steer".into(),
                session_id: Some(sid.clone()),
                instance_id: None,
                payload: json!({"id": item["id"]}),
            },
        )
        .await
        .unwrap();
    assert_eq!(res, json!({"steered": true}));
    let dispatched = tokio::time::timeout(std::time::Duration::from_secs(3), rx_prompt)
        .await
        .expect("should immediately dispatch concurrent session/prompt")
        .unwrap();
    assert!(dispatched.contains("immediate-concurrent"));
    assert!(host.view(&sid).unwrap().queue.is_empty());
}

#[tokio::test]
async fn pi_auto_compaction_defers_settlement_until_compaction_end_then_drains_queue() {
    let dir = TempDir::new().expect("tmp");
    let host = test_host(&dir);
    let ws_dir = dir.path().join("repo");
    std::fs::create_dir_all(&ws_dir).unwrap();
    let ws = host.workspace(&ws_dir.to_string_lossy()).unwrap();
    let sid = host.create(&ws.id, "pi", "auto-compact-queue").unwrap();
    let (runtime, rx) = attach_runtime(&host, &sid, Wire::Pi);

    let model = json!({"provider": "openai", "id": "gpt-5", "name": "GPT-5"});
    host.update(&sid, Some(&runtime.instance), |v| {
        v.state = "working".into();
        v.model = Some(model.clone());
        v.active_model = Some(model.clone());
        v.runtime_models = vec![model.clone()];
        v.models = vec![model.clone()];
        v.capabilities.supports_queue = true;
    });

    let responder = runtime.bridge.clone();
    let (tx_prompt, rx_prompt) = tokio::sync::oneshot::channel::<String>();
    std::thread::spawn(move || {
        let mut tx_prompt = Some(tx_prompt);
        while let Ok(req) = rx.recv() {
            let req_id = req["id"].as_str().unwrap_or("").to_string();
            let method = req["type"].as_str().unwrap_or("");
            if method == "prompt" {
                let msg = req["message"].as_str().unwrap_or("").to_string();
                responder.resolve_test(&req_id, Ok(json!({"disposition": "handled"})));
                if let Some(tx) = tx_prompt.take() {
                    let _ = tx.send(msg);
                }
            } else {
                responder.resolve_test(&req_id, Ok(json!({})));
            }
        }
    });

    host.handle_frame(&sid, &runtime, json!({"type": "agent_start"}));
    host.handle_frame(&sid, &runtime, json!({"type": "auto_compaction_start"}));
    assert_eq!(host.view(&sid).unwrap().state, "compacting");

    host.accept_prompt(&sid, json!({"text": "after-auto-compact", "queue": true}))
        .unwrap();
    assert_eq!(host.view(&sid).unwrap().queue.len(), 1);

    // If agent_settled arrives while compaction is still active, stay in compacting state.
    host.handle_frame(&sid, &runtime, json!({"type": "agent_settled", "aborted": false}));
    assert_eq!(host.view(&sid).unwrap().state, "compacting");

    // Once auto_compaction_end arrives, transition to idle and auto-drain the queue.
    host.handle_frame(&sid, &runtime, json!({"type": "auto_compaction_end"}));
    let dispatched = tokio::time::timeout(std::time::Duration::from_secs(3), rx_prompt)
        .await
        .expect("queued prompt should auto-dispatch after auto_compaction_end")
        .expect("prompt text");
    assert!(
        dispatched.starts_with("after-auto-compact"),
        "got: {dispatched}"
    );
}

#[test]
fn code_only_pairing_and_manual_device_token_work_without_nonce() {
    let dir = TempDir::new().unwrap();
    let host = test_host(&dir);
    let mut events = host.events.subscribe();

    // 1. Code-only pairing (empty nonce) succeeds when desktop approval is granted,
    // while mismatched non-empty nonce is still rejected.
    lock(&host.auth).challenge = Some(crate::agent_host::auth::PairingChallenge {
        nonce: "secret-nonce".into(),
        code: "123456".into(),
        expires: crate::agent_host::protocol::now() + 300,
        attempts: 0,
    });
    let claim_secret = "b".repeat(32);
    assert!(host
        .request_device(
            "100.64.0.20",
            json!({
                "nonce": "wrong-nonce",
                "code": "123456",
                "claimSecret": claim_secret,
                "deviceName": "Remote Browser",
            }),
        )
        .is_err());

    let requested = host
        .request_device(
            "100.64.0.20",
            json!({
                "nonce": "",
                "code": "123456",
                "claimSecret": claim_secret,
                "deviceName": "Remote Browser",
            }),
        )
        .unwrap();
    let request_id = requested["requestId"].as_str().unwrap().to_string();
    host.decide_device(&request_id, true).unwrap();
    let claimed = host
        .claim_device(
            "100.64.0.20",
            json!({
                "requestId": request_id,
                "claimSecret": claim_secret,
            }),
        )
        .unwrap();
    let paired_token = claimed["token"].as_str().unwrap().to_string();
    assert!(host.authenticate(&paired_token).is_some());

    // 2. Manual token creation issues a valid device token and emits host.devices.changed.
    while events.try_recv().is_ok() {}
    let issued = host.create_device_token("Workstation").unwrap();
    let manual_id = issued["deviceId"].as_str().unwrap().to_string();
    let manual_token = issued["token"].as_str().unwrap().to_string();
    assert_eq!(issued["name"], "Workstation");
    assert!(host.authenticate(&manual_token).is_some());

    let ev = events.try_recv().unwrap();
    assert_eq!(ev.kind, "host.devices.changed");

    lock(&host.store).revoke_device(&manual_id).unwrap();
    assert!(host.authenticate(&manual_token).is_none());
}

#[tokio::test]
async fn remote_config_persists_across_host_reopen_and_resets_via_command() {
    let dir = TempDir::new().unwrap();
    let desktop = Principal {
        id: "desktop".into(),
        desktop: true,
    };
    {
        let host = test_host(&dir);
        let status = host
            .dispatch(
                &desktop,
                Command {
                    request_id: "cfg-set".into(),
                    operation: "host.remote.config.set".into(),
                    session_id: None,
                    instance_id: None,
                    payload: json!({
                        "autoStart": true,
                        "port": 7444,
                        "bindMode": "all",
                        "tailscaleSso": false,
                    }),
                },
            )
            .await
            .unwrap();
        assert_eq!(status["autoStart"], true);
        assert_eq!(status["configuredPort"], 7444);
        assert_eq!(status["bindMode"], "all");
        assert_eq!(status["tailscaleSso"], false);
    }

    // Reopen Host against the same sqlite directory and verify config persists.
    let reopened = test_host(&dir);
    let loaded = reopened.remote_config();
    assert!(loaded.auto_start);
    assert_eq!(loaded.port, 7444);
    assert_eq!(loaded.bind_mode, "all");
    assert!(!loaded.tailscale_sso);

    // Reset restores defaults.
    let reset_status = reopened
        .dispatch(
            &desktop,
            Command {
                request_id: "cfg-reset".into(),
                operation: "host.remote.reset".into(),
                session_id: None,
                instance_id: None,
                payload: json!({}),
            },
        )
        .await
        .unwrap();
    assert_eq!(reset_status["enabled"], false);
    assert_eq!(reset_status["autoStart"], false);
    assert_eq!(reset_status["configuredPort"], 7331);
    assert_eq!(reset_status["bindMode"], "tailscale");
    assert_eq!(reset_status["tailscaleSso"], true);
}

#[tokio::test]
async fn workspace_remove_preserves_metadata_recovers_pi_rust_across_deployments_and_delete_hides_uniformly() {
    let tmp = TempDir::new().unwrap();
    let repo = tmp.path().join("example-project");
    std::fs::create_dir_all(&repo).unwrap();

    let installed_dir = tmp.path().join("app.teague.codev");
    let portable_dir = tmp.path().join("app.teague.codev.portable");
    std::fs::create_dir_all(&installed_dir).unwrap();
    std::fs::create_dir_all(&portable_dir).unwrap();

    let desktop = Principal {
        id: "desktop".into(),
        desktop: true,
    };

    // 1. Create a pi-rust session with physical archive + custom metadata in installed deployment.
    let sid = uuid::Uuid::new_v4().to_string();
    let jsonl_path;
    {
        let installed = Host::open(installed_dir.clone(), tmp.path().join("web")).unwrap();
        let ws = installed.workspace(&repo.to_string_lossy()).unwrap();

        let sdir = installed_dir
            .join("agent-runtimes/pi-rust/sessions")
            .join(&sid);
        std::fs::create_dir_all(&sdir).unwrap();
        jsonl_path = sdir.join(format!("2026-12-05T16-04-46-000Z_{sid}.jsonl"));
        let lines = [
            json!({"type":"session","id":sid,"cwd":repo}),
            json!({"type":"message","message":{"role":"user","content":"长程对话","timestamp":1_700_000_000_000_u64}}),
            json!({"type":"message","message":{"role":"assistant","content":[{"type":"text","text":"收到"}],"timestamp":1_700_000_010_000_u64}}),
        ];
        std::fs::write(
            &jsonl_path,
            lines.iter().map(serde_json::Value::to_string).collect::<Vec<_>>().join("\n"),
        )
        .unwrap();

        let binding = SessionBinding {
            id: sid.clone(),
            workspace_id: ws.id.clone(),
            harness_id: crate::agent_host::pi_rust_install::ID.into(),
            title: "长程 Pi-Rust 对话".into(),
            title_is_placeholder: false,
            updated_at: 1_700_000_010,
            archived: false,
            pinned: true,
            read_only: false,
            imported: false,
            temporary: false,
            native_session_id: Some(sid.clone()),
            native_session_path: Some(crate::agent_host::metadata::display_path(&jsonl_path)),
            preferences: SessionPreferences::default(),
            subagent: None,
            tmp_fork: None,
        };
        lock(&installed.store).save_session(&binding).unwrap();
        lock(&installed.state)
            .sessions
            .insert(sid.clone(), SessionView::new(binding));

        // Removing the workspace unmounts it from snapshot & memory without deleting metadata or files.
        installed
            .dispatch(
                &desktop,
                Command {
                    request_id: "ws-rm".into(),
                    operation: "workspace.remove".into(),
                    session_id: None,
                    instance_id: None,
                    payload: json!({ "workspaceId": ws.id }),
                },
            )
            .await
            .unwrap();
        assert!(installed.snapshot()["sessions"].as_array().unwrap().is_empty());
        assert!(jsonl_path.is_file(), "physical session file must never be deleted");
    }

    // Reopening after workspace.remove must NOT resurrect orphaned sessions while unmounted.
    {
        let reopened = Host::open(installed_dir.clone(), tmp.path().join("web")).unwrap();
        assert!(reopened.snapshot()["sessions"].as_array().unwrap().is_empty());

        // Re-adding the workspace restores preserved custom title, pin, and binding immediately.
        reopened
            .dispatch(
                &desktop,
                Command {
                    request_id: "ws-add".into(),
                    operation: "workspace.add".into(),
                    session_id: None,
                    instance_id: None,
                    payload: json!({ "cwd": repo.to_string_lossy() }),
                },
            )
            .await
            .unwrap();
        let restored = reopened.view(&sid).expect("pi-rust session restored");
        assert_eq!(restored.binding.title, "长程 Pi-Rust 对话");
        assert!(restored.binding.pinned);
    }

    // 2. Portable/dev deployment shares native discovery with installed deployment.
    let portable = Host::open(portable_dir.clone(), tmp.path().join("web")).unwrap();
    let portable_ws = portable.workspace(&repo.to_string_lossy()).unwrap();
    portable.refresh_native_history().await.unwrap();
    let discovered = portable
        .view(&sid)
        .expect("portable deployment should see installed pi-rust session");
    assert_eq!(discovered.binding.workspace_id, portable_ws.id);
    assert_eq!(discovered.binding.harness_id, "pi-rust");
    let recovered = crate::agent_host::pi_rust::recover(
        &portable_dir,
        &discovered.binding,
        &repo.to_string_lossy(),
    )
    .unwrap();
    assert!(recovered.is_some());

    // 3. Explicitly deleting a single non-imported session hides it uniformly without touching files.
    portable
        .dispatch(
            &desktop,
            Command {
                request_id: "sess-del".into(),
                operation: "session.delete".into(),
                session_id: Some(sid.clone()),
                instance_id: None,
                payload: json!({}),
            },
        )
        .await
        .unwrap();
    assert!(jsonl_path.is_file());
    portable.refresh_native_history().await.unwrap();
    assert!(portable.view(&sid).is_err());
}

#[tokio::test]
async fn remote_device_defaults_to_full_write_including_pi_rust_and_respects_read_only_toggle() {
    let dir = TempDir::new().expect("tmp");
    let host = test_host(&dir);
    let repo = dir.path().join("repo");
    std::fs::create_dir_all(&repo).unwrap();

    let desktop = Principal {
        id: "desktop".into(),
        desktop: true,
    };
    let remote = Principal {
        id: "dev-phone-1".into(),
        desktop: false,
    };

    // 1. Trusted remote device defaults to full write permission (not in remoteReadOnlyDevices).
    assert!(host.require_device_write(&remote).is_ok());
    assert!(host.require_vcs_write(&remote).is_ok());

    // 2. Remote device can add workspace, attempt pi-rust session creation without desktop-only error,
    //    and open/rename/delete a pi-rust session (full write by default).
    let ws = host
        .dispatch(
            &remote,
            Command {
                request_id: "r-ws-add".into(),
                operation: "workspace.add".into(),
                session_id: None,
                instance_id: None,
                payload: json!({ "cwd": repo.to_string_lossy() }),
            },
        )
        .await
        .unwrap();
    let ws_id = ws["id"].as_str().unwrap().to_string();

    // Creating a pi-rust session from remote is no longer blocked by require_desktop();
    // when the binary is absent in the temp dir it reaches the normal installer check instead.
    let create_err = host
        .dispatch(
            &remote,
            Command {
                request_id: "r-pi-rust-create".into(),
                operation: "session.create".into(),
                session_id: None,
                instance_id: None,
                payload: json!({
                    "workspaceId": ws_id,
                    "harnessId": "pi-rust",
                    "title": "Remote Pi Rust",
                    "connect": false,
                }),
            },
        )
        .await
        .unwrap_err();
    assert!(
        !create_err.contains("桌面") && !create_err.contains("只读"),
        "remote pi-rust session.create must not be blocked by desktop-only or read-only gate: {create_err}"
    );

    // Seed an existing pi-rust session binding (as if installed & created on host) and verify full remote R/W.
    let sid = "pi-rust-remote-rw-1".to_string();
    let binding = SessionBinding {
        id: sid.clone(),
        workspace_id: ws_id.clone(),
        harness_id: crate::agent_host::pi_rust_install::ID.into(),
        title: "Remote Pi Rust".into(),
        title_is_placeholder: false,
        updated_at: 1_700_000_010,
        archived: false,
        pinned: false,
        read_only: false,
        imported: false,
        temporary: false,
        native_session_id: None,
        native_session_path: None,
        preferences: SessionPreferences::default(),
        subagent: None,
        tmp_fork: None,
    };
    lock(&host.store).save_session(&binding).unwrap();
    lock(&host.state)
        .sessions
        .insert(sid.clone(), SessionView::new(binding));

    let opened = host
        .dispatch(
            &remote,
            Command {
                request_id: "r-pi-rust-open".into(),
                operation: "session.open".into(),
                session_id: Some(sid.clone()),
                instance_id: None,
                payload: json!({ "loadHistory": false }),
            },
        )
        .await
        .unwrap();
    assert_eq!(opened["readOnly"], json!(false));

    let renamed = host
        .dispatch(
            &remote,
            Command {
                request_id: "r-pi-rust-rename".into(),
                operation: "session.rename".into(),
                session_id: Some(sid.clone()),
                instance_id: None,
                payload: json!({ "title": "Renamed From Remote" }),
            },
        )
        .await
        .unwrap();
    assert_eq!(renamed["title"], json!("Renamed From Remote"));

    // 3. Desktop marks the remote device as read-only via host.device.write(enabled: false).
    let res = host
        .dispatch(
            &desktop,
            Command {
                request_id: "d-ro-on".into(),
                operation: "host.device.write".into(),
                session_id: None,
                instance_id: None,
                payload: json!({ "id": remote.id, "enabled": false }),
            },
        )
        .await
        .unwrap();
    assert_eq!(res["remoteReadOnlyDevices"], json!(["dev-phone-1"]));
    assert!(host.require_device_write(&remote).is_err());
    assert!(host.require_vcs_write(&remote).is_err());

    // Projected snapshot & session.open now mark readOnly: true for this device.
    let ro_snap = host.snapshot_for(&remote);
    assert_eq!(ro_snap["sessions"][0]["readOnly"], json!(true));
    let ro_open = host
        .dispatch(
            &remote,
            Command {
                request_id: "r-ro-open".into(),
                operation: "session.open".into(),
                session_id: Some(sid.clone()),
                instance_id: None,
                payload: json!({ "loadHistory": false }),
            },
        )
        .await
        .unwrap();
    assert_eq!(ro_open["readOnly"], json!(true));

    // Write operations from read-only device are blocked.
    let err = host
        .dispatch(
            &remote,
            Command {
                request_id: "r-ro-rename".into(),
                operation: "session.rename".into(),
                session_id: Some(sid.clone()),
                instance_id: None,
                payload: json!({ "title": "Should Fail" }),
            },
        )
        .await
        .unwrap_err();
    assert!(err.contains("只读"), "unexpected err: {err}");

    let ws_err = host
        .dispatch(
            &remote,
            Command {
                request_id: "r-ro-ws-rm".into(),
                operation: "workspace.remove".into(),
                session_id: None,
                instance_id: None,
                payload: json!({ "workspaceId": ws_id }),
            },
        )
        .await
        .unwrap_err();
    assert!(ws_err.contains("只读"), "unexpected err: {ws_err}");

    // 4. Desktop restores write permission; remote device can delete the session again.
    let res = host
        .dispatch(
            &desktop,
            Command {
                request_id: "d-ro-off".into(),
                operation: "host.device.write".into(),
                session_id: None,
                instance_id: None,
                payload: json!({ "id": remote.id, "enabled": true }),
            },
        )
        .await
        .unwrap();
    assert_eq!(res["remoteReadOnlyDevices"], json!([]));

    let deleted = host
        .dispatch(
            &remote,
            Command {
                request_id: "r-pi-rust-delete".into(),
                operation: "session.delete".into(),
                session_id: Some(sid.clone()),
                instance_id: None,
                payload: json!({}),
            },
        )
        .await
        .unwrap();
    assert_eq!(deleted["deleted"], json!(true));

    // 5. Remote device can read quickHarnesses configured by desktop (e.g. including pi-rust).
    host.dispatch(
        &desktop,
        Command {
            request_id: "d-quick-set".into(),
            operation: "host.quick_harnesses.set".into(),
            session_id: None,
            instance_id: None,
            payload: json!({ "harnessIds": ["pi", "pi-rust", "acp:codex"] }),
        },
    )
    .await
    .unwrap();
    let quick = host
        .dispatch(
            &remote,
            Command {
                request_id: "r-quick-get".into(),
                operation: "host.quick_harnesses.get".into(),
                session_id: None,
                instance_id: None,
                payload: json!({}),
            },
        )
        .await
        .unwrap();
    assert_eq!(quick, json!(["pi", "pi-rust", "acp:codex"]));
}






#[tokio::test]
async fn read_only_remote_device_cannot_call_fs_roots_or_browse_dir() {
    let dir = TempDir::new().expect("tmp");
    let host = test_host(&dir);
    let remote = Principal {
        id: "dev-readonly-fs".into(),
        desktop: false,
    };
    host.set_device_write(&remote.id, false).expect("set read-only");
    assert!(host.is_device_read_only(&remote));

    let roots_err = host
        .dispatch(
            &remote,
            Command {
                request_id: "req-fs-roots-ro".into(),
                operation: "fs.roots".into(),
                session_id: None,
                instance_id: None,
                payload: json!({}),
            },
        )
        .await
        .expect_err("read-only device must not enumerate host fs.roots");
    assert!(roots_err.contains("只读"));

    let browse_err = host
        .dispatch(
            &remote,
            Command {
                request_id: "req-fs-browse-ro".into(),
                operation: "fs.browseDir".into(),
                session_id: None,
                instance_id: None,
                payload: json!({ "path": dir.path().to_string_lossy() }),
            },
        )
        .await
        .expect_err("read-only device must not browse host directories");
    assert!(browse_err.contains("只读"));
}
