use super::super::protocol::*;
use super::antigravity::{
    apply_provider_scope_to_view, normalize_acp_model_name, resolve_acp_model, AcpModelResolution,
};
use super::protocol::{
    apply_acp_usage_update, apply_session, merge_acp_prompt_usage, merge_acp_usage_update,
    resolve_permission_auto_reply,
};
use serde_json::{json, Value};

fn sample_agy_options() -> (Vec<Value>, Vec<Value>) {
    let view_models = vec![
        json!({"id": "gemini-4-neon", "name": "Gemini 4 Neon", "provider": "acp:antigravity", "configId": "model"}),
        json!({"id": "gemini-4-carbon", "name": "Gemini 4 Carbon", "provider": "acp:antigravity", "configId": "model"}),
        json!({"id": "gemini-4-hydrogen", "name": "Gemini 4 Hydrogen", "provider": "acp:antigravity", "configId": "model"}),
        json!({"id": "gemini-3.1-pro", "name": "Gemini 3.1 Pro", "provider": "acp:antigravity", "configId": "model"}),
    ];
    let available = vec![
        json!({"modelId": "gemini-4-neon-high", "name": "Gemini 4 Neon (High)"}),
        json!({"modelId": "gemini-4-carbon-high", "name": "Gemini 4 Carbon (High)"}),
        json!({"modelId": "gemini-4-hydrogen-xhigh", "name": "Gemini 4 Hydrogen (XHigh)"}),
        json!({"modelId": "gemini-4-hydrogen-low", "name": "Gemini 4 Hydrogen (Low)"}),
    ];
    (view_models, available)
}

#[test]
fn resolves_base_display_and_tiered_antigravity_models() {
    let (view_models, available) = sample_agy_options();
    assert_eq!(
        resolve_acp_model("gemini-4-hydrogen", &view_models, Some(&available)),
        Some(AcpModelResolution::ConfigValue("gemini-4-hydrogen".into()))
    );
    assert_eq!(
        resolve_acp_model("models/gemini-4-hydrogen", &view_models, Some(&available)),
        Some(AcpModelResolution::ConfigValue("gemini-4-hydrogen".into()))
    );
    assert_eq!(
        resolve_acp_model("Gemini 4 Hydrogen", &view_models, Some(&available)),
        Some(AcpModelResolution::ConfigValue("gemini-4-hydrogen".into()))
    );
    assert_eq!(
        resolve_acp_model("Gemini 4 Hydrogen (XHigh)", &view_models, Some(&available)),
        Some(AcpModelResolution::AvailableModel {
            model_id: "gemini-4-hydrogen-xhigh".into(),
            base_value: Some("gemini-4-hydrogen".into()),
            thought_level: Some("xhigh".into()),
        })
    );
    assert_eq!(
        resolve_acp_model("gemini-4-hydrogen-low", &view_models, Some(&available)),
        Some(AcpModelResolution::AvailableModel {
            model_id: "gemini-4-hydrogen-low".into(),
            base_value: Some("gemini-4-hydrogen".into()),
            thought_level: Some("low".into()),
        })
    );
}

