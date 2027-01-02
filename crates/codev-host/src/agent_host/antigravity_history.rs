//! Read Codev's isolated Antigravity CLI history from transcripts and optional search index.
use super::{history, metadata, protocol::*};
use rusqlite::{types::ValueRef, Connection, OpenFlags};
use serde_json::{json, Value};
use std::collections::{BTreeMap, VecDeque};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};

fn index_path(app_root: &Path) -> PathBuf {
    app_root.join("conversation_summaries.db")
}

fn open_index(app_root: &Path) -> Result<Connection, String> {
    let path = index_path(app_root);
    Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| format!("无法读取 Antigravity CLI 索引（{}）：{e}", path.display()))
}

fn table_exists(db: &Connection, table_name: &str) -> bool {
    db.query_row(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1 LIMIT 1",
        [table_name],
        |_| Ok(true),
    )
    .unwrap_or(false)
}

fn fts_has_body(db: &Connection, conversation_id: &str) -> bool {
    db.query_row(
        "SELECT 1 FROM conversations_fts WHERE conversation_id = ?1 \
         AND (length(user_body) > 0 OR length(agent_body) > 0) LIMIT 1",
        [conversation_id],
        |_| Ok(true),
    )
    .unwrap_or(false)
}

fn transcript_path(app_root: &Path, native_id: &str) -> Option<PathBuf> {
    let logs = app_root
        .join("brain")
        .join(native_id)
        .join(".system_generated")
        .join("logs");
    ["transcript_full.jsonl", "transcript.jsonl"]
        .into_iter()
        .map(|name| logs.join(name))
        .find(|path| path.is_file())
}

fn workspace_path(uris: &str) -> Option<PathBuf> {
    let values: Vec<String> = serde_json::from_str(uris).ok()?;
    values.into_iter().find_map(|value| {
        let path = url::Url::parse(&value).ok()?.to_file_path().ok()?;
        path.is_dir().then_some(path)
    })
}

fn fallback_user_title_from_transcript(path: &Path) -> Option<String> {
    let file = std::fs::File::open(path).ok()?;
    for line in BufReader::new(file).lines().take(200) {
        let Ok(line) = line else { break };
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if value.get("type").and_then(Value::as_str) != Some("USER_INPUT") {
            continue;
        }
        let raw = value.get("content").and_then(Value::as_str).unwrap_or_default();
        let text = unwrap_user_request(raw);
        if !text.is_empty() {
            return Some(super::coordinator::truncate_prompt_title(text));
        }
    }
    None
}

fn fallback_user_title_from_fts(db: &Connection, native_id: &str) -> Option<String> {
    let body: String = db
        .query_row(
            "SELECT user_body FROM conversations_fts WHERE conversation_id = ?1 \
             AND length(user_body) > 0 ORDER BY chunk_index LIMIT 1",
            [native_id],
            |row| row.get(0),
        )
        .ok()?;
    let trimmed = body.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(super::coordinator::truncate_prompt_title(trimmed))
    }
}

