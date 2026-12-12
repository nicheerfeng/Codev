//! ACP lifecycle and message normalization. No model-provider injection into Pi.
use super::{
    bridge::{lock, Bridge, Wire},
    coordinator::{Host, Runtime},
    history,
    metadata,
    protocol::*,
};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
const TIMEOUT: Duration = Duration::from_secs(120);
const TOOL_TEXT_LIMIT: usize = 8_000;
const TOOL_PAYLOAD_MAX_NODES: usize = 512;
const TOOL_PAYLOAD_MAX_TEXT: usize = 64_000;
const TOOL_TEXT_TRUNCATED: &str = "[Earlier output truncated]\n\n";
const COMMAND_LINE_TRUNCATED: &str = "\n\n[Command truncated]";

fn parse_semver3(version: &str) -> Option<(u32, u32, u32)> {
    let trimmed = version.trim().trim_start_matches(|c: char| !c.is_ascii_digit());
    let mut parts = trimmed.split(['.', '-', '+']);
    let major = parts.next()?.parse::<u32>().ok()?;
    let minor = parts.next()?.parse::<u32>().ok()?;
    let patch = parts.next()?.parse::<u32>().ok()?;
    Some((major, minor, patch))
}

async fn detect_agy_cli_version() -> Option<(u32, u32, u32)> {
    static VERSION: OnceLock<(u32, u32, u32)> = OnceLock::new();
    if let Some(version) = VERSION.get() {
        return Some(*version);
    }
    let bin = super::registry::resolve_binary("agy")?;
    let command = super::registry::command_for(&bin, &["--version".to_owned()]);
    let mut child = tokio::process::Command::from(command);
    child.kill_on_drop(true);
    let output = tokio::time::timeout(Duration::from_secs(2), child.output())
        .await.ok()?.ok()?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    let version = parse_semver3(&stdout).or_else(|| parse_semver3(&stderr))?;
    let _ = VERSION.set(version);
    Some(version)
}

fn antigravity_client_info(cli_version: Option<(u32, u32, u32)>) -> Value {
    // agy >= 1.5.1 exposes every model to any clientInfo; older 1.3/1.4/1.5.0 builds allowlist Zed.
    if cli_version.is_some_and(|v| v < (1, 5, 1)) {
        json!({ "name": "zed", "version": "0.0.0" })
    } else {
        json!({ "name": "Codev", "version": env!("CARGO_PKG_VERSION") })
    }
}

pub(super) fn format_acp_error(error: &str, diagnostic: &str) -> String {
    let lower = format!("{error}\n{diagnostic}").to_ascii_lowercase();
    if lower.contains("quota_exhausted") || lower.contains("quota exceeded") || lower.contains("resource_exhausted") {
        return format!("Antigravity 模型配额已耗尽，请切换模型或稍后再试。\n{error}");
    }
    if lower.contains("invalid_thinking_signature") || lower.contains("thinking signature") {
        return format!("Antigravity 会话思考签名失效，建议新建会话继续。\n{error}");
    }
    if let Some(url) = extract_auth_url(diagnostic).or_else(|| extract_auth_url(error)) {
        return format!("{error}\n请在浏览器完成授权：{url}");
    }
    error.to_string()
}

fn extract_auth_url(text: &str) -> Option<&str> {
    for token in text.split_whitespace() {
        let trimmed = token.trim_matches(|c: char| matches!(c, '"' | '\'' | '<' | '>' | ',' | ')' | ']'));
        if (trimmed.starts_with("https://") || trimmed.starts_with("http://"))
            && (trimmed.contains("accounts.google.com")
                || trimmed.contains("oauth")
                || trimmed.contains("auth")
                || trimmed.contains("login"))
        {
            return Some(trimmed);
        }
    }
    None
}

fn bound_tail(s: &str, max_chars: usize) -> String {
    let char_count = s.chars().count();
    if char_count <= max_chars {
        return s.to_string();
    }
    let keep = s.chars().skip(char_count - max_chars).collect::<String>();
    format!("{TOOL_TEXT_TRUNCATED}{keep}")
}

fn bound_head(s: &str, max_chars: usize) -> String {
    let char_count = s.chars().count();
    if char_count <= max_chars {
        return s.to_string();
    }
    let keep = s.chars().take(max_chars).collect::<String>();
    format!("{keep}{COMMAND_LINE_TRUNCATED}")
}

struct SanitizeBudget {
    nodes: usize,
    text: usize,
}

fn sanitize_tool_value(
    value: &Value,
    budget: &mut SanitizeBudget,
    depth: usize,
    field: Option<&str>,
) -> Option<Value> {
    if depth > 12 || budget.nodes == 0 {
        return None;
    }
    budget.nodes -= 1;
    match value {
        Value::String(s) => {
            if s.as_bytes()
                .get(..11)
                .is_some_and(|prefix| prefix.eq_ignore_ascii_case(b"data:image/"))
            {
                return None;
            }
            if budget.text == 0 {
                return None;
            }
            let limit = TOOL_TEXT_LIMIT.min(budget.text);
            let is_cmd = matches!(
                field,
                Some("CommandLine" | "command_line" | "commandLine" | "command")
            );
            let bounded = if is_cmd {
                bound_head(s, limit)
            } else {
                bound_tail(s, limit)
            };
            let len = bounded.chars().count();
            budget.text = budget.text.saturating_sub(len);
            Some(Value::String(bounded))
        }
        Value::Array(items) => {
            let mut out = Vec::new();
            for item in items {
                if budget.nodes == 0 {
                    break;
                }
                if let Some(cleaned) = sanitize_tool_value(item, budget, depth + 1, None) {
                    out.push(cleaned);
                }
            }
            Some(Value::Array(out))
        }
        Value::Object(map) => {
            let is_image_obj = map.get("type").and_then(Value::as_str) == Some("image");
            let has_image_mime = map
                .get("mimeType")
                .and_then(Value::as_str)
                .is_some_and(|m| m.starts_with("image/"));
            let combined = map
                .get("combinedOutput")
                .or_else(|| map.get("combined_output"));
            let mut out = serde_json::Map::new();
            for (k, v) in map {
                if budget.nodes == 0 {
                    break;
                }
                if (is_image_obj && (k == "data" || k == "blob"))
                    || (k == "blob" && has_image_mime)
                    || ((k == "formatted_output" || k == "formattedOutput") && combined == Some(v))
                {
                    continue;
                }
                if let Some(cleaned) = sanitize_tool_value(v, budget, depth + 1, Some(k.as_str())) {
                    out.insert(k.clone(), cleaned);
                }
            }
            Some(Value::Object(out))
        }
        other => Some(other.clone()),
    }
}

pub(super) fn sanitize_acp_tool_payload(value: &Value) -> Value {
    let mut budget = SanitizeBudget {
        nodes: TOOL_PAYLOAD_MAX_NODES,
        text: TOOL_PAYLOAD_MAX_TEXT,
    };
    sanitize_tool_value(value, &mut budget, 0, None).unwrap_or(Value::Null)
}

