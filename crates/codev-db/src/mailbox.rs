//! Single-DB reliable mailbox storage (`agent_messages`) with idempotency conflict detection,
//! crash recovery (`delivering` -> `unknown`), and atomic CAS resolution for `ask`/`reply`/timeout.
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

pub const CREATE_MAILBOX_SQL: &str = "
CREATE TABLE IF NOT EXISTS agent_messages(
    id TEXT PRIMARY KEY,
    trace_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    from_session_id TEXT NOT NULL,
    to_session_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    reply_to_id TEXT,
    request_id TEXT,
    payload_hash TEXT NOT NULL,
    body TEXT NOT NULL,
    reply_body TEXT,
    wake INTEGER NOT NULL DEFAULT 0,
    hop_count INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL,
    read_at INTEGER,
    deadline_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_messages_to_status
    ON agent_messages(to_session_id, status, read_at, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_messages_trace
    ON agent_messages(trace_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_messages_idem
    ON agent_messages(from_session_id, request_id)
    WHERE request_id IS NOT NULL;
";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentMessageRow {
    pub id: String,
    pub trace_id: String,
    pub workspace_id: String,
    pub from_session_id: String,
    pub to_session_id: String,
    pub kind: String,
    pub reply_to_id: Option<String>,
    pub request_id: Option<String>,
    pub payload_hash: String,
    pub body: String,
    pub reply_body: Option<String>,
    pub wake: bool,
    pub hop_count: u32,
    pub status: String,
    pub read_at: Option<u64>,
    pub deadline_at: Option<u64>,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum InsertMailResult {
    Inserted(AgentMessageRow),
    Deduplicated(AgentMessageRow),
}

fn row_from_sql(row: &rusqlite::Row<'_>) -> rusqlite::Result<AgentMessageRow> {
    let wake_i: i64 = row.get(11)?;
    Ok(AgentMessageRow {
        id: row.get(0)?,
        trace_id: row.get(1)?,
        workspace_id: row.get(2)?,
        from_session_id: row.get(3)?,
        to_session_id: row.get(4)?,
        kind: row.get(5)?,
        reply_to_id: row.get(6)?,
        request_id: row.get(7)?,
        payload_hash: row.get(8)?,
        body: row.get(9)?,
        reply_body: row.get(10)?,
        wake: wake_i != 0,
        hop_count: row.get(12)?,
        status: row.get(13)?,
        read_at: row.get(14)?,
        deadline_at: row.get(15)?,
        created_at: row.get(16)?,
        updated_at: row.get(17)?,
    })
}

const SELECT_COLS: &str = "id, trace_id, workspace_id, from_session_id, to_session_id, kind, reply_to_id, request_id, payload_hash, body, reply_body, wake, hop_count, status, read_at, deadline_at, created_at, updated_at";

pub fn get_mail(conn: &Connection, id: &str) -> Result<Option<AgentMessageRow>, String> {
    let sql = format!("SELECT {SELECT_COLS} FROM agent_messages WHERE id = ?1");
    conn.query_row(&sql, [id], row_from_sql)
        .optional()
        .map_err(|e| e.to_string())
}

/// Insert a new mail row inside an immediate transaction, enforcing strict idempotency:
/// - Same `(from_session_id, request_id)` + same `payload_hash` -> `Deduplicated(existing)`
/// - Same `(from_session_id, request_id)` + different `payload_hash` -> `Err("IDEMPOTENCY_CONFLICT: ...")`
pub fn insert_mail_idempotent(
    conn: &mut Connection,
    msg: &AgentMessageRow,
) -> Result<InsertMailResult, String> {
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    if let Some(req_id) = msg.request_id.as_deref() {
        let sql = format!(
            "SELECT {SELECT_COLS} FROM agent_messages WHERE from_session_id = ?1 AND request_id = ?2"
        );
        if let Some(existing) = tx
            .query_row(&sql, params![msg.from_session_id, req_id], row_from_sql)
            .optional()
            .map_err(|e| e.to_string())?
        {
            if existing.payload_hash == msg.payload_hash {
                tx.commit().map_err(|e| e.to_string())?;
                return Ok(InsertMailResult::Deduplicated(existing));
            }
            return Err(format!(
                "IDEMPOTENCY_CONFLICT: request_id `{req_id}` 已被不同请求载荷占用"
            ));
        }
    }
    tx.execute(
        "INSERT INTO agent_messages(
            id, trace_id, workspace_id, from_session_id, to_session_id, kind,
            reply_to_id, request_id, payload_hash, body, reply_body, wake,
            hop_count, status, read_at, deadline_at, created_at, updated_at
        ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18)",
        params![
            msg.id,
            msg.trace_id,
            msg.workspace_id,
            msg.from_session_id,
            msg.to_session_id,
            msg.kind,
            msg.reply_to_id,
            msg.request_id,
            msg.payload_hash,
            msg.body,
            msg.reply_body,
            if msg.wake { 1 } else { 0 },
            msg.hop_count,
            msg.status,
            msg.read_at,
            msg.deadline_at,
            msg.created_at,
            msg.updated_at,
        ],
    )
    .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(InsertMailResult::Inserted(msg.clone()))
}

/// On Host startup, transition any leftover `delivering` rows to `unknown` (never blind-replay).
pub fn recover_delivering_messages(conn: &Connection, now_ms: u64) -> Result<Vec<AgentMessageRow>, String> {
    let sql = format!("SELECT {SELECT_COLS} FROM agent_messages WHERE status = 'delivering'");
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows: Vec<AgentMessageRow> = stmt
        .query_map([], row_from_sql)
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    drop(stmt);
    if !rows.is_empty() {
        conn.execute(
            "UPDATE agent_messages SET status = 'unknown', updated_at = ?1 WHERE status = 'delivering'",
            params![now_ms],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(rows
        .into_iter()
        .map(|mut r| {
            r.status = "unknown".into();
            r.updated_at = now_ms;
            r
        })
        .collect())
}

/// Atomic status transition guarded by allowed prior statuses.
pub fn transition_status_cas(
    conn: &Connection,
    id: &str,
    allowed_from: &[&str],
    to_status: &str,
    now_ms: u64,
) -> Result<bool, String> {
    if allowed_from.is_empty() {
        return Ok(false);
    }
    let placeholders = (0..allowed_from.len())
        .map(|i| format!("?{}", i + 3))
        .collect::<Vec<_>>()
        .join(",");
    let sql = format!(
        "UPDATE agent_messages SET status = ?1, updated_at = ?2 WHERE id = ?{} AND status IN ({placeholders})",
        allowed_from.len() + 3
    );
    let mut values: Vec<rusqlite::types::Value> = Vec::with_capacity(allowed_from.len() + 3);
    values.push(to_status.to_string().into());
    values.push((now_ms as i64).into());
    for s in allowed_from {
        values.push((*s).to_string().into());
    }
    values.push(id.to_string().into());
    let changed = conn
        .execute(&sql, rusqlite::params_from_iter(values))
        .map_err(|e| e.to_string())?;
    Ok(changed > 0)
}

/// Single-transaction CAS resolver for `ask` messages racing between `replied` and `timed_out`.
pub fn resolve_ask_cas(
    conn: &mut Connection,
    ask_id: &str,
    next_status: &str,
    reply_body: Option<&str>,
    now_ms: u64,
) -> Result<AgentMessageRow, String> {
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let sql = format!("SELECT {SELECT_COLS} FROM agent_messages WHERE id = ?1");
    let row = tx
        .query_row(&sql, [ask_id], row_from_sql)
        .optional()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("未找到消息：{ask_id}"))?;
    if row.kind != "ask" {
        return Err("仅 ask 类型消息支持单事务答复裁决".into());
    }
    if row.status == "timed_out" && next_status == "replied" {
        return Err("ASK_ALREADY_TIMED_OUT: 该提问已超时收口，迟到回复已拒绝".into());
    }
    if row.status == "replied" && next_status == "timed_out" {
        tx.commit().map_err(|e| e.to_string())?;
        return Ok(row);
    }
    let changed = tx
        .execute(
            "UPDATE agent_messages
             SET status = ?1, reply_body = COALESCE(?2, reply_body), updated_at = ?3
             WHERE id = ?4 AND status IN ('queued', 'delivering', 'accepted')",
            params![next_status, reply_body, now_ms, ask_id],
        )
        .map_err(|e| e.to_string())?;
    if changed == 0 {
        let latest = tx
            .query_row(&sql, [ask_id], row_from_sql)
            .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        if latest.status == "timed_out" && next_status == "replied" {
            return Err("ASK_ALREADY_TIMED_OUT: 该提问已超时收口，迟到回复已拒绝".into());
        }
        return Ok(latest);
    }
    let updated = tx
        .query_row(&sql, [ask_id], row_from_sql)
        .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(updated)
}

pub fn list_inbox(
    conn: &Connection,
    to_session_id: &str,
    unread_only: bool,
    limit: usize,
) -> Result<Vec<AgentMessageRow>, String> {
    let clause = if unread_only {
        "AND read_at IS NULL"
    } else {
        ""
    };
    let sql = format!(
        "SELECT {SELECT_COLS} FROM agent_messages
         WHERE to_session_id = ?1 {clause}
         ORDER BY created_at DESC LIMIT ?2"
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![to_session_id, limit as i64], row_from_sql)
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

pub fn mark_read(conn: &Connection, to_session_id: &str, ids: &[String], now_ms: u64) -> Result<(), String> {
    for id in ids {
        conn.execute(
            "UPDATE agent_messages SET read_at = ?1 WHERE id = ?2 AND to_session_id = ?3 AND read_at IS NULL",
            params![now_ms, id, to_session_id],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// List pending human-initiated Bot `ask` mails targeting `to_session_id` awaiting turn settlement.
pub fn list_active_human_asks_for_session(
    conn: &Connection,
    to_session_id: &str,
) -> Result<Vec<AgentMessageRow>, String> {
    let sql = format!(
        "SELECT {SELECT_COLS} FROM agent_messages
         WHERE to_session_id = ?1
           AND from_session_id LIKE 'human:%'
           AND kind = 'ask'
           AND status IN ('queued', 'delivering', 'accepted')
         ORDER BY created_at ASC"
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![to_session_id], row_from_sql)
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

/// List recent human-initiated Bot fan-out mails (newest first) for authoritative snapshot projection.
pub fn list_human_fanout_mails(
    conn: &Connection,
    limit: usize,
) -> Result<Vec<AgentMessageRow>, String> {
    let sql = format!(
        "SELECT {SELECT_COLS} FROM agent_messages
         WHERE from_session_id LIKE 'human:%'
           AND kind = 'ask'
         ORDER BY created_at DESC LIMIT ?1"
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![limit as i64], row_from_sql)
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

pub fn unread_counts(conn: &Connection) -> Result<HashMap<String, u32>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT to_session_id, COUNT(*) FROM agent_messages
             WHERE read_at IS NULL AND status != 'cancelled'
             GROUP BY to_session_id",
        )
        .map_err(|e| e.to_string())?;
    let mut map = HashMap::new();
    let rows = stmt
        .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, u32>(1)?)))
        .map_err(|e| e.to_string())?;
    for row in rows {
        let (sid, count) = row.map_err(|e| e.to_string())?;
        map.insert(sid, count);
    }
    Ok(map)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::open_connection;

    fn sample(id: &str, kind: &str, status: &str, req: Option<&str>, hash: &str) -> AgentMessageRow {
        AgentMessageRow {
            id: id.into(),
            trace_id: "trace-1".into(),
            workspace_id: "ws-1".into(),
            from_session_id: "s-a".into(),
            to_session_id: "s-b".into(),
            kind: kind.into(),
            reply_to_id: None,
            request_id: req.map(str::to_string),
            payload_hash: hash.into(),
            body: format!("body-{hash}"),
            reply_body: None,
            wake: false,
            hop_count: 0,
            status: status.into(),
            read_at: None,
            deadline_at: None,
            created_at: 100,
            updated_at: 100,
        }
    }

    #[test]
    fn idempotency_deduplicates_same_hash_and_rejects_conflict() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = open_connection(dir.path()).unwrap();
        let m1 = sample("m1", "send", "queued", Some("req-1"), "hash-a");
        assert!(matches!(
            insert_mail_idempotent(&mut conn, &m1).unwrap(),
            InsertMailResult::Inserted(_)
        ));
        let m2 = sample("m2", "send", "queued", Some("req-1"), "hash-a");
        assert!(matches!(
            insert_mail_idempotent(&mut conn, &m2).unwrap(),
            InsertMailResult::Deduplicated(row) if row.id == "m1"
        ));
        let m3 = sample("m3", "send", "queued", Some("req-1"), "hash-b");
        let err = insert_mail_idempotent(&mut conn, &m3).unwrap_err();
        assert!(err.contains("IDEMPOTENCY_CONFLICT"));
    }

    #[test]
    fn recovering_delivering_marks_unknown_without_replay() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = open_connection(dir.path()).unwrap();
        let m1 = sample("m1", "send", "delivering", None, "h1");
        let m2 = sample("m2", "send", "queued", None, "h2");
        insert_mail_idempotent(&mut conn, &m1).unwrap();
        insert_mail_idempotent(&mut conn, &m2).unwrap();
        let recovered = recover_delivering_messages(&conn, 999).unwrap();
        assert_eq!(recovered.len(), 1);
        assert_eq!(recovered[0].id, "m1");
        assert_eq!(get_mail(&conn, "m1").unwrap().unwrap().status, "unknown");
        assert_eq!(get_mail(&conn, "m2").unwrap().unwrap().status, "queued");
    }

    #[test]
    fn ask_cas_resolves_reply_vs_timeout_race() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = open_connection(dir.path()).unwrap();
        let a1 = sample("a1", "ask", "accepted", None, "h1");
        let a2 = sample("a2", "ask", "accepted", None, "h2");
        insert_mail_idempotent(&mut conn, &a1).unwrap();
        insert_mail_idempotent(&mut conn, &a2).unwrap();

        // Reply wins first -> subsequent timeout must keep `replied`.
        let r1 = resolve_ask_cas(&mut conn, "a1", "replied", Some("ok"), 200).unwrap();
        assert_eq!(r1.status, "replied");
        let t1 = resolve_ask_cas(&mut conn, "a1", "timed_out", None, 250).unwrap();
        assert_eq!(t1.status, "replied");
        assert_eq!(t1.reply_body.as_deref(), Some("ok"));

        // Timeout wins first -> late reply must fail with ASK_ALREADY_TIMED_OUT.
        let t2 = resolve_ask_cas(&mut conn, "a2", "timed_out", None, 200).unwrap();
        assert_eq!(t2.status, "timed_out");
        let err = resolve_ask_cas(&mut conn, "a2", "replied", Some("late"), 250).unwrap_err();
        assert!(err.contains("ASK_ALREADY_TIMED_OUT"));
    }
}
