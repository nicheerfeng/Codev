//! Shared `ui_state_kv` helpers with canonical millisecond timestamps.
use rusqlite::{params, Connection, OptionalExtension};
use std::time::{SystemTime, UNIX_EPOCH};

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn get_ui_raw(conn: &Connection, key: &str) -> Result<Option<String>, String> {
    conn.query_row(
        "SELECT value FROM ui_state_kv WHERE key = ?1",
        params![key],
        |row| row.get(0),
    )
    .optional()
    .map_err(|e| e.to_string())
}

pub fn set_ui_raw(
    conn: &Connection,
    key: &str,
    value: &str,
    category: &str,
) -> Result<(), String> {
    conn.execute(
        "INSERT INTO ui_state_kv(key, value, category, value_len, updated_at)
         VALUES(?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(key) DO UPDATE SET
            value = excluded.value,
            value_len = excluded.value_len,
            updated_at = excluded.updated_at",
        params![key, value, category, value.len() as i64, now_ms()],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}
