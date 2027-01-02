use super::super::protocol::*;
use super::protocol::options;
use serde_json::{json, Value};
use std::sync::OnceLock;
use std::time::Duration;

pub(super) fn parse_semver3(version: &str) -> Option<(u32, u32, u32)> {
    let trimmed = version.trim().trim_start_matches(|c: char| !c.is_ascii_digit());
    let mut parts = trimmed.split(['.', '-', '+']);
    let major = parts.next()?.parse::<u32>().ok()?;
    let minor = parts.next()?.parse::<u32>().ok()?;
    let patch = parts.next()?.parse::<u32>().ok()?;
    Some((major, minor, patch))
}

pub(super) async fn detect_agy_cli_version() -> Option<(u32, u32, u32)> {
    use std::sync::Mutex;
    use std::time::UNIX_EPOCH;
    type VersionCacheEntry = (String, u64, u64, (u32, u32, u32));
    static CACHED: OnceLock<Mutex<Option<VersionCacheEntry>>> = OnceLock::new();
    let (bin, len, mtime, canon) = tokio::task::spawn_blocking(|| {
        let bin = super::super::runtime_updates::resolve_tool_binary("agy")?;
        let meta = std::fs::metadata(&bin).ok()?;
        let len = meta.len();
        let mtime = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let canon = bin
            .canonicalize()
            .unwrap_or_else(|_| bin.clone())
            .to_string_lossy()
            .into_owned();
        Some((bin, len, mtime, canon))
    })
    .await
    .ok()??;
    let lock = CACHED.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = lock.lock() {
        if let Some((ref p, l, m, ver)) = *guard {
            if p == &canon && l == len && m == mtime {
                return Some(ver);
            }
        }
    }
    let command = super::super::registry::command_for(&bin, &["--version".to_owned()]);
    let mut child = tokio::process::Command::from(command);
    child.kill_on_drop(true);
    let output = tokio::time::timeout(Duration::from_secs(2), child.output())
        .await
        .ok()?
        .ok()?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    let version = parse_semver3(&stdout).or_else(|| parse_semver3(&stderr))?;
    if let Ok(mut guard) = lock.lock() {
        *guard = Some((canon, len, mtime, version));
    }
    Some(version)
}

pub(super) fn antigravity_client_info(cli_version: Option<(u32, u32, u32)>) -> Value {
    // agy >= 1.5.1 exposes every model to any clientInfo; older 1.3/1.4/1.5.0 builds allowlist Zed.
    if cli_version.is_some_and(|v| v < (1, 5, 1)) {
        json!({ "name": "zed", "version": "0.0.0" })
    } else {
        json!({ "name": "Codev", "version": env!("CARGO_PKG_VERSION") })
    }
}

pub(super) fn extract_antigravity_update_steps(raw_input: &Value) -> Option<Vec<Value>> {
    let steps = raw_input.get("steps")?.as_array()?;
    let entries: Vec<Value> = steps
        .iter()
        .filter_map(|step| {
            let title = step.get("title").and_then(Value::as_str)?;
            let status = match step.get("status").and_then(Value::as_str) {
                Some("done") => "completed",
                Some(other) => other,
                None => "pending",
            };
            Some(json!({
                "content": title,
                "priority": "medium",
                "status": status,
            }))
        })
        .collect();
    Some(entries)
}

