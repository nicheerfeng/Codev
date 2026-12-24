//! High-signal conversation & directory-level evidence sampler for `codev bot harvest`.
//!
//! Focuses on:
//! 1. `(userInput, finalReply)` pairs across all 5 local Agent history sources:
//!    Pi, Pi Rust, Codex, Codev-isolated Antigravity, and desktop `~/.gemini/antigravity`.
//! 2. Minimal directory-level change overview (no noisy commit/file/script dumps).
//! 3. Zero-table incremental watermark via `bot_doc_snapshots`'s latest timestamp,
//!    while giving the Agent full autonomy via `--since`, `--limit`, and `--all-workspaces`.
use super::{
    snapshots::{snapshot_actor_docs, SnapshotCaptureResult},
    CHIEF_ACTOR_ID,
};
use crate::agent_host::{
    antigravity_history,
    bridge::lock,
    cli_bridge::with_db_async,
    coordinator::Host,
    history,
    native_history::NativeHistory,
    pi_rust,
    protocol::{now_ms, Message, SessionBinding, Workspace},
    providers,
};
use codev_db::{bot::BotActorRow, bot_knowledge};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeSet, HashSet},
    path::{Path, PathBuf},
    process::Command,
};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const DEFAULT_COLD_START_DAYS: u64 = 14;
const MAX_LOOKBACK_DAYS: u64 = 180;
const MS_PER_DAY: i64 = 24 * 60 * 60 * 1000;
const MAX_USER_INPUT_CHARS: usize = 600;
const MAX_FINAL_REPLY_CHARS: usize = 900;
const MAX_TOTAL_TURNS_BYTES: usize = 32 * 1024;
const MAX_TURNS_PER_SESSION: usize = 12;

#[derive(Clone, Debug, Default)]
pub struct HarvestOptions {
    /// Explicit start timestamp in Unix milliseconds (takes precedence over last snapshot time).
    pub since_ms: Option<i64>,
    /// Maximum number of updated sessions to inspect.
    pub max_sessions: usize,
    /// When true, scan conversations across all workspaces (default for chief).
    pub all_workspaces: bool,
}

impl HarvestOptions {
    pub fn normalized(mut self, is_chief: bool) -> Self {
        if self.max_sessions == 0 {
            self.max_sessions = 20;
        }
        self.max_sessions = self.max_sessions.clamp(1, 60);
        if is_chief {
            self.all_workspaces = true;
        }
        self
    }
}

