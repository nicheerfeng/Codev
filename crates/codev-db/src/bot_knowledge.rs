//! Lightweight persistence for Bot document rolling snapshots (max 3 per doc)
//! and cross-project HarvestPacket tributes.
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::time::{SystemTime, UNIX_EPOCH};
use ts_rs::TS;

pub const DEFAULT_MAX_SNAPSHOTS_PER_DOC: usize = 3;

pub const CREATE_BOT_KNOWLEDGE_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS bot_doc_snapshots (
    id TEXT PRIMARY KEY,
    actor_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL DEFAULT '',
    doc_kind TEXT NOT NULL,
    file_path TEXT NOT NULL,
    content TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    trigger_reason TEXT NOT NULL DEFAULT 'pre_distill',
    created_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_bot_doc_snapshots_actor_kind_time
    ON bot_doc_snapshots(actor_id, doc_kind, created_at DESC);

CREATE TABLE IF NOT EXISTS bot_harvest_packets (
    id TEXT PRIMARY KEY,
    actor_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL DEFAULT '',
    project_name TEXT NOT NULL DEFAULT '',
    window_start TEXT NOT NULL DEFAULT '',
    window_end TEXT NOT NULL DEFAULT '',
    payload_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at INTEGER NOT NULL DEFAULT 0,
    digested_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_bot_harvest_packets_status_time
    ON bot_harvest_packets(status, created_at DESC);
"#;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct BotDocSnapshotRow {
    pub id: String,
    pub actor_id: String,
    pub workspace_id: String,
    pub doc_kind: String,
    pub file_path: String,
    pub content: String,
    pub content_hash: String,
    pub trigger_reason: String,
    #[ts(type = "number")]
    pub created_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct BotDocSearchHit {
    pub snapshot_id: String,
    pub actor_id: String,
    pub workspace_id: String,
    pub doc_kind: String,
    pub file_path: String,
    pub snippet: String,
    #[ts(type = "number")]
    pub created_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct BotHarvestPacketRow {
    pub id: String,
    pub actor_id: String,
    pub workspace_id: String,
    pub project_name: String,
    pub window_start: String,
    pub window_end: String,
    pub payload_json: String,
    pub status: String,
    #[ts(type = "number")]
    pub created_at: i64,
    #[ts(type = "number | null")]
    pub digested_at: Option<i64>,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn map_snapshot(row: &rusqlite::Row<'_>) -> rusqlite::Result<BotDocSnapshotRow> {
    Ok(BotDocSnapshotRow {
        id: row.get(0)?,
        actor_id: row.get(1)?,
        workspace_id: row.get(2)?,
        doc_kind: row.get(3)?,
        file_path: row.get(4)?,
        content: row.get(5)?,
        content_hash: row.get(6)?,
        trigger_reason: row.get(7)?,
        created_at: row.get(8)?,
    })
}

fn map_packet(row: &rusqlite::Row<'_>) -> rusqlite::Result<BotHarvestPacketRow> {
    Ok(BotHarvestPacketRow {
        id: row.get(0)?,
        actor_id: row.get(1)?,
        workspace_id: row.get(2)?,
        project_name: row.get(3)?,
        window_start: row.get(4)?,
        window_end: row.get(5)?,
        payload_json: row.get(6)?,
        status: row.get(7)?,
        created_at: row.get(8)?,
        digested_at: row.get(9)?,
    })
}

/// Persist a document snapshot only if its content hash differs from the latest snapshot
/// for `(actor_id, doc_kind)`, then prune older snapshots so at most `max_keep` remain.
pub fn save_doc_snapshot_if_changed(
    conn: &Connection,
    row: &BotDocSnapshotRow,
    max_keep: usize,
) -> Result<bool, String> {
    let keep = max_keep.clamp(1, 20) as i64;
    let latest_hash: Option<String> = conn
        .query_row(
            "SELECT content_hash FROM bot_doc_snapshots
             WHERE actor_id = ?1 AND doc_kind = ?2
             ORDER BY created_at DESC, id DESC
             LIMIT 1",
            params![row.actor_id, row.doc_kind],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;

    if latest_hash.as_deref() == Some(row.content_hash.as_str()) {
        return Ok(false);
    }

    let created_at = if row.created_at > 0 {
        row.created_at
    } else {
        now_ms()
    };

    conn.execute(
        "INSERT INTO bot_doc_snapshots (
            id, actor_id, workspace_id, doc_kind, file_path,
            content, content_hash, trigger_reason, created_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![
            row.id,
            row.actor_id,
            row.workspace_id,
            row.doc_kind,
            row.file_path,
            row.content,
            row.content_hash,
            row.trigger_reason,
            created_at,
        ],
    )
    .map_err(|e| e.to_string())?;

    conn.execute(
        "DELETE FROM bot_doc_snapshots
         WHERE actor_id = ?1 AND doc_kind = ?2
           AND id NOT IN (
             SELECT id FROM bot_doc_snapshots
             WHERE actor_id = ?1 AND doc_kind = ?2
             ORDER BY created_at DESC, id DESC
             LIMIT ?3
           )",
        params![row.actor_id, row.doc_kind, keep],
    )
    .map_err(|e| e.to_string())?;

    Ok(true)
}

pub fn list_doc_snapshots(
    conn: &Connection,
    actor_id: &str,
    doc_kind: Option<&str>,
) -> Result<Vec<BotDocSnapshotRow>, String> {
    if let Some(kind) = doc_kind.filter(|s| !s.trim().is_empty()) {
        let mut stmt = conn
            .prepare(
                "SELECT id, actor_id, workspace_id, doc_kind, file_path,
                        content, content_hash, trigger_reason, created_at
                 FROM bot_doc_snapshots
                 WHERE actor_id = ?1 AND doc_kind = ?2
                 ORDER BY created_at DESC, id DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![actor_id, kind], map_snapshot)
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    } else {
        let mut stmt = conn
            .prepare(
                "SELECT id, actor_id, workspace_id, doc_kind, file_path,
                        content, content_hash, trigger_reason, created_at
                 FROM bot_doc_snapshots
                 WHERE actor_id = ?1
                 ORDER BY doc_kind ASC, created_at DESC, id DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![actor_id], map_snapshot)
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    }
}

pub fn get_doc_snapshot(
    conn: &Connection,
    id: &str,
) -> Result<Option<BotDocSnapshotRow>, String> {
    conn.query_row(
        "SELECT id, actor_id, workspace_id, doc_kind, file_path,
                content, content_hash, trigger_reason, created_at
         FROM bot_doc_snapshots WHERE id = ?1",
        params![id],
        map_snapshot,
    )
    .optional()
    .map_err(|e| e.to_string())
}

/// Return the latest `created_at` (Unix ms) among archived snapshots for `actor_id`.
/// Agents can use this timestamp as a zero-overhead incremental harvest watermark.
pub fn latest_snapshot_timestamp(
    conn: &Connection,
    actor_id: &str,
) -> Result<Option<i64>, String> {
    conn.query_row(
        "SELECT MAX(created_at) FROM bot_doc_snapshots WHERE actor_id = ?1",
        params![actor_id],
        |row| row.get(0),
    )
    .map_err(|e| e.to_string())
}

fn build_snippet(content: &str, terms: &[String]) -> String {
    let lines: Vec<&str> = content.lines().collect();
    for (idx, line) in lines.iter().enumerate() {
        let lower = line.to_lowercase();
        if terms.iter().any(|t| lower.contains(t)) {
            let start = idx.saturating_sub(1);
            let end = (idx + 2).min(lines.len());
            let joined = lines[start..end].join("\n");
            return truncate_chars(&joined, 320);
        }
    }
    truncate_chars(content.trim(), 240)
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    let mut out = String::new();
    for (i, ch) in text.chars().enumerate() {
        if i >= max_chars {
            out.push('…');
            break;
        }
        out.push(ch);
    }
    out
}

/// Simple SQL `LIKE` search across the latest snapshot of each `(actor_id, doc_kind)`.
pub fn search_latest_docs(
    conn: &Connection,
    query: &str,
    actor_id: Option<&str>,
    limit: usize,
) -> Result<Vec<BotDocSearchHit>, String> {
    let terms: Vec<String> = query
        .split_whitespace()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty())
        .take(6)
        .collect();
    if terms.is_empty() {
        return Ok(Vec::new());
    }

    let sql = "WITH latest AS (
        SELECT id, actor_id, workspace_id, doc_kind, file_path, content, created_at,
               ROW_NUMBER() OVER (
                 PARTITION BY actor_id, doc_kind
                 ORDER BY created_at DESC, id DESC
               ) AS rn
        FROM bot_doc_snapshots
    )
    SELECT id, actor_id, workspace_id, doc_kind, file_path, content, created_at
    FROM latest
    WHERE rn = 1 AND (?1 IS NULL OR actor_id = ?1)
    ORDER BY created_at DESC";

    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let candidates = stmt
        .query_map(params![actor_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, i64>(6)?,
            ))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    let mut hits = Vec::new();
    let max_hits = limit.clamp(1, 50);
    for (snapshot_id, a_id, ws_id, doc_kind, file_path, content, created_at) in candidates {
        let lower = content.to_lowercase();
        if terms.iter().all(|t| lower.contains(t)) {
            hits.push(BotDocSearchHit {
                snapshot_id,
                actor_id: a_id,
                workspace_id: ws_id,
                doc_kind,
                file_path,
                snippet: build_snippet(&content, &terms),
                created_at,
            });
            if hits.len() >= max_hits {
                break;
            }
        }
    }
    Ok(hits)
}

pub fn insert_harvest_packet(
    conn: &Connection,
    row: &BotHarvestPacketRow,
) -> Result<(), String> {
    let created_at = if row.created_at > 0 {
        row.created_at
    } else {
        now_ms()
    };
    conn.execute(
        "INSERT INTO bot_harvest_packets (
            id, actor_id, workspace_id, project_name,
            window_start, window_end, payload_json, status,
            created_at, digested_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            row.id,
            row.actor_id,
            row.workspace_id,
            row.project_name,
            row.window_start,
            row.window_end,
            row.payload_json,
            row.status,
            created_at,
            row.digested_at,
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn list_harvest_packets(
    conn: &Connection,
    status: Option<&str>,
    limit: usize,
) -> Result<Vec<BotHarvestPacketRow>, String> {
    let lim = limit.clamp(1, 200) as i64;
    if let Some(st) = status.filter(|s| !s.trim().is_empty()) {
        let mut stmt = conn
            .prepare(
                "SELECT id, actor_id, workspace_id, project_name,
                        window_start, window_end, payload_json, status,
                        created_at, digested_at
                 FROM bot_harvest_packets
                 WHERE status = ?1
                 ORDER BY created_at DESC
                 LIMIT ?2",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![st, lim], map_packet)
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    } else {
        let mut stmt = conn
            .prepare(
                "SELECT id, actor_id, workspace_id, project_name,
                        window_start, window_end, payload_json, status,
                        created_at, digested_at
                 FROM bot_harvest_packets
                 ORDER BY created_at DESC
                 LIMIT ?1",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![lim], map_packet)
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    }
}

pub fn mark_harvest_packets_status(
    conn: &Connection,
    ids: &[String],
    status: &str,
) -> Result<usize, String> {
    let ts = if status == "digested" {
        Some(now_ms())
    } else {
        None
    };
    let mut updated = 0usize;
    for id in ids {
        let n = conn
            .execute(
                "UPDATE bot_harvest_packets SET status = ?1, digested_at = COALESCE(?2, digested_at) WHERE id = ?3",
                params![status, ts, id],
            )
            .map_err(|e| e.to_string())?;
        updated += n;
    }
    Ok(updated)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::open_connection;
    use tempfile::TempDir;

    fn sample_snap(id: &str, actor: &str, kind: &str, content: &str, hash: &str, ts: i64) -> BotDocSnapshotRow {
        BotDocSnapshotRow {
            id: id.into(),
            actor_id: actor.into(),
            workspace_id: "ws-1".into(),
            doc_kind: kind.into(),
            file_path: format!("D:/proj/.agents/.codev/bot/{kind}.md"),
            content: content.into(),
            content_hash: hash.into(),
            trigger_reason: "pre_harvest".into(),
            created_at: ts,
        }
    }

    #[test]
    fn keeps_at_most_three_snapshots_and_skips_unchanged_hash() {
        let dir = TempDir::new().unwrap();
        let conn = open_connection(dir.path()).unwrap();

        assert!(save_doc_snapshot_if_changed(
            &conn,
            &sample_snap("s1", "bot:ws-1", "memory", "v1", "h1", 100),
            3
        )
        .unwrap());
        // Same hash as latest -> skipped
        assert!(!save_doc_snapshot_if_changed(
            &conn,
            &sample_snap("s1b", "bot:ws-1", "memory", "v1", "h1", 105),
            3
        )
        .unwrap());
        assert!(save_doc_snapshot_if_changed(
            &conn,
            &sample_snap("s2", "bot:ws-1", "memory", "v2", "h2", 200),
            3
        )
        .unwrap());
        assert!(save_doc_snapshot_if_changed(
            &conn,
            &sample_snap("s3", "bot:ws-1", "memory", "v3", "h3", 300),
            3
        )
        .unwrap());
        assert!(save_doc_snapshot_if_changed(
            &conn,
            &sample_snap("s4", "bot:ws-1", "memory", "v4", "h4", 400),
            3
        )
        .unwrap());

        let rows = list_doc_snapshots(&conn, "bot:ws-1", Some("memory")).unwrap();
        let ids: Vec<&str> = rows.iter().map(|r| r.id.as_str()).collect();
        assert_eq!(ids, vec!["s4", "s3", "s2"]);
    }

    #[test]
    fn searches_only_latest_snapshots_with_case_insensitive_terms() {
        let dir = TempDir::new().unwrap();
        let conn = open_connection(dir.path()).unwrap();

        save_doc_snapshot_if_changed(
            &conn,
            &sample_snap("s1", "bot:ws-1", "memory", "旧记录：使用 LegacyCache", "h1", 100),
            3,
        )
        .unwrap();
        save_doc_snapshot_if_changed(
            &conn,
            &sample_snap("s2", "bot:ws-1", "memory", "新记录：统一走 SQLite 快照", "h2", 200),
            3,
        )
        .unwrap();
        save_doc_snapshot_if_changed(
            &conn,
            &sample_snap("s3", "bot:ws-2", "project_map", "Rust Host SQLite 模块边界", "h3", 250),
            3,
        )
        .unwrap();

        // Stale content from s1 must not match
        let stale = search_latest_docs(&conn, "LegacyCache", None, 10).unwrap();
        assert!(stale.is_empty());

        // Multi-term cross-project match
        let hits = search_latest_docs(&conn, "sqlite", None, 10).unwrap();
        assert_eq!(hits.len(), 2);

        // Single-actor filtered match
        let single = search_latest_docs(&conn, "sqlite 快照", Some("bot:ws-1"), 10).unwrap();
        assert_eq!(single.len(), 1);
        assert_eq!(single[0].snapshot_id, "s2");
    }

    #[test]
    fn inserts_lists_and_marks_harvest_packets() {
        let dir = TempDir::new().unwrap();
        let conn = open_connection(dir.path()).unwrap();

        let p = BotHarvestPacketRow {
            id: "pkt-1".into(),
            actor_id: "bot:ws-1".into(),
            workspace_id: "ws-1".into(),
            project_name: "Codev".into(),
            window_start: "2026-12-18".into(),
            window_end: "2026-12-25".into(),
            payload_json: r#"{"schemaVersion":1}"#.into(),
            status: "pending".into(),
            created_at: 1000,
            digested_at: None,
        };
        insert_harvest_packet(&conn, &p).unwrap();

        let pending = list_harvest_packets(&conn, Some("pending"), 20).unwrap();
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].id, "pkt-1");

        let updated = mark_harvest_packets_status(&conn, &["pkt-1".into()], "digested").unwrap();
        assert_eq!(updated, 1);

        let pending_after = list_harvest_packets(&conn, Some("pending"), 20).unwrap();
        assert!(pending_after.is_empty());
        let digested = list_harvest_packets(&conn, Some("digested"), 20).unwrap();
        assert_eq!(digested.len(), 1);
        assert!(digested[0].digested_at.is_some());
    }
}
