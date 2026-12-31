//! Idempotent, copy-first migration from legacy isolated Codev `agent-providers/agy/*/antigravity-cli`
//! directories into the shared `~/.gemini/antigravity-cli` store.
use super::super::{antigravity_history, bridge::lock, coordinator::Host, metadata};
use rusqlite::{types::Value as SqlValue, Connection, OpenFlags};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const SUMMARY_SCHEMA_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS `conversation_summaries` (
  `conversation_id` text,
  `title` text NOT NULL DEFAULT "",
  `preview` text NOT NULL DEFAULT "",
  `step_count` integer NOT NULL DEFAULT 0,
  `last_modified_time` datetime NOT NULL,
  `workspace_uris` text NOT NULL,
  `status` text NOT NULL DEFAULT "",
  `source` text NOT NULL DEFAULT "",
  `project_id` text NOT NULL DEFAULT "",
  `agent_name` text NOT NULL DEFAULT "",
  `parent_conversation_id` text NOT NULL DEFAULT "",
  `nesting_depth` integer NOT NULL DEFAULT 0,
  `battle_id` text NOT NULL DEFAULT "",
  `winning_conversation_id` text NOT NULL DEFAULT "",
  `not_fully_idle` numeric NOT NULL DEFAULT false,
  `killed` numeric NOT NULL DEFAULT false,
  `last_user_input_time` datetime NOT NULL,
  `last_user_input_step_index` integer NOT NULL DEFAULT -1,
  `app_data_dir` text NOT NULL DEFAULT "",
  `raw_summary` blob,
  `group_id` text NOT NULL DEFAULT "",
  PRIMARY KEY (`conversation_id`)
);
PRAGMA user_version = 3;
"#;

#[derive(Debug, Clone)]
struct LegacyProfile {
    provider_id: String,
    app_dir: PathBuf,
    conversations: Vec<(String, PathBuf)>,
    bytes: u64,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MigrationReport {
    pub target_dir: String,
    pub migrated: usize,
    pub skipped_existing: usize,
    pub failed: usize,
    pub backed_up_profiles: usize,
    pub updated_codev_sessions: usize,
    pub errors: Vec<String>,
    pub manifest_path: Option<String>,
}

fn unix_timestamp() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn is_db_file(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("db"))
}

fn file_size_with_wal(db_path: &Path) -> u64 {
    let mut total = std::fs::metadata(db_path).map(|m| m.len()).unwrap_or(0);
    for suffix in ["-wal", "-shm"] {
        let sidecar = PathBuf::from(format!("{}{suffix}", db_path.to_string_lossy()));
        total += std::fs::metadata(sidecar).map(|m| m.len()).unwrap_or(0);
    }
    total
}

