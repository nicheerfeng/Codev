//! Strictly read-only inspection helpers for `codev.sqlite3`.
//!
//! Opens a dedicated `SQLITE_OPEN_READ_ONLY` connection with `PRAGMA query_only = ON`,
//! whitelists table/column identifiers against SQLite metadata, masks sensitive columns
//! such as `token_hash`, and enforces single-statement read-only SQL with row limits and
//! a 3-second interrupt watchdog.

use rusqlite::types::ValueRef;
use rusqlite::{params, Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use serde_json::{Number, Value};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

const MAX_ROWS_LIMIT: usize = 500;
const SQL_TIMEOUT: Duration = Duration::from_secs(3);
const WATCHDOG_SLICE: Duration = Duration::from_millis(50);

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbColumnInfo {
    pub name: String,
    pub col_type: String,
    pub not_null: bool,
    pub primary_key: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbTableSummary {
    pub name: String,
    pub category: String,
    pub internal: bool,
    pub row_count: i64,
    pub columns: Vec<DbColumnInfo>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbOverview {
    pub db_path: String,
    pub file_size_bytes: u64,
    pub schema_version: i64,
    pub tables: Vec<DbTableSummary>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbRowsPage {
    pub table: String,
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Value>>,
    pub total_rows: i64,
    pub limit: usize,
    pub offset: usize,
    pub masked_columns: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbSqlResult {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Value>>,
    pub truncated: bool,
    pub elapsed_ms: u64,
}

fn open_readonly(db_path: &Path) -> Result<Connection, String> {
    let conn = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|e| format!("无法以只读方式打开数据库: {e}"))?;
    conn.busy_timeout(Duration::from_secs(3))
        .map_err(|e| e.to_string())?;
    conn.execute_batch("PRAGMA query_only = ON;")
        .map_err(|e| e.to_string())?;
    Ok(conn)
}

fn quote_ident(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

fn table_category(name: &str) -> &'static str {
    match name {
        "host_workspaces"
        | "host_sessions"
        | "agent_messages"
        | "host_preferences"
        | "agent_actors"
        | "bot_blackboard"
        | "bot_doc_snapshots"
        | "bot_harvest_packets"
        | "freedom_inbox"
        | "schedules" => "agent",
        "agent_usage_records" | "agent_usage_cursors" => "usage",
        "notepad_projects" | "notepad_items" | "ui_state_kv" => "workbench",
        "host_devices" | "app_cache_meta" => "system",
        _ => "other",
    }
}

fn is_internal_table(name: &str) -> bool {
    matches!(
        name,
        "agent_usage_cursors" | "app_cache_meta" | "host_preferences" | "host_devices"
    )
}

fn is_sensitive_column(name: &str) -> bool {
    name.eq_ignore_ascii_case("token_hash")
}

fn mask_secret(raw: &str) -> String {
    if raw.is_empty() {
        return "••••".to_string();
    }
    let chars: Vec<char> = raw.chars().collect();
    if chars.len() <= 4 {
        return "••••".to_string();
    }
    let tail: String = chars[chars.len() - 4..].iter().collect();
    format!("••••{tail}")
}

fn value_ref_to_json(val: ValueRef<'_>, mask: bool) -> Value {
    match val {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(i) => {
            if mask {
                Value::String(mask_secret(&i.to_string()))
            } else {
                Value::Number(Number::from(i))
            }
        }
        ValueRef::Real(f) => {
            if mask {
                Value::String(mask_secret(&f.to_string()))
            } else {
                Number::from_f64(f).map_or(Value::Null, Value::Number)
            }
        }
        ValueRef::Text(bytes) => {
            let text = String::from_utf8_lossy(bytes);
            if mask {
                Value::String(mask_secret(&text))
            } else {
                Value::String(text.into_owned())
            }
        }
        ValueRef::Blob(bytes) => {
            if mask {
                Value::String("••••".to_string())
            } else {
                Value::String(format!("<blob {} bytes>", bytes.len()))
            }
        }
    }
}

fn list_table_names(conn: &Connection) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT name FROM sqlite_master
             WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
             ORDER BY name ASC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    let mut names = Vec::new();
    for row in rows {
        names.push(row.map_err(|e| e.to_string())?);
    }
    Ok(names)
}

fn load_table_columns(conn: &Connection, table: &str) -> Result<Vec<DbColumnInfo>, String> {
    let sql = format!("PRAGMA table_info({})", quote_ident(table));
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            let not_null_i: i64 = r.get(3)?;
            let pk_i: i64 = r.get(5)?;
            Ok(DbColumnInfo {
                name: r.get(1)?,
                col_type: r.get(2)?,
                not_null: not_null_i != 0,
                primary_key: pk_i > 0,
            })
        })
        .map_err(|e| e.to_string())?;
    let mut cols = Vec::new();
    for row in rows {
        cols.push(row.map_err(|e| e.to_string())?);
    }
    Ok(cols)
}

fn count_table_rows(conn: &Connection, table: &str) -> Result<i64, String> {
    let sql = format!("SELECT COUNT(*) FROM {}", quote_ident(table));
    conn.query_row(&sql, [], |r| r.get(0))
        .map_err(|e| e.to_string())
}

fn escape_like_pattern(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 2);
    out.push('%');
    for ch in input.chars() {
        match ch {
            '\\' | '%' | '_' => {
                out.push('\\');
                out.push(ch);
            }
            _ => out.push(ch),
        }
    }
    out.push('%');
    out
}