pub(in crate::agent_host) fn is_antigravity_interaction_permission(params: &Value) -> bool {
    params
        .pointer("/toolCall/toolCallId")
        .and_then(Value::as_str)
        .is_some_and(|id| id.starts_with("interaction_"))
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum AcpModelResolution {
    ConfigValue(String),
    AvailableModel {
        model_id: String,
        base_value: Option<String>,
        thought_level: Option<String>,
    },
}

pub(super) fn strip_models_prefix(value: &str) -> &str {
    let trimmed = value.trim();
    trimmed.strip_prefix("models/").unwrap_or(trimmed)
}

pub(super) fn normalize_acp_model_name(harness: &str, model_id: &str, raw_name: &str) -> String {
    let trimmed_raw = raw_name.trim();
    if !super::super::driver::driver_for(harness).is_antigravity() {
        return if trimmed_raw.is_empty() {
            model_id.to_string()
        } else {
            trimmed_raw.to_string()
        };
    }
    let clean_id = strip_models_prefix(model_id);
    let stripped = if let Some((prefix, suffix)) = trimmed_raw.rsplit_once(" (") {
        if let Some(inner) = suffix.strip_suffix(')') {
            let inner_clean = strip_models_prefix(inner);
            if !clean_id.is_empty()
                && (inner_clean.eq_ignore_ascii_case(clean_id)
                    || inner.trim().eq_ignore_ascii_case(model_id.trim()))
            {
                prefix.trim()
            } else {
                trimmed_raw
            }
        } else {
            trimmed_raw
        }
    } else {
        trimmed_raw
    };
    if stripped.is_empty()
        || stripped == model_id
        || (!clean_id.is_empty() && stripped.eq_ignore_ascii_case(clean_id))
    {
        super::super::providers::agy_model_display_name(model_id)
    } else {
        stripped.to_string()
    }
}

pub(super) fn split_tiered_model(
    candidate: &str,
    view_models: &[Value],
) -> (Option<String>, Option<String>) {
    let lower = candidate.to_ascii_lowercase();
    let best = view_models
        .iter()
        .filter_map(|m| m.get("id").and_then(Value::as_str))
        .filter(|id| {
            lower == id.to_ascii_lowercase()
                || lower.starts_with(&format!("{}-", id.to_ascii_lowercase()))
        })
        .max_by_key(|id| id.len())
        .map(str::to_string);
    let tier = best.as_ref().and_then(|base| {
        if lower.len() > base.len() + 1 {
            Some(lower[base.len() + 1..].to_string())
        } else {
            None
        }
    });
    (best, tier)
}

fn known_agy_thinking_tier(suffix: &str) -> bool {
    matches!(
        suffix.trim().to_ascii_lowercase().as_str(),
        "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"
    )
}

pub(super) fn resolve_acp_model(
    configured: &str,
    view_models: &[Value],
    available_models: Option<&[Value]>,
) -> Option<AcpModelResolution> {
    let target = strip_models_prefix(configured);
    if target.is_empty() {
        return None;
    }
    if let Some(found) = view_models.iter().find(|m| text(m, "id") == target) {
        return Some(AcpModelResolution::ConfigValue(text(found, "id")));
    }
    if let Some(found) = view_models.iter().find(|m| {
        text(m, "id").eq_ignore_ascii_case(target) || text(m, "name").eq_ignore_ascii_case(target)
    }) {
        return Some(AcpModelResolution::ConfigValue(text(found, "id")));
    }
    if let Some(available) = available_models {
        if let Some(found) = available.iter().find(|m| {
            let mid = text(m, "modelId");
            let name = text(m, "name");
            mid == target || mid.eq_ignore_ascii_case(target) || name.eq_ignore_ascii_case(target)
        }) {
            let model_id = text(found, "modelId");
            let (base_value, thought_level) = split_tiered_model(&model_id, view_models);
            return Some(AcpModelResolution::AvailableModel {
                model_id,
                base_value,
                thought_level: thought_level.filter(|t| known_agy_thinking_tier(t)),
            });
        }
    }
    if let (Some(base_value), Some(thought_level)) = split_tiered_model(target, view_models) {
        return Some(AcpModelResolution::AvailableModel {
            model_id: target.to_string(),
            base_value: Some(base_value),
            thought_level: known_agy_thinking_tier(&thought_level).then_some(thought_level),
        });
    }
    if let Some((base_part, tier_part)) = target
        .rsplit_once(" (")
        .and_then(|(b, r)| r.strip_suffix(')').map(|t| (b.trim(), t.trim().to_ascii_lowercase())))
    {
        if let Some(found) = view_models.iter().find(|m| {
            text(m, "name").eq_ignore_ascii_case(base_part)
                || text(m, "id").eq_ignore_ascii_case(base_part)
        }) {
            let base = text(found, "id");
            return Some(AcpModelResolution::AvailableModel {
                model_id: format!("{base}-{tier_part}"),
                base_value: Some(base),
                thought_level: known_agy_thinking_tier(&tier_part).then_some(tier_part),
            });
        }
    }
    None
}

pub(super) fn apply_provider_scope_to_view(
    view: &mut SessionView,
    provider_label: &str,
    configured_models: Option<&[String]>,
    available_models: Option<&[Value]>,
) {
    apply_provider_scope_with_preferred(view, provider_label, configured_models, available_models, None);
}

pub(super) fn apply_provider_scope_with_preferred(
    view: &mut SessionView,
    provider_label: &str,
    configured_models: Option<&[String]>,
    available_models: Option<&[Value]>,
    preferred_model_id: Option<&str>,
) {
    if super::super::driver::driver_for(&view.binding.harness_id).is_antigravity() {
        if let Some(configured) = configured_models {
            let acp_models = view.models.clone();
            let config_id = acp_models
                .iter()
                .find_map(|m| m.get("configId").and_then(Value::as_str))
                .unwrap_or("model")
                .to_string();
            let current_id = view
                .model
                .as_ref()
                .map(|m| text(m, "id"))
                .unwrap_or_default();
            let pref_id = preferred_model_id
                .filter(|s| !s.is_empty())
                .or_else(|| {
                    view.binding
                        .preferences
                        .model_id
                        .as_deref()
                        .filter(|s| !s.is_empty())
                });
            let mut scoped_models: Vec<Value> = Vec::new();
            let mut matched_preferred: Option<Value> = None;
            let mut matched_exact: Option<Value> = None;
            let mut matched_base: Option<Value> = None;
            let mut seen_ids: Vec<String> = Vec::new();
            for entry in configured {
                let cleaned = strip_models_prefix(entry);
                if cleaned.is_empty() {
                    continue;
                }
                let resolved = resolve_acp_model(cleaned, &acp_models, available_models);
                let (id, name, base_id) = match resolved {
                    Some(AcpModelResolution::ConfigValue(base)) => {
                        let base_name = acp_models
                            .iter()
                            .find(|m| text(m, "id") == base)
                            .map(|m| text(m, "name"))
                            .filter(|s| !s.is_empty());
                        (
                            base.clone(),
                            base_name.unwrap_or_else(|| base.clone()),
                            Some(base),
                        )
                    }
                    Some(AcpModelResolution::AvailableModel {
                        base_value: Some(base),
                        thought_level: Some(_),
                        ..
                    }) => {
                        let base_name = acp_models
                            .iter()
                            .find(|m| text(m, "id") == base)
                            .map(|m| text(m, "name"))
                            .filter(|s| !s.is_empty());
                        (
                            base.clone(),
                            base_name.unwrap_or_else(|| base.clone()),
                            Some(base),
                        )
                    }
                    Some(AcpModelResolution::AvailableModel {
                        base_value: Some(base),
                        thought_level: None,
                        ..
                    }) => {
                        let base_name = acp_models
                            .iter()
                            .find(|m| text(m, "id") == base)
                            .map(|m| text(m, "name"))
                            .filter(|s| !s.is_empty());
                        (
                            cleaned.to_string(),
                            base_name.unwrap_or_else(|| cleaned.to_string()),
                            Some(base),
                        )
                    }
                    Some(AcpModelResolution::AvailableModel { model_id, .. }) => {
                        let found_name = acp_models
                            .iter()
                            .find(|m| text(m, "id") == model_id)
                            .map(|m| text(m, "name"))
                            .filter(|s| !s.is_empty());
                        (
                            model_id.clone(),
                            found_name.unwrap_or_else(|| model_id.clone()),
                            None,
                        )
                    }
                    None => (cleaned.to_string(), cleaned.to_string(), None),
                };
                if seen_ids.iter().any(|seen| seen == &id) {
                    continue;
                }
                seen_ids.push(id.clone());
                let display_name = normalize_acp_model_name(&view.binding.harness_id, &id, &name);
                let mut item = json!({
                    "id": id,
                    "name": display_name,
                    "provider": provider_label,
                    "configId": config_id,
                });
                if let Some(base) = base_id.as_ref() {
                    item["acpValue"] = json!(base);
                }
                let matches_current =
                    id == current_id || base_id.as_deref() == Some(current_id.as_str());
                if matches_current {
                    if matched_preferred.is_none()
                        && pref_id.is_some_and(|p| id.eq_ignore_ascii_case(p))
                    {
                        matched_preferred = Some(item.clone());
                    }
                    if matched_exact.is_none() && id == current_id {
                        matched_exact = Some(item.clone());
                    }
                    if matched_base.is_none() && base_id.as_deref() == Some(current_id.as_str()) {
                        matched_base = Some(item.clone());
                    }
                }
                scoped_models.push(item);
            }
            if !scoped_models.is_empty() {
                view.models = scoped_models;
                if let Some(matched) = matched_preferred.or(matched_exact).or(matched_base) {
                    view.model = Some(matched);
                }
            }
        }
    }
    for model in &mut view.models {
        if let Some(obj) = model.as_object_mut() {
            let mid = obj.get("id").and_then(Value::as_str).unwrap_or("").to_string();
            let raw = obj.get("name").and_then(Value::as_str).unwrap_or("").to_string();
            let normalized = normalize_acp_model_name(&view.binding.harness_id, &mid, &raw);
            if !normalized.is_empty() {
                obj.insert("name".into(), json!(normalized));
            }
            obj.insert("provider".into(), json!(provider_label));
        }
    }
    if let Some(obj) = view.model.as_mut().and_then(Value::as_object_mut) {
        let mid = obj.get("id").and_then(Value::as_str).unwrap_or("").to_string();
        let raw = obj.get("name").and_then(Value::as_str).unwrap_or("").to_string();
        let normalized = normalize_acp_model_name(&view.binding.harness_id, &mid, &raw);
        if !normalized.is_empty() {
            obj.insert("name".into(), json!(normalized));
        }
        obj.insert("provider".into(), json!(provider_label));
    }
}

pub(in crate::agent_host) fn refresh_view_provider_scope(
    view: &mut SessionView,
    provider_label: &str,
    configured_models: Option<&[String]>,
) {
    let previous_model_id = view
        .model
        .as_ref()
        .map(|m| text(m, "id"))
        .filter(|s| !s.is_empty());
    let previous_acp_value = view
        .model
        .as_ref()
        .and_then(|m| m.get("acpValue"))
        .and_then(Value::as_str)
        .map(str::to_string);
    if let Some(opt) = view
        .config_options
        .iter()
        .find(|o| text(o, "category") == "model" || text(o, "id") == "model")
        .cloned()
    {
        let id_str = text(&opt, "id");
        let current = text(&opt, "currentValue");
        let choices = options(opt.get("options").unwrap_or(&Value::Null));
        let raw_models: Vec<Value> = choices
            .iter()
            .map(|c| {
                let val = text(c, "value");
                let raw_name = c
                    .get("name")
                    .or_else(|| c.get("label"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let name = normalize_acp_model_name(&view.binding.harness_id, &val, raw_name);
                json!({
                    "id": c.get("value"),
                    "name": name,
                    "provider": view.binding.harness_id,
                    "configId": id_str,
                })
            })
            .collect();
        if !raw_models.is_empty() {
            view.models = raw_models;
            let raw_current = if !current.is_empty() {
                current
            } else {
                previous_acp_value
                    .or_else(|| previous_model_id.clone())
                    .unwrap_or_default()
            };
            view.model = view
                .models
                .iter()
                .find(|m| text(m, "id") == raw_current)
                .cloned()
                .or_else(|| {
                    (!raw_current.is_empty()).then(|| {
                        let name = normalize_acp_model_name(&view.binding.harness_id, &raw_current, "");
                        json!({
                            "id": raw_current,
                            "name": name,
                            "provider": view.binding.harness_id,
                            "configId": id_str,
                        })
                    })
                });
        }
    }
    apply_provider_scope_with_preferred(
        view,
        provider_label,
        configured_models,
        None,
        previous_model_id.as_deref(),
    );
    view.capabilities.supports_model_selection = !view.models.is_empty();
}

pub(in crate::agent_host) fn parse_antigravity_step_message_id(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if let Some(digits) = trimmed.strip_prefix("step-") {
        if !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()) {
            return Some(format!("step-{digits}"));
        }
        return None;
    }
    if let Some(rest) = trimmed.strip_prefix("antigravity:") {
        let mut parts = rest.rsplitn(3, ':');
        let role = parts.next()?;
        let step = parts.next()?;
        let native_id = parts.next()?;
        if role == "assistant"
            && !native_id.is_empty()
            && !step.is_empty()
            && step.bytes().all(|b| b.is_ascii_digit())
        {
            return Some(format!("step-{step}"));
        }
    }
    None
}

pub(in crate::agent_host) fn latest_completed_antigravity_assistant_entry(
    messages: &[Message],
) -> Option<String> {
    messages.iter().rev().find_map(|m| {
        if m.kind != "message"
            || m.role != "assistant"
            || matches!(m.status.as_str(), "streaming" | "running" | "pending")
        {
            return None;
        }
        let step = m
            .source_event_id
            .as_deref()
            .and_then(parse_antigravity_step_message_id)
            .or_else(|| parse_antigravity_step_message_id(&m.id))?;
        Some(m.source_event_id.clone().unwrap_or(step))
    })
}

pub(in crate::agent_host) fn build_antigravity_fork_meta(
    messages: &[Message],
    entry_id: &str,
) -> Result<(Value, usize), String> {
    let target_idx = messages
        .iter()
        .position(|m| {
            m.kind == "message"
                && m.role == "assistant"
                && (m.source_event_id.as_deref() == Some(entry_id) || m.id == entry_id)
        })
        .ok_or("未找到要分叉的 Antigravity 回复节点")?;
    let target = &messages[target_idx];
    let message_id = target
        .source_event_id
        .as_deref()
        .and_then(parse_antigravity_step_message_id)
        .or_else(|| parse_antigravity_step_message_id(&target.id))
        .or_else(|| parse_antigravity_step_message_id(entry_id))
        .ok_or("该消息缺少 Antigravity 分叉定位标识，请升级 agy 至 1.5.28+ 或改用整会话分叉")?;
    Ok((
        json!({
            "jetbrains": {
                "air": {
                    "fork": {
                        "version": 1,
                        "messageId": message_id,
                    }
                }
            }
        }),
        target_idx,
    ))
}
