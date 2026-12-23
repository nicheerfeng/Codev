//! Unified SQLite connection factory and versioned schema migration for `codev.sqlite3`.
//!
//! Consolidates desktop UI/notepad persistence, agent host metadata, and usage telemetry
//! behind a single WAL-enabled connection configuration and monotonic `PRAGMA user_version`
//! migrations, ensuring read queries never run DDL or seed writes.

pub mod inspect;
pub mod mailbox;
pub mod notepad;

use rusqlite::{params, Connection};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub const SCHEMA_VERSION: i64 = 4;

const DB_FILENAME: &str = "codev.sqlite3";

const DEFAULT_USAGE_PRICES: &[(&str, f64, f64, f64, f64)] = &[
    ("gpt-6.1-terra", 1.0, 5.0, 0.05, 1.25),
    ("gpt-6.1-sol", 2.0, 10.0, 0.10, 2.50),
    ("gpt-6.2-sol", 2.0, 10.0, 0.10, 2.50),
    ("gpt-6.2-astra", 8.0, 40.0, 0.40, 10.0),
    ("gpt-6-astra", 10.0, 50.0, 1.0, 12.5),
    ("gpt-6-sol", 2.0, 10.0, 0.20, 2.50),
    ("gpt-6-luna", 0.10, 0.50, 0.01, 0.125),
    ("gpt-5.4", 2.50, 15.0, 0.25, 0.0),
];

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
             CREATE TABLE IF NOT EXISTS shell_history_entries(
                 id INTEGER PRIMARY KEY AUTOINCREMENT,
                 shell TEXT NOT NULL DEFAULT 'default',
                 cwd TEXT NOT NULL DEFAULT '',
                 command TEXT NOT NULL,
                 cmd_lower TEXT NOT NULL,
                 hit_count INTEGER NOT NULL DEFAULT 1,
                 last_used_at INTEGER NOT NULL DEFAULT 0,
                 UNIQUE(shell, command)
             );
             CREATE INDEX IF NOT EXISTS idx_shell_history_recent
                 ON shell_history_entries(last_used_at DESC);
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
             );
             CREATE TABLE IF NOT EXISTS agent_usage_prices(
                 model TEXT PRIMARY KEY,
                 input REAL NOT NULL,
                 output REAL NOT NULL,
                 cache_read REAL NOT NULL,
                 cache_write REAL NOT NULL
             );",
        )
        .map_err(|e| e.to_string())?;

    tx.execute_batch(mailbox::CREATE_MAILBOX_SQL)
        .map_err(|e| e.to_string())?;
    ensure_notepad_columns(&tx)?;

    // Reference rates per million tokens, seeded once on migration to SCHEMA_VERSION.
    for &(model, input, output, cache_read, cache_write) in DEFAULT_USAGE_PRICES {
        tx.execute(
            "INSERT OR IGNORE INTO agent_usage_prices(model,input,output,cache_read,cache_write) VALUES(?1,?2,?3,?4,?5)",
            params![model, input, output, cache_read, cache_write],
        )
        .map_err(|e| e.to_string())?;
    }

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
    fn initializes_fresh_database_to_latest_version_with_wal_and_seed_prices() {
        let dir = TempDir::new().unwrap();
        let conn = open_connection(dir.path()).unwrap();

        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(version, SCHEMA_VERSION);

        let journal_mode: String = conn
            .query_row("PRAGMA journal_mode", [], |r| r.get(0))
            .unwrap();
        assert_eq!(journal_mode.to_lowercase(), "wal");

        let fk: i64 = conn
            .query_row("PRAGMA foreign_keys", [], |r| r.get(0))
            .unwrap();
        assert_eq!(fk, 1);

        let price_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM agent_usage_prices", [], |r| r.get(0))
            .unwrap();
        assert_eq!(price_count, DEFAULT_USAGE_PRICES.len() as i64);
    }

    #[test]
    fn upgrades_legacy_v2_database_preserving_existing_rows_without_overwriting_prices() {
        let dir = TempDir::new().unwrap();
        {
            let legacy = Connection::open(dir.path().join(DB_FILENAME)).unwrap();
            legacy
                .execute_batch(
                    "CREATE TABLE notepad_projects(id TEXT PRIMARY KEY, name TEXT NOT NULL, locked INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0);
                     CREATE TABLE notepad_items(id TEXT PRIMARY KEY, project_id TEXT NOT NULL, project_name TEXT NOT NULL, text TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0);
                     INSERT INTO notepad_projects(id, name) VALUES ('p1', 'Legacy Project');
                     PRAGMA user_version=2;",
                )
                .unwrap();
        }

        let conn = open_connection(dir.path()).unwrap();
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(version, SCHEMA_VERSION);

        let project_name: String = conn
            .query_row(
                "SELECT name FROM notepad_projects WHERE id='p1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(project_name, "Legacy Project");

        // Deleting a default seeded price simulates user customization; re-opening at SCHEMA_VERSION
        // must NOT re-seed or mutate existing data.
        conn.execute("DELETE FROM agent_usage_prices WHERE model='gpt-5.4'", [])
            .unwrap();
        drop(conn);

        let conn2 = open_connection(dir.path()).unwrap();
        let remaining: i64 = conn2
            .query_row(
                "SELECT COUNT(*) FROM agent_usage_prices WHERE model='gpt-5.4'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(remaining, 0);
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