fn strip_leading_comments(mut sql: &str) -> &str {
    loop {
        let trimmed = sql.trim_start();
        if let Some(rest) = trimmed.strip_prefix("--") {
            if let Some(idx) = rest.find('\n') {
                sql = &rest[idx + 1..];
                continue;
            }
            return "";
        }
        if let Some(rest) = trimmed.strip_prefix("/*") {
            if let Some(idx) = rest.find("*/") {
                sql = &rest[idx + 2..];
                continue;
            }
            return "";
        }
        return trimmed;
    }
}

fn validate_readonly_sql(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_end_matches(';').trim();
    if trimmed.is_empty() {
        return Err("SQL 不能为空".to_string());
    }
    if trimmed.contains(';') {
        return Err("仅允许执行单条只读 SQL 语句".to_string());
    }
    let body = strip_leading_comments(trimmed);
    let first_word = body
        .split_whitespace()
        .next()
        .unwrap_or("")
        .to_ascii_uppercase();
    match first_word.as_str() {
        "SELECT" | "WITH" | "EXPLAIN" => Ok(trimmed.to_string()),
        "PRAGMA" => {
            if body.contains('=') || body.contains('(') {
                return Err("只读模式不允许修改 PRAGMA 设置".to_string());
            }
            Ok(trimmed.to_string())
        }
        _ => Err("仅允许执行 SELECT / WITH / EXPLAIN / 只读 PRAGMA 查询".to_string()),
    }
}

pub fn inspect_overview(db_path: &Path) -> Result<DbOverview, String> {
    let file_size_bytes = std::fs::metadata(db_path).map(|m| m.len()).unwrap_or(0);
    let conn = open_readonly(db_path)?;
    let schema_version: i64 = conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    let names = list_table_names(&conn)?;
    let mut tables = Vec::with_capacity(names.len());
    for name in names {
        let columns = load_table_columns(&conn, &name)?;
        let row_count = count_table_rows(&conn, &name)?;
        tables.push(DbTableSummary {
            category: table_category(&name).to_string(),
            internal: is_internal_table(&name),
            name,
            row_count,
            columns,
        });
    }
    Ok(DbOverview {
        db_path: db_path.to_string_lossy().into_owned(),
        file_size_bytes,
        schema_version,
        tables,
    })
}