/// Parse `--since` value: supports `Nd` (e.g. `7d`, `180d`), Unix seconds, or Unix milliseconds.
pub fn parse_since_arg(raw: &str, now_millis: i64) -> Option<i64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(days_str) = trimmed.strip_suffix('d').or_else(|| trimmed.strip_suffix('D')) {
        let days = days_str.trim().parse::<u64>().ok()?;
        let clamped = days.clamp(1, MAX_LOOKBACK_DAYS) as i64;
        return Some(now_millis.saturating_sub(clamped * MS_PER_DAY));
    }
    if let Ok(num) = trimmed.parse::<i64>() {
        if num <= 0 {
            return None;
        }
        // Treat < 1e11 as Unix seconds, otherwise Unix milliseconds.
        return Some(if num < 100_000_000_000 {
            num.saturating_mul(1000)
        } else {
            num
        });
    }
    None
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TurnPair {
    pub user_input: String,
    pub final_reply: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HarvestConversation {
    pub session_id: String,
    pub source: String,
    pub title: String,
    pub workspace_cwd: String,
    pub updated_at_ms: i64,
    pub turns: Vec<TurnPair>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HarvestEvidence {
    pub actor_id: String,
    pub workspace_id: String,
    pub workspace_cwd: String,
    pub all_workspaces: bool,
    pub previous_snapshot_at_ms: Option<i64>,
    pub effective_since_ms: i64,
    pub snapshot: SnapshotCaptureResult,
    pub sources_scanned: Vec<String>,
    pub matched_session_count: usize,
    pub conversations: Vec<HarvestConversation>,
    pub changed_dirs: Vec<String>,
    pub top_level_dirs: Vec<String>,
}

fn normalize_path_key(path: &Path) -> String {
    let s = path.to_string_lossy().replace('\\', "/");
    let trimmed = s.trim_end_matches('/');
    #[cfg(windows)]
    {
        trimmed.to_lowercase()
    }
    #[cfg(not(windows))]
    {
        trimmed.to_string()
    }
}

fn paths_match_workspace(session_cwd: &Path, target_cwd: &Path) -> bool {
    let a = normalize_path_key(session_cwd);
    let b = normalize_path_key(target_cwd);
    if a.is_empty() || b.is_empty() {
        return false;
    }
    a == b || a.starts_with(&format!("{b}/"))
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    let mut out = String::new();
    for (idx, ch) in text.chars().enumerate() {
        if idx >= max_chars {
            out.push('…');
            break;
        }
        out.push(ch);
    }
    out
}

/// Strip injected `<codev ...>...</codev>`, `<codev-bot ...>...</codev-bot>`,
/// `<codev-bot-turn ...>...</codev-bot-turn>` envelopes from user text.
fn strip_injected_envelopes(raw: &str) -> String {
    let mut out = raw.to_string();
    for tag in ["codev-bot-turn", "codev-bot", "codev"] {
        let open = format!("<{tag}");
        let close = format!("</{tag}>");
        while let Some(start) = out.find(&open) {
            if let Some(end_rel) = out[start..].find(&close) {
                let end = start + end_rel + close.len();
                out.replace_range(start..end, "");
            } else {
                break;
            }
        }
    }
    out.trim().to_string()
}

/// Extract clean `(userInput, finalReply)` pairs from a normalized message stream,
/// dropping all intermediate tool calls, thinking blocks, and noisy step outputs.
pub fn extract_turn_pairs(messages: &[Message], max_turns: usize) -> Vec<TurnPair> {
    let mut pairs: Vec<TurnPair> = Vec::new();
    let mut current_user: Option<String> = None;
    let mut latest_assistant: Option<String> = None;

    let flush = |pairs: &mut Vec<TurnPair>,
                 user: &mut Option<String>,
                 assistant: &mut Option<String>| {
        if let Some(u) = user.take() {
            let reply = assistant.take().unwrap_or_default();
            if !u.is_empty() || !reply.is_empty() {
                pairs.push(TurnPair {
                    user_input: truncate_chars(&u, MAX_USER_INPUT_CHARS),
                    final_reply: truncate_chars(&reply, MAX_FINAL_REPLY_CHARS),
                });
            }
        } else {
            *assistant = None;
        }
    };

    for msg in messages {
        match msg.role.as_str() {
            "user" => {
                flush(&mut pairs, &mut current_user, &mut latest_assistant);
                let cleaned = strip_injected_envelopes(&msg.text);
                if !cleaned.is_empty() {
                    current_user = Some(cleaned);
                }
            }
            "assistant"
                if current_user.is_some()
                    && msg.kind != "tool"
                    && msg.tool_name.is_empty() =>
            {
                let trimmed = msg.text.trim();
                if !trimmed.is_empty() {
                    latest_assistant = Some(trimmed.to_string());
                }
            }
            _ => {}
        }
    }
    flush(&mut pairs, &mut current_user, &mut latest_assistant);

    if pairs.len() > max_turns {
        pairs.split_off(pairs.len() - max_turns)
    } else {
        pairs
    }
}

fn load_binding_messages(binding: &SessionBinding) -> Option<Vec<Message>> {
    let path_str = binding.native_session_path.as_deref()?;
    let path = PathBuf::from(path_str);
    match binding.harness_id.as_str() {
        "pi" | "pi-rust" => history::pi_transcript(&path).ok(),
        "acp:codex" => history::codex_transcript(&path).ok(),
        "acp:antigravity" => {
            let native_id = binding.native_session_id.as_deref()?;
            antigravity_history::transcript(&path, native_id).ok()
        }
        _ => None,
    }
}

fn source_label(binding: &SessionBinding, desktop_agy_root: Option<&Path>) -> String {
    if binding.harness_id == "acp:antigravity" {
        if let (Some(desktop_root), Some(sess_path)) =
            (desktop_agy_root, binding.native_session_path.as_deref())
        {
            let norm_sess = normalize_path_key(Path::new(sess_path));
            let norm_root = normalize_path_key(desktop_root);
            if norm_sess.starts_with(&norm_root) {
                return "antigravity:desktop".into();
            }
        }
        return "antigravity:builtin".into();
    }
    binding.harness_id.clone()
}

fn top_dir_bucket(file: &str) -> String {
    let segs: Vec<&str> = file.split('/').collect();
    match segs.len() {
        0 | 1 => ".".into(),
        2 => format!("{}/", segs[0]),
        _ => format!("{}/{}/", segs[0], segs[1]),
    }
}

fn collect_changed_dirs(cwd: &Path, since_secs: i64) -> Vec<String> {
    if !cwd.join(".git").exists() {
        return Vec::new();
    }
    let mut cmd = Command::new("git");
    cmd.current_dir(cwd).args([
        "log",
        "--no-merges",
        &format!("--since=@{since_secs}"),
        "--max-count=120",
        "--name-only",
        "--pretty=format:",
        "--",
    ]);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let Ok(output) = cmd.output() else {
        return Vec::new();
    };
    if !output.status.success() {
        return Vec::new();
    }
    let raw = String::from_utf8_lossy(&output.stdout);
    let mut dirs = BTreeSet::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        dirs.insert(top_dir_bucket(trimmed));
    }
    dirs.into_iter().take(24).collect()
}

fn list_top_level_dirs(cwd: &Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(cwd) else {
        return Vec::new();
    };
    let mut dirs = Vec::new();
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else { continue };
        if !ft.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') || matches!(name.as_str(), "node_modules" | "target" | "dist" | "build") {
            continue;
        }
        dirs.push(format!("{name}/"));
    }
    dirs.sort();
    dirs.truncate(20);
    dirs
}