fn collect_legacy_profiles(host_dir: &Path) -> Vec<LegacyProfile> {
    let mut roots = vec![host_dir.to_path_buf()];
    roots.extend(metadata::sibling_app_data_dirs(host_dir));
    let mut profiles = Vec::new();
    for host_root in roots {
        let agy_root = host_root.join("agent-providers").join("agy");
        if super::is_dir_link(&agy_root) || !agy_root.is_dir() {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(&agy_root) else {
            continue;
        };
        let mut entry_paths: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
        entry_paths.sort();
        for profile_dir in entry_paths {
            if super::is_dir_link(&profile_dir) || !profile_dir.is_dir() {
                continue;
            }
            let Some(provider_id) = profile_dir
                .file_name()
                .and_then(|s| s.to_str())
                .filter(|s| !s.is_empty())
                .map(str::to_string)
            else {
                continue;
            };
            // Strictly inspect ONLY `antigravity-cli`; never touch `antigravity/`.
            let app_dir = profile_dir.join("antigravity-cli");
            if super::is_dir_link(&app_dir) || !app_dir.is_dir() {
                continue;
            }
            let conv_dir = app_dir.join("conversations");
            let mut conversations = Vec::new();
            let mut bytes = 0u64;
            if !super::is_dir_link(&conv_dir) && conv_dir.is_dir() {
                if let Ok(conv_entries) = std::fs::read_dir(&conv_dir) {
                    let mut paths: Vec<PathBuf> = conv_entries.flatten().map(|e| e.path()).collect();
                    paths.sort();
                    for path in paths {
                        if super::is_dir_link(&path) || !path.is_file() || !is_db_file(&path) {
                            continue;
                        }
                        let Some(native_id) = path
                            .file_stem()
                            .and_then(|s| s.to_str())
                            .filter(|s| !s.is_empty())
                            .map(str::to_string)
                        else {
                            continue;
                        };
                        bytes += file_size_with_wal(&path);
                        conversations.push((native_id, path));
                    }
                }
            }
            profiles.push(LegacyProfile {
                provider_id,
                app_dir,
                conversations,
                bytes,
            });
        }
    }
    profiles
}

pub fn has_unmigrated_conversations(app_dir: &Path) -> bool {
    if super::is_dir_link(app_dir) || !app_dir.is_dir() {
        return false;
    }
    let conv_dir = app_dir.join("conversations");
    if super::is_dir_link(&conv_dir) || !conv_dir.is_dir() {
        return false;
    }
    std::fs::read_dir(&conv_dir).ok().is_some_and(|entries| {
        entries.flatten().any(|entry| {
            let path = entry.path();
            !super::is_dir_link(&path) && path.is_file() && is_db_file(&path)
        })
    })
}

fn status_in_dirs(host_dir: &Path, target_root: &Path, codev_session_refs: usize) -> Value {
    let profiles = collect_legacy_profiles(host_dir);
    let target_conv = target_root.join("conversations");
    let mut legacy_session_count = 0usize;
    let mut seen_ids = HashSet::new();
    let mut already_in_target_ids = HashSet::new();
    let mut pending_ids = HashSet::new();
    let mut legacy_bytes = 0u64;
    let mut legacy_profile_count = 0usize;
    for profile in &profiles {
        if !profile.conversations.is_empty() {
            legacy_profile_count += 1;
        }
        legacy_bytes += profile.bytes;
        for (native_id, _) in &profile.conversations {
            legacy_session_count += 1;
            if seen_ids.insert(native_id.clone()) {
                if target_conv.join(format!("{native_id}.db")).is_file() {
                    already_in_target_ids.insert(native_id.clone());
                } else {
                    pending_ids.insert(native_id.clone());
                }
            }
        }
    }
    json!({
        "targetDir": metadata::display_path(target_root),
        "legacyProfileCount": legacy_profile_count,
        "legacySessionCount": legacy_session_count,
        "alreadyInTargetCount": already_in_target_ids.len(),
        "pendingSessionCount": pending_ids.len(),
        "legacyBytes": legacy_bytes,
        "codevSessionRefs": codev_session_refs,
    })
}

pub fn status(host: &Host) -> Result<Value, String> {
    let target_root = super::agy_global_cli_dir().ok_or("无法定位用户目录 (~/.gemini/antigravity-cli)")?;
    let refs = lock(&host.state)
        .sessions
        .values()
        .filter(|v| {
            super::super::driver::driver_for(&v.binding.harness_id).is_antigravity()
                && v.binding
                    .native_session_path
                    .as_deref()
                    .is_some_and(antigravity_history::is_legacy_isolated_agy_path)
        })
        .count();
    Ok(status_in_dirs(&host.directory, &target_root, refs))
}

fn copy_db_snapshot(src: &Path, dst: &Path) -> Result<(), String> {
    let parent = dst.parent().ok_or("目标会话目录无效")?;
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let temp = parent.join(format!(
        ".{}.tmp-{}",
        dst.file_name().and_then(|s| s.to_str()).unwrap_or("conv"),
        unix_timestamp()
    ));
    let _ = std::fs::remove_file(&temp);

    let wal_path = PathBuf::from(format!("{}-wal", src.to_string_lossy()));
    let has_wal = std::fs::metadata(&wal_path).is_ok_and(|m| m.len() > 0);
    let copied_via_vacuum = if has_wal {
        let src_conn = Connection::open_with_flags(src, OpenFlags::SQLITE_OPEN_READ_ONLY);
        match src_conn {
            Ok(conn) => {
                let _ = conn.busy_timeout(Duration::from_secs(5));
                let target_sql_path = temp.to_string_lossy().into_owned();
                let res = conn.execute("VACUUM INTO ?1", [&target_sql_path]);
                res.is_ok() && temp.is_file()
            }
            Err(_) => false,
        }
    } else {
        false
    };

    if !copied_via_vacuum {
        let _ = std::fs::remove_file(&temp);
        if has_wal {
            // If WAL is non-empty and VACUUM INTO failed, fail loudly instead of copying a partial DB.
            return Err(format!("无法导出带 WAL 的会话库（请先关闭占用它的进程）：{}", src.display()));
        }
        std::fs::copy(src, &temp).map_err(|e| format!("复制会话库失败（{}）：{e}", src.display()))?;
    }

    if let Err(err) = std::fs::rename(&temp, dst) {
        let _ = std::fs::remove_file(&temp);
        return Err(format!("落盘会话库失败（{}）：{err}", dst.display()));
    }
    Ok(())
}

fn copy_dir_recursive_no_links(src: &Path, dst: &Path) -> Result<(), String> {
    if super::is_dir_link(src) || !src.is_dir() {
        return Ok(());
    }
    std::fs::create_dir_all(dst).map_err(|e| e.to_string())?;
    let entries = std::fs::read_dir(src).map_err(|e| e.to_string())?;
    for entry in entries.flatten() {
        let from = entry.path();
        if super::is_dir_link(&from) {
            continue;
        }
        let to = dst.join(entry.file_name());
        if from.is_dir() {
            copy_dir_recursive_no_links(&from, &to)?;
        } else if from.is_file() && !to.exists() {
            std::fs::copy(&from, &to).map_err(|e| format!("复制文件失败（{}）：{e}", from.display()))?;
        }
    }
    Ok(())
}

fn table_columns(conn: &Connection, table: &str) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare(&format!("PRAGMA table_info(`{table}`)"))
        .map_err(|e| e.to_string())?;
    let cols = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(cols)
}

