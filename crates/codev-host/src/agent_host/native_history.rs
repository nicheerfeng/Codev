//! Discover native session summaries without importing transcript contents.
use super::{antigravity_history, history, metadata, protocol::*};
use serde_json::Value;
use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

#[derive(Clone)]
struct CachedSummary {
    modified: Option<SystemTime>,
    size: u64,
    value: Option<(PathBuf, SessionBinding)>,
}

#[derive(Default)]
pub struct NativeHistory {
    cache: HashMap<PathBuf, CachedSummary>,
}

impl NativeHistory {
    pub fn scan(
        &mut self,
        workspaces: &[Workspace],
        pi_rust_roots: &[PathBuf],
        agy_roots: &[PathBuf],
    ) -> (Vec<(PathBuf, SessionBinding)>, Vec<String>) {
        let mut found = Vec::new();
        let mut errors = Vec::new();
        if let Some(home) = history::pi_home() {
            for workspace in workspaces {
                let directory = format!("--{}--", workspace.cwd.trim_start_matches(['/', '\\']).replace(['/', '\\', ':'], "-"));
                self.scan_dir(&home.join("sessions").join(directory), 1, true, false, &mut found, &mut errors);
            }
        }
        for root in pi_rust_roots {
            self.scan_pi_rust_root(root, &mut found, &mut errors);
        }
        if let Some(home) = std::env::var_os("CODEX_HOME").map(PathBuf::from)
            .or_else(|| dirs::home_dir().map(|home| home.join(".codex"))) {
            self.scan_dir(&home.join("sessions"), 6, false, false, &mut found, &mut errors);
            self.scan_dir(&home.join("archived_sessions"), 6, false, true, &mut found, &mut errors);
        }
        match antigravity_history::discover_in_roots(agy_roots) {
            Ok(sessions) => found.extend(sessions),
            Err(error) => errors.push(format!("Antigravity CLI 历史读取失败：{error}")),
        }
        (found, errors)
    }

    fn scan_pi_rust_root(&mut self, root: &Path, found: &mut Vec<(PathBuf, SessionBinding)>, errors: &mut Vec<String>) {
        let entries = match std::fs::read_dir(root) {
            Ok(entries) => entries,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return,
            Err(error) => {
                errors.push(format!("读取 Pi Rust 会话目录 {} 失败：{error}", root.display()));
                return;
            }
        };
        for entry in entries.flatten() {
            let Ok(kind) = entry.file_type() else { continue };
            if !kind.is_dir() { continue; }
            let Some(session_uuid) = entry.file_name().to_str().map(str::to_string) else { continue };
            if uuid::Uuid::parse_str(&session_uuid).is_err() { continue; }
            let suffix = format!("_{session_uuid}.jsonl");
            let Ok(files) = std::fs::read_dir(entry.path()) else { continue };
            for file in files.flatten() {
                let Ok(file_kind) = file.file_type() else { continue };
                if !file_kind.is_file() { continue; }
                let file_name = file.file_name();
                if !file_name.to_string_lossy().ends_with(&suffix) { continue; }
                let path = file.path();
                let Ok(metadata) = file.metadata() else { continue };
                let modified = metadata.modified().ok();
                let size = metadata.len();
                let cached = self.cache.get(&path).filter(|v| v.modified == modified && v.size == size);
                let value = if let Some(cached) = cached {
                    cached.value.clone()
                } else {
                    let parsed = parse_summary(&path, true, modified).and_then(|(cwd, mut binding)| {
                        if binding.native_session_id.as_deref() != Some(session_uuid.as_str()) {
                            return None;
                        }
                        // Pi Rust requires `binding.id` to be the raw UUID (matching directory and header `id`).
                        binding.id = session_uuid.clone();
                        binding.harness_id = super::pi_rust_install::ID.into();
                        binding.imported = false;
                        Some((cwd, binding))
                    });
                    if parsed.is_some() {
                        self.cache.insert(path, CachedSummary { modified, size, value: parsed.clone() });
                    }
                    parsed
                };
                if let Some(item) = value {
                    found.push(item);
                }
                break;
            }
        }
    }

