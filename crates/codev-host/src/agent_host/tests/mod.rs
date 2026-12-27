mod history_fork;
mod queue_remote;
mod session_acp;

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
            elicitation_ids: Mutex::new(HashMap::new()),
            pending_replay_prefix: Mutex::new(None),
            fs_approvals: Mutex::new(HashMap::new()),
            session_auto_write: AtomicBool::new(false),
            supports_prompt_steer: AtomicBool::new(false),
            supports_steering_rpc: AtomicBool::new(false),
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

