//! Shared desktop IPC and remote RPC storage for the same structured notebook.
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};
use std::path::Path;
use ts_rs::TS;

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
pub struct NoteItemRecord {
    pub id: String,
    pub text: String,
    #[serde(default)]
    pub done: bool,
    #[serde(default)]
    #[ts(type = "number")]
    pub created_at: i64,
    #[serde(default)]
    #[ts(type = "number")]
    pub updated_at: i64,
    #[ts(type = "number | null")]
    pub done_at: Option<i64>,
    #[ts(type = "number | null")]
    pub deleted_at: Option<i64>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
pub struct NoteProjectRecord {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub locked: bool,
    #[serde(default)]
    pub collapsed: bool,
    #[serde(default)]
    pub done_collapsed: bool,
    #[serde(default)]
    #[ts(type = "number")]
    pub created_at: i64,
    #[serde(default)]
    #[ts(type = "number")]
    pub updated_at: i64,
    #[ts(type = "number | null")]
    pub deleted_at: Option<i64>,
    pub items: Vec<NoteItemRecord>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
pub struct NotepadSnapshot {
    pub revision: u32,
    pub projects: Vec<NoteProjectRecord>,
    #[serde(default)]
    pub read_only: bool,
}

#[derive(Serialize, TS)]
pub struct NotepadChanged {
    pub revision: u32,
}

fn revision(conn: &Connection) -> Result<Option<u32>, String> {
    conn.query_row("SELECT CAST(meta_value AS INTEGER) FROM app_cache_meta WHERE meta_key='notepad_revision'", [], |r| r.get(0))
        .optional().map_err(|e| e.to_string())
}

// Never replace existing desktop rows with the old standalone Host text value.
fn migrate(conn: &mut Connection, dir: &Path) -> Result<(), String> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e| e.to_string())?;
    if revision(&tx)?.is_some() { return Ok(()); }
    let empty: bool = tx.query_row("SELECT NOT EXISTS(SELECT 1 FROM notepad_projects)", [], |r| r.get(0)).map_err(|e| e.to_string())?;
    if empty {
        let imported: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM app_cache_meta WHERE meta_key='legacy_notepad_imported')", [], |r| r.get(0)).map_err(|e| e.to_string())?;
        let mut projects = Vec::new();
        if !imported {
            if let Ok(raw) = std::fs::read_to_string(dir.join("codev-notepad.json")) {
                if let Ok(value) = serde_json::from_str::<Value>(&raw) {
                    let pad = value.get("notepad").unwrap_or(&value);
                    projects = serde_json::from_value(pad["projects"].clone()).unwrap_or_default();
                }
            }
        }
        if projects.is_empty() {
            let text: Option<String> = tx.query_row("SELECT value FROM ui_state_kv WHERE key='host:notepad'", [], |r| r.get(0)).optional().map_err(|e| e.to_string())?;
            if let Some(text) = text.filter(|s| !s.trim().is_empty()) {
                projects.push(NoteProjectRecord { id: "tmp".into(), name: "tmp".into(), locked: true,
                    items: vec![NoteItemRecord { id: "legacy-host".into(), text, ..Default::default() }], ..Default::default() });
            }
        }
        if !projects.is_empty() { save_rows(&tx, &projects)?; }
    }
    tx.execute("INSERT INTO app_cache_meta(meta_key, meta_value, updated_at) VALUES ('notepad_revision','0',?1)", [now_ms()]).map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())
}