    fn scan_dir(&mut self, root: &Path, depth: usize, pi: bool, archived: bool, found: &mut Vec<(PathBuf, SessionBinding)>, errors: &mut Vec<String>) {
        if depth == 0 { return; }
        let entries = match std::fs::read_dir(root) {
            Ok(entries) => entries,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return,
            Err(error) => { errors.push(format!("读取会话目录 {} 失败：{error}", root.display())); return; }
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_dir() {
                self.scan_dir(&path, depth - 1, pi, archived, found, errors);
            } else if kind.is_file() && path.extension().is_some_and(|ext| ext == "jsonl") {
                let Ok(metadata) = entry.metadata() else { continue };
                let modified = metadata.modified().ok();
                let size = metadata.len();
                let cached = self.cache.get(&path).filter(|v| v.modified == modified && v.size == size);
                let value = if let Some(cached) = cached {
                    cached.value.clone()
                } else {
                    let value = parse_summary(&path, pi, modified);
                    if value.is_some() {
                        self.cache.insert(path, CachedSummary { modified, size, value: value.clone() });
                    }
                    value
                };
                if let Some((cwd, mut binding)) = value {
                    binding.archived = archived;
                    found.push((cwd, binding));
                }
            }
        }
    }
}

pub(super) fn is_user_text(text: &str) -> bool {
        !text.is_empty() && !["<environment_context>", "<permissions instructions>",
            "<user_instructions>", "<collaboration_mode>", "<recommended_plugins>",
            "<system-reminder>", "# AGENTS.md"].iter().any(|prefix| text.starts_with(prefix))
}

fn user_text(value: &Value) -> Option<String> {
    let is_message = |text: &&str| is_user_text(text);
    if let Some(text) = value.as_str().map(str::trim).filter(is_message) {
        return Some(text.chars().take(120).collect());
    }
    value.as_array()?.iter().filter_map(|part| part.get("text").and_then(Value::as_str))
        .map(str::trim).find(is_message).map(|text| text.chars().take(120).collect())
}