#[test]
fn scopes_and_labels_antigravity_models_to_bound_provider() {
    let (view_models, available) = sample_agy_options();
    let mut view = SessionView::new(SessionBinding {
        id: "s1".into(),
        workspace_id: "w1".into(),
        harness_id: "acp:antigravity".into(),
        title: "新会话".into(),
        title_is_placeholder: true,
        native_session_id: None,
        native_session_path: None,
        archived: false,
        pinned: false,
        read_only: false,
        imported: false,
        temporary: false,
        updated_at: 1,
        preferences: SessionPreferences::default(),
        subagent: None,
        tmp_fork: None,
    });
    view.models = view_models;
    view.model = Some(json!({"id": "gemini-4-hydrogen", "name": "Gemini 4 Hydrogen", "provider": "acp:antigravity"}));

    let configured = vec![
        "gemini-4-hydrogen-GLOBALAI_GEMINI".to_string(),
        "gemini-4-carbon-GLOBALAI_GEMINI".to_string(),
        "my-custom-alias".to_string(),
    ];
    apply_provider_scope_to_view(&mut view, "gemini-魔方", Some(&configured), Some(&available));
    assert_eq!(view.models.len(), 3);
    assert_eq!(text(&view.models[0], "id"), "gemini-4-hydrogen-GLOBALAI_GEMINI");
    assert_eq!(text(&view.models[0], "name"), "Gemini 4 Hydrogen");
    assert_eq!(text(&view.models[0], "acpValue"), "gemini-4-hydrogen");
    assert_eq!(text(&view.models[0], "provider"), "gemini-魔方");
    assert_eq!(text(&view.models[1], "id"), "gemini-4-carbon-GLOBALAI_GEMINI");
    assert_eq!(text(&view.models[1], "name"), "Gemini 4 Carbon");
    assert_eq!(text(&view.models[1], "acpValue"), "gemini-4-carbon");
    assert_eq!(text(&view.models[2], "id"), "my-custom-alias");
    assert!(view.models[2].get("acpValue").is_none());
    assert_eq!(
        view.model.as_ref().map(|m| text(m, "id")).as_deref(),
        Some("gemini-4-hydrogen-GLOBALAI_GEMINI")
    );
    assert_eq!(
        view.model.as_ref().map(|m| text(m, "provider")).as_deref(),
        Some("gemini-魔方")
    );

    // Preserves custom display id/name when config_option_update refreshes options.
    let mut view_refresh = SessionView::new(SessionBinding {
        id: "s2".into(),
        workspace_id: "w1".into(),
        harness_id: "acp:antigravity".into(),
        title: "新会话".into(),
        title_is_placeholder: true,
        native_session_id: None,
        native_session_path: None,
        archived: false,
        pinned: false,
        read_only: false,
        imported: false,
        temporary: false,
        updated_at: 1,
        preferences: SessionPreferences::default(),
        subagent: None,
        tmp_fork: None,
    });
    view_refresh.models = sample_agy_options().0;
    view_refresh.model = Some(json!({"id": "gemini-4-carbon", "name": "Gemini 4 Carbon", "provider": "acp:antigravity"}));
    apply_provider_scope_to_view(&mut view_refresh, "gemini-魔方", Some(&configured), None);
    assert_eq!(view_refresh.models.len(), 3);
    assert_eq!(
        view_refresh.model.as_ref().map(|m| text(m, "id")).as_deref(),
        Some("gemini-4-carbon-GLOBALAI_GEMINI")
    );
}

#[test]
fn resolves_acp_permission_auto_replies_by_policy_and_tool_kind() {
    let read_req = json!({
        "toolCall": {
            "title": "File C:/Users/79988/Desktop/iris-analysis-report/outputs/metrics_summary.json",
            "rawInput": { "Path": "C:\\Users\\79988\\Desktop\\metrics.json", "StartLine": 801, "EndLine": 1600 }
        },
        "options": [
            { "optionId": "allow_once", "name": "Allow", "kind": "allow_once" },
            { "optionId": "reject_once", "name": "Deny", "kind": "reject_once" }
        ]
    });
    let cmd_req = json!({
        "toolCall": {
            "title": "Get-ChildItem -Path C:\\Users\\79988\\Desktop",
            "rawInput": { "CommandLine": "Get-ChildItem -Path C:\\Users\\79988\\Desktop" }
        },
        "options": [
            { "optionId": "allow_once", "name": "Allow", "kind": "allow_once" },
            { "optionId": "reject_once", "name": "Deny", "kind": "reject_once" }
        ]
    });

    let ask = HostToolsPolicy {
        permission: "ask".into(),
        ..HostToolsPolicy::default()
    };
    assert_eq!(resolve_permission_auto_reply(&ask, &read_req), None);
    assert_eq!(resolve_permission_auto_reply(&ask, &cmd_req), None);

    let allow_read = HostToolsPolicy {
        permission: "allow_read".into(),
        ..HostToolsPolicy::default()
    };
    assert_eq!(
        resolve_permission_auto_reply(&allow_read, &read_req),
        Some(json!({ "outcome": "selected", "optionId": "allow_once" }))
    );
    assert_eq!(resolve_permission_auto_reply(&allow_read, &cmd_req), None);

    let allow_all = HostToolsPolicy {
        permission: "allow_all".into(),
        ..HostToolsPolicy::default()
    };
    assert_eq!(
        resolve_permission_auto_reply(&allow_all, &cmd_req),
        Some(json!({ "outcome": "selected", "optionId": "allow_once" }))
    );

    let deny = HostToolsPolicy {
        permission: "deny".into(),
        ..HostToolsPolicy::default()
    };
    assert_eq!(
        resolve_permission_auto_reply(&deny, &read_req),
        Some(json!({ "outcome": "selected", "optionId": "reject_once" }))
    );
}