fn extract_antigravity_update_steps(raw_input: &Value) -> Option<Vec<Value>> {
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

pub(super) fn is_antigravity_interaction_permission(params: &Value) -> bool {
    params
        .pointer("/toolCall/toolCallId")
        .and_then(Value::as_str)
        .is_some_and(|id| id.starts_with("interaction_"))
}

/// CLI-owned credentials only. Codev never asks for or stores an agent password.
fn with_auth_hint(harness: &str, error: String) -> String {
    let lower = error.to_ascii_lowercase();
    if !(lower.contains("auth")
        || lower.contains("login")
        || lower.contains("unauthorized")
        || lower.contains("api key")
        || lower.contains("credential"))
    {
        return error;
    }
    let hint = match harness {
        "acp:codex" => "请在终端运行 codex login（或设置 OPENAI_API_KEY）后重新连接。",
        "acp:antigravity" => "请检查当前 Antigravity 中转资源的 API Key、Base URL 与模型配置后重试。",
        _ => "请先在对应的命令行程序中完成登录，再重新连接此会话。",
    };
    format!("{error}
{hint}")
}
fn recoverable_missing_session(error: &str) -> bool {
    let lower = error.to_ascii_lowercase();
    lower.contains("no rollout")
        || lower.contains("not found")
        || lower.contains("unknown session")
        || lower.contains("does not exist")
}

fn options(value: &Value) -> Vec<Value> {
    let Some(list) = value.as_array() else {
        return vec![];
    };
    list.iter()
        .flat_map(|item| {
            if let Some(group) = item.get("options").and_then(Value::as_array) {
                group.clone()
            } else {
                vec![item.clone()]
            }
        })
        .collect()
}
fn codex_effort_from_model_id(model_id: &str) -> Option<String> {
    let suffix = model_id
        .rsplit_once('/')
        .map(|(_, e)| e.trim().to_ascii_lowercase())?;
    matches!(
        suffix.as_str(),
        "none" | "minimal" | "low" | "medium" | "high" | "xhigh"
    )
    .then_some(suffix)
}

fn collect_codex_thinking_levels(
    available_models: Option<&[Value]>,
    current_model_id: Option<&str>,
) -> Vec<String> {
    let base_filter = current_model_id
        .map(|m| m.split('/').next().unwrap_or(m).trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty());
    let mut matched = Vec::new();
    let mut all = Vec::new();
    if let Some(list) = available_models {
        for item in list {
            let mid = text(item, "modelId");
            if let Some(effort) = codex_effort_from_model_id(&mid) {
                let item_base = mid.split('/').next().unwrap_or("").trim().to_ascii_lowercase();
                if base_filter.as_deref() == Some(item_base.as_str())
                    && !matched.contains(&effort)
                {
                    matched.push(effort.clone());
                }
                if !all.contains(&effort) {
                    all.push(effort);
                }
            }
        }
    }
    if matched.len() > 1 {
        return matched;
    }
    if all.len() > 1 {
        return all;
    }
    ["low", "medium", "high", "xhigh"]
        .into_iter()
        .map(str::to_string)
        .collect()
}

fn ensure_harness_thinking_defaults(
    view: &mut SessionView,
    available_models: Option<&[Value]>,
    current_model_id: Option<&str>,
) {
    let harness = view.binding.harness_id.as_str();
    if !matches!(harness, "acp:codex" | "acp:antigravity") {
        return;
    }
    if view.thinking_levels.is_empty() {
        if harness == "acp:codex" {
            let current_or_view = current_model_id.map(str::to_string).or_else(|| {
                view.model
                    .as_ref()
                    .map(|m| text(m, "id"))
                    .filter(|s| !s.is_empty())
            });
            view.thinking_levels =
                collect_codex_thinking_levels(available_models, current_or_view.as_deref());
        } else {
            view.thinking_levels = ["low", "medium", "high", "xhigh"]
                .into_iter()
                .map(str::to_string)
                .collect();
        }
    }
    if view.thinking_level.is_empty() || !view.thinking_levels.contains(&view.thinking_level) {
        let from_model = (harness == "acp:codex")
            .then(|| current_model_id.and_then(codex_effort_from_model_id))
            .flatten();
        let from_pref = view.binding.preferences.thinking_level.clone();
        if let Some(level) = from_model.filter(|l| view.thinking_levels.contains(l)) {
            view.thinking_level = level;
        } else if let Some(level) = from_pref.filter(|l| view.thinking_levels.contains(l)) {
            view.thinking_level = level;
        } else if view.thinking_levels.iter().any(|l| l == "medium") {
            view.thinking_level = "medium".into();
        } else if let Some(first) = view.thinking_levels.first() {
            view.thinking_level = first.clone();
        }
    }
    view.capabilities.supports_thinking = view.thinking_levels.len() > 1;
}

fn apply_config(view: &mut SessionView, config: Vec<Value>) {
    apply_config_with_models(view, config, None, None);
}

fn apply_config_with_models(
    view: &mut SessionView,
    mut config: Vec<Value>,
    available_models: Option<&[Value]>,
    current_model_id: Option<&str>,
) {
    let has_mode = config
        .iter()
        .any(|o| text(o, "id") == "$mode" || text(o, "category") == "mode");
    if !has_mode {
        if let Some(existing_mode) = view
            .config_options
            .iter()
            .find(|o| text(o, "id") == "$mode" || text(o, "category") == "mode")
            .cloned()
        {
            config.push(existing_mode);
        }
    }
    for option in &config {
        let category = text(option, "category");
        let id = text(option, "id");
        let current = text(option, "currentValue");
        let choices = options(option.get("options").unwrap_or(&Value::Null));
        if category == "model" || id == "model" {
            view.models = choices
                .iter()
                .map(|v| {
                    let val = text(v, "value");
                    let raw_name = v
                        .get("name")
                        .or_else(|| v.get("label"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let name = normalize_acp_model_name(&view.binding.harness_id, &val, &raw_name);
                    json!({
                        "id": v.get("value"),
                        "name": name,
                        "provider": view.binding.harness_id,
                        "configId": id,
                    })
                })
                .collect();
            view.model = view
                .models
                .iter()
                .find(|v| text(v, "id") == current)
                .cloned()
                .or_else(|| {
                    (!current.is_empty()).then(|| {
                        let name = normalize_acp_model_name(&view.binding.harness_id, &current, "");
                        json!({
                            "id": current,
                            "name": name,
                            "provider": view.binding.harness_id,
                            "configId": id,
                        })
                    })
                });
            view.capabilities.supports_model_selection = !view.models.is_empty();
        }
        if matches!(category.as_str(), "thought_level" | "thinking")
            || id.contains("thinking")
            || id == "thought_level"
        {
            view.thinking_levels = choices
                .iter()
                .filter_map(|v| v.get("value").and_then(Value::as_str).map(str::to_string))
                .collect();
            view.thinking_level = current;
            view.capabilities.supports_thinking = view.thinking_levels.len() > 1;
        }
    }
    view.config_options = config;
    ensure_harness_thinking_defaults(view, available_models, current_model_id);
}
#[derive(Debug, PartialEq, Eq)]
enum AcpModelResolution {
    ConfigValue(String),
    AvailableModel {
        model_id: String,
        base_value: Option<String>,
        thought_level: Option<String>,
    },
}

fn strip_models_prefix(value: &str) -> &str {
    let trimmed = value.trim();
    trimmed.strip_prefix("models/").unwrap_or(trimmed)
}

fn normalize_acp_model_name(harness: &str, model_id: &str, raw_name: &str) -> String {
    let trimmed_raw = raw_name.trim();
    if harness != "acp:antigravity" {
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
        super::providers::agy_model_display_name(model_id)
    } else {
        stripped.to_string()
    }
}

fn split_tiered_model(
    candidate: &str,
    view_models: &[Value],
) -> (Option<String>, Option<String>) {
    let lower = candidate.to_ascii_lowercase();
    let best = view_models
        .iter()
        .filter_map(|m| m.get("id").and_then(Value::as_str))
        .filter(|id| lower == id.to_ascii_lowercase() || lower.starts_with(&format!("{}-", id.to_ascii_lowercase())))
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

fn resolve_acp_model(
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
    if let Some(found) = view_models
        .iter()
        .find(|m| text(m, "id").eq_ignore_ascii_case(target) || text(m, "name").eq_ignore_ascii_case(target))
    {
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
    if let Some((base_part, tier_part)) = target.rsplit_once(" (").and_then(|(b, r)| r.strip_suffix(')').map(|t| (b.trim(), t.trim().to_ascii_lowercase()))) {
        if let Some(found) = view_models
            .iter()
            .find(|m| text(m, "name").eq_ignore_ascii_case(base_part) || text(m, "id").eq_ignore_ascii_case(base_part))
        {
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

fn apply_provider_scope_to_view(
    view: &mut SessionView,
    provider_label: &str,
    configured_models: Option<&[String]>,
    available_models: Option<&[Value]>,
) {
    apply_provider_scope_with_preferred(view, provider_label, configured_models, available_models, None);
}

fn apply_provider_scope_with_preferred(
    view: &mut SessionView,
    provider_label: &str,
    configured_models: Option<&[String]>,
    available_models: Option<&[Value]>,
    preferred_model_id: Option<&str>,
) {
    if view.binding.harness_id == "acp:antigravity" {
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
                .or_else(|| view.binding.preferences.model_id.as_deref().filter(|s| !s.is_empty()));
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

pub(super) fn refresh_view_provider_scope(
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

impl Host {
    pub(super) fn refresh_acp_offline_choices(&self, id: &str) {
        let Ok(current_view) = self.view(id) else {
            return;
        };
        let harness = current_view.binding.harness_id.clone();
        if current_view.instance_id.is_some()
            || !matches!(harness.as_str(), "acp:antigravity" | "acp:codex")
        {
            return;
        }
        let native = current_view.binding.native_session_id.is_some();
        let harness_prefs = self.harness_preferences(&harness);
        let prefs = current_view.binding.preferences.clone();
        let saved_model = prefs.model_id.as_deref().filter(|s| !s.is_empty());
        let fresh_harness_model = (!native)
            .then_some(harness_prefs.model_id.as_deref())
            .flatten()
            .filter(|s| !s.is_empty());

        let (provider_label, default_model, configured_ids) = if harness == "acp:antigravity" {
            match super::providers::agy_for_session(self, id, native) {
                Ok(Some(provider)) => (provider.name, provider.model, provider.models),
                _ => return,
            }
        } else {
            super::providers::codex_offline_catalog(self)
        };

        let mut model_ids: Vec<String> = Vec::new();
        let mut push_id = |candidate: &str| {
            let clean = strip_models_prefix(candidate);
            if !clean.is_empty() && !model_ids.iter().any(|existing| existing == clean) {
                model_ids.push(clean.to_string());
            }
        };
        for item in &configured_ids {
            push_id(item);
        }
        push_id(&default_model);
        if let Some(candidate) = saved_model.or(fresh_harness_model) {
            push_id(candidate);
        }

        let models: Vec<Value> = model_ids
            .iter()
            .map(|mid| {
                let name = if harness == "acp:antigravity" {
                    super::providers::agy_model_display_name(mid)
                } else {
                    mid.clone()
                };
                json!({
                    "id": mid,
                    "name": name,
                    "provider": provider_label,
                    "configId": "model",
                })
            })
            .collect();

        let preferred_id = saved_model
            .or_else(|| {
                let trimmed = default_model.trim();
                (!trimmed.is_empty()).then_some(trimmed)
            })
            .or(fresh_harness_model);
        let selected_model = preferred_id
            .and_then(|target| {
                let clean = strip_models_prefix(target);
                models
                    .iter()
                    .find(|m| {
                        text(m, "id").eq_ignore_ascii_case(clean)
                            || text(m, "name").eq_ignore_ascii_case(clean)
                    })
                    .cloned()
            })
            .or_else(|| models.first().cloned());

        let selected_model_id = selected_model.as_ref().map(|m| text(m, "id"));

        self.update(id, None, |v| {
            if v.instance_id.is_some() {
                return;
            }
            v.models = models;
            v.model = selected_model;
            v.capabilities.supports_images = true;
            v.capabilities.supports_model_selection = !v.models.is_empty() || v.model.is_some();
            if v.thinking_levels.is_empty() {
                v.thinking_levels = ["low", "medium", "high", "xhigh"]
                    .into_iter()
                    .map(str::to_string)
                    .collect();
            }
            let desired_thinking = prefs
                .thinking_level
                .as_deref()
                .filter(|s| !s.is_empty())
                .or_else(|| {
                    (!native)
                        .then_some(harness_prefs.thinking_level.as_deref())
                        .flatten()
                        .filter(|s| !s.is_empty())
                });
            if let Some(level) = desired_thinking
                .filter(|l| v.thinking_levels.iter().any(|t| t == *l))
            {
                v.thinking_level = level.to_string();
            } else if harness == "acp:codex" {
                if let Some(level) = selected_model_id
                    .as_deref()
                    .and_then(codex_effort_from_model_id)
                    .filter(|l| v.thinking_levels.iter().any(|t| t == l))
                {
                    v.thinking_level = level;
                } else if v.thinking_level.is_empty()
                    || !v.thinking_levels.contains(&v.thinking_level)
                {
                    v.thinking_level = "medium".into();
                }
            } else if v.thinking_level.is_empty()
                || !v.thinking_levels.contains(&v.thinking_level)
            {
                v.thinking_level = "medium".into();
            }
            v.capabilities.supports_thinking = v.thinking_levels.len() > 1;
        });
    }
}

fn apply_session(view: &mut SessionView, response: &Value) {
    if let Some(commands) = response.get("availableCommands").and_then(Value::as_array) {
        view.commands = commands.clone();
        view.capabilities.supports_skills = !commands.is_empty();
    }
    if let Some(models) = response.get("models") {
        view.models = models
            .get("availableModels")
            .and_then(Value::as_array)
            .map(|models| {
                models
                    .iter()
                    .map(|m| {
                        let mid = text(m, "modelId");
                        let raw_name = text(m, "name");
                        let name = normalize_acp_model_name(&view.binding.harness_id, &mid, &raw_name);
                        json!({"id": m.get("modelId"), "name": name, "provider": view.binding.harness_id})
                    })
                    .collect()
            })
            .unwrap_or_default();
        view.model = view
            .models
            .iter()
            .find(|m| m.get("id") == models.get("currentModelId"))
            .cloned();
        view.capabilities.supports_model_selection = !view.models.is_empty();
    }
    let mut config = response
        .get("configOptions")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if response.get("modes").is_some() {
        // The dedicated `modes` field is the authoritative permission selector.
        config.retain(|option| text(option, "id") != "mode" && text(option, "category") != "mode");
    }
    if let Some(modes) = response.get("modes") {
        config.push(json!({"id":"$mode","name":"权限模式","category":"mode","type":"select","currentValue":modes.get("currentModeId"),"options":modes.get("availableModes").and_then(Value::as_array).map(|list|list.iter().map(|m|json!({"value":m.get("id"),"name":m.get("name")})).collect::<Vec<_>>()).unwrap_or_default()}));
    }
    let available = response
        .pointer("/models/availableModels")
        .and_then(Value::as_array)
        .map(Vec::as_slice);
    let current_model = response
        .pointer("/models/currentModelId")
        .and_then(Value::as_str);
    if !config.is_empty() {
        apply_config_with_models(view, config, available, current_model);
    } else {
        ensure_harness_thinking_defaults(view, available, current_model);
    }
}
#[cfg(test)]
pub(super) fn apply_session_for_test(view: &mut SessionView, response: &Value) {
    apply_session(view, response);
}
fn permission_option_id(option: &Value) -> String {
    option
        .as_str()
        .map(str::to_string)
        .unwrap_or_else(|| text(option, "optionId"))
}

fn pick_permission_option(options: &[Value], allow: bool) -> Option<String> {
    if allow {
        for target_kind in ["allow_once", "allow_always"] {
            if let Some(opt) = options
                .iter()
                .find(|item| text(item, "kind") == target_kind && !permission_option_id(item).is_empty())
            {
                return Some(permission_option_id(opt));
            }
        }
        if let Some(opt) = options.iter().find(|item| {
            let id = permission_option_id(item);
            let kind = text(item, "kind").to_ascii_lowercase();
            let name = text(item, "name").to_ascii_lowercase();
            !id.is_empty()
                && (kind.starts_with("allow")
                    || id.to_ascii_lowercase().starts_with("allow")
                    || name.contains("allow")
                    || name.contains("允许")
                    || name.contains("批准"))
        }) {
            return Some(permission_option_id(opt));
        }
        return options
            .iter()
            .find(|item| {
                let id = permission_option_id(item);
                let kind = text(item, "kind").to_ascii_lowercase();
                let name = text(item, "name").to_ascii_lowercase();
                !id.is_empty()
                    && !kind.starts_with("reject")
                    && !id.eq_ignore_ascii_case("reject")
                    && !id.eq_ignore_ascii_case("deny")
                    && !name.contains("deny")
                    && !name.contains("拒绝")
            })
            .map(permission_option_id);
    }

    for target_kind in ["reject_once", "reject_always"] {
        if let Some(opt) = options
            .iter()
            .find(|item| text(item, "kind") == target_kind && !permission_option_id(item).is_empty())
        {
            return Some(permission_option_id(opt));
        }
    }
    options
        .iter()
        .find(|item| {
            let id = permission_option_id(item);
            let kind = text(item, "kind").to_ascii_lowercase();
            let name = text(item, "name").to_ascii_lowercase();
            !id.is_empty()
                && (kind.starts_with("reject")
                    || id.eq_ignore_ascii_case("reject")
                    || id.eq_ignore_ascii_case("deny")
                    || name.contains("deny")
                    || name.contains("拒绝"))
        })
        .map(permission_option_id)
}

fn normalize_key(key: &str) -> String {
    key.chars()
        .filter(|c| *c != '_')
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

fn is_read_only_permission_tool(tool: &Value) -> bool {
    let kind = text(tool, "kind").to_ascii_lowercase();
    if matches!(kind.as_str(), "read" | "search" | "fetch") {
        return true;
    }
    if matches!(
        kind.as_str(),
        "edit" | "write" | "delete" | "move" | "execute" | "command" | "bash" | "shell"
    ) {
        return false;
    }
    let title = text(tool, "title").to_ascii_lowercase();
    if [
        "edit", "write", "delete", "remove", "command", "run ", "exec", "shell", "bash", "patch",
    ]
    .iter()
    .any(|word| title.contains(word))
    {
        return false;
    }
    let Some(raw) = tool.get("rawInput").and_then(Value::as_object) else {
        return false;
    };
    let has_mutating = raw.keys().any(|k| {
        matches!(
            normalize_key(k).as_str(),
            "content"
                | "edits"
                | "oldtext"
                | "newtext"
                | "oldstring"
                | "newstring"
                | "replacement"
                | "command"
                | "commandline"
                | "cmd"
                | "script"
                | "code"
                | "patch"
                | "diff"
                | "overwrite"
        )
    });
    if has_mutating {
        return false;
    }
    raw.keys().any(|k| {
        matches!(
            normalize_key(k).as_str(),
            "path" | "filepath" | "targetfile" | "directory" | "dir" | "pattern" | "query" | "glob" | "url"
        )
    })
}

fn resolve_permission_auto_reply(policy: &HostToolsPolicy, params: &Value) -> Option<Value> {
    let options = params
        .get("options")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let allow = match policy.permission.as_str() {
        "allow_all" => Some(true),
        "allow_read" => params
            .get("toolCall")
            .is_some_and(is_read_only_permission_tool)
            .then_some(true),
        "deny" => Some(false),
        _ => None,
    }?;
    match pick_permission_option(options, allow) {
        Some(option_id) => Some(json!({ "outcome": "selected", "optionId": option_id })),
        None if !allow => Some(json!({ "outcome": "cancelled" })),
        None => None,
    }
}

pub(super) fn merge_acp_usage_update(existing: &Value, update: &Value) -> Value {
    let mut map = existing.as_object().cloned().unwrap_or_default();
    if let Some(obj) = update.as_object() {
        for (key, value) in obj {
            map.insert(key.clone(), value.clone());
        }
    }
    let tokens = update
        .get("tokens")
        .or_else(|| update.get("used"))
        .and_then(Value::as_u64)
        .or_else(|| map.get("tokens").or_else(|| map.get("used")).and_then(Value::as_u64));
    let window = update
        .get("window")
        .or_else(|| update.get("size"))
        .and_then(Value::as_u64)
        .or_else(|| map.get("window").or_else(|| map.get("size")).and_then(Value::as_u64));
    if let Some(tokens) = tokens {
        map.insert("tokens".into(), json!(tokens));
        map.insert("used".into(), json!(tokens));
    }
    if let Some(window) = window {
        map.insert("window".into(), json!(window));
        map.insert("size".into(), json!(window));
    }
    let explicit_percent = update.get("percent").and_then(Value::as_f64).filter(|v| v.is_finite());
    if let Some(percent) = explicit_percent.or_else(|| {
        match (tokens, window) {
            (Some(used), Some(size)) if size > 0 => Some((used as f64 / size as f64) * 100.0),
            _ => None,
        }
    }) {
        map.insert("percent".into(), json!(percent.clamp(0.0, 100.0)));
    }
    Value::Object(map)
}

pub(super) fn merge_acp_prompt_usage(existing: &Value, reply_usage: &Value) -> Value {
    let mut map = existing.as_object().cloned().unwrap_or_default();
    let input = reply_usage
        .get("inputTokens")
        .or_else(|| reply_usage.get("input"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let output = reply_usage
        .get("outputTokens")
        .or_else(|| reply_usage.get("output"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let cache_read = reply_usage
        .get("cachedReadTokens")
        .or_else(|| reply_usage.get("cacheRead"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let cache_write = reply_usage
        .get("cachedWriteTokens")
        .or_else(|| reply_usage.get("cacheWrite"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let thought = reply_usage
        .get("thoughtTokens")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let total = reply_usage
        .get("totalTokens")
        .and_then(Value::as_u64)
        .unwrap_or_else(|| input + output + cache_read + cache_write + thought);
    map.insert(
        "usage".into(),
        json!({
            "input": input,
            "output": output,
            "cacheRead": cache_read,
            "cacheWrite": cache_write,
        }),
    );
    let existing_tokens = map
        .get("tokens")
        .or_else(|| map.get("used"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    if existing_tokens == 0 && total > 0 {
        map.insert("tokens".into(), json!(total));
        map.insert("used".into(), json!(total));
        if let Some(window) = map
            .get("window")
            .or_else(|| map.get("size"))
            .and_then(Value::as_u64)
            .filter(|w| *w > 0)
        {
            map.insert("percent".into(), json!(((total as f64 / window as f64) * 100.0).clamp(0.0, 100.0)));
        }
    }
    Value::Object(map)
}

fn apply_acp_usage_update(view: &mut SessionView, update: &Value) {
    view.context = merge_acp_usage_update(&view.context, update);
    view.capabilities.supports_context_usage = true;
    // agy 1.5.x emits usage_update right after each reply finishes even when keeping session/prompt open for background tasks.
    if view.binding.harness_id == "acp:antigravity" {
        for message in &mut view.messages {
            if message.kind == "message" && message.streaming {
                message.streaming = false;
                if message.status == "streaming" {
                    message.status = "completed".into();
                }
            }
        }
    }
}

impl Host {
    pub async fn initialize_acp(
        self: &Arc<Self>,
        id: &str,
        runtime: &Arc<Runtime>,
        require_resume: bool,
    ) -> Result<(), String> {
        let harness = self.view(id)?.binding.harness_id;
        let policy = self.host_tools_policy(&harness);
        let is_antigravity = harness == "acp:antigravity";
        let client_info = if is_antigravity {
            antigravity_client_info(detect_agy_cli_version().await)
        } else {
            json!({ "name": "Codev", "version": env!("CARGO_PKG_VERSION") })
        };
        let initialize = runtime
            .bridge
            .request(
                "initialize",
                json!({
                    "protocolVersion": 1,
                    "clientInfo": client_info,
                    "clientCapabilities": {
                        "fs": {
                            "readTextFile": !is_antigravity && policy.read != "deny",
                            "writeTextFile": !is_antigravity && policy.write != "deny"
                        },
                        "terminal": false
                    }
                }),
                TIMEOUT,
            )
            .await
            .map_err(|error| with_auth_hint(&harness, format_acp_error(&error, &runtime.bridge.diagnostic_tail())))?;
        if initialize.get("protocolVersion").and_then(Value::as_u64) != Some(1) {
            return Err("代理返回了不兼容的协议版本".into());
        }
        if is_antigravity {
            let supports_steer = initialize
                .pointer("/agentInfo/version")
                .and_then(Value::as_str)
                .and_then(parse_semver3)
                .is_some_and(|v| v >= (1, 5, 0));
            runtime
                .supports_prompt_steer
                .store(supports_steer, std::sync::atomic::Ordering::Release);
        }
        if harness == "acp:codex" {
            if let Some(provider) = super::providers::selected(self, &harness)? {
                super::providers::apply_codex(runtime, Some(&provider)).await?;
            }
        }
        let capabilities = initialize
            .get("agentCapabilities")
            .cloned()
            .unwrap_or(Value::Null);
        let supports_load = capabilities
            .get("loadSession")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let supports_resume_cap = capabilities
            .pointer("/sessionCapabilities/resume")
            .is_some_and(|v| !v.is_null());
        let supports_fork_cap = capabilities
            .pointer("/sessionCapabilities/fork")
            .is_some_and(|v| !v.is_null());
        let resume = supports_load || supports_resume_cap;
        let view = self.view(id)?;
        let imported_codex = harness == "acp:codex" && view.binding.imported;
        let cwd = lock(&self.state)
            .workspaces
            .get(&view.binding.workspace_id)
            .map(|w| w.cwd.clone())
            .ok_or("工作目录不存在")?;
        self.update(id, Some(&runtime.instance), |v| {
            v.capabilities = Capabilities {
                supports_resume: resume,
                supports_fork: matches!(harness.as_str(), "acp:codex" | "acp:antigravity")
                    && supports_fork_cap,
                supports_thinking: harness == "acp:codex",
                supports_images: capabilities
                    .pointer("/promptCapabilities/image")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                supports_file_mentions: true,
                supports_queue: true,
                ..Capabilities::default()
            }
        });
        let native = lock(&runtime.native_id).clone();
        let was_fresh = native.is_none();
        let mut recovered = false;
        let response = if let Some(native) = native {
            if !resume {
                return Err("该代理不支持恢复原生会话；请新建会话，原有绑定已保留".into());
            }
            if is_antigravity && supports_resume_cap {
                let res = runtime
                    .bridge
                    .request(
                        "session/resume",
                        json!({"sessionId":native,"cwd":cwd,"mcpServers":[]}),
                        TIMEOUT,
                    )
                    .await;
                match res {
                    Ok(v) => v,
                    Err(error) => {
                        if imported_codex || require_resume {
                            self.update(id, Some(&runtime.instance), |v| {
                                v.messages = view.messages.clone();
                                v.history_available = view.history_available;
                                v.history_offset = view.history_offset;
                            });
                        }
                        return Err(with_auth_hint(&harness, format_acp_error(&error, &runtime.bridge.diagnostic_tail())));
                    }
                }
            } else {
                self.update(id, Some(&runtime.instance), |v| {
                    v.messages.clear();
                    v.history_available = false;
                });
                runtime.loading_history.store(true, std::sync::atomic::Ordering::Release);
                runtime.touch_activity();
                let loaded = runtime
                    .bridge
                    .request(
                        "session/load",
                        json!({"sessionId":native,"cwd":cwd,"mcpServers":[]}),
                        TIMEOUT,
                    )
                    .await;
                let drained = runtime.bridge.drain_events().await;
                runtime.loading_history.store(false, std::sync::atomic::Ordering::Release);
                if loaded.is_ok() {
                    drained?;
                }
                match loaded {
                    Ok(value) => value,
                    Err(error) if !require_resume && !imported_codex && !is_antigravity && recoverable_missing_session(&error) => {
                        recovered = true;
                        *lock(&runtime.native_id) = None;
                        self.update(id, Some(&runtime.instance), |v| {
                            v.messages.clear();
                        });
                        runtime
                            .bridge
                            .request("session/new", json!({"cwd":cwd,"mcpServers":[]}), TIMEOUT)
                            .await
                            .map_err(|error| with_auth_hint(&harness, format_acp_error(&error, &runtime.bridge.diagnostic_tail())))?
                    }
                    Err(error) => {
                        if imported_codex || require_resume {
                            self.update(id, Some(&runtime.instance), |v| {
                                v.messages = view.messages.clone();
                                v.history_available = view.history_available;
                                v.history_offset = view.history_offset;
                            });
                        }
                        return Err(with_auth_hint(&harness, format_acp_error(&error, &runtime.bridge.diagnostic_tail())));
                    }
                }
            }
        } else {
            runtime
                .bridge
                .request("session/new", json!({"cwd":cwd,"mcpServers":[]}), TIMEOUT)
                .await
                .map_err(|err| with_auth_hint(&harness, format_acp_error(&err, &runtime.bridge.diagnostic_tail())))?
        };
        let native = response
            .get("sessionId")
            .and_then(Value::as_str)
            .map(str::to_string)
            .or_else(|| lock(&runtime.native_id).clone())
            .ok_or("代理没有返回会话标识")?;
        if (imported_codex || require_resume) && view.binding.native_session_id.is_some()
            && view.binding.native_session_id.as_deref() != Some(native.as_str()) {
            self.update(id, Some(&runtime.instance), |v| {
                v.messages = view.messages.clone();
                v.history_available = view.history_available;
                v.history_offset = view.history_offset;
            });
            return Err("代理返回的会话标识与原生历史不一致".into());
        }
        *lock(&runtime.native_id) = Some(native.clone());
        let native_for_model = native.clone();
        let (provider_label, allowed_models) = super::providers::acp_provider_scope(
            self,
            id,
            &harness,
            !was_fresh,
        );
        let available_models = response
            .pointer("/models/availableModels")
            .and_then(Value::as_array)
            .cloned();
        let inferred_agy_path = if is_antigravity {
            super::providers::agy_session_app_dir(self, id)
                .map(|root| root.join("conversations").join(format!("{native_for_model}.db")))
                .filter(|path| path.is_file())
                .or_else(|| {
                    super::providers::agy_roots(self)
                        .into_iter()
                        .map(|root| root.join("conversations").join(format!("{native_for_model}.db")))
                        .find(|path| path.is_file())
                })
                .map(|path| metadata::display_path(&path))
        } else {
            None
        };
        self.update(id, Some(&runtime.instance), |v| {
            v.binding.native_session_id = Some(native);
            if v.binding.native_session_path.is_none() {
                if let Some(path) = inferred_agy_path {
                    v.binding.native_session_path = Some(path);
                }
            }
            apply_session(v, &response);
            apply_provider_scope_to_view(
                v,
                &provider_label,
                allowed_models.as_deref(),
                available_models.as_deref(),
            );
            for m in &mut v.messages {
                m.streaming = false;
                if m.status == "streaming" {
                    m.status = "completed".into();
                }
            }
            v.history_loaded = true;
            if recovered {
                v.history_available = false;
                v.messages.push(Message {
                    id: new_id(),
                    kind: "notice".into(),
                    role: "system".into(),
                    text: "原代理会话已无法恢复，Codev 已建立新的原生会话；旧会话的原生记录未被修改。".into(),
                    status: "completed".into(),
                    created_at: now_ms(),
                    ..Message::default()
                });
            }
        });
        self.persist(id)?;
        let active_provider = super::providers::acp_session_provider(
            self,
            id,
            &harness,
            !was_fresh,
        )?;
        let should_apply_default_model = match harness.as_str() {
            "acp:codex" => true,
            "acp:antigravity" => active_provider.is_some(),
            _ => false,
        };
        let prefs = self.view(id)?.binding.preferences;
        let harness_prefs = self.harness_preferences(&harness);
        let scoped_available: Option<Vec<Value>> = available_models.as_ref().map(|avail| {
            if let Some(ref allowed) = allowed_models {
                if !allowed.is_empty() {
                    let view_ids: std::collections::HashSet<String> = self
                        .view(id)
                        .map(|v| v.models.iter().map(|m| text(m, "id")).collect())
                        .unwrap_or_default();
                    return avail
                        .iter()
                        .filter(|m| {
                            let mid = text(m, "modelId");
                            let (base, _) = split_tiered_model(&mid, &[]);
                            view_ids.contains(&mid)
                                || base.is_some_and(|b| view_ids.contains(&b))
                                || allowed.iter().any(|a| a.eq_ignore_ascii_case(&mid))
                        })
                        .cloned()
                        .collect();
                }
            }
            avail.clone()
        });
        let saved_model = prefs.model_id.as_deref().filter(|s| !s.is_empty());
        let provider_default = if should_apply_default_model {
            active_provider
                .as_ref()
                .map(|p| p.model.trim())
                .filter(|s| !s.is_empty())
        } else {
            None
        };
        let fresh_harness_model = if was_fresh && provider_default.is_none() {
            harness_prefs.model_id.as_deref().filter(|s| !s.is_empty())
        } else {
            None
        };
        let mut applied_explicit_model = false;
        if let Some(candidate) = saved_model.or(fresh_harness_model) {
            let view = self.view(id)?;
            if let Some(target) =
                resolve_acp_model(candidate, &view.models, scoped_available.as_deref())
            {
                let already = match &target {
                    AcpModelResolution::ConfigValue(mid) => {
                        let acp_target = view
                            .models
                            .iter()
                            .find(|m| text(m, "id") == *mid)
                            .and_then(|m| m.get("acpValue"))
                            .and_then(Value::as_str)
                            .map(str::to_string);
                        let cur = view.model.as_ref().map(|m| text(m, "id"));
                        cur == Some(mid.clone())
                            || acp_target.is_some_and(|v| cur == Some(v))
                    }
                    AcpModelResolution::AvailableModel {
                        model_id,
                        base_value,
                        ..
                    } => {
                        let cur = view.model.as_ref().map(|m| text(m, "id"));
                        cur == Some(model_id.clone())
                            || (base_value.is_some() && cur == *base_value)
                    }
                };
                let applied = if already {
                    self.update(id, Some(&runtime.instance), |v| {
                        if let Some(matched) = v
                            .models
                            .iter()
                            .find(|m| text(m, "id").eq_ignore_ascii_case(candidate) || text(m, "name").eq_ignore_ascii_case(candidate))
                            .cloned()
                        {
                            v.model = Some(matched);
                        }
                    });
                    true
                } else {
                    self.apply_acp_model_target(id, runtime, &native_for_model, target)
                        .await.map_err(|error| format!("无法恢复会话模型 {candidate}：{error}"))?;
                    true
                };
                if applied {
                    applied_explicit_model = true;
                }
            }
        }
        if !applied_explicit_model {
            if let Some(default_model) = provider_default {
                let view = self.view(id)?;
                let target = resolve_acp_model(
                    default_model,
                    &view.models,
                    available_models.as_deref(),
                )
                .ok_or_else(|| {
                    if harness == "acp:antigravity" {
                        format!(
                            "当前 Antigravity 供应商配置的默认模型“{}”不被 agy CLI 支持，请检查或改用受支持的 Gemini 模型（如 gemini-4-hydrogen）",
                            default_model
                        )
                    } else {
                        format!(
                            "供应商未返回模型 {}，请检查模型名称或供应商模型列表",
                            default_model
                        )
                    }
                })?;
                self.apply_acp_model_target(id, runtime, &native_for_model, target)
                    .await?;
            }
        }
        let view_after_model = self.view(id)?;
        let desired_thinking = prefs
            .thinking_level
            .as_deref()
            .filter(|s| !s.is_empty())
            .or_else(|| {
                was_fresh
                    .then_some(harness_prefs.thinking_level.as_deref())
                    .flatten()
                    .filter(|s| !s.is_empty())
            });
        if let Some(tier) = desired_thinking {
            let thought_config_id = view_after_model
                .config_options
                .iter()
                .find(|c| {
                    matches!(text(c, "category").as_str(), "thought_level" | "thinking")
                        || text(c, "id").contains("thinking")
                        || text(c, "id") == "thought_level"
                })
                .map(|c| text(c, "id"))
                .unwrap_or_default();
            if !thought_config_id.is_empty()
                && view_after_model.thinking_levels.iter().any(|t| t == tier)
                && view_after_model.thinking_level != tier
            {
                self.set_acp_config(id, runtime, &thought_config_id, tier)
                    .await.map_err(|error| format!("无法恢复会话思考等级 {tier}：{error}"))?;
            } else if thought_config_id.is_empty()
                && matches!(harness.as_str(), "acp:codex" | "acp:antigravity")
                && view_after_model.thinking_levels.iter().any(|t| t == tier)
                && (harness == "acp:antigravity" || view_after_model.thinking_level != tier)
            {
                let _ = self
                    .apply_thinking_fallback(id, runtime, tier)
                    .await;
            }
        }
        let mut desired_configs = if was_fresh {
            harness_prefs.configs
        } else {
            std::collections::BTreeMap::new()
        };
        for (cid, val) in prefs.configs {
            desired_configs.insert(cid, val);
        }
        if !desired_configs.is_empty() {
            let current_view = self.view(id)?;
            for (cid, val) in desired_configs {
                let Some(opt) = current_view
                    .config_options
                    .iter()
                    .find(|c| text(c, "id") == cid)
                else {
                    continue;
                };
                if text(opt, "currentValue") == val {
                    continue;
                }
                let allowed = if text(opt, "type") == "boolean" {
                    val == "true" || val == "false"
                } else {
                    options(opt.get("options").unwrap_or(&Value::Null))
                        .iter()
                        .any(|c| text(c, "value") == val)
                };
                if allowed {
                    let _ = self.set_acp_config(id, runtime, &cid, &val).await;
                }
            }
        }
        Ok(())
    }

    async fn apply_acp_model_target(
        &self,
        id: &str,
        runtime: &Arc<Runtime>,
        native_for_model: &str,
        target: AcpModelResolution,
    ) -> Result<(), String> {
        let view = self.view(id)?;
        let config_id = view
            .config_options
            .iter()
            .find(|c| text(c, "category") == "model" || text(c, "id") == "model")
            .map(|c| text(c, "id"))
            .unwrap_or_default();
        let thought_config_id = view
            .config_options
            .iter()
            .find(|c| {
                matches!(text(c, "category").as_str(), "thought_level" | "thinking")
                    || text(c, "id").contains("thinking")
                    || text(c, "id") == "thought_level"
            })
            .map(|c| text(c, "id"))
            .unwrap_or_default();
        match target {
            AcpModelResolution::ConfigValue(model_id) => {
                let selected_model = view
                    .models
                    .iter()
                    .find(|m| text(m, "id") == model_id)
                    .cloned();
                let target_value = selected_model
                    .as_ref()
                    .and_then(|m| m.get("acpValue"))
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| model_id.clone());
                if config_id.is_empty() {
                    runtime
                        .bridge
                        .request(
                            "session/set_model",
                            json!({"sessionId":native_for_model,"modelId":target_value}),
                            TIMEOUT,
                        )
                        .await?;
                    self.update(id, Some(&runtime.instance), |v| {
                        v.model = selected_model.or_else(|| {
                            v.models
                                .iter()
                                .find(|m| text(m, "id") == model_id)
                                .cloned()
                        });
                    });
                } else {
                    self.set_acp_config(id, runtime, &config_id, &target_value).await?;
                    if let Some(model_obj) = selected_model {
                        self.update(id, Some(&runtime.instance), |v| {
                            v.model = Some(model_obj);
                        });
                    }
                }
            }
            AcpModelResolution::AvailableModel {
                model_id,
                base_value,
                thought_level,
            } => {
                if !config_id.is_empty() {
                    if let Some(base) = base_value {
                        self.set_acp_config(id, runtime, &config_id, &base).await?;
                        if let Some(tier) = thought_level {
                            if !thought_config_id.is_empty()
                                && self.view(id)?.thinking_levels.iter().any(|t| t == &tier)
                            {
                                let _ = self
                                    .set_acp_config(id, runtime, &thought_config_id, &tier)
                                    .await;
                            }
                        }
                        self.update(id, Some(&runtime.instance), |v| {
                            if let Some(matched) = v
                                .models
                                .iter()
                                .find(|m| {
                                    text(m, "id").eq_ignore_ascii_case(&model_id)
                                        || text(m, "acpValue").eq_ignore_ascii_case(&base)
                                })
                                .cloned()
                            {
                                v.model = Some(matched);
                            }
                        });
                    } else {
                        runtime
                            .bridge
                            .request(
                                "session/set_model",
                                json!({"sessionId":native_for_model,"modelId":model_id}),
                                TIMEOUT,
                            )
                            .await?;
                    }
                } else {
                    runtime
                        .bridge
                        .request(
                            "session/set_model",
                            json!({"sessionId":native_for_model,"modelId":model_id}),
                            TIMEOUT,
                        )
                        .await?;
                    self.update(id, Some(&runtime.instance), |v| {
                        v.model = v
                            .models
                            .iter()
                            .find(|m| text(m, "id") == model_id)
                            .cloned();
                    });
                }
            }
        }
        Ok(())
    }
    pub fn handle_acp_frame(self: &Arc<Self>, id: &str, runtime: &Arc<Runtime>, frame: Value) {
        runtime.touch_activity();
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
                                    .map(|entry| history::content_text(entry.get("content").unwrap_or(entry)).len())
                                    .sum::<usize>()
                                    == 0
                        })
                        .unwrap_or(true);
                    let call_id = text(update_peek, "toolCallId");
                    let already_exists = self.view(id).is_ok_and(|v| {
                        v.messages
                            .iter()
                            .any(|m| m.tool_call_id == call_id && (m.kind == "toolCall" || m.kind == "plan"))
                    });
                    if empty_content && already_exists {
                        return;
                    }
                }
            }
        }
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
                    } else if runtime.loading_history.load(std::sync::atomic::Ordering::Acquire) {
                        0
                    } else {
                        now_ms()
                    }
                };
                let pending_overlay = lock(&runtime.pending_config).clone();
                let config_scope = if kind == "config_option_update" {
                    self.view(id).ok().map(|v| {
                        super::providers::acp_provider_scope(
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
                        let same = v
                            .messages
                            .last()
                            .filter(|m| m.kind == "message" && m.role == role && m.streaming)
                            .map(|m| m.id.clone());
                        if same.is_none() {
                            let msg_id = new_id();
                            v.messages.push(Message {
                                id: msg_id.clone(),
                                kind: "message".into(),
                                role: role.into(),
                                streaming: true,
                                status: "streaming".into(),
                                created_at: event_ts,
                                raw_kind: kind.clone(),
                                source_event_id: (v.binding.harness_id == "acp:codex"
                                    && role == "assistant")
                                    .then_some(msg_id),
                                ..Message::default()
                            });
                        }
                        if let Some(message) = v.messages.last_mut() {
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
                        let is_update_steps = {
                            let mut calls = lock(&runtime.update_steps_calls);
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
                        };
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
                            tool.tool_name = bound_tail(title, TOOL_TEXT_LIMIT);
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
                                serde_json::to_string_pretty(&sanitized_output).unwrap_or_default()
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
                lock(&runtime.permission_ids).insert(key.clone(), native_id);
                let tool = params.get("toolCall").unwrap_or(&Value::Null);
                let is_interaction = is_antigravity_interaction_permission(&params);
                let sanitized_input = tool
                    .get("rawInput")
                    .map(sanitize_acp_tool_payload)
                    .filter(|v| !v.is_null() && !v.as_object().is_some_and(serde_json::Map::is_empty));
                self.update(id, Some(&runtime.instance), |v| {
                    v.capabilities.supports_permission = true;
                    v.pending_requests.push(PendingRequest {
                        id: key,
                        kind: "permission".into(),
                        title: text(tool, "title"),
                        message: if is_interaction {
                            String::new()
                        } else {
                            sanitized_input
                                .as_ref()
                                .map(|v| serde_json::to_string_pretty(v).unwrap_or_default())
                                .unwrap_or_default()
                        },
                        options: params
                            .get("options")
                            .and_then(Value::as_array)
                            .cloned()
                            .unwrap_or_default(),
                        default_value: String::new(),
                    });
                });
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
                    let _=runtime.bridge.send(json!({"jsonrpc":"2.0","id":request_id,"error":{"code":-32601,"message":"Codev 未声明支持此客户端方法"}}));
                }
            }
        }
    }
    pub async fn set_acp_config(
        &self,
        id: &str,
        runtime: &Arc<Runtime>,
        config_id: &str,
        value: &str,
    ) -> Result<Value, String> {
        let native = lock(&runtime.native_id).clone().ok_or("会话尚未初始化")?;
        let response = if config_id == "$mode" {
            runtime
                .bridge
                .request(
                    "session/set_mode",
                    json!({"sessionId":native,"modeId":value}),
                    TIMEOUT,
                )
                .await?
        } else {
            runtime
                .bridge
                .request(
                    "session/set_config_option",
                    json!({"sessionId":native,"configId":config_id,"value":value}),
                    TIMEOUT,
                )
                .await?
        };
        let (provider_label, allowed_models) = self.view(id).ok().map_or_else(
            || (String::new(), None),
            |v| {
                super::providers::acp_provider_scope(
                    self,
                    id,
                    &v.binding.harness_id,
                    v.binding.native_session_id.is_some(),
                )
            },
        );
        self.update(id, Some(&runtime.instance), |v| {
            let previous_model_id = v
                .model
                .as_ref()
                .map(|m| text(m, "id"))
                .filter(|s| !s.is_empty());
            if let Some(config) = response.get("configOptions").and_then(Value::as_array) {
                apply_config(v, config.clone());
            } else if let Some(option) = v
                .config_options
                .iter_mut()
                .find(|c| text(c, "id") == config_id)
            {
                option["currentValue"] = json!(value);
                let config = v.config_options.clone();
                apply_config(v, config);
            }
            if !provider_label.is_empty() {
                apply_provider_scope_with_preferred(
                    v,
                    &provider_label,
                    allowed_models.as_deref(),
                    None,
                    previous_model_id.as_deref(),
                );
            }
        });
        Ok(response)
    }

    pub(super) async fn apply_thinking_fallback(
        &self,
        id: &str,
        runtime: &Arc<Runtime>,
        level: &str,
    ) -> Result<Value, String> {
        let view = self.view(id)?;
        let thought_config_id = view
            .config_options
            .iter()
            .find(|c| {
                matches!(text(c, "category").as_str(), "thought_level" | "thinking")
                    || text(c, "id").contains("thinking")
                    || text(c, "id") == "thought_level"
            })
            .map(|c| text(c, "id"))
            .unwrap_or_default();
        if !thought_config_id.is_empty() {
            return self
                .set_acp_config(id, runtime, &thought_config_id, level)
                .await;
        }
        if view.binding.harness_id == "acp:antigravity" {
            if let Some(ref relay) = runtime.agy_relay {
                relay.set_thinking_level(Some(level));
            }
            self.update(id, Some(&runtime.instance), |v| {
                v.thinking_level = level.to_string();
            });
            return Ok(json!({ "ok": true }));
        }
        let native = lock(&runtime.native_id).clone().ok_or("会话尚未初始化")?;
        if let Some(model_id) = view
            .model
            .as_ref()
            .map(|m| text(m, "id"))
            .filter(|s| !s.is_empty())
        {
            let base = model_id.split('/').next().unwrap_or(&model_id);
            let tiered = format!("{base}/{level}");
            if let Ok(res) = runtime
                .bridge
                .request(
                    "session/set_model",
                    json!({ "sessionId": native, "modelId": tiered }),
                    TIMEOUT,
                )
                .await
            {
                self.update(id, Some(&runtime.instance), |v| {
                    v.thinking_level = level.to_string();
                });
                return Ok(res);
            }
        }
        self.update(id, Some(&runtime.instance), |v| {
            v.thinking_level = level.to_string();
        });
        Ok(json!({ "ok": true }))
    }
    pub(super) async fn agent_file(
        &self,
        id: &str,
        params: &Value,
        write: bool,
        allow_outside_policy: bool,
    ) -> Result<Value, String> {
        let view = self.view(id)?;
        let policy = self.host_tools_policy(&view.binding.harness_id);
        if write && policy.write == "deny" {
            return Err("当前策略禁止代理写入工作区文件".into());
        }
        if !write && policy.read == "deny" {
            return Err("当前策略禁止代理读取工作区文件".into());
        }
        let root = lock(&self.state)
            .workspaces
            .get(&view.binding.workspace_id)
            .map(|w| w.cwd.clone())
            .ok_or("工作区不存在")?;
        let root = std::fs::canonicalize(root).map_err(|e| e.to_string())?;
        let requested = std::path::PathBuf::from(text(params, "path"));
        let requested = if requested.is_absolute() {
            requested
        } else {
            root.join(requested)
        };
        let canonical = if requested.exists() {
            std::fs::canonicalize(&requested)
        } else {
            requested
                .parent()
                .ok_or("文件路径无效")
                .and_then(|p| std::fs::canonicalize(p).map_err(|_| "父目录不存在"))
                .map(|p| p.join(requested.file_name().unwrap_or_default()))
                .map_err(std::io::Error::other)
        }
        .map_err(|e| e.to_string())?;
        let outside_allowed = allow_outside_policy
            && (policy.allow_outside_workspace
                || policy.permission == "allow_all"
                || (!write && policy.permission == "allow_read"));
        if !outside_allowed && !canonical.starts_with(&root) {
            return Err("代理文件请求超出绑定工作区".into());
        }
        if write {
            let content = text(params, "content");
            if content.len() > 8 * 1024 * 1024 {
                return Err("文件内容超过限制".into());
            }
            let runtime = lock(&self.runtimes).get(id).cloned();
            let auto_allow = policy.write == "allow"
                || runtime
                    .as_ref()
                    .is_some_and(|r| r.session_auto_write.load(std::sync::atomic::Ordering::Acquire));
            if !auto_allow {
                let Some(runtime) = runtime else {
                    return Err("写入需要运行时确认".into());
                };
                let rel = canonical
                    .strip_prefix(&root)
                    .map(super::metadata::display_path)
                    .unwrap_or_else(|_| super::metadata::display_path(&canonical));
                let existing = tokio::fs::read_to_string(&canonical).await.unwrap_or_default();
                let preview = if existing.is_empty() {
                    format!(
                        "新建文件 {rel}（{} 字节）\n{}",
                        content.len(),
                        content.lines().take(20).collect::<Vec<_>>().join("\n")
                    )
                } else {
                    format!(
                        "覆盖写入 {rel}（原 {} 字节 -> 新 {} 字节）\n{}",
                        existing.len(),
                        content.len(),
                        content.lines().take(20).collect::<Vec<_>>().join("\n")
                    )
                };
                let request_id = format!("fs-write:{}", new_id());
                let (tx, rx) = tokio::sync::oneshot::channel();
                lock(&runtime.fs_approvals).insert(request_id.clone(), tx);
                self.update(id, Some(&runtime.instance), |v| {
                    v.capabilities.supports_permission = true;
                    v.pending_requests.push(PendingRequest {
                        id: request_id.clone(),
                        kind: "permission".into(),
                        title: format!("写入工作区文件：{rel}"),
                        message: preview,
                        options: vec![
                            json!({"optionId":"allow_once","name":"允许本次写入","kind":"allow_once"}),
                            json!({"optionId":"allow_session","name":"本会话允许自动写入","kind":"allow_always"}),
                            json!({"optionId":"reject","name":"拒绝写入","kind":"reject_once"}),
                        ],
                        default_value: "reject".into(),
                    });
                });
                let approved = rx.await.unwrap_or(false);
                self.update(id, Some(&runtime.instance), |v| {
                    v.pending_requests.retain(|p| p.id != request_id);
                });
                if !approved {
                    return Err("用户拒绝写入文件".into());
                }
            }
            tokio::fs::write(canonical, content)
                .await
                .map_err(|e| e.to_string())?;
            Ok(json!({}))
        } else {
            let meta = tokio::fs::metadata(&canonical)
                .await
                .map_err(|e| e.to_string())?;
            if meta.len() > 8 * 1024 * 1024 {
                return Err("文件超过读取限制".into());
            }
            let content = tokio::fs::read_to_string(canonical)
                .await
                .map_err(|e| e.to_string())?;
            let start = params
                .get("line")
                .and_then(Value::as_u64)
                .unwrap_or(1)
                .saturating_sub(1) as usize;
            let limit = params
                .get("limit")
                .and_then(Value::as_u64)
                .unwrap_or(u64::MAX)
                .min(usize::MAX as u64) as usize;
            Ok(
                json!({"content":content.lines().skip(start).take(limit).collect::<Vec<_>>().join("\n")}),
            )
        }
    }

    pub(super) async fn fork_acp(
        self: &Arc<Self>,
        id: &str,
        source: &SessionBinding,
        title: &str,
        entry_id: Option<String>,
    ) -> Result<SessionView, String> {
        let is_antigravity = source.harness_id == "acp:antigravity";
        let cwd = self.session_cwd(id).ok_or("工作目录不存在")?;
        let runtime = { lock(&self.runtimes).get(id).cloned() };
        let source_gate = match runtime.as_ref() {
            Some(runtime) => Some(runtime.gate.lock().await),
            None => None,
        };
        let snapshot = self.view(id)?;
        if snapshot.busy() {
            return Err(if is_antigravity {
                "请在空闲的 Antigravity 会话中分叉"
            } else {
                "请在空闲的 Codex 会话中分叉"
            }
            .into());
        }
        if is_antigravity
            && snapshot
                .binding
                .native_session_path
                .as_deref()
                .is_some_and(super::antigravity_history::is_legacy_desktop_path)
        {
            return Err("已禁用 Antigravity 桌面端会话读写，请新建或使用 CLI 独立会话".into());
        }
        if is_antigravity && entry_id.is_some() {
            return Err("Antigravity ACP 目前仅支持整会话分叉，暂不支持从指定历史消息处截断分叉".into());
        }
        let source_native_id = snapshot
            .binding
            .native_session_id
            .clone()
            .filter(|s| !s.is_empty())
            .ok_or("会话尚未写入可分叉的原生对话")?;
        if is_antigravity
            && snapshot.history_loaded
            && !snapshot
                .messages
                .iter()
                .any(|m| matches!(m.role.as_str(), "user" | "assistant"))
        {
            return Err("会话尚未写入可分叉的原生消息".into());
        }
        let (fork_meta, fallback_messages, fallback_offset) = if let Some(ref eid) = entry_id {
            let (meta, target_idx) = build_codex_fork_meta(&snapshot.messages, eid)?;
            (Some(meta), snapshot.messages[..=target_idx].to_vec(), 0)
        } else {
            (None, snapshot.messages.clone(), snapshot.history_offset)
        };
        drop(source_gate);

        let descriptor = self
            .harnesses()
            .into_iter()
            .find(|h| h.id == source.harness_id)
            .ok_or_else(|| format!("{} 代理配置不存在", source.harness_id))?;
        let (binary, mut args) = super::registry::launch(&descriptor)?;
        let policy = self.host_tools_policy(&source.harness_id);
        let mut environment: Vec<(&'static str, Option<String>)> = Vec::new();
        let mut agy_temp_dir: Option<PathBuf> = None;
        let mut agy_provider_id: Option<String> = None;
        let mut _agy_relay: Option<Arc<super::providers::LoopbackRelay>> = None;

        if !is_antigravity && super::providers::codex_official_selected(self)? {
            environment.push(("MODEL_PROVIDER", Some("openai".into())));
            environment.push(("OPENAI_BASE_URL", None));
        }
        if is_antigravity {
            if args.iter().any(|arg| {
                arg.starts_with("--gemini-dir")
                    || arg.starts_with("--gemini_dir")
                    || arg.starts_with("--app-data-dir")
                    || arg.starts_with("--app_data_dir")
            }) {
                return Err("请移除自定义 gemini-dir / app-data-dir 参数后使用第三方中转资源".into());
            }
            let Some(provider) = super::providers::agy_for_session(self, id, true)? else {
                return Err("Antigravity 仅支持第三方中转接入，请先在 Agent 设置中添加并启用中转资源".into());
            };
            agy_provider_id = Some(provider.id.clone());
            let harness_prefs = self.harness_preferences(&descriptor.id);
            let initial_thinking = snapshot
                .binding
                .preferences
                .thinking_level
                .as_deref()
                .filter(|s| !s.is_empty())
                .or_else(|| harness_prefs.thinking_level.as_deref().filter(|s| !s.is_empty()))
                .unwrap_or("medium");
            let (extra, env, relay) =
                super::providers::agy_launch(self, &provider, Some(initial_thinking)).await?;
            _agy_relay = Some(relay);
            args.extend(extra);
            args.push("--disable-telemetry".into());
            args.extend(["--cloud_code_endpoint".into(), "http://127.0.0.1:0".into()]);
            environment = env;
            environment.push(("AGY_CLI_DISABLE_AUTO_UPDATE", Some("true".into())));
            environment.push(("PYTHONUNBUFFERED", Some("1".into())));
            environment.push(("AGY_ACP_FORCE_FILE_STORAGE", Some("1".into())));
            let short_key: String = new_id()
                .chars()
                .filter(|c| c.is_ascii_alphanumeric())
                .take(12)
                .collect();
            let temp_root = std::env::temp_dir().join(format!("cv-agy-fork-{short_key}"));
            if std::fs::create_dir_all(&temp_root).is_ok() {
                let temp_str = temp_root.to_string_lossy().into_owned();
                if cfg!(windows) {
                    environment.push(("TEMP", Some(temp_str.clone())));
                    environment.push(("TMP", Some(temp_str)));
                } else {
                    environment.push(("TMPDIR", Some(temp_str)));
                }
                agy_temp_dir = Some(temp_root);
            }
        }

        let spawn_cwd = PathBuf::from(&cwd);
        let spawned = tokio::task::spawn_blocking(move || {
            Bridge::spawn_configured(&binary, &args, &spawn_cwd, Wire::Acp, &environment, false)
        })
        .await
        .map_err(|error| error.to_string())?;
        let (bridge, mut frames) = match spawned {
            Ok(v) => v,
            Err(error) => {
                if let Some(dir) = agy_temp_dir.take() {
                    let _ = std::fs::remove_dir_all(dir);
                }
                return Err(error);
            }
        };
        if let Some(dir) = agy_temp_dir.take() {
            bridge.set_temp_dir(dir);
        }
        let drain = tokio::spawn(async move { while frames.recv().await.is_some() {} });

        let fork_result = async {
            let client_info = if is_antigravity {
                antigravity_client_info(detect_agy_cli_version().await)
            } else {
                json!({ "name": "Codev", "version": env!("CARGO_PKG_VERSION") })
            };
            let initialize = bridge
                .request(
                    "initialize",
                    json!({
                        "protocolVersion": 1,
                        "clientInfo": client_info,
                        "clientCapabilities": {
                            "fs": {
                                "readTextFile": !is_antigravity && policy.read != "deny",
                                "writeTextFile": !is_antigravity && policy.write != "deny"
                            },
                            "terminal": false
                        }
                    }),
                    TIMEOUT,
                )
                .await
                .map_err(|error| {
                    with_auth_hint(
                        &source.harness_id,
                        format_acp_error(&error, &bridge.diagnostic_tail()),
                    )
                })?;
            if initialize.get("protocolVersion").and_then(Value::as_u64) != Some(1) {
                return Err("代理返回了不兼容的协议版本".into());
            }
            if initialize
                .pointer("/agentCapabilities/sessionCapabilities/fork")
                .is_none_or(Value::is_null)
            {
                return Err(if is_antigravity {
                    "当前 Antigravity CLI 版本不支持原生分叉，请升级 agy 至 1.5.23 或更高版本"
                } else {
                    "当前 Codex 适配器不支持原生分叉"
                }
                .into());
            }
            if !is_antigravity {
                if let Some(provider) = super::providers::selected(self, &source.harness_id)? {
                    super::providers::apply_codex_bridge(&bridge, Some(&provider)).await?;
                }
            }
            let mut params = json!({
                "sessionId": source_native_id,
                "cwd": cwd,
                "mcpServers": [],
            });
            if let Some(meta) = fork_meta {
                params["_meta"] = meta;
            }
            let response = bridge
                .request("session/fork", params, TIMEOUT)
                .await
                .map_err(|error| {
                    with_auth_hint(
                        &source.harness_id,
                        format_acp_error(&error, &bridge.diagnostic_tail()),
                    )
                })?;
            let new_native_id = response
                .get("sessionId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .ok_or(if is_antigravity {
                    "Antigravity 没有返回新的分叉会话标识"
                } else {
                    "Codex 没有返回新的分叉会话标识"
                })?;
            Ok::<_, String>((new_native_id, response))
        }
        .await;

        let _ = tokio::task::spawn_blocking(move || bridge.close_gracefully()).await;
        drain.abort();
        drop(_agy_relay);
        let (new_native_id, fork_response) = fork_result?;

        let native_path = if is_antigravity {
            agy_provider_id
                .as_deref()
                .map(|pid| super::providers::agy_provider_dir(self, pid).join("antigravity-cli"))
                .or_else(|| super::providers::agy_session_app_dir(self, id))
                .map(|app_dir| app_dir.join("conversations").join(format!("{new_native_id}.db")))
                .filter(|path| path.is_file())
        } else {
            tokio::task::spawn_blocking({
                let native = new_native_id.clone();
                move || find_codex_rollout_path(&native)
            })
            .await
            .ok()
            .flatten()
        };
        let (messages, offset) = if is_antigravity {
            if !fallback_messages.is_empty() {
                (fallback_messages, fallback_offset)
            } else if let Some(path) = native_path.clone() {
                let native = new_native_id.clone();
                tokio::task::spawn_blocking(move || {
                    super::antigravity_history::read_for_session_path(&path, &native, None)
                })
                .await
                .ok()
                .and_then(Result::ok)
                .unwrap_or((fallback_messages, 0))
            } else {
                (fallback_messages, 0)
            }
        } else {
            match native_path.as_ref() {
                Some(path) => {
                    let p = path.clone();
                    tokio::task::spawn_blocking(move || history::read_codex(&p, None))
                        .await
                        .ok()
                        .and_then(Result::ok)
                        .filter(|(msgs, _)| !msgs.is_empty())
                        .unwrap_or((fallback_messages, 0))
                }
                None => (fallback_messages, 0),
            }
        };

        let next = new_id();
        let mut binding = super::coordinator::new_session_binding(
            next.clone(),
            &source.workspace_id,
            &source.harness_id,
            title,
        );
        binding.native_session_id = Some(new_native_id);
        binding.native_session_path = native_path.as_deref().map(metadata::display_path);
        binding.preferences = source.preferences.clone();
        lock(&self.store).save_session(&binding)?;
        if let Some(pid) = agy_provider_id.as_deref() {
            let mut bindings = lock(&self.store)
                .preference("agySessionProviders")
                .and_then(|v| v.as_object().cloned())
                .unwrap_or_default();
            if bindings.get(&next).and_then(Value::as_str) != Some(pid) {
                bindings.insert(next.clone(), Value::String(pid.to_string()));
                let _ = lock(&self.store).set_preference("agySessionProviders", &Value::Object(bindings));
            }
        }

        let mut view = SessionView::new(binding);
        view.messages = messages;
        view.history_loaded = true;
        view.history_available = true;
        view.history_offset = offset;
        view.capabilities = super::registry::baseline_capabilities(&source.harness_id, "acp");
        view.capabilities.supports_thinking = snapshot.capabilities.supports_thinking;
        view.capabilities.supports_context_usage = snapshot.capabilities.supports_context_usage;
        view.capabilities.supports_images = snapshot.capabilities.supports_images;
        view.context = snapshot.context.clone();
        apply_session(&mut view, &fork_response);
        let (provider_label, allowed_models) =
            super::providers::acp_provider_scope(self, &next, &source.harness_id, true);
        let available_models = fork_response
            .pointer("/models/availableModels")
            .and_then(Value::as_array)
            .cloned();
        apply_provider_scope_to_view(
            &mut view,
            &provider_label,
            allowed_models.as_deref(),
            available_models.as_deref(),
        );
        let needs_offline_choices = view.models.is_empty() || view.thinking_levels.is_empty();
        {
            let mut state = lock(&self.state);
            state.sessions.insert(next.clone(), view);
            state.global_dirty = true;
        }
        if needs_offline_choices {
            self.refresh_acp_offline_choices(&next);
        }
        self.view(&next)
    }
}

fn codex_sessions_root() -> Option<PathBuf> {
    std::env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|home| home.join(".codex")))
        .map(|home| home.join("sessions"))
}

fn find_codex_rollout_path(native_id: &str) -> Option<PathBuf> {
    fn scan(dir: &Path, depth: usize, suffix: &str, exact: &str) -> Option<PathBuf> {
        if depth == 0 {
            return None;
        }
        let entries = std::fs::read_dir(dir).ok()?;
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                if let Some(found) = scan(&path, depth - 1, suffix, exact) {
                    return Some(found);
                }
            } else if kind.is_file() {
                if let Some(name) = path.file_name().and_then(|s| s.to_str()) {
                    if name.ends_with(suffix) || name == exact {
                        return Some(path);
                    }
                }
            }
        }
        None
    }
    let root = codex_sessions_root()?;
    let suffix = format!("-{native_id}.jsonl");
    let exact = format!("{native_id}.jsonl");
    scan(&root, 6, &suffix, &exact)
}

pub(super) fn build_codex_fork_meta(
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
        .ok_or("未找到要分叉的 Codex 回复节点")?;
    let target = &messages[target_idx];
    if target.text.trim().is_empty() {
        return Err("该消息缺少可定位的助手正文内容，请改用整会话分叉".into());
    }
    let occurrence = messages[..=target_idx]
        .iter()
        .filter(|m| m.kind == "message" && m.role == "assistant" && m.text == target.text)
        .count()
        .max(1);
    let fingerprint = format!("sha256:{}", super::auth::hash(&target.text));
    Ok((
        json!({
            "jetbrains": {
                "air": {
                    "fork": {
                        "version": 1,
                        "messageId": target.id,
                        "messageFingerprint": fingerprint,
                        "messageOccurrence": occurrence,
                    }
                }
            }
        }),
        target_idx,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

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
            updated_at: 1,
            preferences: SessionPreferences::default(),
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
        assert_eq!(view.model.as_ref().map(|m| text(m, "id")).as_deref(), Some("gemini-4-hydrogen-GLOBALAI_GEMINI"));
        assert_eq!(view.model.as_ref().map(|m| text(m, "provider")).as_deref(), Some("gemini-魔方"));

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
            updated_at: 1,
            preferences: SessionPreferences::default(),
        });
        view_refresh.models = sample_agy_options().0;
        view_refresh.model = Some(json!({"id": "gemini-4-carbon", "name": "Gemini 4 Carbon", "provider": "acp:antigravity"}));
        apply_provider_scope_to_view(&mut view_refresh, "gemini-魔方", Some(&configured), None);
        assert_eq!(view_refresh.models.len(), 3);
        assert_eq!(view_refresh.model.as_ref().map(|m| text(m, "id")).as_deref(), Some("gemini-4-carbon-GLOBALAI_GEMINI"));
    }

    #[test]
    fn normalizes_gemini_base_url_without_doubling_v1beta() {
        assert_eq!(super::super::providers::normalize_agy_base_url("http://139.9.157.145:5000/"), "http://139.9.157.145:5000");
        assert_eq!(super::super::providers::normalize_agy_base_url("http://139.9.157.145:5000/v1beta/"), "http://139.9.157.145:5000");
        assert_eq!(super::super::providers::normalize_agy_base_url("https://proxy.example/custom/v1beta"), "https://proxy.example/custom");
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

        let ask = HostToolsPolicy::default();
        assert_eq!(resolve_permission_auto_reply(&ask, &read_req), None);
        assert_eq!(resolve_permission_auto_reply(&ask, &cmd_req), None);

        let allow_read = HostToolsPolicy { permission: "allow_read".into(), ..HostToolsPolicy::default() };
        assert_eq!(
            resolve_permission_auto_reply(&allow_read, &read_req),
            Some(json!({ "outcome": "selected", "optionId": "allow_once" }))
        );
        assert_eq!(resolve_permission_auto_reply(&allow_read, &cmd_req), None);

        let allow_all = HostToolsPolicy { permission: "allow_all".into(), ..HostToolsPolicy::default() };
        assert_eq!(
            resolve_permission_auto_reply(&allow_all, &cmd_req),
            Some(json!({ "outcome": "selected", "optionId": "allow_once" }))
        );

        let deny = HostToolsPolicy { permission: "deny".into(), ..HostToolsPolicy::default() };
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
                updated_at: 1,
                preferences: SessionPreferences::default(),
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
            updated_at: 1,
            preferences: SessionPreferences::default(),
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
}
