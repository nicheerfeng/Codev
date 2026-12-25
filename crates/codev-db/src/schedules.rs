//! Unified persistent `schedules` table shared by Cron (implemented) and future Heartbeat.
//! Stores job definitions alongside a bounded rolling window of recent run entries so no
//! separate `cron_runs` table is required.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

pub const MAX_RECENT_RUNS: usize = 20;

pub const CREATE_SCHEDULES_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS schedules(
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL DEFAULT 'cron',
    target_kind TEXT NOT NULL,
    target_id TEXT NOT NULL,
    workspace_id TEXT,
    title TEXT NOT NULL,
    payload TEXT NOT NULL,
    schedule_kind TEXT NOT NULL,
    schedule_expr TEXT NOT NULL,
    tz TEXT NOT NULL DEFAULT 'local',
    policy_json TEXT NOT NULL DEFAULT '{}',
    enabled INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'active',
    next_run_at INTEGER,
    last_run_at INTEGER,
    last_status TEXT,
    last_error TEXT,
    run_count INTEGER NOT NULL DEFAULT 0,
    recent_runs_json TEXT NOT NULL DEFAULT '[]',
    created_by TEXT NOT NULL DEFAULT 'human',
    created_at INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_schedules_due
    ON schedules(enabled, status, next_run_at);
CREATE INDEX IF NOT EXISTS idx_schedules_target
    ON schedules(target_kind, target_id, kind);
"#;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SchedulePolicy {
    #[serde(default = "default_misfire")]
    pub misfire: String,
    #[serde(default = "default_overlap")]
    pub overlap: String,
    #[serde(default)]
    #[ts(type = "number | null")]
    pub max_runs: Option<i64>,
    #[serde(default = "default_execution_mode")]
    pub execution_mode: String,
    #[serde(default)]
    pub quiet_suppress: bool,
}

fn default_misfire() -> String {
    "skip".into()
}

fn default_overlap() -> String {
    "skip".into()
}

fn default_execution_mode() -> String {
    "session".into()
}

