use super::{
    bridge::{lock, Bridge, Wire},
    coordinator::{Host, PendingRuntimeConfig, Runtime},
    history,
    protocol::*,
    registry,
};
use serde_json::json;
use std::collections::{HashMap, HashSet};
use std::sync::{
    atomic::{AtomicBool, AtomicU64, AtomicUsize},
    Arc, Mutex,
};
use tempfile::TempDir;

fn test_host(dir: &TempDir) -> Arc<Host> {
    Host::open(dir.path().join("host"), dir.path().join("web")).expect("open host")
}

pub(super) fn attach_runtime(host: &Arc<Host>, sid: &str, wire: Wire) -> (Arc<Runtime>, std::sync::mpsc::Receiver<serde_json::Value>) {
    let (bridge, rx) = Bridge::for_test(wire);
    let driver_state = if wire == Wire::Pi {
        super::coordinator::DriverRuntimeState::Pi(super::coordinator::PiRuntimeState {
            steering: Mutex::new(Vec::new()),
            running: AtomicBool::new(false),
            compacting: AtomicBool::new(false),
            models_at_start: Some(json!({ "providers": {} })),
        })
    } else {
        super::coordinator::DriverRuntimeState::Acp(super::coordinator::AcpRuntimeState {
            permission_ids: Mutex::new(HashMap::new()),
            fs_approvals: Mutex::new(HashMap::new()),
            session_auto_write: AtomicBool::new(false),
            supports_prompt_steer: AtomicBool::new(false),
            update_steps_calls: Mutex::new(HashSet::new()),
            agy_relay: None,
        })
    };
    let runtime = Arc::new(Runtime {
        references: host.references.runtime(&mut Vec::new()),
        instance: "inst-1".into(),
        bridge,
        native_id: Mutex::new(Some("native-1".into())),
        gate: tokio::sync::Mutex::new(()),
        reply_gate: tokio::sync::Mutex::new(()),
        cancelled: AtomicBool::new(false),
        closing: AtomicBool::new(false),
        device_read_only: AtomicBool::new(false),
        loading_history: AtomicBool::new(false),
        active_prompts: AtomicUsize::new(0),
        cancel_seq: AtomicU64::new(0),
        last_activity_ms: AtomicU64::new(now_ms()),
        pending_config: Mutex::new(PendingRuntimeConfig::default()),
        driver_state,
    });
    lock(&host.runtimes).insert(sid.into(), runtime.clone());
    host.update(sid, None, |v| {
        v.instance_id = Some("inst-1".into());
        v.state = "idle".into();
        let model = json!({ "id": "m1", "contextWindow": 1000 });
        v.model = Some(model.clone());
        if wire == Wire::Pi {
            v.active_model = Some(model.clone());
            v.runtime_models = vec![model];
        }
    });
    (runtime, rx)
}

