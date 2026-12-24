//! Host-authoritative persistent state (notepad & workspace organization) backed by `codev-db`.

use codev_db::notepad::{self, NotepadSnapshot};
use codev_db::SharedDb;
use std::path::Path;

use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};

pub struct HostAppDb {
    db: SharedDb,
}

impl HostAppDb {
    pub fn open_in(dir: &Path) -> Result<Self, String> {
        Ok(Self {
            db: SharedDb::open(dir)?,
        })
    }

    pub fn from_shared(db: SharedDb) -> Self {
        Self { db }
    }

    pub fn with_conn<T>(
        &self,
        f: impl FnOnce(&mut rusqlite::Connection) -> Result<T, String>,
    ) -> Result<T, String> {
        self.db.with_conn(f)
    }

    pub fn load_notepad(&self) -> Result<NotepadSnapshot, String> {
        let dir = self.db.data_dir().to_path_buf();
        self.db.with_conn(|conn| notepad::load_notepad(conn, &dir))
    }

    pub fn save_notepad(&self, pad: &NotepadSnapshot) -> Result<u32, String> {
        self.db.with_conn(|conn| notepad::save_notepad(conn, pad))
    }

    pub fn get_ui_value(&self, key: &str) -> Result<Option<Value>, String> {
        let raw: Option<String> = self.db.with_conn(|conn| {
            conn.query_row(
                "SELECT value FROM ui_state_kv WHERE key = ?1",
                params![key],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())
        })?;
        match raw {
            Some(text) => serde_json::from_str(&text)
                .map(Some)
                .map_err(|e| e.to_string()),
            None => Ok(None),
        }
    }

    pub fn set_ui_value(&self, key: &str, value: &Value) -> Result<(), String> {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        let text = serde_json::to_string(value).map_err(|e| e.to_string())?;
        self.db.with_conn(|conn| {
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
        })
    }

    pub fn load_workspace_org(&self) -> Result<Value, String> {
        Ok(self
            .get_ui_value("workspaceOrganization")?
            .unwrap_or_else(|| json!({ "groups": [], "rootGroups": {} })))
    }

    pub fn save_workspace_org(&self, value: &Value) -> Result<(), String> {
        self.set_ui_value("workspaceOrganization", value)
    }

    pub fn load_agent_org(&self) -> Result<Value, String> {
        Ok(self
            .get_ui_value("agentOrganization")?
            .unwrap_or_else(|| json!({ "groups": [], "projectGroups": {} })))
    }

    pub fn save_agent_org(&self, value: &Value) -> Result<(), String> {
        self.set_ui_value("agentOrganization", value)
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
        let other = HostAppDb::open_in(dir.path()).unwrap();
        let mut pad = db.load_notepad().unwrap();
        let stale = other.load_notepad().unwrap();
        pad.projects.push(notepad::NoteProjectRecord {
            id: "p1".into(), name: "示例".into(), ..Default::default()
        });
        assert_eq!(db.save_notepad(&pad).unwrap(), 1);
        assert!(other.save_notepad(&stale).unwrap_err().contains("冲突"));
        assert_eq!(other.load_notepad().unwrap().projects[0].name, "示例");

        let org = json!({ "groups": [{"id": "g1", "name": "Core"}], "rootGroups": {} });
        db.save_workspace_org(&org).unwrap();
        assert_eq!(db.load_workspace_org().unwrap(), org);

        let agent_org = json!({ "groups": [{"id": "a1", "name": "Agents"}], "projectGroups": { "w1": "a1" } });
        assert_eq!(
            db.load_agent_org().unwrap(),
            json!({ "groups": [], "projectGroups": {} })
        );
        db.save_agent_org(&agent_org).unwrap();
        assert_eq!(db.load_agent_org().unwrap(), agent_org);
    }
}
