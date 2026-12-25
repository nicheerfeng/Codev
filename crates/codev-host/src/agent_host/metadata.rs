//! Application metadata only. Native transcripts and credentials remain owned by each CLI.
use super::protocol::*;
use codev_db::SharedDb;
use rusqlite::{params, Connection};
use serde_json::Value;
use std::path::{Path, PathBuf};

pub struct MetadataStore {
    db: SharedDb,
}
impl MetadataStore {
    pub fn from_shared(db: SharedDb) -> Self {
        Self { db }
    }

    pub fn open(directory: &Path) -> Result<Self, String> {
        Ok(Self::from_shared(SharedDb::open(directory)?))
    }

    pub fn with_conn<T>(
        &self,
        f: impl FnOnce(&mut Connection) -> Result<T, String>,
    ) -> Result<T, String> {
        self.db.with_conn(f)
    }

    pub fn workspaces(&self) -> Result<Vec<Workspace>, String> {
        self.db.with_conn(|conn| workspaces_on(conn))
    }

    pub fn sessions(&self) -> Result<Vec<SessionBinding>, String> {
        self.db.with_conn(|conn| sessions_on(conn))
    }
    pub fn save_workspace(&self, workspace: &Workspace) -> Result<(), String> {
        let body = serde_json::to_string(workspace).map_err(|e| e.to_string())?;
        self.db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO host_workspaces(id, body, cwd, title, manual, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(id) DO UPDATE SET
                     body=excluded.body,
                     cwd=excluded.cwd,
                     title=excluded.title,
                     manual=excluded.manual,
                     updated_at=excluded.updated_at",
                params![
                    workspace.id,
                    body,
                    workspace.cwd,
                    workspace.title,
                    if workspace.manual { 1 } else { 0 },
                    now()
                ],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })
    }
    pub fn remove_workspace(&self, id: &str) -> Result<(), String> {
        self.db.with_conn(|conn| {
            conn.execute("DELETE FROM host_workspaces WHERE id=?1", [id])
                .map_err(|e| e.to_string())?;
            Ok(())
        })
    }
    pub fn save_session(&self, session: &SessionBinding) -> Result<(), String> {
        let body = serde_json::to_string(session).map_err(|e| e.to_string())?;
        self.db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO host_sessions(id, body, workspace_id, harness_id, title, pinned, archived, imported, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                 ON CONFLICT(id) DO UPDATE SET
                     body=excluded.body,
                     workspace_id=excluded.workspace_id,
                     harness_id=excluded.harness_id,
                     title=excluded.title,
                     pinned=excluded.pinned,
                     archived=excluded.archived,
                     imported=excluded.imported,
                     updated_at=excluded.updated_at",
                params![
                    session.id,
                    body,
                    session.workspace_id,
                    session.harness_id,
                    session.title,
                    if session.pinned { 1 } else { 0 },
                    if session.archived { 1 } else { 0 },
                    if session.imported { 1 } else { 0 },
                    session.updated_at as i64
                ],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })
    }
    pub fn remove_session(&self, id: &str) -> Result<(), String> {
        self.db.with_conn(|conn| {
            conn.execute("DELETE FROM host_sessions WHERE id=?1", [id])
                .map_err(|e| e.to_string())?;
            Ok(())
        })
    }
    pub fn preference(&self, key: &str) -> Option<Value> {
        self.db
            .with_conn(|conn| {
                conn.query_row(
                    "SELECT body FROM host_preferences WHERE key=?1",
                    [key],
                    |r| r.get::<_, String>(0),
                )
                .map_err(|e| e.to_string())
            })
            .ok()
            .and_then(|v| serde_json::from_str(&v).ok())
    }
    pub fn set_preference(&self, key: &str, value: &Value) -> Result<(), String> {
        let body = value.to_string();
        self.db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO host_preferences VALUES (?1,?2) ON CONFLICT(key) DO UPDATE SET body=excluded.body",
                params![key, body],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })
    }
    pub fn devices(&self) -> Result<Vec<Value>, String> {
        self.db.with_conn(|conn| {
            let mut s = conn
                .prepare("SELECT id,name,paired_at,revoked FROM host_devices ORDER BY paired_at DESC")
                .map_err(|e| e.to_string())?;
            let rows = s.query_map([], |r| Ok(serde_json::json!({"id":r.get::<_,String>(0)?,"name":r.get::<_,String>(1)?,"pairedAt":r.get::<_,u64>(2)?,"revoked":r.get::<_,bool>(3)?}))).map_err(|e|e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())
        })
    }
    pub fn add_device(&self, id: &str, name: &str, hash: &str) -> Result<(), String> {
        self.db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO host_devices(id,name,token_hash,paired_at) VALUES (?1,?2,?3,?4)",
                params![id, name, hash, now()],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })
    }
    pub fn upsert_tailscale_device(&self, new_id: &str, name: &str, hash: &str) -> Result<String, String> {
        self.db.with_conn(|conn| {
            let existing: Option<String> = conn
                .query_row(
                    "SELECT id FROM host_devices WHERE name=?1 AND revoked=0 ORDER BY paired_at DESC LIMIT 1",
                    params![name],
                    |r| r.get(0),
                )
                .ok();
            if let Some(id) = existing {
                conn.execute(
                    "UPDATE host_devices SET token_hash=?2, paired_at=?3 WHERE id=?1",
                    params![id, hash, now()],
                )
                .map_err(|e| e.to_string())?;
                return Ok(id);
            }
            conn.execute(
                "INSERT INTO host_devices(id,name,token_hash,paired_at) VALUES (?1,?2,?3,?4)",
                params![new_id, name, hash, now()],
            )
            .map_err(|e| e.to_string())?;
            Ok(new_id.to_string())
        })
    }
    pub fn authorize_device(&self, hash: &str) -> Option<String> {
        self.db
            .with_conn(|conn| {
                conn.query_row(
                    "SELECT id FROM host_devices WHERE token_hash=?1 AND revoked=0",
                    [hash],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())
            })
            .ok()
    }
    pub fn device_revoked(&self, hash: &str) -> bool {
        self.db
            .with_conn(|conn| {
                conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM host_devices WHERE token_hash=?1 AND revoked=1)",
                    [hash],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())
            })
            .unwrap_or(true)
    }
    pub fn device_active(&self, id: &str) -> bool {
        self.db
            .with_conn(|conn| {
                conn.query_row(
                    "SELECT revoked=0 FROM host_devices WHERE id=?1",
                    [id],
                    |r| r.get::<_, bool>(0),
                )
                .map_err(|e| e.to_string())
            })
            .unwrap_or(false)
    }
    pub fn revoke_device(&self, id: &str) -> Result<(), String> {
        self.db.with_conn(|conn| {
            conn.execute("UPDATE host_devices SET revoked=1 WHERE id=?1", [id])
                .map_err(|e| e.to_string())?;
            Ok(())
        })
    }
}

