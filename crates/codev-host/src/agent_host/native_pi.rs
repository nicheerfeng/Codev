use super::{
    bridge::{lock, Wire},
    coordinator::{Host, Runtime},
    history, pi_compaction,
    protocol::*,
};
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;
const QUERY_TIMEOUT: Duration = Duration::from_secs(120);
const METADATA_TIMEOUT: Duration = Duration::from_secs(3);

pub(super) fn build_context_value(usage: &Value, model: &Option<Value>) -> Value {
    let total = history::usage_total_tokens(usage);
    let window = model
        .as_ref()
        .and_then(|m| m.get("contextWindow"))
        .and_then(Value::as_u64);
    json!({
        "tokens": total,
        "window": window,
        "percent": window.filter(|w| *w > 0).map(|w| total as f64 / w as f64 * 100.0),
        "usage": usage,
    })
}

pub(super) fn public_model(model: &Value) -> Value {
    let mut output = serde_json::Map::new();
    for key in [
        "id",
        "provider",
        "name",
        "contextWindow",
        "maxTokens",
        "reasoning",
        "input",
        "thinkingLevelMap",
    ] {
        if let Some(value) = model.get(key) {
            output.insert(key.into(), value.clone());
        }
    }
    Value::Object(output)
}

pub(super) fn model_for_context(view: &SessionView) -> &Option<Value> {
    if view.active_model.is_some() { &view.active_model } else { &view.model }
}

fn apply_pi_state(view: &mut SessionView, state: &Value) {
    view.active_model = state.get("model").filter(|model| model.is_object()).map(public_model);
    let legacy_identity = view.model.as_ref().zip(view.active_model.as_ref())
        .is_some_and(|(selected, active)| text(selected, "provider").is_empty()
            && text(selected, "id") == text(active, "id"));
    if !view.model_pending || legacy_identity { view.model = view.active_model.clone(); }
    view.thinking_level = text(state, "thinkingLevel");
    view.capabilities.supports_images = view.active_model.as_ref()
        .and_then(|model| model["input"].as_array())
        .is_some_and(|input| input.iter().any(|value| value == "image"));
    view.capabilities.supports_context_usage = view.active_model.as_ref()
        .and_then(|model| model["contextWindow"].as_u64()).is_some_and(|window| window > 0);
    if state["isCompacting"] == true {
        view.state = "compacting".into();
    } else if state["isStreaming"] == true {
        view.state = "working".into();
    }
    if let Some(path) = state["sessionFile"].as_str() {
        view.binding.native_session_path = Some(super::metadata::display_path(std::path::Path::new(path)));
    }
    if let Some(id) = state["sessionId"].as_str() {
        view.binding.native_session_id = Some(id.into());
    }
    if let Some(title) = state["sessionName"]
        .as_str()
        .map(str::trim)
        .filter(|title| !title.is_empty())
    {
        view.binding.title = title.chars().take(160).collect();
        view.binding.title_is_placeholder = false;
    }
}

