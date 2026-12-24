use super::*;

#[test]
fn custom_codex_command_is_not_overridden_and_defaults_have_capabilities() {
    let defaults = registry::defaults();
    let pi = defaults.iter().find(|d| d.id == "pi").unwrap();
    assert!(pi.capabilities.supports_fork);
    assert!(pi.capabilities.supports_compaction);

    let custom_codex = HarnessDescriptor {
        id: "acp:codex".into(),
        display_name: "Custom Codex".into(),
        kind: "acp".into(),
        command: "nonexistent-custom-codex-bin".into(),
        args: vec!["--acp".into()],
        installed: false,
        capabilities: Capabilities::default(),
    };
    let res = registry::launch(&custom_codex);
    assert!(res.is_err(), "custom acp:codex command must not silently fall back to managed_codex()");
}

#[tokio::test]
async fn phase3_and_4_queue_policy_diagnose_and_delete_work() {
    let dir = TempDir::new().expect("tmp");
    let host = test_host(&dir);
    let ws_dir = dir.path().join("repo");
    std::fs::create_dir_all(&ws_dir).unwrap();
    let ws = host.workspace(&ws_dir.to_string_lossy()).unwrap();
    let sid = host.create(&ws.id, "pi", "demo").unwrap();
    let (_runtime, _rx) = attach_runtime(&host, &sid, Wire::Pi);

    host.update(&sid, None, |v| {
        v.state = "working".into();
        v.capabilities.supports_queue = true;
    });
    let desktop = Principal { id: "desktop".into(), desktop: true };

    // Enqueue 2 items and manipulate via queue commands
    host.accept_prompt(&sid, json!({ "text": "first", "queue": true })).unwrap();
    host.accept_prompt(&sid, json!({ "text": "second", "queue": true })).unwrap();
    assert_eq!(host.view(&sid).unwrap().queue.len(), 2);

    host.dispatch(
        &desktop,
        Command {
            request_id: "q-upd".into(),
            operation: "session.queue.update".into(),
            session_id: Some(sid.clone()),
            instance_id: None,
            payload: json!({ "index": 1, "text": "second-edited" }),
        },
    )
    .await
    .unwrap();
    host.dispatch(
        &desktop,
        Command {
            request_id: "q-move".into(),
            operation: "session.queue.move".into(),
            session_id: Some(sid.clone()),
            instance_id: None,
            payload: json!({ "from": 1, "to": 0 }),
        },
    )
    .await
    .unwrap();
    let view = host.view(&sid).unwrap();
    assert_eq!(view.queue[0]["text"], json!("second-edited"));

    host.dispatch(
        &desktop,
        Command {
            request_id: "q-del".into(),
            operation: "session.queue.remove".into(),
            session_id: Some(sid.clone()),
            instance_id: None,
            payload: json!({ "index": 0 }),
        },
    )
    .await
    .unwrap();
    assert_eq!(host.view(&sid).unwrap().queue.len(), 1);

    // Host tools policy set & get
    host.dispatch(
        &desktop,
        Command {
            request_id: "pol-set".into(),
            operation: "host.policy.set".into(),
            session_id: None,
            instance_id: None,
            payload: json!({ "harnessId": "acp:codex", "read": "allow", "write": "deny" }),
        },
    )
    .await
    .unwrap();
    assert_eq!(host.host_tools_policy("acp:codex").write, "deny");

    host.dispatch(
        &desktop,
        Command {
            request_id: "pol-set-2".into(),
            operation: "host.policy.set".into(),
            session_id: None,
            instance_id: None,
            payload: json!({
                "harnessId": "acp:antigravity",
                "permission": "allow_all",
                "allowOutsideWorkspace": true
            }),
        },
    )
    .await
    .unwrap();
    let agy_pol = host.host_tools_policy("acp:antigravity");
    assert_eq!(agy_pol.permission, "allow_all");
    assert!(agy_pol.allow_outside_workspace);
    assert_eq!(agy_pol.write, "allow");

    // Diagnose returns structured verdict entries for built-ins
    let diag = host
        .dispatch(
            &desktop,
            Command {
                request_id: "diag-1".into(),
                operation: "harness.diagnose".into(),
                session_id: None,
                instance_id: None,
                payload: json!({}),
            },
        )
        .await
        .unwrap();
    let items = diag["items"].as_array().unwrap();
    assert!(items.iter().any(|item| item["id"] == "pi"));
    assert!(items.iter().any(|item| item["id"] == "acp:codex"));
    let agy_diag = items
        .iter()
        .find(|item| item["id"] == "acp:antigravity")
        .unwrap();
    assert!(
        agy_diag["hints"]
            .as_array()
            .unwrap()
            .iter()
            .all(|h| !h.as_str().unwrap_or_default().contains("Google 登录"))
    );

    // Custom harness save & delete
    host.dispatch(
        &desktop,
        Command {
            request_id: "h-save".into(),
            operation: "harness.save".into(),
            session_id: None,
            instance_id: None,
            payload: json!({
                "id": "acp:custom-test1",
                "displayName": "TestACP",
                "kind": "acp",
                "command": "echo",
                "args": []
            }),
        },
    )
    .await
    .unwrap();
    assert!(host.harnesses().iter().any(|h| h.id == "acp:custom-test1"));
    host.dispatch(
        &desktop,
        Command {
            request_id: "h-del".into(),
            operation: "harness.delete".into(),
            session_id: None,
            instance_id: None,
            payload: json!({ "id": "acp:custom-test1" }),
        },
    )
    .await
    .unwrap();
    assert!(!host.harnesses().iter().any(|h| h.id == "acp:custom-test1"));
}