pub fn inspect_table_rows(
    db_path: &Path,
    table: &str,
    search: Option<&str>,
    sort_by: Option<&str>,
    sort_desc: bool,
    limit: usize,
    offset: usize,
) -> Result<DbRowsPage, String> {
    let conn = open_readonly(db_path)?;
    let valid_tables = list_table_names(&conn)?;
    if !valid_tables.iter().any(|name| name == table) {
        return Err(format!("未知数据表: {table}"));
    }

    let col_infos = load_table_columns(&conn, table)?;
    let columns: Vec<String> = col_infos.iter().map(|c| c.name.clone()).collect();
    if columns.is_empty() {
        return Err(format!("数据表不包含任何列: {table}"));
    }

    let limit = limit.clamp(1, MAX_ROWS_LIMIT);
    let quoted_table = quote_ident(table);
    let mask_flags: Vec<bool> = columns.iter().map(|c| is_sensitive_column(c)).collect();
    let masked_columns: Vec<String> = columns
        .iter()
        .zip(mask_flags.iter())
        .filter_map(|(name, &masked)| if masked { Some(name.clone()) } else { None })
        .collect();

    let search_term = search.map(str::trim).filter(|s| !s.is_empty());
    let where_clause = if search_term.is_some() {
        let predicates: Vec<String> = columns
            .iter()
            .zip(mask_flags.iter())
            .filter_map(|(c, &masked)| {
                if masked {
                    None
                } else {
                    Some(format!("CAST({} AS TEXT) LIKE ?1 ESCAPE '\\'", quote_ident(c)))
                }
            })
            .collect();
        if predicates.is_empty() {
            String::new()
        } else {
            format!(" WHERE ({})", predicates.join(" OR "))
        }
    } else {
        String::new()
    };

    let order_clause = match sort_by.map(str::trim).filter(|s| !s.is_empty()) {
        Some(col) => {
            if !columns.iter().any(|c| c == col) {
                return Err(format!("未知排序列: {col}"));
            }
            let dir = if sort_desc { "DESC" } else { "ASC" };
            format!(" ORDER BY {} {dir}", quote_ident(col))
        }
        None => String::new(),
    };

    let select_list = columns
        .iter()
        .map(|c| quote_ident(c))
        .collect::<Vec<_>>()
        .join(", ");

    let total_rows: i64 = if !where_clause.is_empty() {
        let pattern = escape_like_pattern(search_term.unwrap_or(""));
        let count_sql = format!("SELECT COUNT(*) FROM {quoted_table}{where_clause}");
        conn.query_row(&count_sql, params![pattern], |r| r.get(0))
            .map_err(|e| e.to_string())?
    } else {
        count_table_rows(&conn, table)?
    };

    let mut rows = Vec::new();
    let query_sql = format!(
        "SELECT {select_list} FROM {quoted_table}{where_clause}{order_clause} LIMIT ?{} OFFSET ?{}",
        if where_clause.is_empty() { 1 } else { 2 },
        if where_clause.is_empty() { 2 } else { 3 }
    );
    let mut stmt = conn.prepare(&query_sql).map_err(|e| e.to_string())?;
    let col_count = columns.len();

    let mapper = |row: &rusqlite::Row<'_>| {
        let mut cells = Vec::with_capacity(col_count);
        for (idx, &masked) in mask_flags.iter().enumerate().take(col_count) {
            let val = row.get_ref(idx)?;
            cells.push(value_ref_to_json(val, masked));
        }
        Ok(cells)
    };

    let iter = if !where_clause.is_empty() {
        let pattern = escape_like_pattern(search_term.unwrap_or(""));
        stmt.query_map(params![pattern, limit as i64, offset as i64], mapper)
    } else {
        stmt.query_map(params![limit as i64, offset as i64], mapper)
    }
    .map_err(|e| e.to_string())?;

    for row in iter {
        rows.push(row.map_err(|e| e.to_string())?);
    }

    Ok(DbRowsPage {
        table: table.to_string(),
        columns,
        rows,
        total_rows,
        limit,
        offset,
        masked_columns,
    })
}