impl Host {
    pub async fn initialize_pi(
        self: &Arc<Self>,
        id: &str,
        runtime: &Arc<Runtime>,
    ) -> Result<(), String> {
        let view = self.view(id)?;
        let fresh = view.binding.native_session_id.is_none() && view.binding.native_session_path.is_none();
        let prefs = view.binding.preferences;
        let defaults = self.harness_preferences(&view.binding.harness_id);
        let mut state = runtime.bridge.request("get_state", json!({}), QUERY_TIMEOUT).await?;
        let model_pref = if prefs.model_id.as_deref().is_some_and(|id| !id.is_empty()) {
            &prefs
        } else if fresh {
            &defaults
        } else {
            &prefs
        };
        if let Some(model_id) = model_pref.model_id.as_deref().filter(|id| !id.is_empty()) {
            let current = state.get("model").unwrap_or(&Value::Null);
            let provider = model_pref.model_provider.as_deref().filter(|p| !p.is_empty());
            if text(current, "id") != model_id || provider.is_some_and(|p| text(current, "provider") != p) {
                let provider = match provider {
                    Some(provider) => provider.to_owned(),
                    None => runtime.bridge.request("get_available_models", json!({}), QUERY_TIMEOUT).await?
                        .get("models").and_then(Value::as_array)
                        .and_then(|models| models.iter().find(|model| text(model, "id") == model_id))
                        .map(|model| text(model, "provider"))
                        .ok_or_else(|| format!("Pi 找不到会话保存的模型：{model_id}"))?,
                };
                runtime.bridge.request("set_model", json!({"provider": provider, "modelId": model_id}), QUERY_TIMEOUT).await
                    .map_err(|error| format!("无法恢复 Pi 会话模型 {model_id}：{error}"))?;
                state = runtime.bridge.request("get_state", json!({}), QUERY_TIMEOUT).await?;
            }
        }
        let thinking = prefs.thinking_level.as_deref().filter(|level| !level.is_empty())
            .or_else(|| fresh.then_some(defaults.thinking_level.as_deref()).flatten().filter(|level| !level.is_empty()));
        if let Some(level) = thinking.filter(|level| text(&state, "thinkingLevel") != *level) {
            let levels = runtime.bridge.request("get_available_thinking_levels", json!({}), QUERY_TIMEOUT).await?;
            if levels["levels"].as_array().is_some_and(|levels| levels.iter().any(|value| value.as_str() == Some(level))) {
                runtime.bridge.request("set_thinking_level", json!({"level": level}), QUERY_TIMEOUT).await
                    .map_err(|error| format!("无法恢复 Pi 思考等级 {level}：{error}"))?;
                state["thinkingLevel"] = json!(level);
            }
        }
        self.validate_managed_pi_state(id, &mut state)?;
        // Model configuration is part of initialization for both Pi runtimes, not
        // background metadata that may arrive only after the first prompt.
        let (models, levels) = tokio::join!(
            runtime.bridge.request("get_available_models", json!({}), QUERY_TIMEOUT),
            runtime.bridge.request("get_available_thinking_levels", json!({}), QUERY_TIMEOUT),
        );
        let models = models.map_err(|error| format!("无法加载 Pi 模型列表：{error}"))?;
        let levels = levels.map_err(|error| format!("无法加载 Pi 思考等级：{error}"))?;
        let models = models["models"].as_array().ok_or("Pi 模型列表响应格式无效")?;
        let levels = levels["levels"].as_array().ok_or("Pi 思考等级响应格式无效")?;
        self.update(id, Some(&runtime.instance), |v| {
            apply_pi_state(v, &state);
            let started = runtime.pi_state().and_then(|pi| pi.models_at_start.as_ref());
            v.runtime_models = super::pi_models::loaded_models(models, started);
            v.thinking_levels = levels.iter().filter_map(Value::as_str).map(str::to_owned).collect();
            v.capabilities.supports_model_selection = true;
            v.capabilities.supports_thinking = v.thinking_levels.len() > 1;
            v.capabilities.supports_resume = true;
            v.capabilities.supports_fork = true;
            v.capabilities.supports_file_mentions = true;
            v.capabilities.supports_queue = true;
            v.capabilities.supports_compaction = true;
            v.capabilities.supports_extension_ui = true;
        });
        self.refresh_pi_model_choices(id);
        *lock(&runtime.native_id) = self.view(id)?.binding.native_session_id;
        Ok(())
    }

    fn validate_managed_pi_state(&self, id: &str, state: &mut Value) -> Result<(), String> {
        let view = self.view(id)?;
        if super::driver::driver_for(&view.binding.harness_id).is_managed_pi() {
            let cwd = self.session_cwd(id).ok_or("工作目录不存在")?;
            super::pi_rust::check_state(&self.directory, &view.binding, &cwd, state)?;
        }
        Ok(())
    }

