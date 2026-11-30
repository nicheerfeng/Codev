//! Read Codev's isolated Antigravity CLI search index without touching ~/.gemini/antigravity*.
use super::{metadata, protocol::*};
use rusqlite::{types::ValueRef, Connection, OpenFlags};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

fn index_path(app_root: &Path) -> PathBuf {
    app_root.join("conversation_summaries.db")
}

fn open_index(app_root: &Path) -> Result<Connection, String> {
    let path = index_path(app_root);
    Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| format!("无法读取 Antigravity CLI 索引（{}）：{e}", path.display()))
}

fn workspace_path(uris: &str) -> Option<PathBuf> {
    let values: Vec<String> = serde_json::from_str(uris).ok()?;
    values.into_iter().find_map(|value| {
        let path = tauri::Url::parse(&value).ok()?.to_file_path().ok()?;
        path.is_dir().then_some(path)
    })
}

fn discover_source(app_root: &Path, id_prefix: &str) -> Result<Vec<(PathBuf, SessionBinding)>, String> {
    if !index_path(app_root).is_file() {
        return Ok(vec![]);
    }
    let db = open_index(app_root)?;
    let mut query = db.prepare(
        "SELECT s.conversation_id, s.title, s.workspace_uris, \
         COALESCE(CAST(strftime('%s', s.last_modified_time) AS INTEGER), 0) \
         FROM conversation_summaries s WHERE s.title <> '' AND EXISTS \
         (SELECT 1 FROM conversations_fts f WHERE f.conversation_id = s.conversation_id \
         AND (length(f.user_body) > 0 OR length(f.agent_body) > 0))",
    ).map_err(|e| format!("无法读取 Antigravity CLI 会话（{}）：{e}", app_root.display()))?;
    let rows = query.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?, row.get::<_, u64>(3)?)))
        .map_err(|e| e.to_string())?;
    let mut found = Vec::new();
    for row in rows {
        let (native_id, title, uris, updated_at) = row.map_err(|e| e.to_string())?;
        let Some(cwd) = workspace_path(&uris) else { continue };
        let path = app_root.join("conversations").join(format!("{native_id}.db"));
        if !path.is_file() { continue; }
        found.push((cwd, SessionBinding {
            id: metadata::stable_id(id_prefix, &native_id),
            workspace_id: String::new(),
            harness_id: "acp:antigravity".into(),
            title,
            native_session_id: Some(native_id),
            native_session_path: Some(metadata::display_path(&path)),
            archived: false,
            pinned: false,
            read_only: false,
            imported: true,
            updated_at,
            preferences: SessionPreferences::default(),
        }));
    }
    Ok(found)
}

pub fn discover_in_roots(roots: &[PathBuf]) -> Result<Vec<(PathBuf, SessionBinding)>, String> {
    let mut found = Vec::new();
    for root in roots {
        found.extend(discover_source(root, "antigravity-cli")?);
    }
    Ok(found)
}

fn offsets(value: ValueRef<'_>) -> Result<Vec<(i64, usize)>, String> {
    let bytes = match value {
        ValueRef::Blob(bytes) => bytes,
        ValueRef::Text(bytes) => bytes,
        ValueRef::Null => return Ok(vec![]),
        _ => return Err("Antigravity 历史索引偏移格式无效".into()),
    };
    if bytes.is_empty() { return Ok(vec![]); }
    serde_json::from_slice(bytes).map_err(|e| format!("Antigravity 历史索引偏移无效：{e}"))
}

fn read_from_root(app_root: &Path, native_id: &str, before: Option<usize>) -> Result<(Vec<Message>, usize), String> {
    let db = open_index(app_root)?;
    read_index(&db, native_id, before)
}

fn read_index(db: &Connection, native_id: &str, before: Option<usize>) -> Result<(Vec<Message>, usize), String> {
    let mut query = db.prepare(
        "SELECT user_body, agent_body, user_step_byte_offsets, agent_step_byte_offsets \
         FROM conversations_fts WHERE conversation_id = ?1 ORDER BY chunk_index",
    ).map_err(|e| format!("无法读取 Antigravity 对话索引：{e}"))?;
    let mut rows = query.query([native_id]).map_err(|e| e.to_string())?;
    let mut messages = BTreeMap::new();
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        for (body_col, offset_col, role) in [(0, 2, "user"), (1, 3, "assistant")] {
            let body: String = row.get(body_col).map_err(|e| e.to_string())?;
            let positions = offsets(row.get_ref(offset_col).map_err(|e| e.to_string())?)?;
            for (index, &(step, start)) in positions.iter().enumerate() {
                let end = positions.get(index + 1).map(|entry| entry.1).unwrap_or(body.len());
                let value = body.get(start..end).ok_or("Antigravity 历史索引与正文不匹配")?.trim();
                if value.is_empty() { continue; }
                let id = format!("antigravity:{native_id}:{step}:{role}");
                messages.insert((step, role), Message {
                    id: id.clone(), kind: "message".into(), role: role.into(),
                    text: value.into(), status: "completed".into(),
                    raw_kind: "antigravity_cli_index".into(),
                    source_event_id: Some(id), ..Message::default()
                });
            }
        }
    }
    let messages: Vec<Message> = messages.into_values().collect();
    if messages.is_empty() { return Err("Antigravity CLI 会话暂无可读取的历史正文".into()); }
    let end = before.unwrap_or(messages.len()).min(messages.len());
    let start = end.saturating_sub(200);
    Ok((messages[start..end].to_vec(), start))
}

