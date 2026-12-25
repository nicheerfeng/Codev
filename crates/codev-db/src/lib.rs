//! Unified SQLite connection factory and versioned schema migration for `codev.sqlite3`.
//!
//! Consolidates desktop UI/notepad persistence, agent host metadata, and usage telemetry
//! behind a single WAL-enabled connection configuration and monotonic `PRAGMA user_version`
//! migrations, ensuring read queries never run DDL or seed writes.

pub mod bot;
pub mod bot_knowledge;
pub mod inbox;
pub mod inspect;
pub mod mailbox;
pub mod notepad;
pub mod schedules;
pub mod ui_state;

use rusqlite::{params, Connection};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const SCHEMA_VERSION: i64 = 11;
/// Retain `agent_usage_records` for at most 180 days (~6 months, matching Unix-second timestamps).
pub const USAGE_RETENTION_SECS: i64 = 180 * 24 * 60 * 60;

const DB_FILENAME: &str = "codev.sqlite3";

fn current_unix_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Delete usage records older than `USAGE_RETENTION_SECS` relative to `now_secs`.
pub fn prune_expired_usage_records(conn: &Connection, now_secs: i64) -> Result<usize, String> {
    let cutoff = now_secs.saturating_sub(USAGE_RETENTION_SECS);
    conn.execute(
        "DELETE FROM agent_usage_records WHERE timestamp > 0 AND timestamp < ?1",
        params![cutoff],
    )
    .map_err(|e| e.to_string())
}

fn is_sqlite_busy(error: &rusqlite::Error) -> bool {
    matches!(
        error.sqlite_error_code(),
        Some(rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked)
    )
}

fn configure_connection(connection: &Connection) -> Result<(), String> {
    connection
        .busy_timeout(Duration::from_secs(5))
        .map_err(|e| e.to_string())?;
    for attempt in 0..8 {
        match connection.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;") {
            Ok(()) => return Ok(()),
            Err(err) if is_sqlite_busy(&err) && attempt < 7 => {
                std::thread::sleep(Duration::from_millis(25 * (attempt + 1)));
            }
            Err(err) => return Err(err.to_string()),
        }
    }
    Ok(())
}

/// Open `codev.sqlite3` inside `directory` with WAL, `foreign_keys=ON`, a 5s busy timeout,
/// and idempotent schema migration up to `SCHEMA_VERSION`.
///
/// Once the database reaches `SCHEMA_VERSION`, subsequent opens check `user_version` once
/// and perform zero DDL or seed writes.
pub fn open_connection(directory: &Path) -> Result<Connection, String> {
    std::fs::create_dir_all(directory).map_err(|e| e.to_string())?;
    let mut connection = Connection::open(directory.join(DB_FILENAME)).map_err(|e| e.to_string())?;
    configure_connection(&connection)?;

    let current_version: i64 = connection
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(|e| e.to_string())?;

    if current_version < SCHEMA_VERSION {
        migrate(&mut connection)?;
    }

    Ok(connection)
}