#[tokio::test]
async fn deferred_busy_config_applies_before_next_turn_and_history_replay_omits_fake_clock() {
    let dir = TempDir::new().expect("tmp");
    let host = test_host(&dir);
    let ws_dir = dir.path().join("repo");
    std::fs::create_dir_all(&ws_dir).unwrap();
    let ws = host.workspace(&ws_dir.to_string_lossy()).unwrap();
    let sid = host.create(&ws.id, "acp:antigravity", "agy").unwrap();
    let (runtime, rx) = attach_runtime(&host, &sid, Wire::Acp);

    // 1. Replaying history sets created_at = 0 when explicit timestamp is absent.
    runtime.loading_history.store(true, std::sync::atomic::Ordering::Release);
    host.handle_acp_frame(
        &sid,
        &runtime,
        json!({"method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"hist"}}}}),
    );
    assert_eq!(host.view(&sid).unwrap().messages.last().unwrap().created_at, 0);
    runtime.loading_history.store(false, std::sync::atomic::Ordering::Release);

    // 2. While busy, config changes defer cleanly, update view immediately, and flush in model->thinking->config order.
    host.update(&sid, Some(&runtime.instance), |v| {
        v.state = "working".into();
        v.models = vec![
            json!({"id":"m1","provider":"acp:antigravity","name":"M1"}),
            json!({"id":"m2","provider":"acp:antigravity","name":"M2"}),
        ];
        v.config_options = vec![
            json!({"id":"model","name":"Model","category":"model","type":"select","currentValue":"m1","options":[{"value":"m1"},{"value":"m2"}]}),
            json!({"id":"thought_level","name":"Thinking","category":"thought_level","type":"select","currentValue":"low","options":[{"value":"low"},{"value":"high"}]}),
            json!({"id":"$mode","name":"Mode","category":"mode","type":"select","currentValue":"default","options":[{"value":"default"},{"value":"auto"}]}),
        ];
    });
    let desktop = Principal { id: "desktop".into(), desktop: true };
    let r1 = host.dispatch(&desktop, Command {
        request_id: "cfg-mode".into(),
        operation: "session.config".into(),
        session_id: Some(sid.clone()),
        instance_id: None,
        payload: json!({"configId":"$mode","value":"auto"}),
    }).await.unwrap();
    assert_eq!(r1["deferred"], json!(true));
    let r2 = host.dispatch(&desktop, Command {
        request_id: "cfg-think".into(),
        operation: "session.thinking".into(),
        session_id: Some(sid.clone()),
        instance_id: None,
        payload: json!({"level":"high"}),
    }).await.unwrap();
    assert_eq!(r2["deferred"], json!(true));
    let r3 = host.dispatch(&desktop, Command {
        request_id: "cfg-model".into(),
        operation: "session.model".into(),
        session_id: Some(sid.clone()),
        instance_id: None,
        payload: json!({"provider":"acp:antigravity","modelId":"m2"}),
    }).await.unwrap();
    assert_eq!(r3["deferred"], json!(true));

    // View updated optimistically and nothing sent over wire mid-turn
    let busy_view = host.view(&sid).unwrap();
    assert_eq!(busy_view.model.as_ref().unwrap()["id"], json!("m2"));
    assert_eq!(busy_view.thinking_level, "high");
    assert_eq!(busy_view.config_options[2]["currentValue"], json!("auto"));
    assert!(rx.try_recv().is_err());

    // Simulate responder for the 3 RPC requests when pending config flushes
    let responder_bridge = runtime.bridge.clone();
    let applied_order = Arc::new(Mutex::new(Vec::<String>::new()));
    let order_ref = applied_order.clone();
    std::thread::spawn(move || {
        for _ in 0..3 {
            let Ok(req) = rx.recv() else { break };
            let req_id = req["id"].as_str().unwrap().to_string();
            let method = req["method"].as_str().unwrap().to_string();
            let key = if method == "session/set_mode" {
                req["params"]["modeId"].as_str().unwrap().to_string()
            } else {
                format!("{}:{}", req["params"]["configId"].as_str().unwrap(), req["params"]["value"].as_str().unwrap())
            };
            lock(&order_ref).push(key.clone());
            responder_bridge.resolve_test(&req_id, Ok(json!({"applied": key})));
        }
    });

    host.update(&sid, Some(&runtime.instance), |v| v.state = "idle".into());
    host.apply_pending_config(&sid, &runtime).await.unwrap();
    assert!(lock(&runtime.pending_config).is_empty());
    assert_eq!(
        *lock(&applied_order),
        vec!["model:m2", "thought_level:high", "auto"]
    );

    // 3. Reopening Host from SQLite preserves per-session and per-harness preferences.
    drop(runtime);
    drop(host);
    let reopened = test_host(&dir);
    let persisted = reopened.view(&sid).unwrap().binding.preferences;
    assert_eq!(persisted.model_id.as_deref(), Some("m2"));
    assert_eq!(persisted.thinking_level.as_deref(), Some("high"));
    assert_eq!(persisted.configs.get("$mode").map(String::as_str), Some("auto"));
    let h_prefs = reopened.harness_preferences("acp:antigravity");
    assert_eq!(h_prefs.model_id.as_deref(), Some("m2"));
    assert_eq!(h_prefs.thinking_level.as_deref(), Some("high"));
    assert_eq!(h_prefs.configs.get("$mode").map(String::as_str), Some("auto"));
}

#[test]
fn codex_default_session_exposes_thinking_levels_when_config_omits_thought_level() {
    let dir = TempDir::new().unwrap();
    let host = test_host(&dir);
    let ws = host.workspace(&dir.path().to_string_lossy()).unwrap();
    let sid = host.create(&ws.id, "acp:codex", "Codex Thinking Test").unwrap();

    host.update(&sid, None, |v| {
        crate::agent_host::acp::apply_session_for_test(
            v,
            &json!({
                "sessionId": "native-codex-1",
                "models": {
                    "currentModelId": "custom-relay-model/high",
                    "availableModels": [
                        { "modelId": "gpt-5.3-codex/low", "name": "5.3 Codex (low)" },
                        { "modelId": "gpt-5.3-codex/medium", "name": "5.3 Codex (medium)" },
                        { "modelId": "gpt-5.3-codex/high", "name": "5.3 Codex (high)" },
                        { "modelId": "gpt-5.3-codex/xhigh", "name": "5.3 Codex (xhigh)" }
                    ]
                },
                "configOptions": [
                    {
                        "id": "model",
                        "name": "Model",
                        "category": "model",
                        "type": "select",
                        "currentValue": "custom-relay-model",
                        "options": [{ "value": "gpt-5.3-codex", "name": "5.3 Codex" }]
                    }
                ]
            }),
        );
    });

    let view = host.view(&sid).unwrap();
    assert!(view.capabilities.supports_thinking);
    assert_eq!(
        view.thinking_levels,
        vec!["low", "medium", "high", "xhigh"]
    );
    assert_eq!(view.thinking_level, "high");
    let setting = crate::agent_host::coordinator::Host::acp_setting_kind_for_test(
        &view,
        "session.thinking",
        &json!({ "level": "xhigh" }),
    )
    .unwrap();
    assert_eq!(setting, ("__thinking_fallback__".into(), "xhigh".into()));
}

#[tokio::test]
async fn agy_gateway_session_exposes_display_names_and_thinking_levels() {
    let dir = TempDir::new().unwrap();
    let host = test_host(&dir);
    let ws = host.workspace(&dir.path().to_string_lossy()).unwrap();
    let sid = host.create(&ws.id, "acp:antigravity", "Agy Gateway Test").unwrap();
    let (runtime, _rx) = attach_runtime(&host, &sid, Wire::Acp);

    host.update(&sid, Some(&runtime.instance), |v| {
        crate::agent_host::acp::apply_session_for_test(
            v,
            &json!({
                "sessionId": "native-agy-1",
                "models": {
                    "currentModelId": "gemini-4-hydrogen-GLOBALAI_GEMINI",
                    "availableModels": [
                        { "modelId": "gemini-4-hydrogen-GLOBALAI_GEMINI", "name": "gemini-4-hydrogen-GLOBALAI_GEMINI" }
                    ]
                },
                "configOptions": [
                    {
                        "id": "model",
                        "name": "Model",
                        "category": "model",
                        "type": "select",
                        "currentValue": "gemini-4-hydrogen-GLOBALAI_GEMINI",
                        "options": [{ "value": "gemini-4-hydrogen-GLOBALAI_GEMINI", "name": "gemini-4-hydrogen-GLOBALAI_GEMINI" }]
                    }
                ]
            }),
        );
    });

    let view = host.view(&sid).unwrap();
    assert!(view.capabilities.supports_thinking);
    assert_eq!(view.thinking_levels, vec!["low", "medium", "high", "xhigh"]);
    assert_eq!(view.thinking_level, "medium");
    assert_eq!(view.models[0]["id"], "gemini-4-hydrogen-GLOBALAI_GEMINI");
    assert_eq!(view.models[0]["name"], "Gemini 4 Hydrogen");
    assert_eq!(view.model.as_ref().unwrap()["name"], "Gemini 4 Hydrogen");

    let desktop = Principal { id: "desktop".into(), desktop: true };
    host.dispatch(
        &desktop,
        Command {
            request_id: "agy-think-1".into(),
            operation: "session.thinking".into(),
            session_id: Some(sid.clone()),
            instance_id: None,
            payload: json!({ "level": "high" }),
        },
    )
    .await
    .unwrap();
    assert_eq!(host.view(&sid).unwrap().thinking_level, "high");
    assert_eq!(
        host.view(&sid).unwrap().binding.preferences.thinking_level.as_deref(),
        Some("high")
    );
}

#[tokio::test]
async fn prompt_and_turn_finished_do_not_block_on_git_and_deque_immediately() {
    let dir = TempDir::new().expect("tmp");
    let host = test_host(&dir);
    let ws_dir = dir.path().join("repo");
    std::fs::create_dir_all(&ws_dir).unwrap();
    let ws = host.workspace(&ws_dir.to_string_lossy()).unwrap();
    let sid = host.create(&ws.id, "pi", "fast-turn").unwrap();
    let (runtime, rx) = attach_runtime(&host, &sid, Wire::Pi);

    let desktop = Principal { id: "desktop".into(), desktop: true };
    host.dispatch(
        &desktop,
        Command {
            request_id: "git-bg-off".into(),
            operation: "host.policy.set".into(),
            session_id: None,
            instance_id: None,
            payload: json!({ "gitUiEnabled": false }),
        },
    )
    .await
    .unwrap();
    assert!(!host.vcs_background_enabled());

    host.update(&sid, Some(&runtime.instance), |v| {
        v.state = "working".into();
        v.capabilities.supports_queue = true;
    });
    host.accept_prompt(&sid, json!({ "text": "queued-next", "queue": true }))
        .unwrap();
    assert_eq!(host.view(&sid).unwrap().queue.len(), 1);

    let responder_bridge = runtime.bridge.clone();
    let saw_prompt = Arc::new(AtomicBool::new(false));
    let saw_prompt_ref = saw_prompt.clone();
    let (tx_prompt, rx_prompt) = tokio::sync::oneshot::channel::<()>();
    std::thread::spawn(move || {
        let mut tx_prompt = Some(tx_prompt);
        while let Ok(req) = rx.recv() {
            let req_id = req["id"].as_str().unwrap_or("").to_string();
            let method = req["type"]
                .as_str()
                .or_else(|| req["method"].as_str())
                .unwrap_or("")
                .to_string();
            if method == "get_state" {
                responder_bridge.resolve_test(&req_id, Ok(json!({"isStreaming": false})));
            } else if method == "get_available_models" {
                responder_bridge.resolve_test(&req_id, Ok(json!({"models": []})));
            } else if method == "get_available_thinking_levels" {
                responder_bridge.resolve_test(&req_id, Ok(json!({"levels": []})));
            } else if method == "get_commands" {
                responder_bridge.resolve_test(&req_id, Ok(json!({"commands": []})));
            } else if method == "get_messages" {
                responder_bridge.resolve_test(&req_id, Ok(json!({"messages": []})));
            } else if method == "prompt" {
                saw_prompt_ref.store(true, std::sync::atomic::Ordering::Release);
                responder_bridge.resolve_test(&req_id, Ok(json!({"disposition": "handled"})));
                if let Some(tx) = tx_prompt.take() {
                    let _ = tx.send(());
                }
            } else {
                responder_bridge.resolve_test(&req_id, Ok(json!({})));
            }
        }
    });

    host.update(&sid, Some(&runtime.instance), |v| {
        v.state = "idle".into();
    });
    host.turn_finished(&sid, &runtime);
    tokio::time::timeout(std::time::Duration::from_secs(3), rx_prompt)
        .await
        .expect("queued prompt should dispatch quickly")
        .expect("prompt signal");
    assert!(saw_prompt.load(std::sync::atomic::Ordering::Acquire));

    let got = host
        .dispatch(
            &desktop,
            Command {
                request_id: "git-bg-get".into(),
                operation: "host.policy.get".into(),
                session_id: None,
                instance_id: None,
                payload: json!({}),
            },
        )
        .await
        .unwrap();
    assert_eq!(got["gitUiEnabled"], json!(false));
}

#[test]
fn update_and_clamp_arguments_handle_large_tool_payloads() {
    let dir = TempDir::new().expect("tmp");
    let host = test_host(&dir);
    let ws_dir = dir.path().join("repo");
    std::fs::create_dir_all(&ws_dir).unwrap();
    let ws = host.workspace(&ws_dir.to_string_lossy()).unwrap();
    let sid = host.create(&ws.id, "pi", "clamp-test").unwrap();
    let (runtime, _rx) = attach_runtime(&host, &sid, Wire::Pi);

    let big = "x".repeat(140 * 1024);
    host.handle_frame(
        &sid,
        &runtime,
        json!({
            "type": "tool_execution_start",
            "toolCallId": "big-1",
            "toolName": "write",
            "args": { "content": big }
        }),
    );
    let view = host.view(&sid).unwrap();
    let msg = view.messages.last().unwrap();
    assert!(
        msg.arguments
            .as_str()
            .is_some_and(|s| s.contains("参数过长")),
        "expected oversized arguments summary, got {:?}",
        msg.arguments
    );
}

#[test]
fn flush_preserves_patch_contract_and_tracks_dirty_messages_without_cloning_all_history() {
    let dir = TempDir::new().expect("tmp");
    let host = test_host(&dir);
    let ws_dir = dir.path().join("repo");
    std::fs::create_dir_all(&ws_dir).unwrap();
    let ws = host.workspace(&ws_dir.to_string_lossy()).unwrap();
    let sid = host.create(&ws.id, "acp:antigravity", "flush-test").unwrap();
    let (runtime, _rx) = attach_runtime(&host, &sid, Wire::Acp);
    host.flush();
    let mut events = host.events.subscribe();

    host.handle_acp_frame(
        &sid,
        &runtime,
        json!({"method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"hello"}}}}),
    );
    host.flush();
    let ev1 = events.try_recv().expect("first session.patch");
    assert_eq!(ev1.kind, "session.patch");
    assert!(ev1.payload["view"]["messages"].as_array().unwrap().is_empty());
    assert_eq!(ev1.payload["messageOrder"].as_array().unwrap().len(), 1);
    assert_eq!(ev1.payload["messageUpserts"].as_array().unwrap().len(), 1);
    assert_eq!(ev1.payload["messageUpserts"][0]["text"], json!("hello"));

    // Stream an update to the tail message, verify only that updated message is emitted cleanly
    host.handle_acp_frame(
        &sid,
        &runtime,
        json!({"method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":" world"}}}}),
    );
    host.flush();
    let ev2 = events.try_recv().expect("second session.patch");
    assert_eq!(ev2.payload["messageOrder"].as_array().unwrap().len(), 1);
    assert_eq!(ev2.payload["messageUpserts"].as_array().unwrap().len(), 1);
    assert_eq!(ev2.payload["messageUpserts"][0]["text"], json!("hello world"));
}

#[tokio::test]
async fn agy_interaction_permission_never_auto_replies_even_under_allow_all() {
    let dir = TempDir::new().expect("tmp");
    let host = test_host(&dir);
    let ws_dir = dir.path().join("repo");
    std::fs::create_dir_all(&ws_dir).unwrap();
    let ws = host.workspace(&ws_dir.to_string_lossy()).unwrap();
    let sid = host.create(&ws.id, "acp:antigravity", "interaction-test").unwrap();
    let (runtime, rx) = attach_runtime(&host, &sid, Wire::Acp);

    let desktop = Principal { id: "desktop".into(), desktop: true };
    host.dispatch(
        &desktop,
        Command {
            request_id: "allow-all".into(),
            operation: "host.policy.set".into(),
            session_id: None,
            instance_id: None,
            payload: json!({
                "harnessId": "acp:antigravity",
                "permission": "allow_all",
                "allowOutsideWorkspace": true
            }),
        },
    )
    .await
    .unwrap();

    host.handle_acp_frame(
        &sid,
        &runtime,
        json!({
            "jsonrpc": "2.0",
            "id": "perm-1",
            "method": "session/request_permission",
            "params": {
                "toolCall": {
                    "toolCallId": "interaction_123",
                    "title": "请选择部署环境"
                },
                "options": [
                    { "optionId": "staging", "name": "Staging", "kind": "allow_once" },
                    { "optionId": "prod", "name": "Production", "kind": "allow_once" }
                ]
            }
        }),
    );

    assert!(rx.try_recv().is_err(), "interaction_* must never be auto-replied");
    let view = host.view(&sid).unwrap();
    assert_eq!(view.pending_requests.len(), 1);
    assert_eq!(view.pending_requests[0].title, "请选择部署环境");
    assert_eq!(view.pending_requests[0].options.len(), 2);
}

#[test]
fn agy_update_steps_converts_to_plan_and_sanitizes_tool_payloads() {
    let dir = TempDir::new().expect("tmp");
    let host = test_host(&dir);
    let ws_dir = dir.path().join("repo");
    std::fs::create_dir_all(&ws_dir).unwrap();
    let ws = host.workspace(&ws_dir.to_string_lossy()).unwrap();
    let sid = host.create(&ws.id, "acp:antigravity", "steps-plan").unwrap();
    let (runtime, _rx) = attach_runtime(&host, &sid, Wire::Acp);

    host.handle_acp_frame(
        &sid,
        &runtime,
        json!({
            "method": "session/update",
            "params": {
                "update": {
                    "sessionUpdate": "tool_call",
                    "toolCallId": "call-steps-1",
                    "title": "Run update_steps",
                    "kind": "other",
                    "rawInput": {
                        "steps": [
                            { "title": "Inspect codebase", "status": "done" },
                            { "title": "Implement patch", "status": "in_progress" }
                        ]
                    }
                }
            }
        }),
    );
    // Subsequent update for the same call ID without steps is dropped cleanly
    host.handle_acp_frame(
        &sid,
        &runtime,
        json!({
            "method": "session/update",
            "params": {
                "update": {
                    "sessionUpdate": "tool_call_update",
                    "toolCallId": "call-steps-1",
                    "status": "completed"
                }
            }
        }),
    );

    let view = host.view(&sid).unwrap();
    assert_eq!(view.messages.len(), 1);
    assert_eq!(view.messages[0].kind, "plan");
    let parsed: Vec<serde_json::Value> = serde_json::from_str(&view.messages[0].text).unwrap();
    assert_eq!(parsed[0]["content"], json!("Inspect codebase"));
    assert_eq!(parsed[0]["status"], json!("completed"));
    assert_eq!(parsed[1]["status"], json!("in_progress"));

    // Payload sanitization keeps CommandLine head, output tail, strips data:image/ & binary blobs
    // and must never panic when byte offset 11 falls inside a multibyte UTF-8 character.
    let long_cmd = format!("git diff {}", "a".repeat(9000));
    let long_out = format!("{}{}", "X".repeat(9000), "TAIL_MARKER");
    host.handle_acp_frame(
        &sid,
        &runtime,
        json!({
            "method": "session/update",
            "params": {
                "update": {
                    "sessionUpdate": "tool_call",
                    "toolCallId": "call-exec-1",
                    "title": "run_command",
                    "kind": "execute",
                    "rawInput": {
                        "CommandLine": long_cmd,
                        "preview": "data:image/png;base64,AAAA",
                        "chinesePath": "C:\\项目资料\\测试文档\\readme.md",
                        "splitAt11": "1234567890中文路径"
                    },
                    "rawOutput": {
                        "combinedOutput": long_out,
                        "formatted_output": long_out,
                        "中文输出": "前十个字节1234后面接中文输出内容"
                    }
                }
            }
        }),
    );
    let view = host.view(&sid).unwrap();
    let tool = view.messages.last().unwrap();
    assert!(tool.arguments["CommandLine"].as_str().unwrap().starts_with("git diff "));
    assert_eq!(
        tool.arguments["chinesePath"].as_str(),
        Some("C:\\项目资料\\测试文档\\readme.md")
    );
    assert_eq!(
        tool.arguments["splitAt11"].as_str(),
        Some("1234567890中文路径")
    );
    assert!(tool.arguments.get("preview").is_none());
    assert!(tool.text.contains("TAIL_MARKER"));
    assert!(tool.text.contains("中文输出"));
    assert!(!tool.text.contains("formatted_output"));
}

#[tokio::test]
async fn agy_provider_models_preserve_custom_entries_refresh_views_and_send_acp_base_value() {
    let dir = TempDir::new().expect("tmp");
    let host = test_host(&dir);
    let ws_dir = dir.path().join("repo");
    std::fs::create_dir_all(&ws_dir).unwrap();
    let ws = host.workspace(&ws_dir.to_string_lossy()).unwrap();
    let sid = host.create(&ws.id, "acp:antigravity", "agy-models").unwrap();
    let (runtime, rx) = attach_runtime(&host, &sid, Wire::Acp);

    host.update(&sid, Some(&runtime.instance), |v| {
        crate::agent_host::acp::apply_session_for_test(
            v,
            &json!({
                "sessionId": "native-agy-1",
                "models": {
                    "currentModelId": "gemini-4-hydrogen-high",
                    "availableModels": [
                        { "modelId": "gemini-4-hydrogen-high", "name": "Gemini 4 Hydrogen (High)" },
                        { "modelId": "gemini-4-carbon-high", "name": "Gemini 4 Carbon (High)" }
                    ]
                },
                "configOptions": [
                    {
                        "id": "model",
                        "name": "Model",
                        "category": "model",
                        "type": "select",
                        "currentValue": "gemini-4-hydrogen",
                        "options": [
                            { "value": "gemini-4-hydrogen", "name": "Gemini 4 Hydrogen" },
                            { "value": "gemini-4-carbon", "name": "Gemini 4 Carbon" }
                        ]
                    },
                    {
                        "id": "thought_level",
                        "name": "Thinking",
                        "category": "thought_level",
                        "type": "select",
                        "currentValue": "high",
                        "options": [{ "value": "low" }, { "value": "high" }]
                    }
                ]
            }),
        );
    });

    // Save provider settings directly into SQLite preference (avoids touching Windows Credential Manager in test)
    lock(&host.store)
        .set_preference(
            "providers:acp:antigravity",
            &json!({
                "active": "prov-1",
                "items": [{
                    "id": "prov-1",
                    "name": "gemini-魔方",
                    "baseUrl": "http://139.9.157.145:5000",
                    "model": "gemini-4-hydrogen-GLOBALAI_GEMINI",
                    "models": [
                        "gemini-4-hydrogen-GLOBALAI_GEMINI",
                        "gemini-4-carbon-GLOBALAI_GEMINI"
                    ]
                }]
            }),
        )
        .unwrap();

    // Refresh existing active session models without restarting runtime
    crate::agent_host::providers::refresh_agy_session_models_for_test(&host);
    let refreshed = host.view(&sid).unwrap();
    assert_eq!(refreshed.models.len(), 2);
    assert_eq!(refreshed.models[0]["id"], json!("gemini-4-hydrogen-GLOBALAI_GEMINI"));
    assert_eq!(refreshed.models[0]["acpValue"], json!("gemini-4-hydrogen"));
    assert_eq!(refreshed.models[1]["id"], json!("gemini-4-carbon-GLOBALAI_GEMINI"));
    assert_eq!(refreshed.models[1]["acpValue"], json!("gemini-4-carbon"));
    assert_eq!(
        refreshed.model.as_ref().map(|m| text(m, "id")).as_deref(),
        Some("gemini-4-hydrogen-GLOBALAI_GEMINI")
    );

    // Selecting the second model sends base acpValue ("gemini-4-carbon") over ACP
    // while keeping custom model id ("gemini-4-carbon-GLOBALAI_GEMINI") in view.model,
    // including after config_option_update arrives.
    let responder_bridge = runtime.bridge.clone();
    let seen_rpc = Arc::new(Mutex::new(Vec::<(String, String)>::new()));
    let seen_rpc_ref = seen_rpc.clone();
    std::thread::spawn(move || {
        while let Ok(req) = rx.recv() {
            let req_id = req["id"].as_str().unwrap_or("").to_string();
            let config_id = req["params"]["configId"].as_str().unwrap_or("").to_string();
            let value = req["params"]["value"].as_str().unwrap_or("").to_string();
            lock(&seen_rpc_ref).push((config_id, value.clone()));
            responder_bridge.resolve_test(&req_id, Ok(json!({ "ok": true })));
        }
    });

    let desktop = Principal { id: "desktop".into(), desktop: true };
    host.dispatch(
        &desktop,
        Command {
            request_id: "pick-carbon".into(),
            operation: "session.model".into(),
            session_id: Some(sid.clone()),
            instance_id: None,
            payload: json!({
                "provider": "gemini-魔方",
                "modelId": "gemini-4-carbon-GLOBALAI_GEMINI"
            }),
        },
    )
    .await
    .unwrap();

    assert_eq!(
        *lock(&seen_rpc),
        vec![("model".into(), "gemini-4-carbon".into())]
    );
    assert_eq!(
        host.view(&sid).unwrap().model.as_ref().map(|m| text(m, "id")).as_deref(),
        Some("gemini-4-carbon-GLOBALAI_GEMINI")
    );

    host.handle_acp_frame(
        &sid,
        &runtime,
        json!({
            "method": "session/update",
            "params": {
                "update": {
                    "sessionUpdate": "config_option_update",
                    "configOptions": [{
                        "id": "model",
                        "name": "Model",
                        "category": "model",
                        "type": "select",
                        "currentValue": "gemini-4-carbon",
                        "options": [
                            { "value": "gemini-4-hydrogen", "name": "Gemini 4 Hydrogen" },
                            { "value": "gemini-4-carbon", "name": "Gemini 4 Carbon" }
                        ]
                    }]
                }
            }
        }),
    );
    assert_eq!(
        host.view(&sid).unwrap().model.as_ref().map(|m| text(m, "id")).as_deref(),
        Some("gemini-4-carbon-GLOBALAI_GEMINI")
    );
}

#[tokio::test]
async fn acp_cancel_watchdog_recovers_wedged_stopping_session() {
    let dir = TempDir::new().expect("tmp");
    let host = test_host(&dir);
    let ws_dir = dir.path().join("repo");
    std::fs::create_dir_all(&ws_dir).unwrap();
    let ws = host.workspace(&ws_dir.to_string_lossy()).unwrap();
    let sid = host.create(&ws.id, "acp:antigravity", "watchdog").unwrap();
    let (runtime, _rx) = attach_runtime(&host, &sid, Wire::Acp);

    host.update(&sid, Some(&runtime.instance), |v| {
        v.state = "stopping".into();
    });
    let token = runtime.cancel_seq.fetch_add(1, std::sync::atomic::Ordering::AcqRel) + 1;
    host.spawn_cancel_watchdog(
        sid.clone(),
        runtime.clone(),
        token,
        std::time::Duration::from_millis(40),
    );
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(1);
    let mut recovered = host.view(&sid).unwrap();
    while recovered.state != "crashed" && std::time::Instant::now() < deadline {
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        recovered = host.view(&sid).unwrap();
    }

    assert_eq!(recovered.state, "crashed");
    assert!(recovered.instance_id.is_none());
    assert!(recovered.error.as_deref().is_some_and(|e| e.contains("超时")));
}

