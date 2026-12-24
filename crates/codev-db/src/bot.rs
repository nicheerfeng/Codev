//! Persistent storage for Codev Bot stewards (`agent_actors`), zero-wake shared blackboard
//! (`bot_blackboard`), and tiered human decision inbox (`freedom_inbox`).

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::time::{SystemTime, UNIX_EPOCH};

pub const CREATE_BOT_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS agent_actors(
    id TEXT PRIMARY KEY,
    role TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    display_name TEXT NOT NULL,
    custom_name INTEGER NOT NULL DEFAULT 0,
    avatar TEXT NOT NULL DEFAULT 'orbit',
    home_dir TEXT NOT NULL,
    active_session_id TEXT NOT NULL,
    preferred_harness TEXT,
    preferred_model TEXT,
    rotation_epoch INTEGER NOT NULL DEFAULT 1,
    config_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_actors_chief
    ON agent_actors(role) WHERE role = 'chief';
CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_actors_project_ws
    ON agent_actors(workspace_id) WHERE role = 'project';
CREATE INDEX IF NOT EXISTS idx_agent_actors_session
    ON agent_actors(active_session_id);

CREATE TABLE IF NOT EXISTS bot_blackboard(
    id TEXT PRIMARY KEY,
    author_actor_id TEXT NOT NULL,
    author_name TEXT NOT NULL,
    workspace_id TEXT,
    kind TEXT NOT NULL,
    content TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    flag_reason TEXT,
    resolved_by TEXT,
    created_at INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_bot_blackboard_status_time
    ON bot_blackboard(status, created_at DESC);

CREATE TABLE IF NOT EXISTS freedom_inbox(
    id TEXT PRIMARY KEY,
    actor_id TEXT NOT NULL,
    actor_name TEXT NOT NULL,
    session_id TEXT,
    request_id TEXT,
    severity TEXT NOT NULL,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    summary TEXT NOT NULL,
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

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn default_config_json() -> String {
    "{}".into()
}

/// Per-Bot overrides persisted in `agent_actors.config_json` (`None` inherits global defaults).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BotActorConfig {
    pub auto_handoff: Option<bool>,
    pub handoff_threshold_percent: Option<u8>,
    pub heartbeat_interval_mins: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotActorRow {
    pub id: String,
    pub role: String,
    pub workspace_id: String,
    pub display_name: String,
    pub custom_name: bool,
    pub avatar: String,
    pub home_dir: String,
    pub active_session_id: String,
    pub preferred_harness: Option<String>,
    pub preferred_model: Option<String>,
    pub rotation_epoch: i64,
    #[serde(default = "default_config_json")]
    pub config_json: String,
    pub created_at: i64,
    pub updated_at: i64,
}

impl BotActorRow {
    pub fn parsed_config(&self) -> BotActorConfig {
        serde_json::from_str(&self.config_json).unwrap_or_default()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlackboardRow {
    pub id: String,
    pub author_actor_id: String,
    pub author_name: String,
    pub workspace_id: Option<String>,
    pub kind: String,
    pub content: String,
    pub status: String,
    pub flag_reason: Option<String>,
    pub resolved_by: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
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
    pub created_at: i64,
    pub resolved_at: Option<i64>,
}

fn map_actor(row: &rusqlite::Row<'_>) -> rusqlite::Result<BotActorRow> {
    Ok(BotActorRow {
        id: row.get(0)?,
        role: row.get(1)?,
        workspace_id: row.get(2)?,
        display_name: row.get(3)?,
        custom_name: row.get::<_, i64>(4)? != 0,
        avatar: row.get(5)?,
        home_dir: row.get(6)?,
        active_session_id: row.get(7)?,
        preferred_harness: row.get(8)?,
        preferred_model: row.get(9)?,
        rotation_epoch: row.get(10)?,
        config_json: row.get::<_, Option<String>>(11)?.unwrap_or_else(default_config_json),
        created_at: row.get(12)?,
        updated_at: row.get(13)?,
    })
}

fn map_blackboard(row: &rusqlite::Row<'_>) -> rusqlite::Result<BlackboardRow> {
    Ok(BlackboardRow {
        id: row.get(0)?,
        author_actor_id: row.get(1)?,
        author_name: row.get(2)?,
        workspace_id: row.get(3)?,
        kind: row.get(4)?,
        content: row.get(5)?,
        status: row.get(6)?,
        flag_reason: row.get(7)?,
        resolved_by: row.get(8)?,
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
    })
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

pub fn list_actors(conn: &Connection) -> Result<Vec<BotActorRow>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, role, workspace_id, display_name, custom_name, avatar, home_dir,
                    active_session_id, preferred_harness, preferred_model, rotation_epoch,
                    config_json, created_at, updated_at
             FROM agent_actors
             ORDER BY CASE role WHEN 'chief' THEN 0 ELSE 1 END, display_name ASC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], map_actor)
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

pub fn find_actor_by_session(
    conn: &Connection,
    session_id: &str,
) -> Result<Option<BotActorRow>, String> {
    conn.query_row(
        "SELECT id, role, workspace_id, display_name, custom_name, avatar, home_dir,
                active_session_id, preferred_harness, preferred_model, rotation_epoch,
                config_json, created_at, updated_at
         FROM agent_actors WHERE active_session_id = ?1 LIMIT 1",
        params![session_id],
        map_actor,
    )
    .optional()
    .map_err(|e| e.to_string())
}

pub fn upsert_actor(conn: &Connection, actor: &BotActorRow) -> Result<(), String> {
    let config_json = if actor.config_json.trim().is_empty() {
        default_config_json()
    } else {
        actor.config_json.clone()
    };
    conn.execute(
        "INSERT INTO agent_actors(
             id, role, workspace_id, display_name, custom_name, avatar, home_dir,
             active_session_id, preferred_harness, preferred_model, rotation_epoch,
             config_json, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
         ON CONFLICT(id) DO UPDATE SET
             role = excluded.role,
             workspace_id = excluded.workspace_id,
             display_name = excluded.display_name,
             custom_name = excluded.custom_name,
             avatar = excluded.avatar,
             home_dir = excluded.home_dir,
             active_session_id = excluded.active_session_id,
             preferred_harness = excluded.preferred_harness,
             preferred_model = excluded.preferred_model,
             rotation_epoch = excluded.rotation_epoch,
             config_json = excluded.config_json,
             updated_at = excluded.updated_at",
        params![
            actor.id,
            actor.role,
            actor.workspace_id,
            actor.display_name,
            if actor.custom_name { 1i64 } else { 0i64 },
            actor.avatar,
            actor.home_dir,
            actor.active_session_id,
            actor.preferred_harness,
            actor.preferred_model,
            actor.rotation_epoch,
            config_json,
            actor.created_at,
            actor.updated_at,
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn delete_actor(conn: &Connection, actor_id: &str) -> Result<usize, String> {
    conn.execute("DELETE FROM agent_actors WHERE id = ?1", params![actor_id])
        .map_err(|e| e.to_string())
}

pub fn list_blackboard(conn: &Connection, limit: usize) -> Result<Vec<BlackboardRow>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, author_actor_id, author_name, workspace_id, kind, content,
                    status, flag_reason, resolved_by, created_at, updated_at
             FROM bot_blackboard
             ORDER BY created_at DESC
             LIMIT ?1",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![limit.clamp(1, 500) as i64], map_blackboard)
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

pub fn insert_blackboard(conn: &Connection, entry: &BlackboardRow) -> Result<(), String> {
    conn.execute(
        "INSERT INTO bot_blackboard(
             id, author_actor_id, author_name, workspace_id, kind, content,
             status, flag_reason, resolved_by, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        params![
            entry.id,
            entry.author_actor_id,
            entry.author_name,
            entry.workspace_id,
            entry.kind,
            entry.content,
            entry.status,
            entry.flag_reason,
            entry.resolved_by,
            entry.created_at,
            entry.updated_at,
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn flag_blackboard(
    conn: &Connection,
    entry_id: &str,
    actor_id: &str,
    is_privileged: bool,
    reason: &str,
) -> Result<bool, String> {
    let author: Option<String> = conn
        .query_row(
            "SELECT author_actor_id FROM bot_blackboard WHERE id = ?1",
            params![entry_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some(author) = author else {
        return Err("白板条目不存在".into());
    };
    if !is_privileged && author != actor_id {
        return Err("项目 Bot 仅可标记本人写入的白板条目".into());
    }
    let changed = conn
        .execute(
            "UPDATE bot_blackboard
             SET status = 'flagged', flag_reason = ?2, updated_at = ?3
             WHERE id = ?1",
            params![entry_id, reason, now_ms()],
        )
        .map_err(|e| e.to_string())?;
    Ok(changed > 0)
}

pub fn govern_blackboard(
    conn: &Connection,
    entry_id: &str,
    action: &str,
    resolved_by: &str,
) -> Result<bool, String> {
    let next_status = match action {
        "resolve" => "resolved",
        "purge" => "purged",
        _ => return Err("无效的治理动作（仅支持 resolve / purge）".into()),
    };
    let changed = conn
        .execute(
            "UPDATE bot_blackboard
             SET status = ?2, resolved_by = ?3, updated_at = ?4
             WHERE id = ?1",
            params![entry_id, next_status, resolved_by, now_ms()],
        )
        .map_err(|e| e.to_string())?;
    Ok(changed > 0)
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::open_connection;
    use tempfile::TempDir;

    fn sample_actor(id: &str, role: &str, ws: &str, session: &str) -> BotActorRow {
        BotActorRow {
            id: id.into(),
            role: role.into(),
            workspace_id: ws.into(),
            display_name: format!("{ws}-bot"),
            custom_name: false,
            avatar: "orbit".into(),
            home_dir: "/tmp/bot".into(),
            active_session_id: session.into(),
            preferred_harness: Some("pi-rust".into()),
            preferred_model: None,
            rotation_epoch: 1,
            config_json: "{}".into(),
            created_at: 100,
            updated_at: 100,
        }
    }

    #[test]
    fn enforces_unique_chief_and_project_per_workspace() {
        let dir = TempDir::new().unwrap();
        let conn = open_connection(dir.path()).unwrap();
        upsert_actor(&conn, &sample_actor("bot:chief", "chief", "chat", "s1")).unwrap();
        assert!(upsert_actor(&conn, &sample_actor("bot:chief2", "chief", "chat2", "s2")).is_err());

        upsert_actor(&conn, &sample_actor("bot:ws1", "project", "ws1", "s3")).unwrap();
        assert!(upsert_actor(&conn, &sample_actor("bot:ws1-dup", "project", "ws1", "s4")).is_err());
        assert_eq!(list_actors(&conn).unwrap().len(), 2);
        assert!(find_actor_by_session(&conn, "s3").unwrap().is_some());
    }

    #[test]
    fn persists_per_bot_config_json() {
        let dir = TempDir::new().unwrap();
        let conn = open_connection(dir.path()).unwrap();
        let mut actor = sample_actor("bot:ws1", "project", "ws1", "s1");
        actor.config_json = serde_json::to_string(&BotActorConfig {
            auto_handoff: Some(false),
            handoff_threshold_percent: Some(85),
            heartbeat_interval_mins: Some(30),
        })
        .unwrap();
        upsert_actor(&conn, &actor).unwrap();
        let loaded = find_actor_by_session(&conn, "s1").unwrap().unwrap();
        assert_eq!(
            loaded.parsed_config(),
            BotActorConfig {
                auto_handoff: Some(false),
                handoff_threshold_percent: Some(85),
                heartbeat_interval_mins: Some(30),
            }
        );
    }

    #[test]
    fn governs_blackboard_and_coalesces_inbox() {
        let dir = TempDir::new().unwrap();
        let conn = open_connection(dir.path()).unwrap();
        let entry = BlackboardRow {
            id: "bb-1".into(),
            author_actor_id: "bot:ws1".into(),
            author_name: "ws1-bot".into(),
            workspace_id: Some("ws1".into()),
            kind: "note".into(),
            content: "hello".into(),
            status: "active".into(),
            flag_reason: None,
            resolved_by: None,
            created_at: 1,
            updated_at: 1,
        };
        insert_blackboard(&conn, &entry).unwrap();
        assert!(flag_blackboard(&conn, "bb-1", "bot:ws2", false, "nope").is_err());
        assert!(flag_blackboard(&conn, "bb-1", "bot:ws1", false, "typo").unwrap());
        assert!(govern_blackboard(&conn, "bb-1", "purge", "总管家").unwrap());
        assert_eq!(list_blackboard(&conn, 10).unwrap()[0].status, "purged");

        let item = FreedomInboxRow {
            id: "in-1".into(),
            actor_id: "bot:chief".into(),
            actor_name: "总管家".into(),
            session_id: Some("s1".into()),
            request_id: Some("req-1".into()),
            severity: "needs_you".into(),
            kind: "approval".into(),
            title: "Approve".into(),
            summary: "cmd".into(),
            options_json: None,
            status: "open".into(),
            answer: None,
            created_at: 1000,
            resolved_at: None,
        };
        insert_or_coalesce_inbox(&conn, &item).unwrap();
        let mut dup = item.clone();
        dup.id = "in-2".into();
        let kept = insert_or_coalesce_inbox(&conn, &dup).unwrap();
        assert_eq!(kept.id, "in-1");
        assert_eq!(resolve_inbox_by_request(&conn, "req-1", "allow").unwrap(), 1);
    }
}
