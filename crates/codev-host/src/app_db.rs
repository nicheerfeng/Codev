//! Host-authoritative persistent state (notepad & workspace organization) backed by `codev-db`.

use std::path::Path;
use std::sync::Mutex;

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

pub struct HostAppDb {
    conn: Mutex<Connection>,
}

impl HostAppDb {
    pub fn open_in(dir: &Path) -> Result<Self, String> {
        let conn = codev_db::open_connection(dir)?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    pub fn load_notepad(&self) -> Result<String, String> {
        let conn = self.conn.lock().expect("host app_db poisoned");
        let content: Option<String> = conn
            .query_row(
                "SELECT value FROM ui_state_kv WHERE key = 'host:notepad'",
                [],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        Ok(content.unwrap_or_default())
    }

    pub fn save_notepad(&self, content: &str) -> Result<(), String> {
        let conn = self.conn.lock().expect("host app_db poisoned");
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        conn.execute(
            "INSERT INTO ui_state_kv(key, value, category, value_len, updated_at)
             VALUES('host:notepad', ?1, 'host', ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET
                value = excluded.value,
                value_len = excluded.value_len,
                updated_at = excluded.updated_at",
            params![content, content.len() as i64, now],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_ui_value(&self, key: &str) -> Result<Option<Value>, String> {
        let conn = self.conn.lock().expect("host app_db poisoned");
        let raw: Option<String> = conn
            .query_row(
                "SELECT value FROM ui_state_kv WHERE key = ?1",
                params![key],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        match raw {
            Some(text) => serde_json::from_str(&text)
                .map(Some)
                .map_err(|e| e.to_string()),
            None => Ok(None),
        }
    }

    pub fn set_ui_value(&self, key: &str, value: &Value) -> Result<(), String> {
        let conn = self.conn.lock().expect("host app_db poisoned");
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        let text = serde_json::to_string(value).map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO ui_state_kv(key, value, category, value_len, updated_at)
             VALUES(?1, ?2, 'host', ?3, ?4)
             ON CONFLICT(key) DO UPDATE SET
                value = excluded.value,
                value_len = excluded.value_len,
                updated_at = excluded.updated_at",
            params![key, text, text.len() as i64, now],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn load_workspace_org(&self) -> Result<Value, String> {
        Ok(self
            .get_ui_value("workspaceOrganization")?
            .unwrap_or_else(|| json!({ "groups": [], "rootGroups": {} })))
    }

    pub fn save_workspace_org(&self, value: &Value) -> Result<(), String> {
        self.set_ui_value("workspaceOrganization", value)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn host_app_db_persists_notepad_and_workspace_org() {
        let dir = TempDir::new().unwrap();
        let db = HostAppDb::open_in(dir.path()).unwrap();
        assert_eq!(db.load_notepad().unwrap(), "");
        db.save_notepad("hello remote").unwrap();
        assert_eq!(db.load_notepad().unwrap(), "hello remote");

        let org = json!({ "groups": [{"id": "g1", "name": "Core"}], "rootGroups": {} });
        db.save_workspace_org(&org).unwrap();
        assert_eq!(db.load_workspace_org().unwrap(), org);
    }
}