#[test]
fn normalizes_acp_usage_update_and_merges_prompt_breakdown() {
    let updated = merge_acp_usage_update(
        &Value::Null,
        &json!({ "sessionUpdate": "usage_update", "used": 13023, "size": 1048576 }),
    );
    assert_eq!(updated["tokens"], json!(13023));
    assert_eq!(updated["window"], json!(1048576));
    let pct = updated["percent"].as_f64().unwrap();
    assert!((pct - (13023.0 / 1048576.0 * 100.0)).abs() < 1e-6);

    let with_usage = merge_acp_prompt_usage(
        &updated,
        &json!({
            "inputTokens": 8345,
            "outputTokens": 678,
            "cachedReadTokens": 4000,
            "cachedWriteTokens": 0,
            "totalTokens": 13023
        }),
    );
    assert_eq!(with_usage["tokens"], json!(13023));
    assert_eq!(with_usage["usage"]["input"], json!(8345));
    assert_eq!(with_usage["usage"]["output"], json!(678));
    assert_eq!(with_usage["usage"]["cacheRead"], json!(4000));
    assert_eq!(with_usage["usage"]["cacheWrite"], json!(0));

    // Subsequent usage_update keeps breakdown intact while advancing tokens/percent.
    let next = merge_acp_usage_update(
        &with_usage,
        &json!({ "sessionUpdate": "usage_update", "used": 26046, "size": 1048576 }),
    );
    assert_eq!(next["tokens"], json!(26046));
    assert_eq!(next["usage"]["input"], json!(8345));
}

#[test]
fn settles_streaming_antigravity_reply_on_usage_update() {
    let make_view = |harness_id: &str| {
        let mut view = SessionView::new(SessionBinding {
            id: "s1".into(),
            workspace_id: "w1".into(),
            harness_id: harness_id.into(),
            title: "test".into(),
            title_is_placeholder: false,
            native_session_id: None,
            native_session_path: None,
            archived: false,
            pinned: false,
            read_only: false,
            imported: false,
            temporary: false,
            updated_at: 1,
            preferences: SessionPreferences::default(),
            subagent: None,
            tmp_fork: None,
        });
        view.messages.push(Message {
            id: "m0".into(),
            kind: "message".into(),
            role: "user".into(),
            text: "launch dev server".into(),
            streaming: true,
            status: "streaming".into(),
            ..Message::default()
        });
        view.messages.push(Message {
            id: "m1".into(),
            kind: "message".into(),
            role: "assistant".into(),
            text: "launched dev server".into(),
            streaming: true,
            status: "streaming".into(),
            ..Message::default()
        });
        view
    };

    let mut agy_view = make_view("acp:antigravity");
    apply_acp_usage_update(
        &mut agy_view,
        &json!({ "sessionUpdate": "usage_update", "used": 108, "size": 1048576 }),
    );
    assert!(!agy_view.messages[0].streaming);
    assert_eq!(agy_view.messages[0].status, "completed");
    assert!(!agy_view.messages[1].streaming);
    assert_eq!(agy_view.messages[1].status, "completed");

    let mut codex_view = make_view("acp:codex");
    apply_acp_usage_update(
        &mut codex_view,
        &json!({ "sessionUpdate": "usage_update", "used": 108, "size": 1048576 }),
    );
    assert!(codex_view.messages[0].streaming);
    assert_eq!(codex_view.messages[0].status, "streaming");
    assert!(codex_view.messages[1].streaming);
    assert_eq!(codex_view.messages[1].status, "streaming");
}

