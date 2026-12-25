//! Cross-cutting Freedom Inbox persistence shared by Bot Steward and Cron reminders.
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use ts_rs::TS;
use std::time::{SystemTime, UNIX_EPOCH};

pub const CREATE_INBOX_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS freedom_inbox(
    id TEXT PRIMARY KEY,
    actor_id TEXT NOT NULL,
    actor_name TEXT NOT NULL,
    session_id TEXT,
    request_id TEXT,
    severity TEXT NOT NULL,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    options_json TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    answer TEXT,
    created_at INTEGER NOT NULL DEFAULT 0,
    resolved_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_freedom_inbox_status_time
    ON freedom_inbox(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_freedom_inbox_request
    ON freedom_inbox(request_id) WHERE request_id IS NOT NULL;
"#;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct FreedomInboxRow {
    pub id: String,
    pub actor_id: String,
    pub actor_name: String,
    pub session_id: Option<String>,
    pub request_id: Option<String>,
    pub severity: String,
    pub kind: String,
    pub title: String,
    pub summary: String,
    pub options_json: Option<String>,
    pub status: String,
    pub answer: Option<String>,
    #[ts(type = "number")]
    pub created_at: i64,
    #[ts(type = "number | null")]
    pub resolved_at: Option<i64>,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn map_inbox(row: &rusqlite::Row<'_>) -> rusqlite::Result<FreedomInboxRow> {
    Ok(FreedomInboxRow {
        id: row.get(0)?,
        actor_id: row.get(1)?,
        actor_name: row.get(2)?,
        session_id: row.get(3)?,
        request_id: row.get(4)?,
        severity: row.get(5)?,
        kind: row.get(6)?,
        title: row.get(7)?,
        summary: row.get(8)?,
        options_json: row.get(9)?,
        status: row.get(10)?,
        answer: row.get(11)?,
        created_at: row.get(12)?,
        resolved_at: row.get(13)?,
    })
}

pub fn list_inbox(conn: &Connection, limit: usize) -> Result<Vec<FreedomInboxRow>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, actor_id, actor_name, session_id, request_id, severity, kind,
                    title, summary, options_json, status, answer, created_at, resolved_at
             FROM freedom_inbox
             ORDER BY CASE status WHEN 'open' THEN 0 ELSE 1 END,
                      CASE severity WHEN 'needs_you' THEN 0 ELSE 1 END,
                      created_at DESC
             LIMIT ?1",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![limit.clamp(1, 500) as i64], map_inbox)
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

pub fn insert_or_coalesce_inbox(
    conn: &Connection,
    item: &FreedomInboxRow,
) -> Result<FreedomInboxRow, String> {
    if let Some(req_id) = item.request_id.as_deref().filter(|s| !s.is_empty()) {
        if let Some(existing) = conn
            .query_row(
                "SELECT id, actor_id, actor_name, session_id, request_id, severity, kind,
                        title, summary, options_json, status, answer, created_at, resolved_at
                 FROM freedom_inbox WHERE request_id = ?1 AND status = 'open' LIMIT 1",
                params![req_id],
                map_inbox,
            )
            .optional()
            .map_err(|e| e.to_string())?
        {
            return Ok(existing);
        }
    }
    // Coalesce identical open digest cards within 60s to prevent notification storms.
    if item.kind == "digest" {
        let cutoff = item.created_at.saturating_sub(60_000);
        if let Some(existing_id) = conn
            .query_row(
                "SELECT id FROM freedom_inbox
                 WHERE actor_id = ?1 AND kind = 'digest' AND status = 'open' AND created_at >= ?2
                 LIMIT 1",
                params![item.actor_id, cutoff],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
        {
            conn.execute(
                "UPDATE freedom_inbox
                 SET title = ?2, summary = ?3, options_json = ?4, severity = ?5, created_at = ?6
                 WHERE id = ?1",
                params![
                    existing_id,
                    item.title,
                    item.summary,
                    item.options_json,
                    item.severity,
                    item.created_at
                ],
            )
            .map_err(|e| e.to_string())?;
            let mut updated = item.clone();
            updated.id = existing_id;
            return Ok(updated);
        }
    }

    conn.execute(
        "INSERT INTO freedom_inbox(
             id, actor_id, actor_name, session_id, request_id, severity, kind,
             title, summary, options_json, status, answer, created_at, resolved_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
        params![
            item.id,
            item.actor_id,
            item.actor_name,
            item.session_id,
            item.request_id,
            item.severity,
            item.kind,
            item.title,
            item.summary,
            item.options_json,
            item.status,
            item.answer,
            item.created_at,
            item.resolved_at,
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(item.clone())
}

pub fn get_inbox_item(
    conn: &Connection,
    item_id: &str,
) -> Result<Option<FreedomInboxRow>, String> {
    conn.query_row(
        "SELECT id, actor_id, actor_name, session_id, request_id, severity, kind,
                title, summary, options_json, status, answer, created_at, resolved_at
         FROM freedom_inbox WHERE id = ?1",
        params![item_id],
        map_inbox,
    )
    .optional()
    .map_err(|e| e.to_string())
}

pub fn resolve_inbox_item(
    conn: &Connection,
    item_id: &str,
    status: &str,
    answer: Option<&str>,
) -> Result<Option<FreedomInboxRow>, String> {
    let ts = now_ms();
    conn.execute(
        "UPDATE freedom_inbox
         SET status = ?2, answer = COALESCE(?3, answer), resolved_at = ?4
         WHERE id = ?1",
        params![item_id, status, answer, ts],
    )
    .map_err(|e| e.to_string())?;
    get_inbox_item(conn, item_id)
}

/// Atomically transition an `open` inbox item to `status`.
/// Returns `Ok(Some(row))` only if this caller transitioned it from `'open'`,
/// or `Ok(None)` if the row does not exist or was already resolved.
pub fn resolve_inbox_item_cas(
    conn: &Connection,
    item_id: &str,
    status: &str,
    answer: Option<&str>,
) -> Result<Option<FreedomInboxRow>, String> {
    let ts = now_ms();
    let changed = conn
        .execute(
            "UPDATE freedom_inbox
             SET status = ?2, answer = COALESCE(?3, answer), resolved_at = ?4
             WHERE id = ?1 AND status = 'open'",
            params![item_id, status, answer, ts],
        )
        .map_err(|e| e.to_string())?;
    if changed == 0 {
        return Ok(None);
    }
    get_inbox_item(conn, item_id)
}

pub fn resolve_inbox_by_request(
    conn: &Connection,
    request_id: &str,
    answer: &str,
) -> Result<usize, String> {
    conn.execute(
        "UPDATE freedom_inbox
         SET status = 'answered', answer = ?2, resolved_at = ?3
         WHERE request_id = ?1 AND status = 'open'",
        params![request_id, answer, now_ms()],
    )
    .map_err(|e| e.to_string())
}