fn discover_source(app_root: &Path, id_prefix: &str) -> Result<Vec<(PathBuf, SessionBinding)>, String> {
    if !index_path(app_root).is_file() {
        return Ok(vec![]);
    }
    let db = open_index(app_root)?;
    if !table_exists(&db, "conversation_summaries") {
        return Ok(vec![]);
    }
    let has_fts = table_exists(&db, "conversations_fts");
    let mut query = db.prepare(
        "SELECT s.conversation_id, COALESCE(s.title, ''), s.workspace_uris, \
         COALESCE(CAST(strftime('%s', s.last_modified_time) AS INTEGER), 0) \
         FROM conversation_summaries s",
    ).map_err(|e| format!("无法读取 Antigravity CLI 会话（{}）：{e}", app_root.display()))?;
    let rows = query.query_map([], |row| {
        // Antigravity 用 0001-01-01 表示未初始化时间；负 Unix 秒按未知时间处理。
        let updated_at = row.get::<_, i64>(3)?.max(0) as u64;
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?, updated_at))
    }).map_err(|e| e.to_string())?;
    let mut found = Vec::new();
    for row in rows {
        let (native_id, raw_title, uris, updated_at) = match row {
            Ok(summary) => summary,
            Err(error @ (rusqlite::Error::InvalidColumnType(..) | rusqlite::Error::FromSqlConversionFailure(..))) => {
                log::warn!("跳过字段异常的 Antigravity 会话索引记录：{error}");
                continue;
            }
            Err(error) => return Err(error.to_string()),
        };
        let Some(cwd) = workspace_path(&uris) else { continue };
        let path = app_root.join("conversations").join(format!("{native_id}.db"));
        if !path.is_file() { continue; }
        let transcript = transcript_path(app_root, &native_id);
        let has_history =
            transcript.is_some() || (has_fts && fts_has_body(&db, &native_id));
        if !has_history { continue; }
        let trimmed_title = raw_title.trim();
        let (title, title_is_placeholder) = if !trimmed_title.is_empty() {
            (trimmed_title.to_string(), false)
        } else if let Some(fallback) = transcript
            .as_deref()
            .and_then(fallback_user_title_from_transcript)
            .or_else(|| has_fts.then(|| fallback_user_title_from_fts(&db, &native_id)).flatten())
        {
            (fallback, true)
        } else {
            ("新会话".to_string(), true)
        };
        found.push((cwd, SessionBinding {
            id: metadata::stable_id(id_prefix, &native_id),
            workspace_id: String::new(),
            harness_id: "acp:antigravity".into(),
            title,
            title_is_placeholder,
            native_session_id: Some(native_id),
            native_session_path: Some(metadata::display_path(&path)),
            archived: false,
            pinned: false,
            read_only: false,
            imported: true,
            temporary: false,
            updated_at,
            preferences: SessionPreferences::default(),
            subagent: None,
            tmp_fork: None,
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

fn unwrap_user_request(content: &str) -> &str {
    content
        .split_once("<USER_REQUEST>")
        .and_then(|(_, rest)| rest.split_once("</USER_REQUEST>"))
        .map(|(inner, _)| inner.trim())
        .unwrap_or_else(|| content.trim())
}

fn extract_step_content(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Object(map) => map
            .get("text")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        Value::Array(items) => items
            .iter()
            .filter_map(|item| item.as_str().or_else(|| item.get("text").and_then(Value::as_str)))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

fn upsert_message(messages: &mut Vec<Message>, msg: Message) {
    if let Some(existing) = messages.iter_mut().find(|m| m.id == msg.id) {
        *existing = msg;
    } else {
        messages.push(msg);
    }
}

fn parse_user_media(value: &Value) -> Vec<Value> {
    value
        .get("media")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let uri = item
                        .get("uri")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())?;
                    let exists = history::file_uri_to_path(uri).is_some_and(|p| p.is_file());
                    let mut normalized = history::normalize_image_value(&json!({
                        "type": "image",
                        "mimeType": item.get("mimeType").or_else(|| item.get("mime_type")),
                        "uri": uri,
                        "unavailable": !exists,
                    }))?;
                    if !exists {
                        if let Some(obj) = normalized.as_object_mut() {
                            obj.insert("unavailable".into(), json!(true));
                        }
                    }
                    Some(normalized)
                })
                .collect()
        })
        .unwrap_or_default()
}