fn migrate(connection: &mut Connection) -> Result<(), String> {
    let tx = connection
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;

    let current_version: i64 = tx
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(|e| e.to_string())?;
    if current_version >= SCHEMA_VERSION {
        return Ok(());
    }

    tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS notepad_projects(
                 id TEXT PRIMARY KEY,
                 name TEXT NOT NULL,
                 locked INTEGER NOT NULL DEFAULT 0,
                 collapsed INTEGER NOT NULL DEFAULT 0,
                 done_collapsed INTEGER NOT NULL DEFAULT 1,
                 sort_order INTEGER NOT NULL DEFAULT 0,
                 created_at INTEGER NOT NULL DEFAULT 0,
                 updated_at INTEGER NOT NULL DEFAULT 0,
                 deleted_at INTEGER DEFAULT NULL
             );
             CREATE TABLE IF NOT EXISTS notepad_items(
                 id TEXT PRIMARY KEY,
                 project_id TEXT NOT NULL,
                 project_name TEXT NOT NULL,
                 text TEXT NOT NULL,
                 done INTEGER NOT NULL DEFAULT 0,
                 sort_order INTEGER NOT NULL DEFAULT 0,
                 created_at INTEGER NOT NULL DEFAULT 0,
                 updated_at INTEGER NOT NULL DEFAULT 0,
                 done_at INTEGER DEFAULT NULL,
                 deleted_at INTEGER DEFAULT NULL
             );
             CREATE INDEX IF NOT EXISTS idx_notepad_items_proj
                 ON notepad_items(project_id, sort_order);
             CREATE TABLE IF NOT EXISTS ui_state_kv(
                 key TEXT PRIMARY KEY,
                 value TEXT NOT NULL,
                 category TEXT NOT NULL,
                 value_len INTEGER NOT NULL DEFAULT 0,
                 updated_at INTEGER NOT NULL DEFAULT 0
             );
             CREATE INDEX IF NOT EXISTS idx_ui_state_category
                 ON ui_state_kv(category);
             CREATE TABLE IF NOT EXISTS app_cache_meta(
                 meta_key TEXT PRIMARY KEY,
                 meta_value TEXT NOT NULL,
                 updated_at INTEGER NOT NULL DEFAULT 0
             );

             CREATE TABLE IF NOT EXISTS host_workspaces(
                 id TEXT PRIMARY KEY,
                 body TEXT NOT NULL,
                 cwd TEXT NOT NULL DEFAULT '',
                 title TEXT NOT NULL DEFAULT '',
                 manual INTEGER NOT NULL DEFAULT 1,
                 updated_at INTEGER NOT NULL DEFAULT 0
             );
             CREATE INDEX IF NOT EXISTS idx_host_workspaces_manual
                 ON host_workspaces(manual, updated_at DESC);
             CREATE TABLE IF NOT EXISTS host_sessions(
                 id TEXT PRIMARY KEY,
                 body TEXT NOT NULL,
                 workspace_id TEXT NOT NULL DEFAULT '',
                 harness_id TEXT NOT NULL DEFAULT '',
                 title TEXT NOT NULL DEFAULT '',
                 pinned INTEGER NOT NULL DEFAULT 0,
                 archived INTEGER NOT NULL DEFAULT 0,
                 imported INTEGER NOT NULL DEFAULT 0,
                 updated_at INTEGER NOT NULL DEFAULT 0
             );
             CREATE INDEX IF NOT EXISTS idx_host_sessions_ws
                 ON host_sessions(workspace_id, updated_at DESC);
             CREATE TABLE IF NOT EXISTS host_preferences(
                 key TEXT PRIMARY KEY,
                 body TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS host_devices(
                 id TEXT PRIMARY KEY,
                 name TEXT NOT NULL,
                 token_hash TEXT NOT NULL UNIQUE,
                 paired_at INTEGER NOT NULL,
                 revoked INTEGER NOT NULL DEFAULT 0
             );

             CREATE TABLE IF NOT EXISTS agent_usage_records(
                 id TEXT PRIMARY KEY,
                 source TEXT NOT NULL,
                 session_id TEXT NOT NULL,
                 timestamp INTEGER NOT NULL,
                 provider TEXT NOT NULL,
                 model TEXT NOT NULL,
                 input INTEGER NOT NULL,
                 output INTEGER NOT NULL,
                 cache_read INTEGER NOT NULL,
                 cache_write INTEGER NOT NULL,
                 reported_cost REAL,
                 duration_ms INTEGER,
                 first_token_ms INTEGER
             );
             CREATE INDEX IF NOT EXISTS idx_agent_usage_time
                 ON agent_usage_records(timestamp);
             CREATE TABLE IF NOT EXISTS agent_usage_cursors(
                 path TEXT PRIMARY KEY,
                 size INTEGER NOT NULL,
                 modified INTEGER NOT NULL,
                 offset INTEGER NOT NULL,
                 state TEXT NOT NULL
             );",
        )
        .map_err(|e| e.to_string())?;

    if current_version < 8 {
        tx.execute_batch(mailbox::CREATE_MAILBOX_SQL)
            .map_err(|e| e.to_string())?;
        tx.execute_batch(bot::CREATE_BOT_SQL)
            .map_err(|e| e.to_string())?;
        tx.execute_batch(inbox::CREATE_INBOX_SQL)
            .map_err(|e| e.to_string())?;
        ensure_notepad_columns(&tx)?;
        tx.execute_batch(
            "DROP TABLE IF EXISTS agent_usage_prices;
             DROP TABLE IF EXISTS shell_history_entries;",
        )
        .map_err(|e| e.to_string())?;
    }
    if current_version < 9 {
        tx.execute_batch(bot::CREATE_BOT_SQL)
            .map_err(|e| e.to_string())?;
        tx.execute_batch(inbox::CREATE_INBOX_SQL)
            .map_err(|e| e.to_string())?;
        tx.execute_batch(schedules::CREATE_SCHEDULES_SQL)
            .map_err(|e| e.to_string())?;
        ensure_column(&tx, "agent_actors", "config_json", "TEXT NOT NULL DEFAULT '{}'")?;
    }
    if current_version < 10 {
        tx.execute_batch(bot_knowledge::CREATE_BOT_KNOWLEDGE_SQL)
            .map_err(|e| e.to_string())?;
    }
    if current_version < 11 {
        ensure_column(
            &tx,
            "agent_usage_records",
            "purpose",
            "TEXT NOT NULL DEFAULT 'chat'",
        )?;
    }
    prune_expired_usage_records(&tx, current_unix_secs())?;

    tx.execute_batch(&format!("PRAGMA user_version={SCHEMA_VERSION};"))
        .map_err(|e| e.to_string())?;

    tx.commit().map_err(|e| e.to_string())?;

    Ok(())
}

