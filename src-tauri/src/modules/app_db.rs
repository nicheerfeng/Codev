//! Unified Codev SQLite store (`codev.sqlite3`) for notepad, UI state cache, and shell history.
//! Includes redundant readable keys/columns alongside primary keys for durability and direct inspection.

use rusqlite::params;
use codev_db::inspect::{DbOverview, DbRowsPage, DbSqlResult};
use codev_db::notepad::{self, NotepadSnapshot};
use codev_db::SharedDb;
#[cfg(test)]
use serde_json::json;
use serde_json::Value;
use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn infer_ui_category(key: &str) -> String {
    let trimmed = key.strip_prefix("codev.").unwrap_or(key);
    let head = trimmed.split(['.', ':']).next().unwrap_or("general");
    if head.is_empty() {
        "general".into()
    } else {
        head.chars().take(48).collect()
    }
}

pub struct AppDb {
    db: SharedDb,
}

impl AppDb {
    pub fn open(directory: &Path) -> Result<Self, String> {
        Ok(Self {
            db: SharedDb::open(directory)?,
        })
    }

    pub fn shared_db(&self) -> SharedDb {
        self.db.clone()
    }

    fn meta(&self, key: &str) -> Option<String> {
        self.db
            .with_conn(|conn| {
                conn.query_row(
                    "SELECT meta_value FROM app_cache_meta WHERE meta_key=?1",
                    [key],
                    |r| r.get::<_, String>(0),
                )
                .map_err(|e| e.to_string())
            })
            .ok()
    }

    fn set_meta(&self, key: &str, value: &str) -> Result<(), String> {
        self.db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO app_cache_meta(meta_key, meta_value, updated_at)
                 VALUES (?1, ?2, ?3)
                 ON CONFLICT(meta_key) DO UPDATE SET meta_value=excluded.meta_value, updated_at=excluded.updated_at",
                params![key, value, now_ms()],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })
    }

    fn load_notepad(&mut self) -> Result<NotepadSnapshot, String> {
        let dir = self.db.data_dir().to_path_buf();
        self.db.with_conn(|conn| notepad::load_notepad(conn, &dir))
    }

    fn save_notepad(&mut self, pad: &NotepadSnapshot) -> Result<u32, String> {
        self.db.with_conn(|conn| notepad::save_notepad(conn, pad))
    }

    pub fn load_ui_all(&mut self) -> Result<HashMap<String, String>, String> {
        self.maybe_migrate_legacy_ui_state()?;
        self.db.with_conn(|conn| {
            let mut stmt = conn
                .prepare("SELECT key, value FROM ui_state_kv")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                .map_err(|e| e.to_string())?;
            let mut out = HashMap::new();
            for row in rows {
                let (k, v) = row.map_err(|e| e.to_string())?;
                out.insert(k, v);
            }
            Ok(out)
        })
    }

    pub fn set_ui(&self, key: &str, value: &str) -> Result<(), String> {
        let category = infer_ui_category(key);
        let value_len = value.len() as i64;
        self.db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO ui_state_kv(key, value, category, value_len, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(key) DO UPDATE SET
                     value=excluded.value,
                     category=excluded.category,
                     value_len=excluded.value_len,
                     updated_at=excluded.updated_at",
                params![key, value, category, value_len, now_ms()],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })
    }

    fn maybe_migrate_legacy_ui_state(&mut self) -> Result<(), String> {
        if self.meta("legacy_ui_state_imported").is_some() {
            return Ok(());
        }
        let count: i64 = self
            .db
            .with_conn(|conn| {
                Ok(conn
                    .query_row("SELECT COUNT(*) FROM ui_state_kv", [], |r| r.get(0))
                    .unwrap_or(0))
            })
            .unwrap_or(0);
        if count > 0 {
            self.set_meta("legacy_ui_state_imported", "skipped_existing")?;
            return Ok(());
        }
        let legacy_path = self.db.data_dir().join("codev-ui-state.json");
        if let Ok(raw) = std::fs::read_to_string(&legacy_path) {
            if let Ok(Value::Object(map)) = serde_json::from_str::<Value>(&raw) {
                for (k, v) in map {
                    if let Some(s) = v.as_str() {
                        let _ = self.set_ui(&k, s);
                    }
                }
            }
        }
        self.set_meta("legacy_ui_state_imported", "done")?;
        Ok(())
    }
}

#[derive(Default)]
pub struct AppDbState {
    inner: Mutex<Option<AppDb>>,
}

impl AppDbState {
    pub fn init_dir(&self, dir: &Path) -> Result<(), String> {
        let mut guard = self.inner.lock().map_err(|e| e.to_string())?;
        if guard.is_none() {
            *guard = Some(AppDb::open(dir)?);
        }
        Ok(())
    }

    pub fn with_db<T>(
        &self,
        app: &AppHandle,
        f: impl FnOnce(&mut AppDb) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut guard = self.inner.lock().map_err(|e| e.to_string())?;
        if guard.is_none() {
            let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
            *guard = Some(AppDb::open(&dir)?);
        }
        let db = guard.as_mut().ok_or("数据库未初始化")?;
        f(db)
    }

    pub fn shared_db(&self, app: &AppHandle) -> Result<SharedDb, String> {
        self.with_db(app, |db| Ok(db.shared_db()))
    }