fn read_transcript(path: &Path, native_id: &str) -> Result<Vec<Message>, String> {
    let file = std::fs::File::open(path).map_err(|e| format!("无法读取 Antigravity 对话记录：{e}"))?;
    if file.metadata().map_err(|e| e.to_string())?.len() > 128 * 1024 * 1024 {
        return Err("Antigravity 会话超过 128 MiB，暂不支持直接全量读取".into());
    }
    let mut messages: Vec<Message> = Vec::new();
    let mut pending_calls: VecDeque<String> = VecDeque::new();
    for (line_idx, line) in BufReader::new(file).lines().enumerate() {
        let line = line.map_err(|e| e.to_string())?;
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let step = value
            .get("step_index")
            .and_then(Value::as_u64)
            .unwrap_or(line_idx as u64);
        let created_at = history::parse_timestamp_ms(value.get("created_at"));
        let step_type = value.get("type").and_then(Value::as_str);
        match step_type {
            Some("USER_INPUT") => {
                pending_calls.clear();
                let raw = value.get("content").and_then(Value::as_str).unwrap_or_default();
                let text = unwrap_user_request(raw);
                let images = parse_user_media(&value);
                if text.is_empty() && images.is_empty() {
                    continue;
                }
                let id = format!("antigravity:{native_id}:{step}:user");
                upsert_message(
                    &mut messages,
                    Message {
                        id: id.clone(),
                        kind: "message".into(),
                        role: "user".into(),
                        text: text.into(),
                        images,
                        status: "completed".into(),
                        created_at,
                        raw_kind: "antigravity_transcript".into(),
                        source_event_id: Some(id),
                        ..Message::default()
                    },
                );
            }
            Some("GENERIC") | Some("ERROR_MESSAGE")
                if step_type == Some("GENERIC")
                    || value.get("source").and_then(Value::as_str) == Some("SYSTEM") =>
            {
                let content = extract_step_content(value.get("content").unwrap_or(&Value::Null));
                let error = value.get("error").and_then(Value::as_str).unwrap_or_default();
                let output = if !content.trim().is_empty() {
                    content
                } else {
                    error.to_string()
                };
                let status_str = value.get("status").and_then(Value::as_str).unwrap_or_default();
                let is_error = step_type == Some("ERROR_MESSAGE")
                    || matches!(status_str, "ERROR" | "INVALID")
                    || !error.is_empty();
                let status = if is_error { "error" } else { "completed" }.to_string();
                if let Some(call_id) = pending_calls.pop_front() {
                    history::push_with_tool_merge(
                        &mut messages,
                        Message {
                            id: format!("antigravity:{native_id}:{step}:result:{line_idx}"),
                            kind: "toolResult".into(),
                            role: "tool".into(),
                            tool_call_id: call_id,
                            text: output,
                            is_error,
                            status,
                            created_at,
                            raw_kind: "antigravity_transcript".into(),
                            ..Message::default()
                        },
                    );
                } else if is_error && !output.trim().is_empty() {
                    let id = format!("antigravity:{native_id}:{step}:notice:{line_idx}");
                    messages.push(Message {
                        id: id.clone(),
                        kind: "notice".into(),
                        role: "system".into(),
                        text: output,
                        is_error: true,
                        status: "error".into(),
                        created_at,
                        raw_kind: "antigravity_transcript".into(),
                        source_event_id: Some(id),
                        ..Message::default()
                    });
                }
            }
            _ if step_type == Some("PLANNER_RESPONSE")
                || value.get("source").and_then(Value::as_str) == Some("MODEL") =>
            {
                pending_calls.clear();
                let thinking = value
                    .get("thinking")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or_default();
                let text = value
                    .get("content")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or_default();
                if !thinking.is_empty() || !text.is_empty() {
                    let id = format!("antigravity:{native_id}:{step}:assistant");
                    upsert_message(
                        &mut messages,
                        Message {
                            id: id.clone(),
                            kind: "message".into(),
                            role: "assistant".into(),
                            text: text.into(),
                            thinking: thinking.into(),
                            status: "completed".into(),
                            created_at,
                            raw_kind: "antigravity_transcript".into(),
                            source_event_id: Some(id),
                            ..Message::default()
                        },
                    );
                }
                if let Some(calls) = value.get("tool_calls").and_then(Value::as_array) {
                    for (idx, call) in calls.iter().enumerate() {
                        let call_id = call
                            .get("id")
                            .and_then(Value::as_str)
                            .filter(|s| !s.is_empty())
                            .map(str::to_string)
                            .unwrap_or_else(|| format!("antigravity:{native_id}:{step}:call:{idx}"));
                        let raw_name = call
                            .get("name")
                            .and_then(Value::as_str)
                            .or_else(|| call.pointer("/function/name").and_then(Value::as_str))
                            .unwrap_or("tool");
                        let args = call.get("args").cloned().unwrap_or(Value::Null);
                        let tool_msg_id = format!("antigravity:{native_id}:{step}:tool:{idx}");
                        let mut tool = Message {
                            id: tool_msg_id.clone(),
                            kind: "toolCall".into(),
                            role: "tool".into(),
                            tool_name: raw_name.into(),
                            tool_call_id: call_id.clone(),
                            arguments: args,
                            status: "completed".into(),
                            created_at,
                            raw_kind: "antigravity_transcript".into(),
                            source_event_id: Some(tool_msg_id),
                            ..Message::default()
                        };
                        tool.clamp_arguments_size();
                        pending_calls.push_back(call_id);
                        upsert_message(&mut messages, tool);
                    }
                }
            }
            _ => {}
        }
    }
    Ok(messages)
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

fn read_from_root(app_root: &Path, native_id: &str) -> Result<Vec<Message>, String> {
    if let Some(path) = transcript_path(app_root, native_id) {
        return read_transcript(&path, native_id);
    }
    if !index_path(app_root).is_file() {
        return Ok(vec![]);
    }
    let db = open_index(app_root)?;
    if !table_exists(&db, "conversations_fts") {
        return Ok(vec![]);
    }
    read_index(&db, native_id)
}

fn read_index(db: &Connection, native_id: &str) -> Result<Vec<Message>, String> {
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
    Ok(messages)
}

pub fn read_for_session_path(session_path: &Path, native_id: &str, before: Option<usize>) -> Result<(Vec<Message>, usize), String> {
    Ok(history::history_page(transcript(session_path, native_id)?, before))
}

pub(super) fn transcript(session_path: &Path, native_id: &str) -> Result<Vec<Message>, String> {
    let app_root = session_path
        .parent()
        .and_then(Path::parent)
        .ok_or("Antigravity 会话路径无效")?;
    read_from_root(app_root, native_id)
}

pub fn is_legacy_desktop_path(path: &str) -> bool {
    let normalized = path.replace('\\', "/").to_ascii_lowercase();
    Path::new(path).extension().is_some_and(|ext| ext == "db")
        && normalized.contains("/antigravity/")
        && !normalized.contains("/antigravity-cli/")
}

pub fn is_legacy_isolated_agy_path(path: &str) -> bool {
    let normalized = path.replace('\\', "/").to_ascii_lowercase();
    Path::new(path).extension().is_some_and(|ext| ext == "db")
        && normalized.contains("/agent-providers/agy/")
        && normalized.contains("/antigravity-cli/")
}

pub fn has_indexed_history(binding: &SessionBinding) -> bool {
    super::driver::driver_for(&binding.harness_id).is_antigravity()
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
            title_is_placeholder: false,
            native_session_id: Some("n1".into()),
            native_session_path: Some("C:/Users/demo/.gemini/antigravity/conversations/n1.db".into()),
            archived: false,
            pinned: false,
            read_only: false,
            imported: true,
            temporary: false,
            updated_at: 0,
            preferences: SessionPreferences::default(),
            subagent: None,
            tmp_fork: None,
        };
        assert!(is_legacy_desktop_path(binding.native_session_path.as_deref().unwrap()));
        assert!(!has_indexed_history(&binding));

        binding.native_session_path = Some("C:/Users/demo/.gemini/antigravity-cli/conversations/n1.db".into());
        assert!(!is_legacy_desktop_path(binding.native_session_path.as_deref().unwrap()));
        assert!(!is_legacy_isolated_agy_path(binding.native_session_path.as_deref().unwrap()));
        assert!(has_indexed_history(&binding));

        let legacy_iso = "C:/Users/demo/AppData/Roaming/app.teague.codev/agent-providers/agy/p1/antigravity-cli/conversations/n1.db";
        assert!(is_legacy_isolated_agy_path(legacy_iso));
        assert!(!is_legacy_desktop_path(legacy_iso));
    }

    #[test]
    fn reads_utf8_offsets_in_step_order_and_rejects_invalid_offsets() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE conversations_fts (conversation_id TEXT, chunk_index INTEGER, user_body TEXT, agent_body TEXT, user_step_byte_offsets BLOB, agent_step_byte_offsets BLOB)").unwrap();
        db.execute(
            "INSERT INTO conversations_fts VALUES (?1, 0, ?2, ?3, ?4, ?5)",
            params!["session", "你好再见", "答复", b"[[1,0],[5,6]]".as_slice(), b"[[3,0]]".as_slice()],
        ).unwrap();
        let messages = read_index(&db, "session").unwrap();
        assert_eq!(messages.iter().map(|m| (m.role.as_str(), m.text.as_str())).collect::<Vec<_>>(),
            vec![("user", "你好"), ("assistant", "答复"), ("user", "再见")]);
        db.execute("UPDATE conversations_fts SET user_step_byte_offsets = ?1", [b"[[1,1]]".as_slice()]).unwrap();
        assert!(read_index(&db, "session").is_err());
    }

    #[test]
    fn discovers_valid_history_alongside_unset_dates_and_malformed_rows() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let uri = json!([url::Url::from_directory_path(root).unwrap().to_string()]).to_string();
        let db = Connection::open(index_path(root)).unwrap();
        db.execute_batch(
            "CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, workspace_uris TEXT, last_modified_time TEXT);
             CREATE TABLE conversations_fts (conversation_id TEXT, user_body TEXT, agent_body TEXT);
             INSERT INTO conversation_summaries VALUES ('broken', '', NULL, NULL);",
        ).unwrap();
        std::fs::create_dir(root.join("conversations")).unwrap();
        for (id, time) in [("unset", "0001-01-01 00:00:00+00:00"), ("valid", "2026-01-01T00:00:00Z")] {
            std::fs::write(root.join("conversations").join(format!("{id}.db")), b"").unwrap();
            db.execute("INSERT INTO conversation_summaries VALUES (?1, ?1, ?2, ?3)", params![id, uri, time]).unwrap();
            db.execute("INSERT INTO conversations_fts VALUES (?1, 'hello', '')", [id]).unwrap();
        }
        let found = discover_source(root, "antigravity-cli").unwrap();
        let times: BTreeMap<_, _> = found.into_iter().map(|(_, s)| (s.title, s.updated_at)).collect();
        assert_eq!(times.len(), 2);
        assert_eq!(times["unset"], 0);
        assert_eq!(times["valid"], 1_767_225_600);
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
        let uri = serde_json::to_string(&vec![url::Url::from_directory_path(&repo).unwrap().to_string()]).unwrap();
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

    #[test]
    fn discovers_and_reads_transcript_without_conversations_fts_table() {
        let tmp = tempfile::tempdir().unwrap();
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        let app_root = tmp.path().join("host/agent-providers/agy/p1/antigravity-cli");
        let conv_dir = app_root.join("conversations");
        let logs_dir = app_root.join("brain/conv-acp/.system_generated/logs");
        std::fs::create_dir_all(&conv_dir).unwrap();
        std::fs::create_dir_all(&logs_dir).unwrap();
        std::fs::write(conv_dir.join("conv-acp.db"), b"").unwrap();
        std::fs::write(conv_dir.join("conv-empty.db"), b"").unwrap();
        std::fs::write(
            logs_dir.join("transcript_full.jsonl"),
            concat!(
                r#"{"step_index":0,"type":"USER_INPUT","created_at":"2026-11-30T06:25:45Z","content":"<USER_REQUEST>\n你好，帮我查下配置\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\ntime\n</ADDITIONAL_METADATA>"}"#,
                "\n",
                r#"{"step_index":1,"type":"PLANNER_RESPONSE","created_at":"2026-11-30T06:25:46Z","thinking":"先读文件","content":"我先看下文件","tool_calls":[{"id":"c1","name":"read_file","args":{"Path":"a.txt"}}]}"#,
                "\n",
                r#"{"step_index":2,"type":"GENERIC","status":"DONE","created_at":"2026-11-30T06:25:47Z","content":"ok=true"}"#,
                "\n"
            ),
        )
        .unwrap();

        let idx = Connection::open(app_root.join("conversation_summaries.db")).unwrap();
        idx.execute_batch(
            "CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT, workspace_uris TEXT, last_modified_time TEXT);",
        )
        .unwrap();
        let uri = serde_json::to_string(&vec![url::Url::from_directory_path(&repo).unwrap().to_string()]).unwrap();
        idx.execute(
            "INSERT INTO conversation_summaries VALUES (?1, ?2, ?3, ?4)",
            params!["conv-acp", "ACP Session", uri, "2026-11-30T06:25:47Z"],
        )
        .unwrap();
        idx.execute(
            "INSERT INTO conversation_summaries VALUES (?1, ?2, ?3, ?4)",
            params!["conv-empty", "Empty Session", uri, "2026-11-30T06:25:47Z"],
        )
        .unwrap();
        drop(idx);

        let found = discover_in_roots(&[app_root]).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].1.native_session_id.as_deref(), Some("conv-acp"));

        let session_path = found[0].1.native_session_path.as_deref().unwrap();
        let (messages, offset) = read_for_session_path(Path::new(session_path), "conv-acp", None).unwrap();
        assert_eq!(offset, 0);
        assert_eq!(messages.len(), 3);
        assert_eq!(messages[0].role, "user");
        assert_eq!(messages[0].text, "你好，帮我查下配置");
        assert_eq!(messages[1].role, "assistant");
        assert_eq!(messages[1].thinking, "先读文件");
        assert_eq!(messages[1].text, "我先看下文件");
        assert_eq!(messages[2].kind, "toolCall");
        assert_eq!(messages[2].tool_name, "read_file");
        assert_eq!(messages[2].text, "ok=true");

        let empty_path = conv_dir.join("conv-empty.db");
        let (empty_msgs, empty_off) = read_for_session_path(&empty_path, "conv-empty", None).unwrap();
        assert_eq!(empty_off, 0);
        assert!(empty_msgs.is_empty());
    }

    #[test]
    fn restores_user_input_media_entries_with_existence_check() {
        let tmp = tempfile::tempdir().unwrap();
        let app_root = tmp.path().join("host/agent-providers/agy/p1/antigravity-cli");
        let conv_dir = app_root.join("conversations");
        let logs_dir = app_root.join("brain/conv-img/.system_generated/logs");
        let media_dir = app_root.join("brain/conv-img/.user_uploaded");
        std::fs::create_dir_all(&conv_dir).unwrap();
        std::fs::create_dir_all(&logs_dir).unwrap();
        std::fs::create_dir_all(&media_dir).unwrap();
        let db_path = conv_dir.join("conv-img.db");
        std::fs::write(&db_path, b"").unwrap();
        let ok_img = media_dir.join("shot.png");
        std::fs::write(&ok_img, b"\x89PNG\r\n\x1a\n").unwrap();
        let ok_uri = ok_img.to_string_lossy().replace('\\', "/");
        let missing_uri = media_dir.join("missing.jpg").to_string_lossy().replace('\\', "/");
        let line = serde_json::json!({
            "step_index": 2,
            "type": "USER_INPUT",
            "created_at": "2026-11-30T09:50:07Z",
            "content": "<USER_REQUEST>\n看下这张图\n</USER_REQUEST>",
            "media": [
                { "mime_type": "image/png", "uri": ok_uri },
                { "mime_type": "image/jpeg", "uri": missing_uri }
            ]
        });
        let image_only = serde_json::json!({
            "step_index": 3,
            "type": "USER_INPUT",
            "created_at": "2026-11-30T09:51:07Z",
            "content": "",
            "media": [{ "mime_type": "image/png", "uri": ok_uri }]
        });
        std::fs::write(
            logs_dir.join("transcript_full.jsonl"),
            format!("{line}\n{image_only}\n"),
        )
        .unwrap();

        let (msgs, _) = read_for_session_path(&db_path, "conv-img", None).unwrap();
        assert_eq!(msgs.len(), 2);
        assert_eq!(msgs[0].text, "看下这张图");
        assert_eq!(msgs[0].images.len(), 2);
        assert_eq!(msgs[0].images[0]["mimeType"], json!("image/png"));
        assert_eq!(msgs[0].images[0]["uri"], json!(ok_uri));
        assert!(msgs[0].images[0].get("unavailable").is_none());
        assert_eq!(msgs[0].images[1]["mimeType"], json!("image/jpeg"));
        assert_eq!(msgs[0].images[1]["unavailable"], json!(true));
        assert_eq!(msgs[1].images.len(), 1);
    }

    #[test]
    fn discovers_sessions_with_empty_summary_title_using_transcript_fallback() {
        let tmp = tempfile::tempdir().unwrap();
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        let app_root = tmp.path().join("host/agent-providers/agy/p1/antigravity-cli");
        let conv_dir = app_root.join("conversations");
        let logs_dir = app_root.join("brain/conv-untitled/.system_generated/logs");
        std::fs::create_dir_all(&conv_dir).unwrap();
        std::fs::create_dir_all(&logs_dir).unwrap();
        std::fs::write(conv_dir.join("conv-untitled.db"), b"").unwrap();
        std::fs::write(
            logs_dir.join("transcript.jsonl"),
            serde_json::json!({
                "step_index": 0,
                "type": "USER_INPUT",
                "created_at": "2026-12-13T07:00:00Z",
                "content": "<USER_REQUEST>\n帮我定位这个扫描漏掉的问题\n</USER_REQUEST>"
            })
            .to_string(),
        )
        .unwrap();

        let idx = Connection::open(app_root.join("conversation_summaries.db")).unwrap();
        idx.execute_batch(
            "CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT, workspace_uris TEXT, last_modified_time TEXT);",
        )
        .unwrap();
        let uri =
            serde_json::to_string(&vec![url::Url::from_directory_path(&repo).unwrap().to_string()])
                .unwrap();
        idx.execute(
            "INSERT INTO conversation_summaries VALUES (?1, ?2, ?3, ?4)",
            params!["conv-untitled", "", uri, "2026-12-13T07:00:00Z"],
        )
        .unwrap();
        drop(idx);

        let found = discover_in_roots(&[app_root]).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].1.native_session_id.as_deref(), Some("conv-untitled"));
        assert!(found[0].1.title_is_placeholder);
        assert_eq!(found[0].1.title, "帮我定位这个扫描…");
    }
}