pub fn read_for_session_path(session_path: &Path, native_id: &str, before: Option<usize>) -> Result<(Vec<Message>, usize), String> {
    let app_root = session_path
        .parent()
        .and_then(Path::parent)
        .ok_or("Antigravity 会话路径无效")?;
    read_from_root(app_root, native_id, before)
}

pub fn is_legacy_desktop_path(path: &str) -> bool {
    let normalized = path.replace('\\', "/").to_ascii_lowercase();
    Path::new(path).extension().is_some_and(|ext| ext == "db")
        && normalized.contains("/antigravity/")
        && !normalized.contains("/antigravity-cli/")
}

pub fn has_indexed_history(binding: &SessionBinding) -> bool {
    binding.harness_id == "acp:antigravity"
        && binding
            .native_session_path
            .as_deref()
            .is_some_and(|path| Path::new(path).extension().is_some_and(|ext| ext == "db") && !is_legacy_desktop_path(path))
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::params;

    #[test]
    fn recognizes_cli_indexed_history_and_flags_legacy_desktop_paths() {
        let mut binding = SessionBinding {
            id: "s1".into(),
            workspace_id: "w1".into(),
            harness_id: "acp:antigravity".into(),
            title: "t".into(),
            native_session_id: Some("n1".into()),
            native_session_path: Some("C:/Users/demo/.gemini/antigravity/conversations/n1.db".into()),
            archived: false,
            pinned: false,
            read_only: false,
            imported: true,
            updated_at: 0,
            preferences: SessionPreferences::default(),
        };
        assert!(is_legacy_desktop_path(binding.native_session_path.as_deref().unwrap()));
        assert!(!has_indexed_history(&binding));

        binding.native_session_path = Some("C:/Users/demo/.gemini/antigravity-cli/conversations/n1.db".into());
        assert!(!is_legacy_desktop_path(binding.native_session_path.as_deref().unwrap()));
        assert!(has_indexed_history(&binding));
    }

    #[test]
    fn reads_utf8_offsets_in_step_order_and_rejects_invalid_offsets() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE conversations_fts (conversation_id TEXT, chunk_index INTEGER, user_body TEXT, agent_body TEXT, user_step_byte_offsets BLOB, agent_step_byte_offsets BLOB)").unwrap();
        db.execute(
            "INSERT INTO conversations_fts VALUES (?1, 0, ?2, ?3, ?4, ?5)",
            params!["session", "你好再见", "答复", b"[[1,0],[5,6]]".as_slice(), b"[[3,0]]".as_slice()],
        ).unwrap();
        let (messages, offset) = read_index(&db, "session", None).unwrap();
        assert_eq!(offset, 0);
        assert_eq!(messages.iter().map(|m| (m.role.as_str(), m.text.as_str())).collect::<Vec<_>>(),
            vec![("user", "你好"), ("assistant", "答复"), ("user", "再见")]);
        db.execute("UPDATE conversations_fts SET user_step_byte_offsets = ?1", [b"[[1,1]]".as_slice()]).unwrap();
        assert!(read_index(&db, "session", None).is_err());
    }

    #[test]
    fn discovers_and_reads_from_private_provider_roots() {
        let tmp = tempfile::tempdir().unwrap();
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        let app_root = tmp.path().join("host/agent-providers/agy/p1/antigravity-cli");
        let conv_dir = app_root.join("conversations");
        std::fs::create_dir_all(&conv_dir).unwrap();
        let conv_db = conv_dir.join("conv-1.db");
        std::fs::write(&conv_db, b"").unwrap();

        let idx = Connection::open(app_root.join("conversation_summaries.db")).unwrap();
        idx.execute_batch(
            "CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, workspace_uris TEXT, last_modified_time TEXT);
             CREATE TABLE conversations_fts (conversation_id TEXT, chunk_index INTEGER, user_body TEXT, agent_body TEXT, user_step_byte_offsets BLOB, agent_step_byte_offsets BLOB);",
        ).unwrap();
        let uri = serde_json::to_string(&vec![tauri::Url::from_directory_path(&repo).unwrap().to_string()]).unwrap();
        idx.execute(
            "INSERT INTO conversation_summaries VALUES (?1, ?2, ?3, ?4)",
            params!["conv-1", "Isolated Session", uri, "2026-11-30T05:00:00Z"],
        ).unwrap();
        idx.execute(
            "INSERT INTO conversations_fts VALUES (?1, 0, ?2, ?3, ?4, ?5)",
            params!["conv-1", "hello", "world", b"[[0,0]]".as_slice(), b"[[1,0]]".as_slice()],
        ).unwrap();
        drop(idx);

        let found = discover_in_roots(&[app_root]).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].1.native_session_id.as_deref(), Some("conv-1"));
        let session_path = found[0].1.native_session_path.as_deref().unwrap();
        let (messages, _) = read_for_session_path(Path::new(session_path), "conv-1", None).unwrap();
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].text, "hello");
        assert_eq!(messages[1].text, "world");
    }
}