impl Default for SchedulePolicy {
    fn default() -> Self {
        Self {
            misfire: default_misfire(),
            overlap: default_overlap(),
            max_runs: None,
            execution_mode: default_execution_mode(),
            quiet_suppress: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ScheduleRunEntry {
    #[ts(type = "number")]
    pub at: i64,
    pub status: String,
    pub trigger: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ScheduleRow {
    pub id: String,
    pub kind: String,
    pub target_kind: String,
    pub target_id: String,
    pub workspace_id: Option<String>,
    pub title: String,
    pub payload: String,
    pub schedule_kind: String,
    pub schedule_expr: String,
    pub tz: String,
    pub policy_json: String,
    pub enabled: bool,
    pub status: String,
    #[ts(type = "number | null")]
    pub next_run_at: Option<i64>,
    #[ts(type = "number | null")]
    pub last_run_at: Option<i64>,
    pub last_status: Option<String>,
    pub last_error: Option<String>,
    #[ts(type = "number")]
    pub run_count: i64,
    pub recent_runs_json: String,
    pub created_by: String,
    #[ts(type = "number")]
    pub created_at: i64,
    #[ts(type = "number")]
    pub updated_at: i64,
}

impl ScheduleRow {
    pub fn policy(&self) -> SchedulePolicy {
        serde_json::from_str(&self.policy_json).unwrap_or_default()
    }

    pub fn recent_runs(&self) -> Vec<ScheduleRunEntry> {
        serde_json::from_str(&self.recent_runs_json).unwrap_or_default()
    }
}

fn row_from_sql(row: &rusqlite::Row<'_>) -> rusqlite::Result<ScheduleRow> {
    Ok(ScheduleRow {
        id: row.get(0)?,
        kind: row.get(1)?,
        target_kind: row.get(2)?,
        target_id: row.get(3)?,
        workspace_id: row.get(4)?,
        title: row.get(5)?,
        payload: row.get(6)?,
        schedule_kind: row.get(7)?,
        schedule_expr: row.get(8)?,
        tz: row.get(9)?,
        policy_json: row.get(10)?,
        enabled: row.get::<_, i64>(11)? != 0,
        status: row.get(12)?,
        next_run_at: row.get(13)?,
        last_run_at: row.get(14)?,
        last_status: row.get(15)?,
        last_error: row.get(16)?,
        run_count: row.get(17)?,
        recent_runs_json: row.get(18)?,
        created_by: row.get(19)?,
        created_at: row.get(20)?,
        updated_at: row.get(21)?,
    })
}

const SELECT_COLS: &str = "id, kind, target_kind, target_id, workspace_id, title, payload, schedule_kind, schedule_expr, tz, policy_json, enabled, status, next_run_at, last_run_at, last_status, last_error, run_count, recent_runs_json, created_by, created_at, updated_at";

pub fn insert_schedule(conn: &Connection, row: &ScheduleRow) -> Result<(), String> {
    conn.execute(
        "INSERT INTO schedules(
            id, kind, target_kind, target_id, workspace_id, title, payload,
            schedule_kind, schedule_expr, tz, policy_json, enabled, status,
            next_run_at, last_run_at, last_status, last_error, run_count,
            recent_runs_json, created_by, created_at, updated_at
        ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22)",
        params![
            row.id,
            row.kind,
            row.target_kind,
            row.target_id,
            row.workspace_id,
            row.title,
            row.payload,
            row.schedule_kind,
            row.schedule_expr,
            row.tz,
            row.policy_json,
            if row.enabled { 1 } else { 0 },
            row.status,
            row.next_run_at,
            row.last_run_at,
            row.last_status,
            row.last_error,
            row.run_count,
            row.recent_runs_json,
            row.created_by,
            row.created_at,
            row.updated_at,
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn get_schedule(conn: &Connection, id: &str) -> Result<Option<ScheduleRow>, String> {
    conn.query_row(
        &format!("SELECT {SELECT_COLS} FROM schedules WHERE id = ?1"),
        params![id],
        row_from_sql,
    )
    .optional()
    .map_err(|e| e.to_string())
}

pub fn list_schedules(
    conn: &Connection,
    kind: Option<&str>,
    workspace_id: Option<&str>,
    limit: usize,
) -> Result<Vec<ScheduleRow>, String> {
    let limit_i64 = limit.clamp(1, 500) as i64;
    let mut sql = format!("SELECT {SELECT_COLS} FROM schedules WHERE 1=1");
    let mut bound: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
    if let Some(k) = kind {
        bound.push(Box::new(k.to_string()));
        sql.push_str(&format!(" AND kind = ?{}", bound.len()));
    }
    if let Some(ws) = workspace_id {
        bound.push(Box::new(ws.to_string()));
        sql.push_str(&format!(" AND workspace_id = ?{}", bound.len()));
    }
    bound.push(Box::new(limit_i64));
    sql.push_str(&format!(
        " ORDER BY (enabled AND status = 'active') DESC, COALESCE(next_run_at, 9223372036854775807) ASC, updated_at DESC LIMIT ?{}",
        bound.len()
    ));
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let params_ref: Vec<&dyn rusqlite::ToSql> = bound.iter().map(|b| b.as_ref()).collect();
    let rows = stmt
        .query_map(params_ref.as_slice(), row_from_sql)
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

pub fn list_due_schedules(
    conn: &Connection,
    kind: &str,
    now_ms: i64,
    limit: usize,
) -> Result<Vec<ScheduleRow>, String> {
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {SELECT_COLS} FROM schedules
             WHERE kind = ?1 AND enabled = 1 AND status = 'active'
               AND next_run_at IS NOT NULL AND next_run_at <= ?2
             ORDER BY next_run_at ASC
             LIMIT ?3"
        ))
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![kind, now_ms, limit.clamp(1, 100) as i64], row_from_sql)
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

pub fn next_due_at(conn: &Connection, kind: &str) -> Result<Option<i64>, String> {
    conn.query_row(
        "SELECT MIN(next_run_at) FROM schedules
         WHERE kind = ?1 AND enabled = 1 AND status = 'active' AND next_run_at IS NOT NULL",
        params![kind],
        |r| r.get::<_, Option<i64>>(0),
    )
    .optional()
    .map(Option::flatten)
    .map_err(|e| e.to_string())
}

pub fn update_schedule_state(
    conn: &Connection,
    id: &str,
    enabled: bool,
    status: &str,
    next_run_at: Option<i64>,
    updated_at: i64,
) -> Result<bool, String> {
    let changed = conn
        .execute(
            "UPDATE schedules SET enabled = ?1, status = ?2, next_run_at = ?3, updated_at = ?4 WHERE id = ?5",
            params![if enabled { 1 } else { 0 }, status, next_run_at, updated_at, id],
        )
        .map_err(|e| e.to_string())?;
    Ok(changed > 0)
}

#[allow(clippy::too_many_arguments)]
pub fn record_schedule_run(
    conn: &Connection,
    id: &str,
    entry: ScheduleRunEntry,
    increment_count: bool,
    next_run_at: Option<i64>,
    next_enabled: Option<bool>,
    next_status: Option<&str>,
    updated_at: i64,
) -> Result<Option<ScheduleRow>, String> {
    let Some(mut row) = get_schedule(conn, id)? else {
        return Ok(None);
    };
    let mut runs = row.recent_runs();
    runs.insert(0, entry.clone());
    runs.truncate(MAX_RECENT_RUNS);
    row.recent_runs_json = serde_json::to_string(&runs).map_err(|e| e.to_string())?;
    row.last_run_at = Some(entry.at);
    row.last_status = Some(entry.status.clone());
    row.last_error = entry.error.clone();
    if increment_count {
        row.run_count = row.run_count.saturating_add(1);
    }
    if let Some(nr) = (next_status.is_some() || next_run_at.is_some()).then_some(next_run_at) {
        row.next_run_at = nr;
    }
    if let Some(en) = next_enabled {
        row.enabled = en;
    }
    if let Some(st) = next_status {
        row.status = st.to_string();
    }
    row.updated_at = updated_at;
    conn.execute(
        "UPDATE schedules
         SET enabled = ?1, status = ?2, next_run_at = ?3,
             last_run_at = ?4, last_status = ?5, last_error = ?6,
             run_count = ?7, recent_runs_json = ?8, updated_at = ?9
         WHERE id = ?10",
        params![
            if row.enabled { 1 } else { 0 },
            row.status,
            row.next_run_at,
            row.last_run_at,
            row.last_status,
            row.last_error,
            row.run_count,
            row.recent_runs_json,
            row.updated_at,
            row.id,
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(Some(row))
}

#[allow(clippy::too_many_arguments)]
pub fn update_schedule_definition(
    conn: &Connection,
    id: &str,
    title: &str,
    payload: &str,
    schedule_kind: &str,
    schedule_expr: &str,
    enabled: bool,
    status: &str,
    next_run_at: Option<i64>,
    updated_at: i64,
) -> Result<bool, String> {
    let changed = conn
        .execute(
            "UPDATE schedules
             SET title = ?1, payload = ?2, schedule_kind = ?3, schedule_expr = ?4,
                 enabled = ?5, status = ?6, next_run_at = ?7, updated_at = ?8
             WHERE id = ?9",
            params![
                title,
                payload,
                schedule_kind,
                schedule_expr,
                if enabled { 1 } else { 0 },
                status,
                next_run_at,
                updated_at,
                id,
            ],
        )
        .map_err(|e| e.to_string())?;
    Ok(changed > 0)
}

pub fn update_schedule_payload(
    conn: &Connection,
    id: &str,
    payload: &str,
    updated_at: i64,
) -> Result<bool, String> {
    let changed = conn
        .execute(
            "UPDATE schedules SET payload = ?1, updated_at = ?2 WHERE id = ?3",
            params![payload, updated_at, id],
        )
        .map_err(|e| e.to_string())?;
    Ok(changed > 0)
}

pub fn delete_schedule(conn: &Connection, id: &str) -> Result<bool, String> {
    let changed = conn
        .execute("DELETE FROM schedules WHERE id = ?1", params![id])
        .map_err(|e| e.to_string())?;
    Ok(changed > 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn sample(id: &str, next: Option<i64>) -> ScheduleRow {
        ScheduleRow {
            id: id.into(),
            kind: "cron".into(),
            target_kind: "inbox".into(),
            target_id: "human".into(),
            workspace_id: None,
            title: "提醒".into(),
            payload: "喝水".into(),
            schedule_kind: "every".into(),
            schedule_expr: "5m".into(),
            tz: "local".into(),
            policy_json: "{}".into(),
            enabled: true,
            status: "active".into(),
            next_run_at: next,
            last_run_at: None,
            last_status: None,
            last_error: None,
            run_count: 0,
            recent_runs_json: "[]".into(),
            created_by: "human".into(),
            created_at: 100,
            updated_at: 100,
        }
    }

    #[test]
    fn crud_due_and_rolling_recent_runs() {
        let dir = TempDir::new().unwrap();
        let conn = crate::open_connection(dir.path()).unwrap();
        insert_schedule(&conn, &sample("s1", Some(1000))).unwrap();
        insert_schedule(&conn, &sample("s2", Some(5000))).unwrap();

        let due = list_due_schedules(&conn, "cron", 2000, 10).unwrap();
        assert_eq!(due.len(), 1);
        assert_eq!(due[0].id, "s1");
        assert_eq!(next_due_at(&conn, "cron").unwrap(), Some(1000));

        for i in 0..25 {
            record_schedule_run(
                &conn,
                "s1",
                ScheduleRunEntry {
                    at: 2000 + i,
                    status: "ok".into(),
                    trigger: "schedule".into(),
                    summary: Some(format!("run {i}")),
                    error: None,
                },
                true,
                Some(3000 + i),
                None,
                None,
                2000 + i,
            )
            .unwrap();
        }
        let updated = get_schedule(&conn, "s1").unwrap().unwrap();
        assert_eq!(updated.run_count, 25);
        let runs = updated.recent_runs();
        assert_eq!(runs.len(), MAX_RECENT_RUNS);
        assert_eq!(runs[0].summary.as_deref(), Some("run 24"));

        assert!(update_schedule_state(&conn, "s1", false, "paused", None, 4000).unwrap());
        assert_eq!(next_due_at(&conn, "cron").unwrap(), Some(5000));
        assert!(delete_schedule(&conn, "s2").unwrap());
        assert!(get_schedule(&conn, "s2").unwrap().is_none());
    }
}