pub(crate) fn workspaces_on(connection: &Connection) -> Result<Vec<Workspace>, String> {
    let mut statement = connection
        .prepare("SELECT body FROM host_workspaces WHERE manual != 0")
        .map_err(|e| e.to_string())?;
    let rows = statement
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    let raw = rows
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    raw.iter()
        .map(|s| serde_json::from_str(s).map_err(|e| e.to_string()))
        .collect()
}

pub(crate) fn sessions_on(connection: &Connection) -> Result<Vec<SessionBinding>, String> {
    let mut statement = connection
        .prepare("SELECT body FROM host_sessions")
        .map_err(|e| e.to_string())?;
    let rows = statement
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    let raw = rows
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    raw.iter()
        .map(|s| serde_json::from_str(s).map_err(|e| e.to_string()))
        .collect()
}

pub fn canonical_workspace(path: &str) -> Result<PathBuf, String> {
    let raw = path.trim();
    if raw.is_empty() {
        return Err("工作目录路径为空".into());
    }
    let resolved =
        std::fs::canonicalize(raw).map_err(|e| format!("无法访问工作目录 {raw}：{e}"))?;
    if !resolved.is_dir() {
        return Err(format!("工作目录必须是文件夹：{raw}"));
    }
    Ok(resolved)
}
pub fn display_path(path: &Path) -> String {
    let value = path.to_string_lossy();
    if let Some(unc) = value.strip_prefix(r"\\?\UNC\") {
        format!("//{}", unc.replace('\\', "/"))
    } else {
        value.trim_start_matches(r"\\?\").replace('\\', "/")
    }
}
pub fn sibling_app_data_dirs(data: &Path) -> Vec<PathBuf> {
    const INSTALLED_ID: &str = "app.teague.codev";
    const PORTABLE_ID: &str = "app.teague.codev.portable";
    let Some(name) = data.file_name().and_then(|s| s.to_str()) else {
        return Vec::new();
    };
    let sibling_name = match name {
        INSTALLED_ID => PORTABLE_ID,
        PORTABLE_ID => INSTALLED_ID,
        _ => return Vec::new(),
    };
    let Some(parent) = data.parent() else {
        return Vec::new();
    };
    let candidate = parent.join(sibling_name);
    if candidate.is_dir() {
        vec![candidate]
    } else {
        Vec::new()
    }
}

pub fn stable_id(kind: &str, value: &str) -> String {
    use sha2::{Digest, Sha256};
    let normalized = if cfg!(windows) {
        value.to_lowercase()
    } else {
        value.to_string()
    };
    let hash = format!("{:x}", Sha256::digest(normalized.as_bytes()));
    format!("{kind}-{}", &hash[..24])
}