    pub(super) async fn refresh_pi_metadata(&self, id: &str, runtime: &Runtime) {
        let Ok(before) = self.view(id) else { return };
        let (models, levels, commands) = tokio::join!(
            runtime.bridge.request("get_available_models", json!({}), METADATA_TIMEOUT),
            runtime.bridge.request("get_available_thinking_levels", json!({}), METADATA_TIMEOUT),
            runtime.bridge.request("get_commands", json!({}), METADATA_TIMEOUT),
        );
        self.update(id, Some(&runtime.instance), |v| {
            if v.model == before.model && v.thinking_level == before.thinking_level {
                if let Some(models) = models.ok().and_then(|v| v["models"].as_array().cloned()) {
                    let started = runtime.pi_state().and_then(|pi| pi.models_at_start.as_ref());
                    v.runtime_models = super::pi_models::loaded_models(&models, started);
                    v.capabilities.supports_model_selection = true;
                }
                if let Some(levels) = levels.ok().and_then(|v| v["levels"].as_array().cloned()) {
                    v.thinking_levels = levels.iter().filter_map(Value::as_str).map(str::to_owned).collect();
                    v.capabilities.supports_thinking = v.thinking_levels.len() > 1;
                }
            }
            if let Some(commands) = commands.ok().and_then(|v| v["commands"].as_array().cloned()) {
                v.capabilities.supports_skills = !commands.is_empty();
                v.commands = commands;
            }
        });
        self.refresh_pi_model_choices(id);
    }
    pub async fn refresh_pi(
        &self,
        id: &str,
        runtime: &Arc<Runtime>,
        initial: bool,
    ) -> Result<(), String> {
        let mut state = runtime
            .bridge
            .request("get_state", json!({}), Duration::from_secs(10))
            .await?;
        self.validate_managed_pi_state(id, &mut state)?;
        let (models, levels) = tokio::join!(
            runtime.bridge.request("get_available_models", json!({}), METADATA_TIMEOUT),
            runtime.bridge.request("get_available_thinking_levels", json!({}), METADATA_TIMEOUT),
        );
        let commands = if initial {
            runtime.bridge.request("get_commands", json!({}), METADATA_TIMEOUT).await.ok()
        } else {
            None
        };
        // Read native history in bounded pages; get_entries can return an unbounded lifetime transcript.
        let session_path = state
            .get("sessionFile")
            .and_then(Value::as_str)
            .map(std::path::PathBuf::from);
        let native_history = if initial {
            if let Some(path) = session_path.clone() {
                tokio::task::spawn_blocking(move || {
                    let history = history::read_pi(&path, None).ok();
                    let (_, usage) = history::pi_tail_summary(&path);
                    let tail_error = history::pi_tail_error(&path);
                    (history, usage, tail_error)
                })
                .await
                .ok()
            } else {
                None
            }
        } else {
            None
        };
        let (native_messages, tail_usage, tail_error) = match native_history {
            Some((msgs, usage, err)) => (msgs, usage, err),
            None => (None, None, None),
        };
        let messages = if initial && native_messages.is_none() {
            runtime
                .bridge
                .request("get_messages", json!({}), QUERY_TIMEOUT)
                .await
                .ok()
        } else {
            None
        };
        self.update(id, Some(&runtime.instance), |v| {
            if let Some(models) = models.ok().and_then(|data| data["models"].as_array().cloned()) {
                let started = runtime.pi_state().and_then(|pi| pi.models_at_start.as_ref());
                v.runtime_models = super::pi_models::loaded_models(&models, started);
            }
            apply_pi_state(v, &state);
            if let Some(levels) = levels.ok().and_then(|data| data["levels"].as_array().cloned()) {
                v.thinking_levels = levels.iter().filter_map(Value::as_str).map(str::to_owned).collect();
            }
            let base = super::driver::driver_for_wire(
                super::bridge::Wire::Pi,
                &v.binding.harness_id,
            )
            .baseline_capabilities();
            v.capabilities = Capabilities {
                supports_resume: true,
                supports_fork: true,
                supports_thinking: v.thinking_levels.len() > 1,
                supports_permission: false,
                supports_images: v
                    .active_model
                    .as_ref()
                    .and_then(|m| m.get("input"))
                    .and_then(Value::as_array)
                    .map(|a| a.iter().any(|i| i == "image"))
                    .unwrap_or(false),
                supports_file_mentions: true,
                supports_queue: true,
                supports_compaction: true,
                supports_model_selection: !v.models.is_empty(),
                supports_skills: commands
                    .as_ref()
                    .and_then(|c| c.get("commands"))
                    .and_then(Value::as_array)
                    .map(|c| !c.is_empty())
                    .unwrap_or(!v.commands.is_empty()),
                supports_extension_ui: true,
                supports_context_usage: v
                    .active_model
                    .as_ref()
                    .and_then(|m| m.get("contextWindow"))
                    .and_then(Value::as_u64)
                    .map(|w| w > 0)
                    .unwrap_or(false),
                ..base
            };
            if let Some(commands) = commands {
                v.commands = commands
                    .get("commands")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
            }
            let context_missing_or_zero = v.context.is_null()
                || v.context.get("tokens").and_then(Value::as_u64) == Some(0);
            if context_missing_or_zero && v.context["pendingUsage"] != true && v.context["estimated"] != true {
                if let Some(usage) = tail_usage {
                    v.context = build_context_value(&usage, model_for_context(v));
                }
            }
            if initial && v.error.is_none() {
                if let Some(err) = tail_error {
                    v.error = Some(err);
                }
            }
            if initial {
                if let Some((messages, offset)) = native_messages {
                    if v.history_loaded && v.history_offset < offset && !v.messages.is_empty() {
                        let tail_ids: std::collections::HashSet<String> =
                            messages.iter().map(|m| m.id.clone()).collect();
                        v.messages.retain(|m| !tail_ids.contains(&m.id));
                        v.messages.extend(messages);
                    } else {
                        v.messages = messages;
                        v.history_offset = offset;
                    }
                } else if let Some(messages) = messages {
                    let list = messages
                        .get("messages")
                        .and_then(Value::as_array)
                        .cloned()
                        .unwrap_or_default();
                    let mut normalized = vec![];
                    for (i, m) in list.iter().enumerate() {
                        for part in history::message_parts(m, &format!("restored:{i}")) {
                            history::push_with_tool_merge(&mut normalized, part);
                        }
                    }
                    v.messages = normalized;
                }
                v.history_loaded = true;
                v.history_available = true;
            }
            let pending = lock(&runtime.pending_config).clone();
            pending.overlay_on_view(v);
        });
        self.refresh_pi_model_choices(id);
        if let Some(native) = self.view(id)?.binding.native_session_id {
            *lock(&runtime.native_id) = Some(native);
        }
        self.persist(id)?;
        Ok(())
    }
    pub fn handle_frame(self: &Arc<Self>, id: &str, runtime: &Arc<Runtime>, frame: Value) {
        if self.view(id).ok().and_then(|v| v.instance_id).as_deref()
            != Some(runtime.instance.as_str())
        {
            return;
        }
        if runtime.bridge.wire == Wire::Acp {
            self.handle_acp_frame(id, runtime, frame);
            return;
        }
        let kind = text(&frame, "type");
        let managed = self
            .view(id)
            .is_ok_and(|view| super::driver::driver_for(&view.binding.harness_id).is_managed_pi());
        let mut finished = false;
        let mut title_changed = false;
        let mut pi_inbox_req: Option<(String, String, String, Option<Vec<String>>)> = None;
        self.update(id, Some(&runtime.instance), |v| {
            if matches!(
                kind.as_str(),
                "agent_start"
                    | "message_start"
                    | "message_update"
                    | "message_end"
                    | "tool_execution_start"
                    | "tool_execution_update"
                    | "tool_execution_end"
                    | "agent_end"
            ) {
                v.binding.updated_at = now();
            }
            match kind.as_str() {
                "agent_start" => {
                    if let Some(pi) = runtime.pi_state() {
                        pi.running.store(true, std::sync::atomic::Ordering::Release);
                    }
                    if v.state != "stopping" {
                        v.state = "working".into();
                        v.error = None;
                    }
                }
            "message_start" => {
                let m = frame.get("message").unwrap_or(&Value::Null);
                let role = text(m, "role");
                if role == "assistant" {
                    let message_id = new_id();
                    let parts = history::message_parts(m, &message_id);
                    if let Some(mut msg) = parts.into_iter().find(|p| p.kind == "message") {
                        msg.streaming = true;
                        msg.status = "streaming".into();
                        if msg.created_at == 0 {
                            msg.created_at = now_ms();
                        }
                        msg.raw_kind = kind.clone();
                        msg.source_event_id = None;
                        v.messages.push(msg);
                    } else {
                        v.messages.push(Message {
                            id: message_id,
                            kind: "message".into(),
                            role: "assistant".into(),
                            streaming: true,
                            status: "streaming".into(),
                            created_at: now_ms(),
                            raw_kind: kind.clone(),
                            ..Message::default()
                        });
                    }
                }
            }
            "message_update" => {
                if let Some(delta) = frame.get("assistantMessageEvent") {
                    let delta_type = text(delta, "type");
                    let idx = v
                        .messages
                        .iter()
                        .rposition(|m| m.role == "assistant" && m.kind == "message" && m.streaming);
                    let idx = match idx {
                        Some(i) => i,
                        None => {
                            v.messages.push(Message {
                                id: new_id(),
                                kind: "message".into(),
                                role: "assistant".into(),
                                streaming: true,
                                status: "streaming".into(),
                                created_at: now_ms(),
                                raw_kind: kind.clone(),
                                ..Message::default()
                            });
                            v.messages.len() - 1
                        }
                    };
                    let msg = &mut v.messages[idx];
                    match delta_type.as_str() {
                        "text_delta" => {
                            if let Some(piece) = delta.get("delta").and_then(Value::as_str) {
                                msg.text.push_str(piece);
                            }
                        }
                        "thinking_delta" => {
                            if let Some(piece) = delta.get("delta").and_then(Value::as_str) {
                                msg.thinking.push_str(piece);
                            }
                        }
                        "text_end" if msg.text.is_empty() => {
                            if let Some(full) = delta.get("content").and_then(Value::as_str) {
                                msg.text = full.into();
                            }
                        }
                        "thinking_end" if msg.thinking.is_empty() => {
                            if let Some(full) = delta.get("content").and_then(Value::as_str) {
                                msg.thinking = full.into();
                            }
                        }
                        _ => {}
                    }
                    if let Some(usage) = frame
                        .get("usage")
                        .or_else(|| delta.get("usage"))
                        .filter(|u| history::is_valid_pi_usage(None, u))
                    {
                        v.context = build_context_value(usage, model_for_context(v));
                    }
                } else {
                    let m = frame.get("message").unwrap_or(&Value::Null);
                    if text(m, "role") == "assistant" {
                        runtime.touch_activity();
                        let current = v
                            .messages
                            .iter()
                            .rev()
                            .find(|m| m.role == "assistant" && m.kind == "message" && m.streaming)
                            .map(|m| m.id.clone());
                        let message_id = current.unwrap_or_else(new_id);
                        for mut part in history::message_parts(m, &message_id) {
                            if part.kind != "message" {
                                continue;
                            }
                            part.streaming = true;
                            part.status = "streaming".into();
                            part.created_at = now_ms();
                            part.raw_kind = kind.clone();
                            part.source_event_id = None;
                            if let Some(old) = v.messages.iter_mut().find(|m| m.id == part.id) {
                                *old = part;
                            } else {
                                v.messages.push(part);
                            }
                        }
                    }
                }
            }
            "message_end" => {
                runtime.touch_activity();
                let m = frame.get("message").unwrap_or(&Value::Null);
                let role = text(m, "role");
                if role == "assistant" {
                    let streaming_idx = v
                        .messages
                        .iter()
                        .rposition(|m| m.role == "assistant" && m.kind == "message" && m.streaming);
                    let message_id = streaming_idx
                        .map(|i| v.messages[i].id.clone())
                        .unwrap_or_else(new_id);
                    let parts = history::message_parts(m, &message_id);
                    let final_msg = parts.into_iter().find(|p| p.kind == "message");
                    if let Some(mut part) = final_msg {
                        part.streaming = false;
                        part.status = if part.is_error { "error" } else { "completed" }.into();
                        if part.created_at == 0 {
                            part.created_at = streaming_idx
                                .map(|i| v.messages[i].created_at)
                                .filter(|t| *t > 0)
                                .unwrap_or_else(now_ms);
                        }
                        part.raw_kind = kind.clone();
                        part.source_event_id = None;
                        if let Some(idx) = streaming_idx {
                            v.messages[idx] = part;
                        } else {
                            v.messages.push(part);
                        }
                    } else if let Some(idx) = streaming_idx {
                        let empty = v.messages[idx].text.is_empty()
                            && v.messages[idx].thinking.is_empty()
                            && v.messages[idx].images.is_empty();
                        if empty {
                            v.messages.remove(idx);
                        } else {
                            v.messages[idx].streaming = false;
                            v.messages[idx].status = "completed".into();
                        }
                    }
                    if let Some(error) = m
                        .get("errorMessage")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        v.error = Some(error.into());
                    }
                    if let Some(usage) = m
                        .get("usage")
                        .filter(|u| history::is_valid_pi_usage(Some(m), u))
                    {
                        v.context = build_context_value(usage, model_for_context(v));
                    }
                } else if role == "user" {
                    let parts = history::message_parts(m, &new_id());
                    for mut part in parts {
                        if part.created_at == 0 {
                            part.created_at = now_ms();
                        }
                        part.raw_kind = "confirmed_user".into();
                        part.source_event_id = None;
                        let matched_idx = v
                            .messages
                            .iter()
                            .position(|old| {
                                old.role == "user"
                                    && old.raw_kind == "pending_user_echo"
                                    && old.optimistic_id.is_some()
                                    && part.optimistic_id.is_some()
                                    && old.optimistic_id == part.optimistic_id
                            })
                            .or_else(|| {
                                v.messages.iter().position(|old| {
                                    old.role == "user"
                                        && old.raw_kind == "pending_user_echo"
                                        && old.text == part.text
                                        && old.images.len() == part.images.len()
                                })
                            });
                        if let Some(idx) = matched_idx {
                            let pending = &mut v.messages[idx];
                            pending.raw_kind = "confirmed_user".into();
                            if pending.optimistic_id.is_none() {
                                pending.optimistic_id = part.optimistic_id.take();
                            }
                            continue;
                        }
                        if let Some(pi) = runtime.pi_state() {
                            let mut tracked = lock(&pi.steering);
                            if let Some(index) = tracked.iter().position(|q| {
                                q["text"] == part.text && q["images"].as_array().map_or(0, Vec::len) == part.images.len()
                            }) {
                                let item = tracked.remove(index);
                                part.id = text(&item, "id");
                                if let Some(opt_id) = item.get("optimisticId").and_then(Value::as_str) {
                                    part.optimistic_id = Some(opt_id.to_string());
                                }
                                v.messages.retain(|m| m.id != part.id);
                            }
                        }
                        v.messages.push(part);
                    }
                }
            }
            "tool_execution_start" => {
                runtime.touch_activity();
                let mut tool = Message {
                    id: format!("tool:{}", text(&frame, "toolCallId")),
                    kind: "toolCall".into(),
                    role: "tool".into(),
                    tool_name: text(&frame, "toolName"),
                    tool_call_id: text(&frame, "toolCallId"),
                    arguments: frame.get("args").cloned().unwrap_or(Value::Null),
                    status: "running".into(),
                    created_at: now_ms(),
                    raw_kind: kind.clone(),
                    ..Message::default()
                };
                tool.clamp_arguments_size();
                v.messages.push(tool);
            }
            "tool_execution_update" | "tool_execution_end" => {
                let call = text(&frame, "toolCallId");
                let output = frame
                    .get(if kind == "tool_execution_end" {
                        "result"
                    } else {
                        "partialResult"
                    })
                    .unwrap_or(&Value::Null);
                let result = history::content_text(output.get("content").unwrap_or(output));
                let diff = history::structured_diff(output.pointer("/details/diff"));
                let is_error = frame.get("isError") == Some(&json!(true));
                if let Some(tool) = v
                    .messages
                    .iter_mut()
                    .rev()
                    .find(|m| m.tool_call_id == call && m.kind == "toolCall")
                {
                    if !result.is_empty() {
                        tool.text = result;
                    }
                    if diff.is_some() {
                        tool.diff = diff;
                    }
                    tool.is_error = is_error;
                    tool.status = if kind != "tool_execution_end" {
                        "running"
                    } else if is_error {
                        "error"
                    } else {
                        "completed"
                    }
                    .into();
                }
            }
            "extension_ui_request" => {
                let request_id = text(&frame, "id");
                let method = text(&frame, "method");
                if matches!(method.as_str(), "select" | "confirm" | "input" | "editor") {
                    if !v.pending_requests.iter().any(|p| p.id == request_id) {
                        let title = text(&frame, "title");
                        let message = text(&frame, "message");
                        let options = frame
                            .get("options")
                            .and_then(Value::as_array)
                            .cloned()
                            .unwrap_or_default();
                        let inbox_opts = match method.as_str() {
                            "confirm" => Some(vec!["批准一次".into(), "拒绝".into()]),
                            "select" => super::bot::extract_inbox_options(&options),
                            _ => None,
                        };
                        pi_inbox_req = Some((
                            request_id.clone(),
                            title.clone(),
                            message.clone(),
                            inbox_opts,
                        ));
                        v.pending_requests.push(PendingRequest {
                            id: request_id,
                            kind: method,
                            title,
                            message,
                            options,
                            default_value: frame
                                .get("prefill")
                                .or_else(|| frame.get("text"))
                                .and_then(Value::as_str)
                                .unwrap_or_default()
                                .into(),
                        });
                    }
                } else if method == "notify" {
                    v.messages.push(Message {
                        id: new_id(),
                        kind: "notice".into(),
                        role: "system".into(),
                        text: text(&frame, "message"),
                        is_error: text(&frame, "notifyType") == "error",
                        created_at: now_ms(),
                        raw_kind: kind.clone(),
                        ..Message::default()
                    });
                } else if method == "setStatus" {
                    let key = text(&frame, "statusKey");
                    if !key.is_empty() {
                        if let Some(val) = frame.get("statusText").and_then(Value::as_str) {
                            v.statuses.insert(key, json!(val));
                        } else {
                            v.statuses.remove(&key);
                        }
                    }
                } else if method == "setWidget" {
                    let key = text(&frame, "widgetKey");
                    if !key.is_empty() {
                        if let Some(lines) = frame.get("widgetLines").and_then(Value::as_array) {
                            let joined = lines
                                .iter()
                                .filter_map(Value::as_str)
                                .collect::<Vec<_>>()
                                .join("\n");
                            v.statuses.insert(format!("widget:{key}"), json!(joined));
                        } else {
                            v.statuses.remove(&format!("widget:{key}"));
                        }
                    }
                } else if matches!(method.as_str(), "setTitle" | "setEditorText" | "set_editor_text") {
                    // Fire-and-forget UI hints from extensions; no RPC reply required.
                } else if !request_id.is_empty() {
                    // Cancel unknown interactive extension_ui_request instead of letting the extension hang and abort.
                    let _ = runtime.bridge.send(json!({
                        "type": "extension_ui_response",
                        "id": request_id,
                        "cancelled": true
                    }));
                }
            }
            "extension_error" => {
                let err = text(&frame, "error");
                if !err.is_empty() {
                    v.messages.push(Message {
                        id: new_id(),
                        kind: "notice".into(),
                        role: "system".into(),
                        text: format!("扩展报错：{err}"),
                        is_error: true,
                        created_at: now_ms(),
                        raw_kind: kind.clone(),
                        ..Message::default()
                    });
                }
            }
            "agent_end" => {
                settle_unfinished_turn_messages(v, false);
            }
            "session_info_changed" => {
                if let Some(title) = frame
                    .get("name")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|title| !title.is_empty())
                {
                    let title: String = title.chars().take(160).collect();
                    if v.binding.title != title || v.binding.title_is_placeholder {
                        v.binding.title = title;
                        v.binding.title_is_placeholder = false;
                        title_changed = true;
                    }
                }
            }
            "command_output" => {
                let output = text(&frame, "text");
                if !output.is_empty() {
                    v.messages.push(Message {
                        id: new_id(),
                        kind: "message".into(),
                        role: "assistant".into(),
                        text: output,
                        status: "completed".into(),
                        created_at: now_ms(),
                        raw_kind: kind.clone(),
                        ..Message::default()
                    });
                }
            }
            "prompt_result" if managed && frame["agentInvoked"] == false => {
                finished = v.state == "working";
                if finished { v.state = "idle".into(); }
            }
            "agent_settled" => {
                if let Some(pi) = runtime.pi_state() {
                    pi.running.store(false, std::sync::atomic::Ordering::Release);
                }
                let still_compacting = v.state == "compacting"
                    && runtime
                        .pi_state()
                        .is_some_and(|pi| pi.compacting.load(std::sync::atomic::Ordering::Acquire));
                finished = !still_compacting && v.busy() && v.state != "starting";
                if finished {
                    v.state = "idle".into();
                    let aborted = frame["aborted"] == true;
                    if aborted {
                        v.error = None;
                    }
                    settle_unfinished_turn_messages(v, aborted);
                }
                if let Some(error) = frame["error"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
                    if frame["aborted"] != true {
                        v.error = Some(error.into());
                    }
                }
            }
            "queue_update" => {
                // A shrinking native queue is not proof of delivery. Wait for message_end.
                if let Some(entries) = frame["steering"].as_array() {
                    for m in v.messages.iter_mut().filter(|m| m.raw_kind == "pending_steer") {
                        if entries.iter().any(|s| s == &m.text) { m.status = "queued".into(); }
                    }
                }
            }
            "auto_compaction_start" | "compaction_start" => {
                if let Some(pi) = runtime.pi_state() {
                    pi.compacting.store(true, std::sync::atomic::Ordering::Release);
                }
                if v.state != "stopping" && !pi_compaction::manual(v) {
                    pi_compaction::begin(v, false);
                }
            }
            "auto_compaction_end" | "compaction_end" => {
                if pi_compaction::manual(v) { return; }
                if let Some(pi) = runtime.pi_state() {
                    pi.compacting.store(false, std::sync::atomic::Ordering::Release);
                }
                if v.state == "compacting" {
                    let error = frame["errorMessage"].as_str().or_else(|| frame["error"].as_str());
                    let aborted = frame["aborted"] == true;
                    pi_compaction::finish(v, &frame["result"], aborted, error);
                    if (aborted || error.is_some()) && frame["willRetry"] != true && !v.queue.is_empty() {
                        v.queue_paused = true;
                    }
                    if frame["willRetry"] == true || runtime.pi_state().is_some_and(|pi| pi.running.load(std::sync::atomic::Ordering::Acquire)) {
                        v.state = "working".into();
                    } else {
                        v.state = "idle".into();
                        finished = true;
                    }
                }
            }
            "auto_retry_start" => {
                if v.state != "stopping" { v.state = "working".into(); }
            }
            "auto_retry_end" => {
                if frame.get("success") == Some(&json!(false)) {
                    let err = text(&frame, "finalError");
                    if !err.is_empty() {
                        v.error = Some(err);
                    }
                }
            }
            "host_protocol_error" => {
                v.error = Some(text(&frame, "error"));
                v.state = "crashed".into();
            }
            _ => {}
        }
        });
        if let Some((req_id, title, msg, opts)) = pi_inbox_req {
            self.project_permission_to_inbox(id, &req_id, &title, &msg, opts);
        }
        if title_changed {
            let _ = self.persist(id);
        }
        if managed && kind == "message_end" && frame["message"]["role"] == "assistant" {
            let _ = self.recover_pi_rust_binding(id);
        }
        if finished {
            if managed {
                if let Err(error) = self.recover_pi_rust_binding(id) {
                    let has_binding = self
                        .view(id)
                        .ok()
                        .and_then(|view| view.binding.native_session_path)
                        .is_some();
                    if has_binding {
                        log::warn!("[agent_host] pi-rust binding recover warning for {id}: {error}");
                    } else {
                        self.update(id, Some(&runtime.instance), |view| view.error = Some(error));
                    }
                }
            }
            self.turn_finished(id, runtime);
        }
    }
    pub fn turn_finished(self: &Arc<Self>, id: &str, runtime: &Arc<Runtime>) {
        self.orchestration.clear_inbound_hop(id);
        self.browser.finish(id, &runtime.instance);
        runtime.references.clear();
        let _ = self.persist(id);
        self.notify_handoff_turn(id);
        self.on_subagent_turn_finished(id, runtime);
        self.settle_bot_mail_asks(id);
        self.mark_session_unread(id);
        let host = self.clone();
        let id = id.to_string();
        let runtime = runtime.clone();
        let pi_history_path = if runtime.bridge.wire == Wire::Pi {
            self.view(&id).ok().and_then(|view| view.binding.native_session_path)
        } else {
            None
        };
        tokio::spawn(async move {
            if let Some(actor_id) = host.try_begin_auto_handoff(&id) {
                if let Err(err) = host
                    .execute_bot_handoff(
                        &actor_id,
                        super::bot::handoff::HandoffTrigger::Auto,
                        None,
                        true,
                        true,
                    )
                    .await
                {
                    log::warn!("[agent_host] bot auto handoff failed ({actor_id}): {err}");
                }
            }
            let queue_runtime = if runtime.bridge.wire == Wire::Pi && host.view(&id).is_ok_and(|v| {
                !v.busy() && v.error.is_none()
                    && ((!v.queue_paused && !v.queue.is_empty()) || !lock(&runtime.pending_config).is_empty())
                    && v.instance_id.as_deref() == Some(runtime.instance.as_str())
            }) {
                let _providers = host.provider_gate.read().await;
                match host.refresh_pi_runtime_for_send(&id, runtime.clone()).await {
                    Ok(replacement) => Some(replacement),
                    Err(error) => {
                        host.update(&id, None, |view| {
                            view.error = Some(error);
                            if !view.queue.is_empty() {
                                view.queue_paused = true;
                            }
                        });
                        None
                    }
                }
            } else { Some(runtime.clone()) };
            if let Some(queue_runtime) = queue_runtime {
                let next = {
                    let _gate = queue_runtime.gate.lock().await;
                    if host.view(&id).is_ok_and(|view| {
                        view.instance_id.as_deref() == Some(queue_runtime.instance.as_str()) && !view.busy()
                    }) {
                        if let Err(error) = host.apply_pending_config(&id, &queue_runtime).await {
                            host.update(&id, Some(&queue_runtime.instance), |view| {
                                view.error = Some(error);
                                if !view.queue.is_empty() {
                                    view.queue_paused = true;
                                }
                            });
                            None
                        } else {
                            let mut state = lock(&host.state);
                            let popped = state.sessions.get_mut(&id)
                                .filter(|view| !view.busy() && !view.queue_paused && !view.queue.is_empty() && view.error.is_none())
                                .map(|view| {
                                    view.state = "working".into();
                                    view.binding.updated_at = now();
                                    view.revision += 1;
                                    view.take_next_prompt()
                                });
                            if popped.is_some() {
                                state.dirty.insert(id.clone());
                            }
                            popped
                        }
                    } else {
                        None
                    }
                };
                if let Some(next) = next {
                    host.flush();
                    host.schedule_prompt(id.clone(), next);
                }
            }
            if let Some(path) = pi_history_path {
                if let Ok(((entries, _), session_name)) = tokio::task::spawn_blocking(move || {
                    let path = std::path::Path::new(&path);
                    (
                        history::pi_tail_summary(path),
                        history::pi_tail_session_name(path),
                    )
                })
                .await
                {
                    let mut synced_title = false;
                    host.update(&id, Some(&runtime.instance), |v| {
                        for (entry_id, role, entry_text) in entries.into_iter().rev() {
                            if let Some(current) = v.messages.iter_mut().rev().find(|m| {
                                m.source_event_id.is_none()
                                    && m.kind == "message"
                                    && m.role == role
                                    && (m.text == entry_text
                                        || (v.truncated
                                            && entry_text.len() > 256 * 1024
                                            && !m.text.is_empty()
                                            && entry_text.starts_with(
                                                m.text
                                                    .strip_suffix("\n[实时展示已截断，完整内容保留在原生历史中]")
                                                    .unwrap_or(m.text.as_str()),
                                            )))
                            }) {
                                current.source_event_id = Some(entry_id);
                            }
                        }
                        if v.binding.title_is_placeholder || v.binding.title == "新会话" {
                            if let Some(name) = session_name
                                .as_deref()
                                .map(str::trim)
                                .filter(|name| !name.is_empty())
                            {
                                v.binding.title = name.chars().take(160).collect();
                                v.binding.title_is_placeholder = false;
                                synced_title = true;
                            }
                        }
                    });
                    if synced_title {
                        let _ = host.persist(&id);
                    }
                }
            }
            if host.vcs_background_enabled() {
                if let Some(cwd) = host.session_cwd(&id) {
                    let vcs = host.vcs.clone();
                    let sid_clone = id.clone();
                    let cwd_clone = cwd.clone();
                    if let Ok(Some((turn_git, snapshot))) = tokio::task::spawn_blocking(move || {
                        vcs.compute_turn_diff_with_snapshot(&sid_clone, &cwd_clone)
                    })
                    .await
                    {
                        host.update(&id, Some(&runtime.instance), |v| {
                            v.statuses
                                .insert("turnGit".into(), serde_json::json!(turn_git));
                        });
                        host.emit_event("vcs.changed", serde_json::json!({ "snapshot": snapshot }));
                    }
                }
            }
        });
    }
}