    pub fn with_opened_db<T>(&self, f: impl FnOnce(&mut AppDb) -> Result<T, String>) -> Option<T> {
        let mut guard = self.inner.lock().ok()?;
        let db = guard.as_mut()?;
        f(db).ok()
    }
}

#[tauri::command]
pub async fn app_db_notepad_load(app: AppHandle) -> Result<NotepadSnapshot, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppDbState>();
        state.with_db(&app, AppDb::load_notepad)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn app_db_notepad_save(
    app: AppHandle,
    pad: NotepadSnapshot,
) -> Result<u32, String> {
    let app_clone = app.clone();
    let revision = tauri::async_runtime::spawn_blocking(move || {
        let state = app_clone.state::<AppDbState>();
        state.with_db(&app_clone, |db| db.save_notepad(&pad))
    })
    .await
    .map_err(|e| e.to_string())??;
    if let Some(host) = app.state::<super::agent_host::AgentHostState>().core() {
        host.notepad_changed(revision);
    }
    Ok(revision)
}

#[tauri::command]
pub async fn app_db_ui_load_all(app: AppHandle) -> Result<HashMap<String, String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppDbState>();
        state.with_db(&app, |db| db.load_ui_all())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn app_db_ui_set(app: AppHandle, key: String, value: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppDbState>();
        state.with_db(&app, |db| db.set_ui(&key, &value))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn app_db_inspect_overview(
    app: AppHandle,
    state: tauri::State<'_, AppDbState>,
) -> Result<DbOverview, String> {
    let db_path = state.with_db(&app, |db| Ok(db.shared_db().db_path()))?;
    tauri::async_runtime::spawn_blocking(move || codev_db::inspect::inspect_overview(&db_path))
        .await
        .map_err(|e| format!("数据库概览任务失败: {e}"))?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn app_db_inspect_table(
    app: AppHandle,
    state: tauri::State<'_, AppDbState>,
    table: String,
    search: Option<String>,
    sort_by: Option<String>,
    sort_desc: Option<bool>,
    limit: Option<usize>,
    offset: Option<usize>,
) -> Result<DbRowsPage, String> {
    let db_path = state.with_db(&app, |db| Ok(db.shared_db().db_path()))?;
    tauri::async_runtime::spawn_blocking(move || {
        codev_db::inspect::inspect_table_rows(
            &db_path,
            &table,
            search.as_deref(),
            sort_by.as_deref(),
            sort_desc.unwrap_or(false),
            limit.unwrap_or(100),
            offset.unwrap_or(0),
        )
    })
    .await
    .map_err(|e| format!("数据库表查询任务失败: {e}"))?
}

#[tauri::command]
pub async fn app_db_inspect_sql(
    app: AppHandle,
    state: tauri::State<'_, AppDbState>,
    sql: String,
    max_rows: Option<usize>,
) -> Result<DbSqlResult, String> {
    let db_path = state.with_db(&app, |db| Ok(db.shared_db().db_path()))?;
    tauri::async_runtime::spawn_blocking(move || {
        codev_db::inspect::run_readonly_sql(&db_path, &sql, max_rows.unwrap_or(200))
    })
    .await
    .map_err(|e| format!("只读 SQL 查询任务失败: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn notepad_and_ui_migrate_legacy_json_with_redundant_keys() {
        let dir = TempDir::new().unwrap();
        std::fs::write(
            dir.path().join("codev-notepad.json"),
            serde_json::to_string(&json!({
                "notepad": {
                    "projects": [
                        {
                            "id": "tmp",
                            "name": "临时记录",
                            "locked": true,
                            "items": [{"id": "n1", "text": "查日志", "done": false}]
                        },
                        {
                            "id": "p2",
                            "name": "Codev",
                            "items": [{"id": "n2", "text": "SQLite 持久化", "done": true}]
                        }
                    ]
                }
            }))
            .unwrap(),
        )
        .unwrap();
        std::fs::write(
            dir.path().join("codev-ui-state.json"),
            serde_json::to_string(&json!({
                "codev.sidebar.width": "320",
                "codev.dock.order": "[\"pi\",\"terminal\"]"
            }))
            .unwrap(),
        )
        .unwrap();

        let mut db = AppDb::open(dir.path()).unwrap();
        let pad = db.load_notepad().unwrap();
        assert_eq!(pad.projects.len(), 2);
        assert_eq!(pad.projects[0].name, "临时记录");
        assert!(pad.projects[0].locked);
        assert_eq!(pad.projects[1].items[0].text, "SQLite 持久化");

        // Verify redundant project_name column stored cleanly
        let redundant_name: String = db
            .db
            .with_conn(|conn| {
                conn.query_row(
                    "SELECT project_name FROM notepad_items WHERE id='n2'",
                    [],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())
            })
            .unwrap();
        assert_eq!(redundant_name, "Codev");

        let ui = db.load_ui_all().unwrap();
        assert_eq!(
            ui.get("codev.sidebar.width").map(String::as_str),
            Some("320")
        );
        let cat: String = db
            .db
            .with_conn(|conn| {
                conn.query_row(
                    "SELECT category FROM ui_state_kv WHERE key='codev.dock.order'",
                    [],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())
            })
            .unwrap();
        assert_eq!(cat, "dock");
    }
}