pub async fn collect_workspace_harvest(
    host: &Host,
    actor: &BotActorRow,
    opts: HarvestOptions,
) -> Result<HarvestEvidence, String> {
    let is_chief = actor.role == "chief" || actor.id == CHIEF_ACTOR_ID;
    let opts = opts.normalized(is_chief);
    let now_millis = now_ms() as i64;

    // 1. Read the latest snapshot timestamp BEFORE creating the new pre_harvest snapshot
    //    so it serves as a zero-overhead incremental watermark.
    let actor_id_for_ts = actor.id.clone();
    let previous_snapshot_at_ms = with_db_async(&host.app_db, move |conn| {
        bot_knowledge::latest_snapshot_timestamp(conn, &actor_id_for_ts)
    })
    .await?;

    // 2. Always capture rolling snapshots (max 3 per doc) before distillation starts.
    let snapshot = snapshot_actor_docs(host, actor, "pre_harvest").await?;

    let effective_since_ms = opts.since_ms.unwrap_or_else(|| {
        previous_snapshot_at_ms.unwrap_or_else(|| {
            now_millis.saturating_sub((DEFAULT_COLD_START_DAYS as i64) * MS_PER_DAY)
        })
    });
    let min_allowed_since = now_millis.saturating_sub((MAX_LOOKBACK_DAYS as i64) * MS_PER_DAY);
    let effective_since_ms = effective_since_ms.max(min_allowed_since);

    let (all_ws, target_cwd) = {
        let state = lock(&host.state);
        let workspaces: Vec<Workspace> = state
            .workspaces
            .values()
            .filter(|w| !w.is_chat())
            .cloned()
            .collect();
        let cwd = state
            .workspaces
            .get(&actor.workspace_id)
            .map(|w| w.cwd.clone())
            .unwrap_or_default();
        (workspaces, cwd)
    };

    let host_dir = host.directory.clone();
    let mut agy_roots = providers::agy_roots(host);
    let desktop_agy_root = dirs::home_dir().map(|h| h.join(".gemini").join("antigravity"));
    if let Some(ref desktop) = desktop_agy_root {
        if desktop.is_dir() && !agy_roots.iter().any(|r| r == desktop) {
            agy_roots.push(desktop.clone());
        }
    }

    let active_bot_session_id = actor.active_session_id.clone();
    let all_workspaces = opts.all_workspaces;
    let max_sessions = opts.max_sessions;
    let target_cwd_clone = target_cwd.clone();

    let (sources_scanned, matched_session_count, conversations, changed_dirs, top_level_dirs) =
        tokio::task::spawn_blocking(move || {
            let pi_rust_roots = pi_rust::session_roots(&host_dir);
            let mut scanner = NativeHistory::default();
            let (discovered, _errors) = scanner.scan(&all_ws, &pi_rust_roots, &agy_roots);

            let mut sources_set = BTreeSet::new();
            sources_set.insert("pi".to_string());
            sources_set.insert("pi-rust".to_string());
            sources_set.insert("acp:codex".to_string());
            if !agy_roots.is_empty() {
                sources_set.insert("antigravity:builtin".to_string());
            }
            if desktop_agy_root.as_ref().is_some_and(|p| p.is_dir()) {
                sources_set.insert("antigravity:desktop".to_string());
            }

            let target_path = if target_cwd_clone.trim().is_empty() {
                None
            } else {
                Some(PathBuf::from(&target_cwd_clone))
            };

            let mut seen_ids = HashSet::new();
            let mut filtered: Vec<(PathBuf, SessionBinding)> = discovered
                .into_iter()
                .filter(|(sess_cwd, binding)| {
                    if binding.archived || binding.id == active_bot_session_id {
                        return false;
                    }
                    if !seen_ids.insert(binding.id.clone()) {
                        return false;
                    }
                    let updated_ms = (binding.updated_at as i64).saturating_mul(1000);
                    if updated_ms < effective_since_ms {
                        return false;
                    }
                    if !all_workspaces {
                        if let Some(ref target) = target_path {
                            return paths_match_workspace(sess_cwd, target);
                        }
                    }
                    true
                })
                .collect();

            filtered.sort_by_key(|(_, b)| std::cmp::Reverse(b.updated_at));
            let matched_count = filtered.len();

            let mut convs = Vec::new();
            let mut used_bytes = 0usize;
            for (sess_cwd, binding) in filtered.into_iter().take(max_sessions) {
                let Some(messages) = load_binding_messages(&binding) else {
                    continue;
                };
                let turns = extract_turn_pairs(&messages, MAX_TURNS_PER_SESSION);
                if turns.is_empty() {
                    continue;
                }
                let turn_bytes: usize = turns
                    .iter()
                    .map(|t| t.user_input.len() + t.final_reply.len())
                    .sum();
                if used_bytes + turn_bytes > MAX_TOTAL_TURNS_BYTES && !convs.is_empty() {
                    break;
                }
                used_bytes += turn_bytes;
                let source = source_label(&binding, desktop_agy_root.as_deref());
                convs.push(HarvestConversation {
                    session_id: binding.id,
                    source,
                    title: binding.title,
                    workspace_cwd: sess_cwd.to_string_lossy().replace('\\', "/"),
                    updated_at_ms: (binding.updated_at as i64).saturating_mul(1000),
                    turns,
                });
            }

            let since_secs = (effective_since_ms / 1000).max(0);
            let (changed_dirs, top_level_dirs) = if let Some(ref target) = target_path {
                (
                    collect_changed_dirs(target, since_secs),
                    list_top_level_dirs(target),
                )
            } else {
                (Vec::new(), Vec::new())
            };

            (
                sources_set.into_iter().collect::<Vec<_>>(),
                matched_count,
                convs,
                changed_dirs,
                top_level_dirs,
            )
        })
        .await
        .map_err(|e| format!("采样历史对话失败：{e}"))?;

    Ok(HarvestEvidence {
        actor_id: actor.id.clone(),
        workspace_id: actor.workspace_id.clone(),
        workspace_cwd: target_cwd,
        all_workspaces,
        previous_snapshot_at_ms,
        effective_since_ms,
        snapshot,
        sources_scanned,
        matched_session_count,
        conversations,
        changed_dirs,
        top_level_dirs,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn msg(role: &str, text: &str) -> Message {
        Message {
            id: "m".into(),
            kind: "text".into(),
            role: role.into(),
            text: text.into(),
            ..Message::default()
        }
    }

    #[test]
    fn extracts_only_user_input_and_final_assistant_reply() {
        let stream = vec![
            msg("user", "帮我把保留期改成 6 个月\n\n<codev cli=\"codev\">\n- bot\n</codev>"),
            msg("assistant", "先搜索一下常量位置…"),
            msg("assistant", "已将 USAGE_RETENTION_SECS 从 60 天调整为 180 天并通过单测。"),
            msg("user", "很好，继续把游标下放给 Agent"),
            msg("assistant", "已移除游标表，改用 bot_doc_snapshots 最新时间作为默认断点。"),
        ];
        let pairs = extract_turn_pairs(&stream, 10);
        assert_eq!(pairs.len(), 2);
        assert_eq!(pairs[0].user_input, "帮我把保留期改成 6 个月");
        assert_eq!(
            pairs[0].final_reply,
            "已将 USAGE_RETENTION_SECS 从 60 天调整为 180 天并通过单测。"
        );
        assert_eq!(pairs[1].user_input, "很好，继续把游标下放给 Agent");
    }

    #[test]
    fn parses_since_days_and_timestamps() {
        let now = 1_800_000_000_000i64;
        assert_eq!(parse_since_arg("7d", now), Some(now - 7 * MS_PER_DAY));
        assert_eq!(parse_since_arg("365d", now), Some(now - 180 * MS_PER_DAY));
        assert_eq!(parse_since_arg("1700000000", now), Some(1_700_000_000_000));
        assert_eq!(parse_since_arg("1700000000123", now), Some(1_700_000_000_123));
    }
}