fn merge_summary_rows(src_app_dir: &Path, target_conn: &mut Connection) -> Result<usize, String> {
    let src_index = src_app_dir.join("conversation_summaries.db");
    if super::is_dir_link(&src_index) || !src_index.is_file() {
        return Ok(0);
    }
    let src_conn = Connection::open_with_flags(&src_index, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| format!("读取旧摘要索引失败（{}）：{e}", src_index.display()))?;
    let _ = src_conn.busy_timeout(Duration::from_secs(5));
    let src_cols = table_columns(&src_conn, "conversation_summaries")?;
    if src_cols.is_empty() {
        return Ok(0);
    }
    let dst_cols: HashSet<String> = table_columns(target_conn, "conversation_summaries")?
        .into_iter()
        .collect();
    let shared_cols: Vec<String> = src_cols
        .into_iter()
        .filter(|c| dst_cols.contains(c))
        .collect();
    if !shared_cols.iter().any(|c| c == "conversation_id") {
        return Err("旧摘要索引缺少 conversation_id 列".into());
    }
    let select_list = shared_cols
        .iter()
        .map(|c| format!("`{c}`"))
        .collect::<Vec<_>>()
        .join(", ");
    let placeholders = (1..=shared_cols.len())
        .map(|i| format!("?{i}"))
        .collect::<Vec<_>>()
        .join(", ");
    let select_sql = format!("SELECT {select_list} FROM `conversation_summaries`");
    let insert_sql = format!(
        "INSERT OR IGNORE INTO `conversation_summaries` ({select_list}) VALUES ({placeholders})"
    );

    let mut read_stmt = src_conn.prepare(&select_sql).map_err(|e| e.to_string())?;
    let col_count = shared_cols.len();
    let rows = read_stmt
        .query_map([], |row| {
            let mut values = Vec::with_capacity(col_count);
            for i in 0..col_count {
                values.push(row.get::<_, SqlValue>(i)?);
            }
            Ok(values)
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    let tx = target_conn.transaction().map_err(|e| e.to_string())?;
    let mut inserted = 0usize;
    {
        let mut insert_stmt = tx.prepare(&insert_sql).map_err(|e| e.to_string())?;
        for row_vals in rows {
            let count = insert_stmt
                .execute(rusqlite::params_from_iter(row_vals))
                .map_err(|e| format!("合并摘要记录失败：{e}"))?;
            inserted += count;
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(inserted)
}

fn ensure_target_index(target_root: &Path) -> Result<Connection, String> {
    let path = target_root.join("conversation_summaries.db");
    let conn = Connection::open(&path)
        .map_err(|e| format!("无法打开共享摘要索引（{}）：{e}", path.display()))?;
    let _ = conn.busy_timeout(Duration::from_secs(5));
    let existing_cols = table_columns(&conn, "conversation_summaries")?;
    if existing_cols.is_empty() {
        conn.execute_batch(SUMMARY_SCHEMA_SQL)
            .map_err(|e| format!("初始化共享摘要索引失败：{e}"))?;
    }
    Ok(conn)
}

fn next_backup_path(app_dir: &Path, stamp: u64) -> PathBuf {
    let base = app_dir.with_file_name(format!("antigravity-cli.migrated-{stamp}"));
    if !base.exists() {
        return base;
    }
    for i in 1..1000 {
        let candidate = app_dir.with_file_name(format!("antigravity-cli.migrated-{stamp}-{i}"));
        if !candidate.exists() {
            return candidate;
        }
    }
    app_dir.with_file_name(format!("antigravity-cli.migrated-{stamp}-extra"))
}

fn run_in_dirs(
    host_dir: &Path,
    target_root: &Path,
    sessions: &[(String, String, Option<String>)],
) -> Result<(MigrationReport, Vec<(String, String)>), String> {
    std::fs::create_dir_all(target_root.join("conversations")).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(target_root.join("brain")).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(target_root.join("annotations")).map_err(|e| e.to_string())?;

    let mut target_conn = ensure_target_index(target_root)?;
    let profiles = collect_legacy_profiles(host_dir);
    let stamp = unix_timestamp();
    let mut report = MigrationReport {
        target_dir: metadata::display_path(target_root),
        ..Default::default()
    };
    let mut migrated_map: HashMap<String, String> = HashMap::new();
    let mut manifest_items = Vec::new();

    for profile in profiles {
        let mut profile_errors = 0usize;
        for (native_id, src_db) in &profile.conversations {
            let dst_db = target_root
                .join("conversations")
                .join(format!("{native_id}.db"));
            let dst_display = metadata::display_path(&dst_db);
            let mut action = "skipped_existing";
            if !dst_db.is_file() {
                match copy_db_snapshot(src_db, &dst_db) {
                    Ok(()) => {
                        report.migrated += 1;
                        action = "migrated";
                    }
                    Err(err) => {
                        report.failed += 1;
                        profile_errors += 1;
                        report.errors.push(format!("{native_id}: {err}"));
                        continue;
                    }
                }
            } else {
                report.skipped_existing += 1;
            }
            migrated_map.insert(native_id.clone(), dst_display.clone());

            let src_brain = profile.app_dir.join("brain").join(native_id);
            let dst_brain = target_root.join("brain").join(native_id);
            if src_brain.is_dir() && !dst_brain.exists() {
                if let Err(err) = copy_dir_recursive_no_links(&src_brain, &dst_brain) {
                    report.errors.push(format!("{native_id} brain: {err}"));
                    profile_errors += 1;
                }
            }
            let src_ann = profile
                .app_dir
                .join("annotations")
                .join(format!("{native_id}.pbtxt"));
            let dst_ann = target_root
                .join("annotations")
                .join(format!("{native_id}.pbtxt"));
            if src_ann.is_file() && !super::is_dir_link(&src_ann) && !dst_ann.exists() {
                if let Err(err) = std::fs::copy(&src_ann, &dst_ann) {
                    report.errors.push(format!("{native_id} annotation: {err}"));
                    profile_errors += 1;
                }
            }
            manifest_items.push(json!({
                "providerId": profile.provider_id,
                "nativeId": native_id,
                "source": metadata::display_path(src_db),
                "target": dst_display,
                "action": action,
            }));
        }

        if let Err(err) = merge_summary_rows(&profile.app_dir, &mut target_conn) {
            report.failed += 1;
            profile_errors += 1;
            report.errors.push(format!("{} summary: {err}", profile.provider_id));
        }

        // Only rename aside and link after every conversation & summary row in this profile succeeded.
        if profile_errors == 0 {
            let backup_dir = next_backup_path(&profile.app_dir, stamp);
            if let Err(err) = std::fs::rename(&profile.app_dir, &backup_dir) {
                report
                    .errors
                    .push(format!("{} 备份重命名失败：{err}", profile.provider_id));
            } else if let Err(err) =
                super::ensure_dir_link(target_root, &profile.app_dir, "无法连接共享 Antigravity CLI 目录")
            {
                let _ = std::fs::rename(&backup_dir, &profile.app_dir);
                report.errors.push(format!("{} 联接创建失败：{err}", profile.provider_id));
            } else {
                report.backed_up_profiles += 1;
            }
        }
    }

    // Update any Codev sessions whose legacy isolated `.db` is now present in `target_root`.
    let mut updated_sessions = Vec::new();
    for (session_id, old_path, native_id) in sessions {
        if !antigravity_history::is_legacy_isolated_agy_path(old_path) {
            continue;
        }
        let resolved_native = native_id.clone().or_else(|| {
            Path::new(old_path)
                .file_stem()
                .and_then(|s| s.to_str())
                .map(str::to_string)
        });
        let Some(nid) = resolved_native else { continue };
        let dst_db = target_root.join("conversations").join(format!("{nid}.db"));
        if migrated_map.contains_key(&nid) || dst_db.is_file() {
            updated_sessions.push((session_id.clone(), metadata::display_path(&dst_db)));
        }
    }
    report.updated_codev_sessions = updated_sessions.len();

    let manifest_dir = host_dir.join("agent-providers");
    if std::fs::create_dir_all(&manifest_dir).is_ok() {
        let manifest_file = manifest_dir.join(format!("agy-migration-{stamp}.json"));
        let manifest = json!({
            "timestamp": stamp,
            "targetDir": report.target_dir,
            "report": &report,
            "items": manifest_items,
        });
        if let Ok(bytes) = serde_json::to_vec_pretty(&manifest) {
            if std::fs::write(&manifest_file, bytes).is_ok() {
                report.manifest_path = Some(metadata::display_path(&manifest_file));
            }
        }
    }
    Ok((report, updated_sessions))
}

pub async fn run(host: &std::sync::Arc<Host>) -> Result<Value, String> {
    let target_root = super::agy_global_cli_dir().ok_or("无法定位用户目录 (~/.gemini/antigravity-cli)")?;
    // Refuse if any Antigravity session is actively running or queued.
    let agy_session_ids: Vec<(String, String, Option<String>)> = {
        let state = lock(&host.state);
        state
            .sessions
            .values()
            .filter(|v| super::super::driver::driver_for(&v.binding.harness_id).is_antigravity())
            .map(|v| {
                (
                    v.binding.id.clone(),
                    v.binding.native_session_path.clone().unwrap_or_default(),
                    v.binding.native_session_id.clone(),
                )
            })
            .collect()
    };
    let runtime_ids: Vec<String> = {
        let runtimes = lock(&host.runtimes);
        agy_session_ids
            .iter()
            .filter(|(id, _, _)| runtimes.contains_key(id))
            .map(|(id, _, _)| id.clone())
            .collect()
    };
    for id in &runtime_ids {
        if host
            .view(id)
            .map(|v| v.busy() || !v.queue.is_empty())
            .unwrap_or(true)
        {
            return Err("仍有运行中的 Antigravity 会话，请等待结束后再迁移".into());
        }
    }
    for id in &runtime_ids {
        let _ = host.stop_runtime(id);
    }

    let host_dir = host.directory.clone();
    let (report, updated_sessions) = tokio::task::spawn_blocking(move || {
        run_in_dirs(&host_dir, &target_root, &agy_session_ids)
    })
    .await
    .map_err(|e| e.to_string())??;

    for (sid, new_path) in updated_sessions {
        host.update(&sid, None, |v| {
            v.binding.native_session_path = Some(new_path);
        });
        let _ = host.persist(&sid);
    }
    serde_json::to_value(report).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrates_legacy_conversations_preserves_fts_and_is_idempotent() {
        let tmp = tempfile::tempdir().unwrap();
        let host_dir = tmp.path().join("host");
        let target = tmp.path().join("gemini/antigravity-cli");
        let profile = host_dir.join("agent-providers/agy/p1/antigravity-cli");
        std::fs::create_dir_all(profile.join("conversations")).unwrap();
        std::fs::create_dir_all(profile.join("brain/conv-1")).unwrap();
        std::fs::create_dir_all(profile.join("annotations")).unwrap();
        std::fs::create_dir_all(target.join("conversations")).unwrap();

        // Create legacy conversation DB with WAL mode
        let legacy_db = profile.join("conversations/conv-1.db");
        {
            let c = Connection::open(&legacy_db).unwrap();
            c.execute_batch("PRAGMA journal_mode=WAL; CREATE TABLE steps (idx INTEGER PRIMARY KEY, val TEXT); INSERT INTO steps VALUES (1, 'hello');").unwrap();
        }
        std::fs::write(profile.join("brain/conv-1/note.txt"), "artifact").unwrap();
        std::fs::write(profile.join("annotations/conv-1.pbtxt"), "title: test").unwrap();

        // Legacy summaries DB (no FTS table)
        {
            let c = Connection::open(profile.join("conversation_summaries.db")).unwrap();
            c.execute_batch(SUMMARY_SCHEMA_SQL).unwrap();
            c.execute(
                "INSERT INTO conversation_summaries (conversation_id, title, last_modified_time, workspace_uris, last_user_input_time) VALUES ('conv-1', 'Legacy One', '2026-12-01 00:00:00+00:00', '[]', '2026-12-01 00:00:00+00:00')",
                [],
            ).unwrap();
        }

        // Target summaries DB already has another row and an FTS table that must NOT be clobbered
        {
            let c = Connection::open(target.join("conversation_summaries.db")).unwrap();
            c.execute_batch(SUMMARY_SCHEMA_SQL).unwrap();
            c.execute_batch("CREATE TABLE conversations_fts (conversation_id TEXT, user_body TEXT); INSERT INTO conversations_fts VALUES ('existing', 'keep me');").unwrap();
            c.execute(
                "INSERT INTO conversation_summaries (conversation_id, title, last_modified_time, workspace_uris, last_user_input_time) VALUES ('existing', 'Existing', '2026-12-02 00:00:00+00:00', '[]', '2026-12-02 00:00:00+00:00')",
                [],
            ).unwrap();
        }

        // Forbidden sibling `antigravity/` folder should be completely ignored
        let forbidden = host_dir.join("agent-providers/agy/p1/antigravity/conversations");
        std::fs::create_dir_all(&forbidden).unwrap();
        std::fs::write(forbidden.join("desktop-only.db"), b"skip").unwrap();

        let status_before = status_in_dirs(&host_dir, &target, 1);
        assert_eq!(status_before["pendingSessionCount"], 1);
        assert_eq!(status_before["legacyProfileCount"], 1);

        let sessions = vec![(
            "s1".to_string(),
            metadata::display_path(&legacy_db),
            Some("conv-1".to_string()),
        )];
        let (report, updated) = run_in_dirs(&host_dir, &target, &sessions).unwrap();
        assert_eq!(report.migrated, 1);
        assert_eq!(report.failed, 0);
        assert_eq!(report.backed_up_profiles, 1);
        assert_eq!(updated.len(), 1);
        assert!(updated[0].1.ends_with("gemini/antigravity-cli/conversations/conv-1.db"));

        assert!(target.join("conversations/conv-1.db").is_file());
        assert!(!target.join("conversations/desktop-only.db").exists());
        assert_eq!(
            std::fs::read_to_string(target.join("brain/conv-1/note.txt")).unwrap(),
            "artifact"
        );
        assert!(target.join("annotations/conv-1.pbtxt").is_file());
        assert!(super::super::is_dir_link(&profile), "migrated profile should link to target");

        let tc = Connection::open(target.join("conversation_summaries.db")).unwrap();
        let count: i64 = tc.query_row("SELECT COUNT(*) FROM conversation_summaries", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 2);
        let fts_body: String = tc.query_row("SELECT user_body FROM conversations_fts WHERE conversation_id='existing'", [], |r| r.get(0)).unwrap();
        assert_eq!(fts_body, "keep me");

        // Second run must be completely idempotent
        let status_after = status_in_dirs(&host_dir, &target, 0);
        assert_eq!(status_after["pendingSessionCount"], 0);
        assert_eq!(status_after["legacyProfileCount"], 0);
    }
}
