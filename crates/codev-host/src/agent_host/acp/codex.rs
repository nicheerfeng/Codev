use super::super::protocol::*;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub(super) fn codex_effort_from_model_id(model_id: &str) -> Option<String> {
    let suffix = model_id
        .rsplit_once('/')
        .map(|(_, e)| e.trim().to_ascii_lowercase())?;
    matches!(
        suffix.as_str(),
        "none" | "minimal" | "low" | "medium" | "high" | "xhigh"
    )
    .then_some(suffix)
}

pub(super) fn collect_codex_thinking_levels(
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

pub(super) fn ensure_harness_thinking_defaults(
    view: &mut SessionView,
    available_models: Option<&[Value]>,
    current_model_id: Option<&str>,
) {
    let harness = view.binding.harness_id.as_str();
    if !super::super::driver::driver_for(harness).uses_managed_provider_catalog() {
        return;
    }
    if view.thinking_levels.is_empty() {
        if super::super::driver::driver_for(harness).is_codex() {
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
        let from_model = super::super::driver::driver_for(harness).is_codex()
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

fn codex_sessions_root() -> Option<PathBuf> {
    std::env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|home| home.join(".codex")))
        .map(|home| home.join("sessions"))
}

pub(in crate::agent_host) fn find_codex_rollout_path(native_id: &str) -> Option<PathBuf> {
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

pub(in crate::agent_host) fn latest_completed_codex_assistant_entry(
    messages: &[Message],
) -> Option<String> {
    let last_user_idx = messages
        .iter()
        .rposition(|m| m.kind == "message" && m.role == "user");
    let slice = match last_user_idx {
        Some(idx) => &messages[..idx],
        None => messages,
    };
    slice
        .iter()
        .rev()
        .find(|m| {
            m.kind == "message"
                && m.role == "assistant"
                && !m.is_error
                && m.status != "error"
                && !m.text.trim().is_empty()
                && !matches!(m.status.as_str(), "streaming" | "running" | "pending")
        })
        .map(|m| m.source_event_id.clone().unwrap_or_else(|| m.id.clone()))
}

pub(in crate::agent_host) fn build_codex_fork_meta(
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
    let fingerprint = format!("sha256:{}", super::super::auth::hash(&target.text));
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