#[test]
fn strips_trailing_model_id_from_antigravity_display_names() {
    assert_eq!(
        normalize_acp_model_name(
            "acp:antigravity",
            "gemini-4-hydrogen-GLOBALAI_GEMINI",
            "Gemini 4 Hydrogen (gemini-4-hydrogen-GLOBALAI_GEMINI)",
        ),
        "Gemini 4 Hydrogen"
    );
    assert_eq!(
        normalize_acp_model_name(
            "acp:antigravity",
            "gemini-4-hydrogen-BBWW_GEMINI_DIRECT_2",
            "Gemini 4 Hydrogen (gemini-4-hydrogen-BBWW_GEMINI_DIRECT_2)",
        ),
        "Gemini 4 Hydrogen"
    );
    assert_eq!(
        normalize_acp_model_name(
            "acp:antigravity",
            "gemini-4-hydrogen-xhigh",
            "Gemini 4 Hydrogen (XHigh)",
        ),
        "Gemini 4 Hydrogen (XHigh)"
    );
    assert_eq!(
        normalize_acp_model_name(
            "acp:codex",
            "gpt-5.3-codex",
            "GPT 5.3 Codex (gpt-5.3-codex)",
        ),
        "GPT 5.3 Codex (gpt-5.3-codex)"
    );

    let mut view = SessionView::new(SessionBinding {
        id: "s-agy-names".into(),
        workspace_id: "w1".into(),
        harness_id: "acp:antigravity".into(),
        title: "新会话".into(),
        title_is_placeholder: true,
        native_session_id: None,
        native_session_path: None,
        archived: false,
        pinned: false,
        read_only: false,
        imported: false,
        temporary: false,
        updated_at: 1,
        preferences: SessionPreferences::default(),
        subagent: None,
        tmp_fork: None,
    });
    apply_session(
        &mut view,
        &json!({
            "sessionId": "native-1",
            "configOptions": [{
                "id": "model",
                "name": "Model",
                "category": "model",
                "type": "select",
                "currentValue": "gemini-4-hydrogen-GLOBALAI_GEMINI",
                "options": [
                    {
                        "value": "gemini-4-hydrogen-GLOBALAI_GEMINI",
                        "name": "Gemini 4 Hydrogen (gemini-4-hydrogen-GLOBALAI_GEMINI)"
                    },
                    {
                        "value": "gemini-4-hydrogen-BBWW_GEMINI_DIRECT_2",
                        "name": "Gemini 4 Hydrogen (gemini-4-hydrogen-BBWW_GEMINI_DIRECT_2)"
                    }
                ]
            }]
        }),
    );
    apply_provider_scope_to_view(
        &mut view,
        "魔方-gemini",
        Some(&[
            "gemini-4-hydrogen-GLOBALAI_GEMINI".to_string(),
            "gemini-4-hydrogen-BBWW_GEMINI_DIRECT_2".to_string(),
        ]),
        None,
    );
    assert_eq!(text(&view.models[0], "name"), "Gemini 4 Hydrogen");
    assert_eq!(text(&view.models[1], "name"), "Gemini 4 Hydrogen");
    assert_eq!(text(view.model.as_ref().unwrap(), "name"), "Gemini 4 Hydrogen");
    assert_eq!(text(view.model.as_ref().unwrap(), "provider"), "魔方-gemini");
}