fn parse_summary(path: &Path, pi: bool, modified: Option<SystemTime>) -> Option<(PathBuf, SessionBinding)> {
    const FULL_READ_THRESHOLD: u64 = 64 * 1024;
    let file = std::fs::File::open(path).ok()?;
    let file_len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let mut id = String::new();
    let mut cwd = String::new();
    let mut title = String::new();
    let mut first_user = None;
    let mut last_interaction_at = 0;

    let scan_full = file_len <= FULL_READ_THRESHOLD;
    for line in BufReader::new(file).lines() {
        let Ok(line) = line else { return None };
        let Ok(entry) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let kind = text(&entry, "type");
        if pi && kind == "session" {
            id = text(&entry, "id");
            cwd = text(&entry, "cwd");
        } else if !pi && kind == "session_meta" {
            let meta = entry.get("payload")?;
            id = text(meta, "id");
            cwd = text(meta, "cwd");
        } else if pi && kind == "session_info" && scan_full {
            let name = text(&entry, "name");
            if !name.trim().is_empty() {
                title = name;
            }
        }
        let message = if pi && kind == "message" {
            entry.get("message")
        } else if !pi && kind == "response_item" {
            entry.get("payload")
        } else {
            None
        };
        if let Some(message) = message {
            let role = text(message, "role");
            if scan_full && matches!(role.as_str(), "user" | "assistant" | "toolResult") {
                let timestamp = history::parse_timestamp_ms(
                    message.get("timestamp").or_else(|| entry.get("timestamp")),
                );
                if timestamp > 0 {
                    last_interaction_at = last_interaction_at.max(timestamp / 1000);
                }
            }
            if role == "user" && first_user.is_none() {
                if let Some(value) = message.get("content").and_then(user_text) {
                    first_user = Some(value);
                } else if message.get("content").and_then(Value::as_array).is_some_and(|parts| {
                    parts.iter().any(|part| part.get("type").and_then(Value::as_str) == Some("image"))
                }) {
                    first_user = Some("[图片]".to_string());
                }
            }
        }
        if !scan_full && !id.is_empty() && !cwd.is_empty() && first_user.is_some() {
            break;
        }
    }

    let first_user = first_user?;
    if id.is_empty() || cwd.is_empty() {
        return None;
    }

    if !scan_full {
        let tail_records = history::tail_records_progressive(path, |recs| {
            let mut has_interaction = false;
            for record in recs {
                let kind = text(record, "type");
                let msg = if pi && kind == "message" {
                    record.get("message")
                } else if !pi && kind == "response_item" {
                    record.get("payload")
                } else {
                    None
                };
                if let Some(m) = msg {
                    if matches!(text(m, "role").as_str(), "user" | "assistant" | "toolResult") {
                        has_interaction = true;
                    }
                }
            }
            has_interaction
        });
        for record in &tail_records {
            let kind = text(record, "type");
            if pi && kind == "session_info" {
                let name = text(record, "name");
                if !name.trim().is_empty() {
                    title = name;
                }
            }
            let message = if pi && kind == "message" {
                record.get("message")
            } else if !pi && kind == "response_item" {
                record.get("payload")
            } else {
                None
            };
            if let Some(message) = message {
                if matches!(text(message, "role").as_str(), "user" | "assistant" | "toolResult") {
                    let timestamp = history::parse_timestamp_ms(
                        message.get("timestamp").or_else(|| record.get("timestamp")),
                    );
                    if timestamp > 0 {
                        last_interaction_at = last_interaction_at.max(timestamp / 1000);
                    }
                }
            }
        }
    }
    let cwd = std::fs::canonicalize(cwd).ok()?;
    let path = metadata::display_path(&std::fs::canonicalize(path).ok()?);
    let harness = if pi { "pi" } else { "acp:codex" };
    let updated_at = if last_interaction_at > 0 { last_interaction_at } else {
        modified.and_then(|time| time.duration_since(SystemTime::UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0)
    };
    let is_placeholder = title.is_empty();
    let fallback_title = super::coordinator::truncate_prompt_title(&first_user);
    Some((cwd, SessionBinding {
        id: metadata::stable_id(harness, &id), workspace_id: String::new(),
        harness_id: harness.into(),
        title: if is_placeholder { fallback_title } else { title },
        title_is_placeholder: is_placeholder,
        native_session_id: Some(id), native_session_path: Some(path),
        archived: false, pinned: false, read_only: false, imported: true, temporary: false, updated_at,
        preferences: SessionPreferences::default(),
        subagent: None,
        tmp_fork: None,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_host::{bridge::lock, coordinator::Host};
    use serde_json::json;

    #[test]
    fn reads_native_titles_and_skips_codex_context_blocks() {
        let dir = tempfile::tempdir().unwrap();
        let pi = dir.path().join("pi.jsonl");
        let cwd = dir.path().to_string_lossy();
        let pi_entries = [
            json!({"type":"session","id":"pi-1","cwd":cwd}),
            json!({"type":"message","message":{"role":"user","content":[{"type":"text","text":"你好"}]}}),
            json!({"type":"session_info","name":"测试会话"}),
        ];
        std::fs::write(&pi, pi_entries.iter().map(Value::to_string).collect::<Vec<_>>().join("\n")).unwrap();
        let (_, binding) = parse_summary(&pi, true, None).unwrap();
        assert_eq!(binding.title, "测试会话");
        assert!(!binding.read_only);

        let codex = dir.path().join("codex.jsonl");
        let codex_entries = [
            json!({"type":"session_meta","payload":{"id":"codex-1","cwd":cwd}}),
            json!({"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"<environment_context>ignored</environment_context>"},{"type":"input_text","text":"真实问题"}]}}),
        ];
        std::fs::write(&codex, codex_entries.iter().map(Value::to_string).collect::<Vec<_>>().join("\n")).unwrap();
        let (_, binding) = parse_summary(&codex, false, None).unwrap();
        assert_eq!(binding.title, "真实问题");
        assert!(!binding.read_only);

        // > 64 KB file should sample head (id/cwd/first_user) and tail (session_info/updated_at).
        let big = dir.path().join("big.jsonl");
        let filler = "a".repeat(20_000);
        let mut lines = vec![
            json!({"type":"session","id":"pi-big-summary","cwd":cwd}).to_string(),
            json!({"type":"message","message":{"role":"user","content":"首个问题","timestamp":1_700_000_000_000_u64}}).to_string(),
        ];
        for i in 0..5 {
            lines.push(json!({"type":"message","message":{"role":"assistant","content":[{"type":"text","text":format!("{i}-{filler}")}],"timestamp":1_700_000_010_000_u64}}).to_string());
        }
        lines.push(json!({"type":"session_info","name":"尾部更新标题"}).to_string());
        lines.push(json!({"type":"message","message":{"role":"assistant","content":[{"type":"text","text":"收尾"}],"timestamp":1_700_000_999_000_u64}}).to_string());
        std::fs::write(&big, lines.join("\n")).unwrap();
        assert!(std::fs::metadata(&big).unwrap().len() > 64 * 1024);
        let (_, big_binding) = parse_summary(&big, true, None).unwrap();
        assert_eq!(big_binding.title, "尾部更新标题");
        assert_eq!(big_binding.updated_at, 1_700_000_999);
    }

    #[test]
    fn merges_live_sessions_and_keeps_removed_native_sessions_hidden() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("project");
        std::fs::create_dir(&root).unwrap();
        let file = dir.path().join("session.jsonl");
        let entries = [
            json!({"type":"session","id":"pi-live","cwd":root}),
            json!({"type":"message","message":{"role":"user","content":"hello","timestamp":1_700_000_000_000_u64}}),
            json!({"type":"message","message":{"role":"assistant","content":[{"type":"text","text":"done"}],"timestamp":1_700_000_120_000_u64}}),
            json!({"type":"compaction","timestamp":"2026-11-30T02:23:56.229Z"}),
        ];
        std::fs::write(&file, entries.iter().map(Value::to_string).collect::<Vec<_>>().join("\n")).unwrap();
        let (cwd, binding) = parse_summary(&file, true, None).unwrap();
        assert_eq!(binding.updated_at, 1_700_000_120, "updated_at should follow last conversation interaction, ignoring compaction");
        let host = Host::open(dir.path().join("host"), dir.path().join("web")).unwrap();
        let workspace = host.workspace(&cwd.to_string_lossy()).unwrap();
        let live_id = host.create(&workspace.id, "pi", "live").unwrap();
        host.update(&live_id, None, |view| {
            view.instance_id = Some("runtime".into());
            view.binding.native_session_id = binding.native_session_id.clone();
            view.binding.native_session_path = binding.native_session_path.clone();
        });

        host.apply_native_history(vec![(cwd.clone(), binding.clone())]).unwrap();
        assert_eq!(lock(&host.state).sessions.len(), 1);
        host.update(&live_id, None, |view| {
            view.instance_id = None;
            view.binding.title = "我的标题".into();
            view.binding.pinned = true;
            view.binding.updated_at = 9_999_999_999;
        });
        host.persist(&live_id).unwrap();
        host.apply_native_history(vec![(cwd.clone(), binding.clone())]).unwrap();
        let view = host.view(&live_id).unwrap();
        assert_eq!(view.binding.title, "我的标题");
        assert!(view.binding.pinned);
        assert_eq!(view.binding.updated_at, 1_700_000_120, "apply_native_history must heal polluted updated_at on persisted native sessions");

        // Opening/reading history must not overwrite updated_at to now()
        host.update(&live_id, None, |v| {
            v.history_loaded = true;
        });
        assert_eq!(host.view(&live_id).unwrap().binding.updated_at, 1_700_000_120);

        lock(&host.store).set_preference("hiddenNativeSessions", &json!([super::super::coordinator::native_session_key(&view.binding)])).unwrap();
        lock(&host.store).remove_session(&live_id).unwrap();
        lock(&host.state).sessions.remove(&live_id);
        host.apply_native_history(vec![(cwd, binding)]).unwrap();
        assert!(lock(&host.state).sessions.is_empty());
    }

    #[test]
    fn scans_pi_rust_sessions_without_fork_temp_dirs_and_preserves_uuid_id() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("repo");
        std::fs::create_dir(&repo).unwrap();
        let sessions_root = dir.path().join("host/agent-runtimes/pi-rust/sessions");
        let sid = "0abc3d75-72d4-4d48-85ae-3ee302b043e0";
        let session_dir = sessions_root.join(sid);
        let fork_scratch = session_dir.join("fork-temp-1");
        std::fs::create_dir_all(&fork_scratch).unwrap();

        let main_jsonl = session_dir.join(format!("2026-12-05T16-04-46-000Z_{sid}.jsonl"));
        let entries = [
            json!({"type":"session","id":sid,"cwd":repo}),
            json!({"type":"message","message":{"role":"user","content":"长程重构任务","timestamp":1_700_000_000_000_u64}}),
            json!({"type":"session_info","name":"长程 Pi Rust 会话"}),
        ];
        std::fs::write(
            &main_jsonl,
            entries.iter().map(Value::to_string).collect::<Vec<_>>().join("\n"),
        )
        .unwrap();

        // Scratch file inside fork-* subdir must NOT be scanned as another session.
        std::fs::write(
            fork_scratch.join("source.jsonl"),
            entries.iter().map(Value::to_string).collect::<Vec<_>>().join("\n"),
        )
        .unwrap();

        let mut scanner = NativeHistory::default();
        let (found, errors) = scanner.scan(&[], &[sessions_root], &[]);
        assert!(errors.is_empty());
        let pi_rust_found: Vec<_> = found
            .into_iter()
            .filter(|(_, binding)| crate::agent_host::driver::driver_for(&binding.harness_id).is_managed_pi())
            .collect();
        assert_eq!(pi_rust_found.len(), 1);
        let (found_cwd, binding) = &pi_rust_found[0];
        assert_eq!(found_cwd, &std::fs::canonicalize(&repo).unwrap());
        assert_eq!(binding.id, sid);
        assert_eq!(binding.harness_id, "pi-rust");
        assert!(!binding.imported);
        assert_eq!(binding.native_session_id.as_deref(), Some(sid));
        assert_eq!(binding.title, "长程 Pi Rust 会话");
    }
}