#[tokio::test]
async fn pi_delta_streaming_tool_only_cleanup_and_empty_error_do_not_block() {
    let dir = TempDir::new().expect("tmp");
    let host = test_host(&dir);
    let ws_dir = dir.path().join("repo");
    std::fs::create_dir_all(&ws_dir).unwrap();
    let ws = host.workspace(&ws_dir.to_string_lossy()).unwrap();
    let sid = host.create(&ws.id, "pi", "demo").unwrap();
    let (runtime, _rx) = attach_runtime(&host, &sid, Wire::Pi);

    host.handle_frame(&sid, &runtime, json!({"type": "agent_start"}));
    host.handle_frame(
        &sid,
        &runtime,
        json!({"type": "message_start", "message": {"role": "assistant", "content": []}}),
    );
    host.handle_frame(
        &sid,
        &runtime,
        json!({"type": "message_update", "assistantMessageEvent": {"type": "thinking_delta", "contentIndex": 0, "delta": "step1 "}}),
    );
    host.handle_frame(
        &sid,
        &runtime,
        json!({"type": "message_update", "assistantMessageEvent": {"type": "text_delta", "contentIndex": 1, "delta": "hello"}}),
    );
    host.handle_frame(
        &sid,
        &runtime,
        json!({"type": "message_update", "assistantMessageEvent": {"type": "text_delta", "contentIndex": 1, "delta": " world"}}),
    );

    let mid = host.view(&sid).unwrap();
    let streaming = mid
        .messages
        .iter()
        .find(|m| m.role == "assistant")
        .expect("streaming msg");
    assert!(streaming.streaming);
    assert_eq!(streaming.thinking, "step1 ");
    assert_eq!(streaming.text, "hello world");

    // Finalize with empty errorMessage (must stay None) + usage including output tokens
    host.handle_frame(
        &sid,
        &runtime,
        json!({
            "type": "message_end",
            "message": {
                "role": "assistant",
                "errorMessage": "",
                "content": [
                    {"type": "thinking", "thinking": "step1 "},
                    {"type": "text", "text": "hello world"}
                ],
                "usage": {"input": 100, "output": 50, "cacheRead": 25, "cacheWrite": 25}
            }
        }),
    );
    // Start a second turn that ONLY yields a toolCall in message_end -> no dangling streaming placeholder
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
                "content": [{"type": "toolCall", "id": "tc-1", "name": "edit", "arguments": {"path": "a.rs"}}]
            }
        }),
    );
    host.handle_frame(&sid, &runtime, json!({"type": "tool_execution_start", "toolCallId": "tc-1", "toolName": "edit", "args": {"path": "a.rs"}}));
    host.handle_frame(&sid, &runtime, json!({
        "type": "tool_execution_end",
        "toolCallId": "tc-1",
        "isError": false,
        "result": {
            "content": [{"type": "text", "text": "Edited a.rs"}],
            "details": {"diff": "@@ -1 +1 @@\n-old\n+new"}
        }
    }));
    host.handle_frame(&sid, &runtime, json!({"type": "agent_end"}));
    assert_eq!(host.view(&sid).unwrap().state, "working");
    host.handle_frame(&sid, &runtime, json!({"type": "agent_settled", "aborted": false}));
    assert_eq!(host.view(&sid).unwrap().state, "idle");

    let view = host.view(&sid).unwrap();
    assert!(view.error.is_none(), "empty errorMessage must not populate v.error");
    assert_eq!(view.context["tokens"], json!(200));
    assert!(!view.messages.iter().any(|m| m.streaming));
    assert_eq!(view.messages.iter().filter(|m| m.role == "assistant").count(), 1);
    let tool = view.messages.iter().find(|m| m.tool_call_id == "tc-1").unwrap();
    assert_eq!(tool.diff, Some(json!({"patch": "@@ -1 +1 @@\n-old\n+new"})));
}