fn ensure_column(
    connection: &Connection,
    table: &str,
    column: &str,
    definition: &str,
) -> Result<(), String> {
    let mut stmt = connection
        .prepare(&format!("PRAGMA table_info({table})"))
        .map_err(|e| e.to_string())?;
    let exists = stmt
        .query_map([], |r| r.get::<_, String>(1))
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
        .any(|name| name == column);
    if !exists {
        connection
            .execute(
                &format!("ALTER TABLE {table} ADD COLUMN {column} {definition}"),
                [],
            )
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn ensure_notepad_columns(connection: &Connection) -> Result<(), String> {
    ensure_column(
        connection,
        "notepad_projects",
        "collapsed",
        "INTEGER NOT NULL DEFAULT 0",
    )?;
    ensure_column(
        connection,
        "notepad_projects",
        "done_collapsed",
        "INTEGER NOT NULL DEFAULT 1",
    )?;
    ensure_column(
        connection,
        "notepad_projects",
        "created_at",
        "INTEGER NOT NULL DEFAULT 0",
    )?;
    ensure_column(
        connection,
        "notepad_projects",
        "deleted_at",
        "INTEGER DEFAULT NULL",
    )?;
    ensure_column(
        connection,
        "notepad_items",
        "created_at",
        "INTEGER NOT NULL DEFAULT 0",
    )?;
    ensure_column(
        connection,
        "notepad_items",
        "done_at",
        "INTEGER DEFAULT NULL",
    )?;
    ensure_column(
        connection,
        "notepad_items",
        "deleted_at",
        "INTEGER DEFAULT NULL",
    )?;
    Ok(())
}

#[derive(Clone)]
pub struct SharedDb {
    inner: Arc<Mutex<Connection>>,
    data_dir: PathBuf,
}

impl SharedDb {
    pub fn open(directory: &Path) -> Result<Self, String> {
        let connection = open_connection(directory)?;
        Ok(Self {
            inner: Arc::new(Mutex::new(connection)),
            data_dir: directory.to_path_buf(),
        })
    }

    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    pub fn db_path(&self) -> PathBuf {
        self.data_dir.join(DB_FILENAME)
    }

    pub fn with_conn<T>(&self, f: impl FnOnce(&mut Connection) -> Result<T, String>) -> Result<T, String> {
        let mut guard = self.inner.lock().map_err(|e| e.to_string())?;
        f(&mut guard)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn initializes_fresh_database_to_latest_version_with_wal_and_no_prices_table() {
        let dir = TempDir::new().unwrap();
        let conn = open_connection(dir.path()).unwrap();

        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(version, SCHEMA_VERSION);
        let has_purpose: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM pragma_table_info('agent_usage_records') WHERE name='purpose')",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(has_purpose);

        let journal_mode: String = conn
            .query_row("PRAGMA journal_mode", [], |r| r.get(0))
            .unwrap();
        assert_eq!(journal_mode.to_lowercase(), "wal");

        let fk: i64 = conn
            .query_row("PRAGMA foreign_keys", [], |r| r.get(0))
            .unwrap();
        assert_eq!(fk, 1);

        let has_prices: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='agent_usage_prices'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(has_prices, 0);

        let has_shell_history: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='shell_history_entries'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(has_shell_history, 0);
    }

    #[test]
    fn upgrades_legacy_v4_database_dropping_prices_and_pruning_old_usage_records() {
        let dir = TempDir::new().unwrap();
        let now = current_unix_secs();
        let old_ts = now - USAGE_RETENTION_SECS - 3600;
        let fresh_ts = now - 3600;
        {
            let legacy = Connection::open(dir.path().join(DB_FILENAME)).unwrap();
            legacy
                .execute_batch(
                    "CREATE TABLE notepad_projects(id TEXT PRIMARY KEY, name TEXT NOT NULL, locked INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0);
                     CREATE TABLE notepad_items(id TEXT PRIMARY KEY, project_id TEXT NOT NULL, project_name TEXT NOT NULL, text TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0);
                     CREATE TABLE agent_usage_prices(model TEXT PRIMARY KEY, input REAL NOT NULL, output REAL NOT NULL, cache_read REAL NOT NULL, cache_write REAL NOT NULL);
                     CREATE TABLE shell_history_entries(id INTEGER PRIMARY KEY AUTOINCREMENT, shell TEXT NOT NULL DEFAULT 'default', cwd TEXT NOT NULL DEFAULT '', command TEXT NOT NULL, cmd_lower TEXT NOT NULL, hit_count INTEGER NOT NULL DEFAULT 1, last_used_at INTEGER NOT NULL DEFAULT 0, UNIQUE(shell, command));
                     CREATE TABLE agent_usage_records(id TEXT PRIMARY KEY, source TEXT NOT NULL, session_id TEXT NOT NULL, timestamp INTEGER NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, input INTEGER NOT NULL, output INTEGER NOT NULL, cache_read INTEGER NOT NULL, cache_write INTEGER NOT NULL, reported_cost REAL, duration_ms INTEGER, first_token_ms INTEGER);
                     INSERT INTO notepad_projects(id, name) VALUES ('p1', 'Legacy Project');
                     INSERT INTO agent_usage_prices VALUES ('gpt-5.4', 2.5, 15.0, 0.25, 0.0);
                     INSERT INTO shell_history_entries(shell, cwd, command, cmd_lower) VALUES ('pwsh', '', 'ls', 'ls');
                     PRAGMA user_version=4;",
                )
                .unwrap();
            legacy
                .execute(
                    "INSERT INTO agent_usage_records(id,source,session_id,timestamp,provider,model,input,output,cache_read,cache_write) VALUES ('old','pi','s1',?1,'p','m',1,1,0,0),('fresh','pi','s1',?2,'p','m',2,2,0,0)",
                    params![old_ts, fresh_ts],
                )
                .unwrap();
        }

        let conn = open_connection(dir.path()).unwrap();
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(version, SCHEMA_VERSION);
        let has_purpose: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM pragma_table_info('agent_usage_records') WHERE name='purpose')",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(has_purpose);

        let project_name: String = conn
            .query_row(
                "SELECT name FROM notepad_projects WHERE id='p1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(project_name, "Legacy Project");

        let has_prices: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='agent_usage_prices'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(has_prices, 0);

        let has_shell_history: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='shell_history_entries'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(has_shell_history, 0);

        let ids: Vec<String> = conn
            .prepare("SELECT id FROM agent_usage_records ORDER BY id")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(ids, vec!["fresh".to_string()]);
    }

    #[test]
    fn prune_expired_usage_records_deletes_only_beyond_retention_window() {
        let dir = TempDir::new().unwrap();
        let conn = open_connection(dir.path()).unwrap();
        let now = 2_000_000_000i64;
        let expired = now - USAGE_RETENTION_SECS - 1;
        let boundary = now - USAGE_RETENTION_SECS;
        conn.execute(
            "INSERT INTO agent_usage_records(id,source,session_id,timestamp,provider,model,input,output,cache_read,cache_write)
             VALUES ('expired','pi','s1',?1,'p','m',1,1,0,0),
                    ('boundary','pi','s1',?2,'p','m',2,2,0,0),
                    ('zero','pi','s1',0,'p','m',3,3,0,0)",
            params![expired, boundary],
        )
        .unwrap();

        let deleted = prune_expired_usage_records(&conn, now).unwrap();
        assert_eq!(deleted, 1);

        let ids: Vec<String> = conn
            .prepare("SELECT id FROM agent_usage_records ORDER BY id")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(ids, vec!["boundary".to_string(), "zero".to_string()]);
    }

    #[test]
    fn concurrent_legacy_migrations_do_not_collide_on_alter_table() {
        let dir = TempDir::new().unwrap();
        {
            let legacy = Connection::open(dir.path().join(DB_FILENAME)).unwrap();
            legacy
                .execute_batch(
                    "CREATE TABLE notepad_projects(id TEXT PRIMARY KEY, name TEXT NOT NULL, locked INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0);
                     CREATE TABLE notepad_items(id TEXT PRIMARY KEY, project_id TEXT NOT NULL, project_name TEXT NOT NULL, text TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0);
                     PRAGMA user_version=2;",
                )
                .unwrap();
        }

        let barrier = Arc::new(std::sync::Barrier::new(6));
        let mut handles = Vec::new();
        for _ in 0..6 {
            let path = dir.path().to_path_buf();
            let b = Arc::clone(&barrier);
            handles.push(std::thread::spawn(move || {
                b.wait();
                open_connection(&path).map(|_| ())
            }));
        }
        for handle in handles {
            handle.join().unwrap().expect("concurrent migration must succeed");
        }
    }
}