pub fn run_readonly_sql(db_path: &Path, sql: &str, max_rows: usize) -> Result<DbSqlResult, String> {
    let validated = validate_readonly_sql(sql)?;
    let max_rows = max_rows.clamp(1, MAX_ROWS_LIMIT);
    let conn = open_readonly(db_path)?;

    let done = Arc::new(AtomicBool::new(false));
    let timed_out = Arc::new(AtomicBool::new(false));
    let interrupt = conn.get_interrupt_handle();
    let done_watchdog = Arc::clone(&done);
    let timed_out_watchdog = Arc::clone(&timed_out);
    let watchdog = std::thread::spawn(move || {
        let deadline = Instant::now() + SQL_TIMEOUT;
        while !done_watchdog.load(Ordering::Acquire) {
            if Instant::now() >= deadline {
                timed_out_watchdog.store(true, Ordering::Release);
                interrupt.interrupt();
                break;
            }
            std::thread::sleep(WATCHDOG_SLICE);
        }
    });

    let started = Instant::now();
    type SqlRowsResult = (Vec<String>, Vec<Vec<Value>>, bool);
    let exec_result = (|| -> Result<SqlRowsResult, String> {
        let mut stmt = conn.prepare(&validated).map_err(|e| e.to_string())?;
        let columns: Vec<String> = stmt.column_names().into_iter().map(str::to_string).collect();
        let mask_flags: Vec<bool> = columns.iter().map(|c| is_sensitive_column(c)).collect();
        let col_count = columns.len();

        let mut rows_cursor = stmt.query([]).map_err(|e| e.to_string())?;
        let mut rows = Vec::new();
        let mut truncated = false;
        while let Some(row) = rows_cursor.next().map_err(|e| e.to_string())? {
            if rows.len() >= max_rows {
                truncated = true;
                break;
            }
            let mut cells = Vec::with_capacity(col_count);
            for (idx, &masked) in mask_flags.iter().enumerate().take(col_count) {
                let val = row.get_ref(idx).map_err(|e| e.to_string())?;
                cells.push(value_ref_to_json(val, masked));
            }
            rows.push(cells);
        }
        Ok((columns, rows, truncated))
    })();

    done.store(true, Ordering::Release);
    let _ = watchdog.join();
    let elapsed_ms = started.elapsed().as_millis() as u64;

    if timed_out.load(Ordering::Acquire) {
        return Err("只读 SQL 查询超时（上限 3 秒）".to_string());
    }

    let (columns, rows, truncated) = exec_result?;
    Ok(DbSqlResult {
        columns,
        rows,
        truncated,
        elapsed_ms,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{open_connection, DB_FILENAME};
    use tempfile::TempDir;

    fn seed_temp_db() -> (TempDir, std::path::PathBuf) {
        let dir = TempDir::new().unwrap();
        let conn = open_connection(dir.path()).unwrap();
        conn.execute(
            "INSERT INTO host_devices(id, name, token_hash, paired_at, revoked)
             VALUES ('d1', 'Phone', 'abcdef1234567890', 1000, 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO ui_state_kv(key, value, category, value_len, updated_at)
             VALUES ('codev.theme', 'dark', 'theme', 4, 100),
                    ('codev.font', 'jetbrains', 'font', 9, 200),
                    ('codev.sidebar', '320', 'sidebar', 3, 300)",
            [],
        )
        .unwrap();
        drop(conn);
        let db_path = dir.path().join(DB_FILENAME);
        (dir, db_path)
    }

    #[test]
    fn overview_lists_tables_and_categories() {
        let (_dir, db_path) = seed_temp_db();
        let overview = inspect_overview(&db_path).unwrap();
        assert_eq!(overview.schema_version, crate::SCHEMA_VERSION);
        assert!(overview.file_size_bytes > 0);
        let devices = overview
            .tables
            .iter()
            .find(|t| t.name == "host_devices")
            .expect("host_devices table must exist");
        assert_eq!(devices.category, "system");
        assert!(devices.internal);
        assert_eq!(devices.row_count, 1);
        assert!(devices.columns.iter().any(|c| c.name == "token_hash"));
        let ui = overview
            .tables
            .iter()
            .find(|t| t.name == "ui_state_kv")
            .expect("ui_state_kv table must exist");
        assert!(!ui.internal);
    }

    #[test]
    fn table_rows_support_pagination_search_sort_and_masking() {
        let (_dir, db_path) = seed_temp_db();

        let devices = inspect_table_rows(&db_path, "host_devices", None, None, false, 10, 0)
            .unwrap();
        assert_eq!(devices.masked_columns, vec!["token_hash".to_string()]);
        let hash_idx = devices
            .columns
            .iter()
            .position(|c| c == "token_hash")
            .unwrap();
        assert_eq!(devices.rows[0][hash_idx], Value::String("••••7890".into()));

        // Search must not match masked token_hash raw text.
        let hidden =
            inspect_table_rows(&db_path, "host_devices", Some("abcdef123456"), None, false, 10, 0)
                .unwrap();
        assert_eq!(hidden.total_rows, 0);

        let page = inspect_table_rows(
            &db_path,
            "ui_state_kv",
            None,
            Some("updated_at"),
            true,
            2,
            0,
        )
        .unwrap();
        assert_eq!(page.total_rows, 3);
        assert_eq!(page.rows.len(), 2);
        assert_eq!(page.rows[0][0], Value::String("codev.sidebar".into()));

        let filtered =
            inspect_table_rows(&db_path, "ui_state_kv", Some("jetbrains"), None, false, 10, 0)
                .unwrap();
        assert_eq!(filtered.total_rows, 1);
        assert_eq!(filtered.rows[0][0], Value::String("codev.font".into()));
    }

    #[test]
    fn rejects_invalid_table_and_sort_column() {
        let (_dir, db_path) = seed_temp_db();
        assert!(inspect_table_rows(&db_path, "nonexistent", None, None, false, 10, 0).is_err());
        assert!(inspect_table_rows(&db_path, "ui_state_kv; DROP TABLE ui_state_kv", None, None, false, 10, 0).is_err());
        assert!(inspect_table_rows(&db_path, "ui_state_kv", None, Some("bad_col"), false, 10, 0).is_err());
    }

    #[test]
    fn readonly_sql_select_truncates_and_masks() {
        let (_dir, db_path) = seed_temp_db();
        let res = run_readonly_sql(
            &db_path,
            "SELECT key, value FROM ui_state_kv ORDER BY updated_at ASC;",
            2,
        )
        .unwrap();
        assert_eq!(res.columns, vec!["key", "value"]);
        assert_eq!(res.rows.len(), 2);
        assert!(res.truncated);

        let masked = run_readonly_sql(&db_path, "SELECT token_hash FROM host_devices", 10).unwrap();
        assert_eq!(masked.rows[0][0], Value::String("••••7890".into()));
    }

    #[test]
    fn readonly_sql_rejects_mutations_and_multi_statements() {
        let (_dir, db_path) = seed_temp_db();
        assert!(run_readonly_sql(&db_path, "DELETE FROM ui_state_kv", 10).is_err());
        assert!(run_readonly_sql(&db_path, "DROP TABLE ui_state_kv", 10).is_err());
        assert!(run_readonly_sql(&db_path, "UPDATE ui_state_kv SET value='x'", 10).is_err());
        assert!(run_readonly_sql(&db_path, "PRAGMA query_only = OFF", 10).is_err());
        assert!(run_readonly_sql(&db_path, "SELECT 1; SELECT 2", 10).is_err());
        assert!(run_readonly_sql(&db_path, "   ", 10).is_err());
    }
}