#[test]
fn pi_and_codex_history_pair_tools_and_parse_timestamps() {
    let dir = TempDir::new().expect("tmp");
    let pi_file = dir.path().join("pi.jsonl");
    let pi_lines = [
        json!({"type":"session","id":"s1","cwd":"/repo","timestamp":"2026-11-22T10:00:00Z"}),
        json!({"type":"message","id":"e1","parentId":null,"timestamp":"2026-11-22T10:00:01Z","message":{"role":"user","content":[{"type":"text","text":"hi"}]}}),
        json!({"type":"message","id":"e2","parentId":"e1","timestamp":"2026-11-22T10:00:02Z","message":{"role":"assistant","content":[{"type":"toolCall","id":"c1","name":"read","arguments":{"path":"src/lib.rs"}}]}}),
        json!({"type":"message","id":"e3","parentId":"e2","timestamp":"2026-11-22T10:00:03Z","message":{"role":"toolResult","toolCallId":"c1","toolName":"read","content":[{"type":"text","text":"fn main() {}"}],"details":{"diff":"@@ ok"}}}),
    ];
    std::fs::write(
        &pi_file,
        pi_lines.iter().map(|v| v.to_string()).collect::<Vec<_>>().join("\n"),
    )
    .unwrap();
    let (pi_msgs, _) = history::read_pi(&pi_file, None).unwrap();
    assert_eq!(pi_msgs.len(), 2, "toolCall and toolResult must merge into one item");
    assert_eq!(pi_msgs[1].kind, "toolCall");
    assert_eq!(pi_msgs[1].text, "fn main() {}");
    assert_eq!(pi_msgs[1].diff, Some(json!({"patch": "@@ ok"})));
    assert!(pi_msgs[0].created_at > 0);

    let codex_file = dir.path().join("codex.jsonl");
    let codex_lines = [
        json!({"type":"response_item","timestamp":"2026-11-22T10:05:00Z","payload":{"type":"message","role":"developer","content":[{"type":"input_text","text":"internal"}]}}),
        json!({"type":"response_item","timestamp":"2026-11-22T10:05:01Z","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"fix bug"}]}}),
        json!({"type":"response_item","timestamp":"2026-11-22T10:05:02Z","payload":{"type":"reasoning","summary":[{"type":"summary_text","text":"checking code"}]}}),
        json!({"type":"response_item","timestamp":"2026-11-22T10:05:03Z","payload":{"type":"custom_tool_call","call_id":"call-9","name":"apply_patch","input":"*** Begin Patch"}}),
        json!({"type":"response_item","timestamp":"2026-11-22T10:05:04Z","payload":{"type":"custom_tool_call_output","call_id":"call-9","output":"{\"output\":\"Success\",\"metadata\":{\"exit_code\":0}}"}}),
    ];
    std::fs::write(
        &codex_file,
        codex_lines.iter().map(|v| v.to_string()).collect::<Vec<_>>().join("\n"),
    )
    .unwrap();
    let (codex_msgs, _) = history::read_codex(&codex_file, None).unwrap();
    assert_eq!(codex_msgs.len(), 3);
    assert_eq!(codex_msgs[0].text, "fix bug");
    assert_eq!(codex_msgs[1].thinking, "checking code");
    assert_eq!(codex_msgs[2].tool_name, "apply_patch");
    assert_eq!(codex_msgs[2].text, "Success");
    assert!(!codex_msgs[2].is_error);
    assert!(codex_msgs[2].diff.is_some());
    assert!(codex_msgs[2].created_at > 0);
}

#[test]
fn acp_preserves_mode_rposition_diff_and_remote_redaction() {
    let dir = TempDir::new().expect("tmp");
    let host = test_host(&dir);
    let ws_dir = dir.path().join("repo");
    std::fs::create_dir_all(&ws_dir).unwrap();
    let ws = host.workspace(&ws_dir.to_string_lossy()).unwrap();
    let sid = host.create(&ws.id, "acp:codex", "acp").unwrap();
    let (runtime, _rx) = attach_runtime(&host, &sid, Wire::Acp);

    host.update(&sid, Some(&runtime.instance), |v| {
        v.config_options = vec![json!({"id":"$mode","name":"权限模式","category":"mode","type":"select","currentValue":"ask"})];
    });
    // config_option_update without mode must keep $mode intact
    host.handle_acp_frame(
        &sid,
        &runtime,
        json!({"method":"session/update","params":{"update":{"sessionUpdate":"config_option_update","configOptions":[{"id":"thought_level","category":"thought_level","type":"select","currentValue":"high","options":[{"value":"low"},{"value":"high"}]}]}}}),
    );
    // Repeated toolCallId across turns uses latest instance (.rposition) and keeps rawInput & diff
    host.handle_acp_frame(
        &sid,
        &runtime,
        json!({"method":"session/update","params":{"update":{"sessionUpdate":"tool_call","toolCallId":"id1","title":"Old","kind":"edit","rawInput":{"path":"a.ts"}}}}),
    );
    host.handle_acp_frame(
        &sid,
        &runtime,
        json!({"method":"session/update","params":{"update":{"sessionUpdate":"tool_call_update","toolCallId":"id1","status":"completed","rawInput":{},"locations":[{"path":"a.ts","line":10}],"content":[{"diff":{"oldText":"a","newText":"b"}}]}}}),
    );

    let view = host.view(&sid).unwrap();
    assert!(view.config_options.iter().any(|o| o["id"] == "$mode"));
    assert_eq!(view.thinking_level, "high");
    let tool = view.messages.last().unwrap();
    assert_eq!(tool.tool_kind, "edit");
    assert_eq!(tool.arguments, json!({"path": "a.ts"}));
    assert_eq!(tool.locations.len(), 1);
    assert_eq!(tool.diff, Some(json!({"oldText":"a","newText":"b"})));

    let remote = Principal {
        id: "dev-remote".into(),
        desktop: false,
    };
    let remote_snap = host.snapshot_for(&remote);
    for h in remote_snap["harnesses"].as_array().unwrap() {
        assert!(h.get("command").is_none());
        assert!(h.get("args").is_none());
    }
    assert_eq!(host.host_tools_policy("acp:codex").write, "allow");
    assert_eq!(host.host_tools_policy("acp:codex").permission, "ask");
    assert!(!host.host_tools_policy("acp:codex").allow_outside_workspace);
}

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
        super::acp::apply_session_for_test(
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
    let setting = super::coordinator::Host::acp_setting_kind_for_test(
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
        super::acp::apply_session_for_test(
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
        super::acp::apply_session_for_test(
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
    super::providers::refresh_agy_session_models_for_test(&host);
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
    let activate_err = super::providers::activate(&host, "acp:antigravity", "")
        .await
        .unwrap_err();
    assert!(activate_err.contains("第三方中转"));

    // 2. Resolving session provider without configured relay rejects instead of falling back to OAuth
    let resolve_err = super::providers::agy_for_session(&host, &sid, false)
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
    let profile = super::pi_rust_install::ensure_profile(data).unwrap();
    assert_eq!(profile, super::pi_rust_install::profile_dir(data));
    let settings: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(profile.join("settings.json")).unwrap())
            .unwrap();
    assert_eq!(settings, json!({ "packages": [] }));

    let src_models = data.join("pi-source-models.json");
    let custom = r#"{"providers":{"demo":{"apiKey":"sk-1","models":[{"id":"m1"}]}}}"#;
    std::fs::write(&src_models, custom).unwrap();
    super::pi_rust_install::sync_models_from(data, Some(&src_models)).unwrap();
    assert_eq!(
        std::fs::read_to_string(profile.join("models.json")).unwrap(),
        custom
    );
    super::pi_rust_install::sync_models_from(data, None).unwrap();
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
        harness_id: super::pi_rust_install::ID.into(),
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
    };
    let cwd = super::metadata::display_path(&ws_dir);
    let expected_profile = super::metadata::display_path(&profile);

    let (untrusted_args, untrusted_env) =
        super::pi_rust::launch_args(data, &binding, &cwd, false).unwrap();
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
    let (mcp_args, _) = super::pi_rust::launch_args(data, &binding, &cwd, false).unwrap();
    assert!(mcp_args.iter().any(|arg| arg == "--no-approve"));
    assert!(mcp_args.iter().any(|arg| arg == "--no-extensions"));
    assert!(!mcp_args.iter().any(|arg| arg == "--no-skills"));
    assert!(!mcp_args.iter().any(|arg| arg == "--no-mcp"));
    assert!(mcp_args.windows(2).any(|pair| pair == ["-e", "builtin:mcp"]));
    std::fs::remove_file(profile.join("mcp.json")).unwrap();

    let (trusted_args, trusted_env) =
        super::pi_rust::launch_args(data, &binding, &cwd, true).unwrap();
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

    assert_eq!(super::history::pi_entry_is_user(&source, "u1"), Some(true));
    assert_eq!(super::history::pi_entry_is_user(&source, "a1"), Some(false));
    assert_eq!(super::history::pi_entry_is_user(&source, "missing"), None);

    super::history::write_pi_branch_until(&source, &dest, "a1", "branch-1", Some("分支标题")).unwrap();
    let written = std::fs::read_to_string(&dest).unwrap();
    let parsed: Vec<serde_json::Value> = written
        .lines()
        .map(|l| serde_json::from_str::<serde_json::Value>(l).unwrap())
        .collect();
    assert_eq!(parsed[0]["id"], "branch-1");
    assert_eq!(
        parsed[0]["parentSession"],
        super::metadata::display_path(&source)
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

    lock(&host.auth).challenge = Some(super::auth::PairingChallenge {
        nonce: "nonce-123".into(),
        code: "654321".into(),
        expires: super::protocol::now() + 300,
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
    let (tail_entries, tail_usage) = super::history::pi_tail_summary(&pi_file);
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

    let (page1, off1) = super::history::read_pi_page(&paged_file, None, None).unwrap();
    assert_eq!(page1.len(), 200);
    assert!(off1 > 0);
    assert!(page1[0].text.starts_with("msg-40-"));
    assert!(page1.last().unwrap().text.starts_with("msg-239-"));
    assert!(!page1.iter().any(|m| m.text.contains("废弃分支消息")));

    let anchor = page1[0].source_event_id.as_deref().unwrap();
    let (page2, off2) = super::history::read_pi_page(&paged_file, Some(off1), Some(anchor)).unwrap();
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
    let (meta, target_idx) = super::acp::build_codex_fork_meta(&codex_msgs, "codex:3").unwrap();
    assert_eq!(target_idx, 2);
    let fork = &meta["jetbrains"]["air"]["fork"];
    assert_eq!(fork["version"], 1);
    assert_eq!(fork["messageId"], "c3");
    assert_eq!(fork["messageOccurrence"], 2);
    assert_eq!(
        fork["messageFingerprint"],
        format!("sha256:{}", super::auth::hash("相同回复"))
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
    assert!(super::driver::driver_for("acp:antigravity").supports_native_fork());
    assert!(super::registry::baseline_capabilities("acp:antigravity", "acp").supports_fork);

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
        super::acp::parse_antigravity_step_message_id("step-3").as_deref(),
        Some("step-3")
    );
    assert_eq!(
        super::acp::parse_antigravity_step_message_id("antigravity:conv-1:5:assistant").as_deref(),
        Some("step-5")
    );
    assert_eq!(super::acp::parse_antigravity_step_message_id("step--1"), None);
    assert_eq!(super::acp::parse_antigravity_step_message_id("step-abc"), None);
    assert_eq!(
        super::acp::parse_antigravity_step_message_id("antigravity:conv-1:5:user"),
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
        super::acp::build_antigravity_fork_meta(&agy_msgs, "step-3").unwrap();
    assert_eq!(idx_live, 0);
    assert_eq!(meta_live["jetbrains"]["air"]["fork"]["version"], json!(1));
    assert_eq!(meta_live["jetbrains"]["air"]["fork"]["messageId"], json!("step-3"));
    let (meta_offline, idx_offline) =
        super::acp::build_antigravity_fork_meta(&agy_msgs, "antigravity:conv-1:5:assistant")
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
    let pi = super::driver::driver_for("pi");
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

    let pi_rust = super::driver::driver_for("pi-rust");
    assert!(pi_rust.wire() == Wire::Pi);
    let pr_caps = pi_rust.baseline_capabilities();
    assert!(pr_caps.is_desktop_only_managed);
    assert!(pr_caps.supports_live_fork);
    assert!(!pr_caps.supports_images);
    assert!(!pr_caps.supports_context_usage);

    let codex = super::driver::driver_for("acp:codex");
    assert!(codex.wire() == Wire::Acp);
    let codex_caps = codex.baseline_capabilities();
    assert!(codex_caps.auto_connect_on_create);
    assert!(codex_caps.supports_offline_model_config);
    assert!(!codex_caps.supports_slash_skill_invocation);
    assert!(codex_caps.supports_partial_fork);
    assert!(codex_caps.supports_live_fork);
    assert!(codex_caps.supports_thinking);

    let agy = super::driver::driver_for("acp:antigravity");
    assert!(agy.wire() == Wire::Acp);
    let agy_caps = agy.baseline_capabilities();
    assert!(agy_caps.auto_connect_on_create);
    assert!(agy_caps.supports_offline_model_config);
    assert!(agy_caps.supports_workspace_skills);
    assert!(agy_caps.supports_slash_skill_invocation);
    assert!(agy_caps.supports_background_steer_wait);
    assert!(agy_caps.supports_partial_fork);
    assert!(!agy_caps.supports_live_fork);

    let generic = super::driver::driver_for("acp:custom");
    assert!(generic.wire() == Wire::Acp);
    let generic_caps = generic.baseline_capabilities();
    assert!(!generic_caps.auto_connect_on_create);
    assert!(!generic_caps.supports_offline_model_config);
    assert!(!generic_caps.supports_workspace_skills);
    assert!(generic_caps.supports_slash_skill_invocation);
    assert!(!generic_caps.supports_fork);
    assert!(!generic_caps.supports_live_fork);

    // Custom nativePi harness must inherit PiDriver capabilities rather than degrading to GenericAcpDriver.
    let custom_pi_caps = super::registry::baseline_capabilities("pi-custom", "nativePi");
    assert!(custom_pi_caps.supports_fork);
    assert!(custom_pi_caps.supports_live_fork);
    assert!(custom_pi_caps.supports_thinking);
    assert!(custom_pi_caps.supports_compaction);
    assert!(custom_pi_caps.supports_offline_model_config);
}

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

    let latest = super::history::pi_latest_completed_assistant_entry(&source).unwrap();
    assert_eq!(latest.as_deref(), Some("a1"));

    super::history::write_pi_branch_until(&source, &dest, "a1", "branch-live", Some("实时分叉")).unwrap();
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
    assert_eq!(super::history::pi_latest_completed_assistant_entry(&only_user).unwrap(), None);

    // copy_pi_jsonl_complete_lines drops truncated tail
    let copied = dir.path().join("copied.jsonl");
    super::history::copy_pi_jsonl_complete_lines(&source, &copied).unwrap();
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
        super::history::pi_latest_completed_assistant_entry(&retry_file).unwrap().as_deref(),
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
        super::acp::latest_completed_codex_assistant_entry(&messages).as_deref(),
        Some("evt-a1")
    );

    // 0 completed turns before active user message returns None
    let first_turn = vec![messages[2].clone(), messages[3].clone()];
    assert_eq!(super::acp::latest_completed_codex_assistant_entry(&first_turn), None);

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
        super::acp::latest_completed_codex_assistant_entry(&with_error).as_deref(),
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
    assert_eq!(super::coordinator::summary(&created)["temporary"], json!(true));
    let _ = attach_runtime(&host, &sid, Wire::Acp);

    host.accept_prompt(&sid, json!({ "text": "hello world", "images": [] }))
        .unwrap();
    let updated = host.view(&sid).unwrap();
    assert!(!updated.binding.temporary);
    assert_eq!(super::coordinator::summary(&updated)["temporary"], json!(false));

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
    lock(&host.auth).challenge = Some(super::auth::PairingChallenge {
        nonce: "secret-nonce".into(),
        code: "123456".into(),
        expires: super::protocol::now() + 300,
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
                        "tailscaleSso": true,
                    }),
                },
            )
            .await
            .unwrap();
        assert_eq!(status["autoStart"], true);
        assert_eq!(status["configuredPort"], 7444);
        assert_eq!(status["bindMode"], "all");
        assert_eq!(status["tailscaleSso"], true);
    }

    // Reopen Host against the same sqlite directory and verify config persists.
    let reopened = test_host(&dir);
    let loaded = reopened.remote_config();
    assert!(loaded.auto_start);
    assert_eq!(loaded.port, 7444);
    assert_eq!(loaded.bind_mode, "all");
    assert!(loaded.tailscale_sso);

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
    assert_eq!(reset_status["tailscaleSso"], false);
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
            harness_id: super::pi_rust_install::ID.into(),
            title: "长程 Pi-Rust 对话".into(),
            title_is_placeholder: false,
            updated_at: 1_700_000_010,
            archived: false,
            pinned: true,
            read_only: false,
            imported: false,
            temporary: false,
            native_session_id: Some(sid.clone()),
            native_session_path: Some(super::metadata::display_path(&jsonl_path)),
            preferences: SessionPreferences::default(),
            subagent: None,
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
    let recovered = super::pi_rust::recover(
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
        harness_id: super::pi_rust_install::ID.into(),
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




