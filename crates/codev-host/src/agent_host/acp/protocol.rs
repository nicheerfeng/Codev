use super::super::protocol::*;
use super::antigravity::normalize_acp_model_name;
use super::codex::ensure_harness_thinking_defaults;
use serde_json::{json, Value};
use std::time::Duration;

pub(super) const TIMEOUT: Duration = Duration::from_secs(120);
pub(super) const TOOL_TEXT_LIMIT: usize = 8_000;
const TOOL_PAYLOAD_MAX_NODES: usize = 512;
const TOOL_PAYLOAD_MAX_TEXT: usize = 64_000;
const TOOL_TEXT_TRUNCATED: &str = "[Earlier output truncated]\n\n";
const COMMAND_LINE_TRUNCATED: &str = "\n\n[Command truncated]";

pub(in crate::agent_host) fn format_acp_error(error: &str, diagnostic: &str) -> String {
    let lower = format!("{error}\n{diagnostic}").to_ascii_lowercase();
    if lower.contains("quota_exhausted")
        || lower.contains("quota exceeded")
        || lower.contains("resource_exhausted")
    {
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
        let trimmed =
            token.trim_matches(|c: char| matches!(c, '"' | '\'' | '<' | '>' | ',' | ')' | ']'));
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

pub(super) fn bound_tail(s: &str, max_chars: usize) -> String {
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

pub(in crate::agent_host) fn sanitize_acp_tool_payload(value: &Value) -> Value {
    let mut budget = SanitizeBudget {
        nodes: TOOL_PAYLOAD_MAX_NODES,
        text: TOOL_PAYLOAD_MAX_TEXT,
    };
    sanitize_tool_value(value, &mut budget, 0, None).unwrap_or(Value::Null)
}

/// CLI-owned credentials only. Codev never asks for or stores an agent password.
pub(super) fn with_auth_hint(harness: &str, error: String) -> String {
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
        "acp:antigravity" => "若使用官方登录请在终端运行 agy login（或 agy acp --login）；若使用第三方中转请检查 API Key、Base URL 与模型配置后重试。",
        _ => "请先在对应的命令行程序中完成登录，再重新连接此会话。",
    };
    format!("{error}\n{hint}")
}

pub(super) fn recoverable_missing_session(error: &str) -> bool {
    let lower = error.to_ascii_lowercase();
    lower.contains("no rollout")
        || lower.contains("not found")
        || lower.contains("unknown session")
        || lower.contains("does not exist")
}

pub(super) fn options(value: &Value) -> Vec<Value> {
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

pub(super) fn apply_config(view: &mut SessionView, config: Vec<Value>) {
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
                        let name =
                            normalize_acp_model_name(&view.binding.harness_id, &current, "");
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

pub(super) fn apply_session(view: &mut SessionView, response: &Value) {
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
                        let name =
                            normalize_acp_model_name(&view.binding.harness_id, &mid, &raw_name);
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
pub(in crate::agent_host) fn apply_session_for_test(view: &mut SessionView, response: &Value) {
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
        if let Some(opt) = options.iter().find(|item| {
            text(item, "kind") == "allow_once" && !permission_option_id(item).is_empty()
        }) {
            return Some(permission_option_id(opt));
        }
        // Fail safe: never auto-escalate to `allow_always` or arbitrary options when
        // no single-use `allow_once` option is offered.
        return options
            .iter()
            .find(|item| {
                let id = permission_option_id(item);
                let kind = text(item, "kind").to_ascii_lowercase();
                let name = text(item, "name").to_ascii_lowercase();
                !id.is_empty()
                    && kind != "allow_always"
                    && !id.to_ascii_lowercase().contains("always")
                    && !name.contains("always")
                    && !name.contains("始终")
                    && !name.contains("总是")
                    && (kind == "allow_session"
                        || id.eq_ignore_ascii_case("allow")
                        || id.eq_ignore_ascii_case("allow_once")
                        || name.contains("allow once")
                        || name.contains("允许一次"))
            })
            .map(permission_option_id);
    }

    for target_kind in ["reject_once", "reject_always"] {
        if let Some(opt) = options.iter().find(|item| {
            text(item, "kind") == target_kind && !permission_option_id(item).is_empty()
        }) {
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

pub fn is_destructive_command(cmd: &str) -> bool {
    let lower = cmd.to_ascii_lowercase();
    let tokens = [
        "rm -rf",
        "rm -fr",
        "rm --recursive --force",
        "rm --force --recursive",
        "git reset --hard",
        "git clean -f",
        "git clean -fd",
        "git clean -fx",
        "git clean -df",
        "git clean -xf",
        "git push --force",
        "git push -f",
        "git push --force-with-lease",
        "git branch -d",
        "sudo ",
        "dd of=",
        "mkfs",
        "shred ",
        "rimraf ",
        "del /s /q",
        "rd /s /q",
        "rmdir /s /q",
    ];
    if tokens.iter().any(|pat| {
        if *pat == "git branch -d" {
            cmd.contains("git branch -D")
        } else {
            lower.contains(pat)
        }
    }) {
        return true;
    }
    if lower.contains("find ") && lower.contains(" -delete") {
        return true;
    }
    if lower.contains("remove-item") && lower.contains("-recurse") && lower.contains("-force") {
        return true;
    }
    if lower
        .split(|c: char| matches!(c, ';' | '&' | '|' | '\n'))
        .any(|seg| seg.trim_start().starts_with("format "))
    {
        return true;
    }
    false
}

fn permission_command_text(params: &Value) -> String {
    let Some(tool) = params.get("toolCall") else {
        return String::new();
    };
    let mut parts = Vec::new();
    let title = text(tool, "title");
    if !title.is_empty() {
        parts.push(title);
    }
    if let Some(raw) = tool.get("rawInput").and_then(Value::as_object) {
        for key in ["command", "commandLine", "command_line", "cmd", "script"] {
            if let Some(s) = raw.get(key).and_then(Value::as_str) {
                if !s.is_empty() {
                    parts.push(s.to_string());
                }
            }
        }
    }
    parts.join("\n")
}

pub(super) fn resolve_permission_auto_reply(
    policy: &HostToolsPolicy,
    params: &Value,
) -> Option<Value> {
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
    if allow && is_destructive_command(&permission_command_text(params)) {
        return None;
    }
    match pick_permission_option(options, allow) {
        Some(option_id) => Some(json!({ "outcome": "selected", "optionId": option_id })),
        None if !allow => Some(json!({ "outcome": "cancelled" })),
        None => None,
    }
}

pub(in crate::agent_host) fn merge_acp_usage_update(existing: &Value, update: &Value) -> Value {
    let mut map = existing.as_object().cloned().unwrap_or_default();
    let prev_window = existing
        .get("window")
        .or_else(|| existing.get("size"))
        .and_then(Value::as_u64)
        .filter(|&w| w > 0);
    let has_cost = update.get("cost").is_some_and(|c| !c.is_null());
    if let Some(obj) = update.as_object() {
        for (key, value) in obj {
            if matches!(key.as_str(), "window" | "size") {
                if let Some(new_w) = value.as_u64() {
                    if new_w == 0 {
                        continue;
                    }
                    // Ignore smaller mid-stream placeholder windows when `cost` is absent.
                    if let Some(old_w) = prev_window {
                        if !has_cost && new_w < old_w {
                            continue;
                        }
                    }
                } else {
                    continue;
                }
            }
            map.insert(key.clone(), value.clone());
        }
    }
    let tokens = update
        .get("tokens")
        .or_else(|| update.get("used"))
        .and_then(Value::as_u64)
        .or_else(|| {
            map.get("tokens")
                .or_else(|| map.get("used"))
                .and_then(Value::as_u64)
        });
    let window = map
        .get("window")
        .or_else(|| map.get("size"))
        .and_then(Value::as_u64)
        .filter(|&w| w > 0);
    if let Some(tokens) = tokens {
        map.insert("tokens".into(), json!(tokens));
        map.insert("used".into(), json!(tokens));
    }
    if let Some(window) = window {
        map.insert("window".into(), json!(window));
        map.insert("size".into(), json!(window));
    }
    let explicit_percent = update
        .get("percent")
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite());
    if let Some(percent) = explicit_percent.or_else(|| match (tokens, window) {
        (Some(used), Some(size)) if size > 0 => Some((used as f64 / size as f64) * 100.0),
        _ => None,
    }) {
        map.insert("percent".into(), json!(percent.clamp(0.0, 100.0)));
    }
    Value::Object(map)
}

/// Build a bounded conversation replay prefix when recovering a lost ACP session so
/// history stays within 25% of context window (and 160 KB UTF-8 for Antigravity),
/// dropping oldest turns strictly on `user` message boundaries.
pub(super) fn build_bounded_acp_replay(
    messages: &[Message],
    context_window: Option<u64>,
    is_antigravity: bool,
) -> Option<String> {
    const MAX_PART_CHARS: usize = 8_000;
    const AGY_MAX_BYTES: usize = 160_000;
    const DEFAULT_WINDOW_TOKENS: u64 = 128_000;

    let window_tokens = context_window.filter(|&w| w > 0).unwrap_or(DEFAULT_WINDOW_TOKENS);
    let max_chars = ((window_tokens / 4) * 4) as usize; // 25% window * ~4 chars/token
    let max_bytes = if is_antigravity {
        AGY_MAX_BYTES
    } else {
        max_chars.saturating_mul(2)
    };

    let relevant: Vec<(String, String)> = messages
        .iter()
        .filter(|m| m.kind == "message" && matches!(m.role.as_str(), "user" | "assistant"))
        .filter_map(|m| {
            let body = m.text.trim();
            if body.is_empty() {
                return None;
            }
            let clipped = if body.chars().count() > MAX_PART_CHARS {
                let head_n = (MAX_PART_CHARS * 7) / 10;
                let tail_n = MAX_PART_CHARS - head_n;
                let head_end = body.char_indices().nth(head_n).map(|(i, _)| i).unwrap_or(body.len());
                let total = body.chars().count();
                let tail_start = body.char_indices().nth(total - tail_n).map(|(i, _)| i).unwrap_or(0);
                format!("{}\n…[已省略]…\n{}", &body[..head_end], &body[tail_start..])
            } else {
                body.to_string()
            };
            Some((m.role.clone(), clipped))
        })
        .collect();
    if relevant.is_empty() {
        return None;
    }

    // Group into turns starting at each `user` message.
    let mut turns: Vec<String> = Vec::new();
    let mut current = String::new();
    for (role, body) in relevant {
        let label = if role == "user" { "用户" } else { "助手" };
        let line = format!("[{label}]\n{body}");
        if role == "user" && !current.is_empty() {
            turns.push(std::mem::take(&mut current));
        }
        if !current.is_empty() {
            current.push_str("\n\n");
        }
        current.push_str(&line);
    }
    if !current.is_empty() {
        turns.push(current);
    }

    let mut kept: Vec<String> = Vec::new();
    let mut chars_used = 0usize;
    let mut bytes_used = 0usize;
    for turn in turns.into_iter().rev() {
        let t_chars = turn.chars().count() + 2;
        let t_bytes = turn.len() + 2;
        if !kept.is_empty() && (chars_used + t_chars > max_chars || bytes_used + t_bytes > max_bytes) {
            break;
        }
        chars_used += t_chars;
        bytes_used += t_bytes;
        kept.push(turn);
    }
    kept.reverse();
    if kept.is_empty() {
        return None;
    }
    Some(format!(
        "<codev-session-recovery>\n以下为此前会话的关键上下文（原会话已失效，系统自动恢复）：\n\n{}\n</codev-session-recovery>",
        kept.join("\n\n")
    ))
}

pub(in crate::agent_host) fn merge_acp_prompt_usage(
    existing: &Value,
    reply_usage: &Value,
) -> Value {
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
            map.insert(
                "percent".into(),
                json!(((total as f64 / window as f64) * 100.0).clamp(0.0, 100.0)),
            );
        }
    }
    Value::Object(map)
}

pub(super) fn apply_acp_usage_update(view: &mut SessionView, update: &Value) {
    view.context = merge_acp_usage_update(&view.context, update);
    view.capabilities.supports_context_usage = true;
    // agy 1.5.x emits usage_update right after each reply finishes even when keeping session/prompt open for background tasks.
    if crate::agent_host::driver::driver_for(&view.binding.harness_id).is_antigravity() {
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