#[test]
fn destructive_commands_block_auto_allow_and_never_escalate_to_allow_always() {
    let allow_all = HostToolsPolicy {
        permission: "allow_all".into(),
        read: "allow".into(),
        write: "allow".into(),
        allow_outside_workspace: false,
    };
    let destructive = json!({
        "toolCall": {
            "title": "Run shell",
            "rawInput": { "command": "git push --force origin main" }
        },
        "options": [
            { "optionId": "once", "kind": "allow_once", "name": "Allow once" },
            { "optionId": "reject", "kind": "reject_once", "name": "Reject" }
        ]
    });
    assert!(super::protocol::is_destructive_command("rm -rf /tmp/foo"));
    assert!(super::protocol::is_destructive_command("git reset --hard HEAD~1"));
    assert!(super::protocol::is_destructive_command("git branch -D feat"));
    assert!(!super::protocol::is_destructive_command("git status"));
    assert_eq!(resolve_permission_auto_reply(&allow_all, &destructive), None);

    // Must NOT auto-select `allow_always` when `allow_once` is missing.
    let always_only = json!({
        "toolCall": { "title": "Read file", "kind": "read" },
        "options": [
            { "optionId": "always", "kind": "allow_always", "name": "Always allow" },
            { "optionId": "reject", "kind": "reject_once", "name": "Reject" }
        ]
    });
    assert_eq!(resolve_permission_auto_reply(&allow_all, &always_only), None);
}

#[test]
fn settle_unfinished_turn_messages_clears_streaming_and_fails_running_tools() {
    let mut view = SessionView::new(SessionBinding {
        id: "s-settle".into(),
        workspace_id: "w1".into(),
        harness_id: "pi".into(),
        native_session_id: None,
        native_session_path: None,
        title: "t".into(),
        title_is_placeholder: false,
        pinned: false,
        archived: false,
        read_only: false,
        imported: false,
        temporary: false,
        updated_at: 1,
        preferences: SessionPreferences::default(),
        subagent: None,
        tmp_fork: None,
    });
    view.messages.push(Message {
        id: "m1".into(),
        kind: "message".into(),
        role: "assistant".into(),
        text: "partial".into(),
        status: "streaming".into(),
        streaming: true,
        ..Message::default()
    });
    view.messages.push(Message {
        id: "t1".into(),
        kind: "toolCall".into(),
        role: "tool".into(),
        status: "in_progress".into(),
        streaming: true,
        ..Message::default()
    });
    settle_unfinished_turn_messages(&mut view, true);
    assert!(!view.messages[0].streaming);
    assert_eq!(view.messages[0].status, "error");
    assert!(!view.messages[1].streaming);
    assert_eq!(view.messages[1].status, "error");
    assert!(view.messages[1].is_error);
    assert!(!view.messages[1].text.is_empty());
}

#[test]
fn merge_acp_usage_update_guards_placeholder_windows_and_bounded_replay_keeps_user_boundaries() {
    let existing = json!({ "tokens": 50_000, "window": 1_000_000, "size": 1_000_000 });
    // Mid-stream smaller placeholder without cost must NOT shrink known window.
    let mid = json!({ "used": 60_000, "size": 200_000 });
    let merged = super::protocol::merge_acp_usage_update(&existing, &mid);
    assert_eq!(merged["window"], 1_000_000);
    assert_eq!(merged["used"], 60_000);
    // Zero size ignored.
    let zero = json!({ "used": 70_000, "size": 0 });
    let merged_zero = super::protocol::merge_acp_usage_update(&existing, &zero);
    assert_eq!(merged_zero["window"], 1_000_000);

    let msgs = vec![
        Message { kind: "message".into(), role: "user".into(), text: format!("turn1 {}", "a".repeat(90_000)), ..Message::default() },
        Message { kind: "message".into(), role: "assistant".into(), text: "reply1".into(), ..Message::default() },
        Message { kind: "message".into(), role: "user".into(), text: "turn2".into(), ..Message::default() },
        Message { kind: "message".into(), role: "assistant".into(), text: "reply2".into(), ..Message::default() },
    ];
    let replay = super::protocol::build_bounded_acp_replay(&msgs, Some(4_000), true).unwrap();
    assert!(!replay.contains("turn1"));
    assert!(replay.contains("turn2"));
    assert!(replay.contains("reply2"));
}