pub fn load_notepad(conn: &mut Connection, dir: &Path) -> Result<NotepadSnapshot, String> {
    if revision(conn)?.is_none() { migrate(conn, dir)?; }
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let revision = revision(&tx)?.ok_or("缺少记事本版本")?;
    let mut proj_stmt = tx
        .prepare(
            "SELECT id, name, locked, collapsed, done_collapsed, created_at, updated_at, deleted_at
             FROM notepad_projects ORDER BY sort_order ASC",
        )
        .map_err(|e| e.to_string())?;
    let mut projects: Vec<NoteProjectRecord> = proj_stmt
        .query_map([], |r| {
            Ok(NoteProjectRecord {
                id: r.get(0)?,
                name: r.get(1)?,
                locked: r.get::<_, i64>(2)? != 0,
                collapsed: r.get::<_, i64>(3)? != 0,
                done_collapsed: r.get::<_, i64>(4)? != 0,
                created_at: r.get::<_, i64>(5)?,
                updated_at: r.get::<_, i64>(6)?,
                deleted_at: r.get::<_, Option<i64>>(7)?,
                items: Vec::new(),
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    if !projects.is_empty() {
        let mut item_stmt = tx
            .prepare(
                "SELECT id, project_id, text, done, created_at, updated_at, done_at, deleted_at
                 FROM notepad_items ORDER BY sort_order ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = item_stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(1)?,
                    NoteItemRecord {
                        id: r.get(0)?,
                        text: r.get(2)?,
                        done: r.get::<_, i64>(3)? != 0,
                        created_at: r.get::<_, i64>(4)?,
                        updated_at: r.get::<_, i64>(5)?,
                        done_at: r.get::<_, Option<i64>>(6)?,
                        deleted_at: r.get::<_, Option<i64>>(7)?,
                    },
                ))
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;

        let mut by_project: HashMap<String, Vec<NoteItemRecord>> = HashMap::new();
        for (project_id, item) in rows {
            by_project.entry(project_id).or_default().push(item);
        }
        for project in &mut projects {
            if let Some(items) = by_project.remove(&project.id) {
                project.items = items;
            }
        }
    }
    Ok(NotepadSnapshot { projects, revision, read_only: false })
}

pub fn save_notepad(conn: &mut Connection, pad: &NotepadSnapshot) -> Result<u32, String> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e| e.to_string())?;
    let updated = tx.execute("UPDATE app_cache_meta SET meta_value=meta_value+1, updated_at=?1 WHERE meta_key='notepad_revision' AND meta_value=?2", params![now_ms(), pad.revision.to_string()]).map_err(|e| e.to_string())?;
    if updated == 0 { return Err("记事本版本冲突".into()); }
    save_rows(&tx, &pad.projects)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(pad.revision + 1)
}

fn save_rows(tx: &rusqlite::Transaction<'_>, projects: &[NoteProjectRecord]) -> Result<(), String> {
    let ts = now_ms();
    let mut keep_project_ids: std::collections::HashSet<String> =
        std::collections::HashSet::new();
    let mut keep_item_ids: std::collections::HashSet<String> = std::collections::HashSet::new();

    for (p_idx, project) in projects.iter().enumerate() {
        keep_project_ids.insert(project.id.clone());
        let created_at = if project.created_at > 0 {
            project.created_at
        } else {
            ts
        };
        let updated_at = if project.updated_at > 0 {
            project.updated_at
        } else {
            ts
        };
        tx.execute(
            "INSERT INTO notepad_projects(
                 id, name, locked, collapsed, done_collapsed, sort_order, created_at, updated_at, deleted_at
             )
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT(id) DO UPDATE SET
                 name=excluded.name,
                 locked=excluded.locked,
                 collapsed=excluded.collapsed,
                 done_collapsed=excluded.done_collapsed,
                 sort_order=excluded.sort_order,
                 updated_at=excluded.updated_at,
                 deleted_at=excluded.deleted_at",
            params![
                project.id,
                project.name,
                if project.locked { 1 } else { 0 },
                if project.collapsed { 1 } else { 0 },
                if project.done_collapsed { 1 } else { 0 },
                p_idx as i64,
                created_at,
                updated_at,
                project.deleted_at
            ],
        )
        .map_err(|e| e.to_string())?;

        for (i_idx, item) in project.items.iter().enumerate() {
            keep_item_ids.insert(item.id.clone());
            let item_created = if item.created_at > 0 {
                item.created_at
            } else {
                ts
            };
            let item_updated = if item.updated_at > 0 {
                item.updated_at
            } else {
                ts
            };
            tx.execute(
                "INSERT INTO notepad_items(
                     id, project_id, project_name, text, done, sort_order, created_at, updated_at, done_at, deleted_at
                 )
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                 ON CONFLICT(id) DO UPDATE SET
                     project_id=excluded.project_id,
                     project_name=excluded.project_name,
                     text=excluded.text,
                     done=excluded.done,
                     sort_order=excluded.sort_order,
                     updated_at=excluded.updated_at,
                     done_at=excluded.done_at,
                     deleted_at=excluded.deleted_at",
                params![
                    item.id,
                    project.id,
                    project.name,
                    item.text,
                    if item.done { 1 } else { 0 },
                    i_idx as i64,
                    item_created,
                    item_updated,
                    item.done_at,
                    item.deleted_at
                ],
            )
            .map_err(|e| e.to_string())?;
        }
    }

    // Remove only records explicitly purged from the payload (e.g., emptying trash).
    let existing_items: Vec<String> = {
        let mut stmt = tx
            .prepare("SELECT id FROM notepad_items")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        rows.filter_map(Result::ok).collect()
    };
    for id in existing_items {
        if !keep_item_ids.contains(&id) {
            tx.execute("DELETE FROM notepad_items WHERE id=?1", [id])
                .map_err(|e| e.to_string())?;
        }
    }

    let existing_projects: Vec<String> = {
        let mut stmt = tx
            .prepare("SELECT id FROM notepad_projects")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        rows.filter_map(Result::ok).collect()
    };
    for id in existing_projects {
        if !keep_project_ids.contains(&id) {
            tx.execute("DELETE FROM notepad_projects WHERE id=?1", [id])
                .map_err(|e| e.to_string())?;
        }
    }

    Ok(())
}

