use super::super::{bridge::lock, coordinator::{Host, Runtime}, history, protocol::*, providers};
use super::antigravity::{
    apply_provider_scope_with_preferred, extract_antigravity_update_steps,
    is_antigravity_interaction_permission,
};
use super::protocol::{
    apply_acp_usage_update, apply_config, bound_tail, resolve_permission_auto_reply,
    sanitize_acp_tool_payload, TOOL_TEXT_LIMIT,
};
use serde_json::{json, Value};
use std::sync::Arc;

impl Host {
    pub fn handle_acp_frame(self: &Arc<Self>, id: &str, runtime: &Arc<Runtime>, frame: Value) {
        let method = text(&frame, "method");
        let params = frame.get("params").cloned().unwrap_or(Value::Null);
        if method == "session/update" {
            let update_peek = params.get("update").unwrap_or(&Value::Null);
            let kind_peek = text(update_peek, "sessionUpdate");
            if kind_peek == "tool_call_update" {
                let status = update_peek.get("status").and_then(Value::as_str);
                let is_pending = matches!(status, None | Some("in_progress" | "pending"));
                if is_pending
                    && update_peek.get("title").is_none()
                    && update_peek.get("locations").is_none()
                    && update_peek.get("rawInput").is_none()
                    && update_peek.get("rawOutput").is_none()
                {
                    let empty_content = update_peek
                        .get("content")
                        .and_then(Value::as_array)
                        .map(|c| {
                            !c.iter().any(|entry| entry.get("diff").is_some())
                                && c.iter()
                                    .map(|entry| {
                                        history::content_text(entry.get("content").unwrap_or(entry))
                                            .len()
                                    })
                                    .sum::<usize>()
                                    == 0
                        })
                        .unwrap_or(true);
                    if empty_content {
                        return;
                    }
                }
            }
        }
        runtime.touch_activity();
        match method.as_str() {
            "session/update" => {
                let update = params.get("update").unwrap_or(&Value::Null);
                let kind = text(update, "sessionUpdate");
                let event_ts = {
                    let explicit = history::parse_timestamp_ms(
                        update.get("timestamp").or_else(|| params.get("timestamp")),
                    );
                    if explicit > 0 {
                        explicit
                    } else if runtime
                        .loading_history
                        .load(std::sync::atomic::Ordering::Acquire)
                    {
                        0
                    } else {
                        now_ms()
                    }
                };
                let pending_overlay = lock(&runtime.pending_config).clone();
                let config_scope = if kind == "config_option_update" {
                    self.view(id).ok().map(|v| {
                        providers::acp_provider_scope(
                            self,
                            id,
                            &v.binding.harness_id,
                            v.binding.native_session_id.is_some(),
                        )
                    })
                } else {
                    None
                };
                self.update(id, Some(&runtime.instance), |v| {
                    if matches!(v.state.as_str(), "working" | "stopping")
                        && matches!(
                            kind.as_str(),
                            "agent_message_chunk"
                                | "agent_thought_chunk"
                                | "user_message_chunk"
                                | "tool_call"
                                | "tool_call_update"
                                | "plan"
                        )
                    {
                        v.binding.updated_at = now();
                    }
                    match kind.as_str() {
                        "agent_message_chunk" | "agent_thought_chunk" | "user_message_chunk" => {
                            let role = if kind == "user_message_chunk" {
                                "user"
                            } else {
                                "assistant"
                            };
                            let thought = kind == "agent_thought_chunk";
                            let content = update.get("content").unwrap_or(&Value::Null);
                            let chunk = history::content_text(content);
                            let update_message_id = update
                                .get("messageId")
                                .and_then(Value::as_str)
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .map(str::to_string);
                            let same = v
                                .messages
                                .last()
                                .filter(|m| m.kind == "message" && m.role == role && m.streaming)
                                .map(|m| m.id.clone());
                            if role == "user" && same.is_none() {
                                let trimmed = chunk.trim();
                                if let Some(pending) = v.messages.iter_mut().rev().find(|m| {
                                    m.role == "user"
                                        && matches!(
                                            m.raw_kind.as_str(),
                                            "pending_user_echo" | "pending_steer"
                                        )
                                        && (trimmed.is_empty()
                                            || m.text.trim() == trimmed
                                            || m.text.contains(trimmed)
                                            || trimmed.contains(m.text.trim()))
                                }) {
                                    pending.raw_kind = "confirmed_user".into();
                                    return;
                                }
                            }
                            if same.is_none() {
                                let msg_id = new_id();
                                let source_event_id = if role == "assistant" {
                                    update_message_id.clone().or_else(|| {
                                        crate::agent_host::driver::driver_for(&v.binding.harness_id)
                                            .is_codex()
                                            .then_some(msg_id.clone())
                                    })
                                } else {
                                    None
                                };
                                v.messages.push(Message {
                                    id: msg_id,
                                    kind: "message".into(),
                                    role: role.into(),
                                    streaming: true,
                                    status: "streaming".into(),
                                    created_at: event_ts,
                                    raw_kind: kind.clone(),
                                    source_event_id,
                                    ..Message::default()
                                });
                            }
                            if let Some(message) = v.messages.last_mut() {
                                if role == "assistant" {
                                    if let Some(mid) = update_message_id {
                                        message.source_event_id = Some(mid);
                                    }
                                }
                                if thought {
                                    message.thinking.push_str(&chunk);
                                } else {
                                    message.text.push_str(&chunk);
                                }
                                if let Some(img) = history::normalize_image_value(content) {
                                    message.images.push(img);
                                }
                            }
                        }
                        "tool_call" | "tool_call_update" => {
                            for message in &mut v.messages {
                                message.streaming = false;
                            }
                            let call = text(update, "toolCallId");
                            let raw_title = update.get("title").and_then(Value::as_str);
                            let raw_kind = update.get("kind").and_then(Value::as_str);
                            let is_update_steps = runtime.acp_state().is_some_and(|acp| {
                                let mut calls = lock(&acp.update_steps_calls);
                                if raw_title == Some("Run update_steps")
                                    && matches!(raw_kind, None | Some("") | Some("other"))
                                {
                                    calls.insert(call.clone());
                                }
                                let tracked = calls.contains(&call);
                                if tracked
                                    && matches!(
                                        update.get("status").and_then(Value::as_str),
                                        Some("completed" | "failed" | "error")
                                    )
                                {
                                    calls.remove(&call);
                                }
                                tracked
                            });
                            if is_update_steps {
                                if let Some(entries) = update
                                    .get("rawInput")
                                    .and_then(extract_antigravity_update_steps)
                                {
                                    let plan_id = format!("acp-plan:{}:{call}", runtime.instance);
                                    let serialized =
                                        serde_json::to_string_pretty(&entries).unwrap_or_default();
                                    if let Some(plan_msg) =
                                        v.messages.iter_mut().rfind(|m| m.id == plan_id)
                                    {
                                        plan_msg.text = serialized;
                                    } else {
                                        v.messages.push(Message {
                                            id: plan_id,
                                            kind: "plan".into(),
                                            role: "system".into(),
                                            text: serialized,
                                            created_at: event_ts,
                                            raw_kind: kind.clone(),
                                            ..Message::default()
                                        });
                                    }
                                }
                                return;
                            }
                            let existing = v
                                .messages
                                .iter()
                                .rposition(|m| m.tool_call_id == call && m.kind == "toolCall");
                            let index = if let Some(i) = existing {
                                i
                            } else {
                                v.messages.push(Message {
                                    id: format!("acp-tool:{}:{call}", runtime.instance),
                                    kind: "toolCall".into(),
                                    role: "tool".into(),
                                    tool_call_id: call,
                                    created_at: event_ts,
                                    raw_kind: kind.clone(),
                                    ..Message::default()
                                });
                                v.messages.len() - 1
                            };
                            let tool = &mut v.messages[index];
                            if let Some(title) = update.get("title").and_then(Value::as_str) {
                                let first_line = title
                                    .lines()
                                    .map(str::trim)
                                    .find(|l| !l.is_empty())
                                    .unwrap_or(title);
                                tool.tool_name = bound_tail(first_line, TOOL_TEXT_LIMIT);
                            }
                            // Fold Antigravity `<conv-uuid>:<seq>` and Claude `parentToolUseId`
                            // subagent tool calls cleanly without breaking the main text stream.
                            let parent_call_id = update
                                .pointer("/_meta/claudeCode/parentToolUseId")
                                .and_then(Value::as_str)
                                .map(str::to_string)
                                .or_else(|| {
                                    let (prefix, suffix) = tool.tool_call_id.rsplit_once(':')?;
                                    (prefix.len() >= 16
                                        && prefix.contains('-')
                                        && suffix.chars().all(|c| c.is_ascii_digit()))
                                    .then(|| prefix.to_string())
                                });
                            if let Some(parent_id) = parent_call_id {
                                tool.raw_kind = "subagent_tool".into();
                                if let Some(obj) = tool.arguments.as_object_mut() {
                                    obj.entry("parentToolCallId".to_string())
                                        .or_insert_with(|| json!(parent_id));
                                } else if tool.arguments.is_null() {
                                    tool.arguments = json!({ "parentToolCallId": parent_id });
                                }
                            }
                            if let Some(tk) = update.get("kind").and_then(Value::as_str) {
                                tool.tool_kind = tk.into();
                            }
                            if let Some(locs) = update.get("locations").and_then(Value::as_array) {
                                if !locs.is_empty() {
                                    tool.locations = locs.clone();
                                }
                            }
                            if let Some(status) = update.get("status").and_then(Value::as_str) {
                                tool.status = status.into();
                                tool.is_error = matches!(status, "failed" | "error");
                            }
                            if let Some(args) = update.get("rawInput") {
                                let is_empty_obj = args
                                    .as_object()
                                    .is_some_and(serde_json::Map::is_empty);
                                let has_existing = tool
                                    .arguments
                                    .as_object()
                                    .is_some_and(|o| !o.is_empty());
                                if !(args.is_null() || is_empty_obj && has_existing) {
                                    tool.arguments = sanitize_acp_tool_payload(args);
                                    tool.clamp_arguments_size();
                                }
                            }
                            if let Some(output) = update.get("rawOutput") {
                                let sanitized_output = sanitize_acp_tool_payload(output);
                                let next_text = if sanitized_output.is_string() {
                                    sanitized_output.as_str().unwrap_or_default().into()
                                } else {
                                    serde_json::to_string_pretty(&sanitized_output)
                                        .unwrap_or_default()
                                };
                                tool.text = next_text;
                            }
                            if let Some(content) = update.get("content").and_then(Value::as_array) {
                                let mut diffs = vec![];
                                let mut blocks = vec![];
                                for c in content {
                                    let cleaned = sanitize_acp_tool_payload(c);
                                    if let Some(diff) = cleaned.get("diff") {
                                        diffs.push(diff.clone());
                                        let old_t = text(diff, "oldText");
                                        let new_t = text(diff, "newText");
                                        if !old_t.is_empty() || !new_t.is_empty() {
                                            blocks.push(format!("--- old\n{old_t}\n+++ new\n{new_t}"));
                                        }
                                    } else {
                                        let txt = history::content_text(
                                            cleaned.get("content").unwrap_or(&cleaned),
                                        );
                                        if !txt.is_empty() {
                                            blocks.push(bound_tail(&txt, TOOL_TEXT_LIMIT));
                                        }
                                    }
                                }
                                if let Some(first) = diffs.first() {
                                    tool.diff = if diffs.len() == 1 {
                                        Some(first.clone())
                                    } else {
                                        Some(json!({ "items": diffs }))
                                    };
                                }
                                if !blocks.is_empty() {
                                    tool.text = bound_tail(&blocks.join("\n"), TOOL_TEXT_LIMIT * 2);
                                }
                            }
                        }
                        "config_option_update" => {
                            if let Some(config) = update.get("configOptions").and_then(Value::as_array)
                            {
                                let previous_model_id = v
                                    .model
                                    .as_ref()
                                    .map(|m| text(m, "id"))
                                    .filter(|s| !s.is_empty());
                                apply_config(v, config.clone());
                                if let Some((ref label, ref allowed)) = config_scope {
                                    apply_provider_scope_with_preferred(
                                        v,
                                        label,
                                        allowed.as_deref(),
                                        None,
                                        previous_model_id.as_deref(),
                                    );
                                }
                                pending_overlay.overlay_on_view(v);
                            }
                        }
                        "current_mode_update" => {
                            if let Some(mode) = v
                                .config_options
                                .iter_mut()
                                .find(|c| text(c, "id") == "$mode")
                            {
                                mode["currentValue"] =
                                    update.get("currentModeId").cloned().unwrap_or(Value::Null);
                            }
                            pending_overlay.overlay_on_view(v);
                        }
                        "session_info_update" => {
                            if let Some(title) = update
                                .get("title")
                                .and_then(Value::as_str)
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                            {
                                v.binding.title = title.chars().take(160).collect();
                                v.binding.title_is_placeholder = false;
                            }
                        }
                        "available_commands_update" => {
                            v.commands = update
                                .get("availableCommands")
                                .and_then(Value::as_array)
                                .cloned()
                                .unwrap_or_default();
                            v.capabilities.supports_skills = !v.commands.is_empty();
                            let has_compact_cmd = v.commands.iter().any(|cmd| {
                                matches!(
                                    cmd.get("name").and_then(Value::as_str).map(str::to_ascii_lowercase).as_deref(),
                                    Some("compact" | "compress")
                                )
                            });
                            if has_compact_cmd {
                                v.capabilities.supports_compaction = true;
                            }
                        }
                        "plan" => {
                            v.messages.push(Message {
                                id: new_id(),
                                kind: "plan".into(),
                                role: "system".into(),
                                text: serde_json::to_string_pretty(
                                    update.get("entries").unwrap_or(&Value::Null),
                                )
                                .unwrap_or_default(),
                                raw_kind: kind.clone(),
                                ..Message::default()
                            });
                        }
                        "usage_update" => {
                            apply_acp_usage_update(v, update);
                        }
                        _ => {}
                    }
                });
            }
            "session/request_permission" => {
                let Some(native_id) = frame.get("id").cloned() else {
                    return;
                };
                let policy = self
                    .view(id)
                    .ok()
                    .map(|v| self.host_tools_policy(&v.binding.harness_id))
                    .unwrap_or_default();
                if !is_antigravity_interaction_permission(&params) {
                    if let Some(outcome) = resolve_permission_auto_reply(&policy, &params) {
                        if let Err(err) = runtime
                            .bridge
                            .send(json!({"jsonrpc":"2.0","id":native_id,"result":{"outcome": outcome}}))
                        {
                            runtime.bridge.diagnostic(format!("自动审批回复失败：{err}"));
                        }
                        self.update(id, Some(&runtime.instance), |v| {
                            v.capabilities.supports_permission = true;
                        });
                        return;
                    }
                }
                let key = new_id();
                if let Some(acp) = runtime.acp_state() {
                    lock(&acp.permission_ids).insert(key.clone(), native_id);
                }
                let tool = params.get("toolCall").unwrap_or(&Value::Null);
                let is_interaction = is_antigravity_interaction_permission(&params);
                let sanitized_input = tool
                    .get("rawInput")
                    .map(sanitize_acp_tool_payload)
                    .filter(|v| !v.is_null() && !v.as_object().is_some_and(serde_json::Map::is_empty));
                let inbox_key = key.clone();
                let inbox_title = text(tool, "title");
                let inbox_message = if is_interaction {
                    String::new()
                } else {
                    sanitized_input
                        .as_ref()
                        .map(|v| serde_json::to_string_pretty(v).unwrap_or_default())
                        .unwrap_or_default()
                };
                let raw_options = params
                    .get("options")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                let inbox_options = super::super::bot::extract_inbox_options(&raw_options)
                    .or_else(|| Some(vec!["批准一次".into(), "拒绝".into()]));
                self.update(id, Some(&runtime.instance), |v| {
                    v.capabilities.supports_permission = true;
                    v.pending_requests.push(PendingRequest {
                        id: key,
                        kind: "permission".into(),
                        title: inbox_title.clone(),
                        message: inbox_message.clone(),
                        options: raw_options,
                        default_value: String::new(),
                    });
                });
                self.project_permission_to_inbox(
                    id,
                    &inbox_key,
                    &inbox_title,
                    &inbox_message,
                    inbox_options,
                );
            }
            "elicitation/create" => {
                let Some(native_id) = frame.get("id").cloned() else {
                    return;
                };
                let key = format!("elicitation:{}", new_id());
                let title = params
                    .get("message")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("代理需要你的输入")
                    .to_string();
                let props = params
                    .pointer("/requestedSchema/properties")
                    .and_then(Value::as_object);
                let (field_name, field_schema) = props
                    .and_then(|map| map.iter().next())
                    .map(|(k, v)| (k.clone(), v.clone()))
                    .unwrap_or_else(|| ("value".to_string(), json!({ "type": "string" })));
                let field_type = field_schema
                    .get("type")
                    .and_then(Value::as_str)
                    .unwrap_or("string");
                let mut options = Vec::<Value>::new();
                if let Some(enum_vals) = field_schema.get("enum").and_then(Value::as_array) {
                    for v in enum_vals {
                        if let Some(s) = v.as_str() {
                            options.push(json!({ "optionId": s, "name": s, "kind": "select" }));
                        }
                    }
                } else if let Some(one_of) = field_schema.get("oneOf").and_then(Value::as_array) {
                    for item in one_of {
                        let val = item.get("const").and_then(Value::as_str).unwrap_or("");
                        let label = item
                            .get("title")
                            .and_then(Value::as_str)
                            .unwrap_or(val);
                        if !val.is_empty() {
                            options.push(json!({ "optionId": val, "name": label, "kind": "select" }));
                        }
                    }
                }
                let kind = if !options.is_empty() {
                    "select"
                } else if field_type == "boolean" {
                    "confirm"
                } else {
                    "input"
                };
                let default_value = field_schema
                    .get("default")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let description = field_schema
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                if let Some(acp) = runtime.acp_state() {
                    lock(&acp.elicitation_ids).insert(
                        key.clone(),
                        json!({
                            "rpcId": native_id,
                            "field": field_name,
                            "type": field_type,
                            "options": options,
                        }),
                    );
                }
                let inbox_opts = if !options.is_empty() {
                    super::super::bot::extract_inbox_options(&options)
                } else if kind == "confirm" {
                    Some(vec!["确认".into(), "取消".into()])
                } else {
                    None
                };
                self.update(id, Some(&runtime.instance), |v| {
                    v.capabilities.supports_extension_ui = true;
                    v.pending_requests.push(PendingRequest {
                        id: key.clone(),
                        kind: kind.into(),
                        title: title.clone(),
                        message: description.clone(),
                        options,
                        default_value,
                    });
                });
                self.project_permission_to_inbox(id, &key, &title, &description, inbox_opts);
            }
            "fs/read_text_file" | "fs/write_text_file" => {
                let Some(request_id) = frame.get("id").cloned() else {
                    return;
                };
                let host = self.clone();
                let sid = id.to_string();
                let run = runtime.clone();
                tokio::spawn(async move {
                    let reply = host
                        .agent_file(&sid, &params, method == "fs/write_text_file", true)
                        .await;
                    let result = match reply {
                        Ok(value) => json!({"jsonrpc":"2.0","id":request_id,"result":value}),
                        Err(e) => {
                            json!({"jsonrpc":"2.0","id":request_id,"error":{"code":-32000,"message":e}})
                        }
                    };
                    let _ = run.bridge.send(result);
                });
            }
            _ => {
                if let Some(request_id) = frame.get("id") {
                    let _ = runtime.bridge.send(json!({"jsonrpc":"2.0","id":request_id,"error":{"code":-32601,"message":"Codev 未声明支持此客户端方法"}}));
                }
            }
        }
    }
}
