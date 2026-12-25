//! Lightweight rolling document snapshots (max 3 per doc) and simple SQL search for Bot files.
use crate::agent_host::{
    cli_bridge::with_db_async,
    coordinator::Host,
    metadata,
    protocol::{new_id, now_ms},
};
use codev_db::{
    bot::BotActorRow,
    bot_knowledge::{
        self, BotDocSearchHit, BotDocSnapshotRow, DEFAULT_MAX_SNAPSHOTS_PER_DOC,
    },
};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use ts_rs::TS;

const MAX_SNAPSHOT_DOC_BYTES: usize = 64 * 1024;

pub const DOC_KINDS: &[(&str, &str)] = &[
    ("soul", "SOUL.md"),
    ("memory", "MEMORY.md"),
    ("project_map", "PROJECT-MAP.md"),
];

pub fn doc_filename_for_role(role: &str, kind: &str) -> Option<&'static str> {
    match kind {
        "soul" => Some("SOUL.md"),
        "memory" => Some("MEMORY.md"),
        "project_map" => Some(super::map_doc_filename(role)),
        _ => None,
    }
}

pub fn doc_path_for_actor(actor: &BotActorRow, kind: &str) -> Option<PathBuf> {
    doc_filename_for_role(&actor.role, kind).map(|name| Path::new(&actor.home_dir).join(name))
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct SnapshotCaptureResult {
    pub actor_id: String,
    pub trigger_reason: String,
    pub saved_kinds: Vec<String>,
    pub skipped_kinds: Vec<String>,
}

/// Stable 64-bit FNV-1a hex digest + byte length (zero external dependencies).
pub fn content_hash(raw: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in raw.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}:{}", raw.len())
}

fn read_doc_bounded(path: &Path) -> Option<String> {
    let raw = std::fs::read_to_string(path).ok()?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if raw.len() <= MAX_SNAPSHOT_DOC_BYTES {
        return Some(raw);
    }
    let mut end = MAX_SNAPSHOT_DOC_BYTES;
    while end > 0 && !raw.is_char_boundary(end) {
        end -= 1;
    }
    Some(raw[..end].to_string())
}

/// Scan `SOUL.md`, `MEMORY.md`, and `PROJECT-MAP.md` for `actor` and store changed docs
/// into `bot_doc_snapshots`, retaining at most 3 snapshots per `(actor_id, doc_kind)`.
pub async fn snapshot_actor_docs(
    host: &Host,
    actor: &BotActorRow,
    trigger_reason: &str,
) -> Result<SnapshotCaptureResult, String> {
    let home_dir = PathBuf::from(&actor.home_dir);
    let role = actor.role.clone();
    let docs: Vec<(String, String, String)> = tokio::task::spawn_blocking(move || {
        let mut found = Vec::new();
        for (kind, _) in DOC_KINDS {
            let Some(filename) = doc_filename_for_role(&role, kind) else {
                continue;
            };
            let path = home_dir.join(filename);
            if let Some(content) = read_doc_bounded(&path) {
                found.push((
                    (*kind).to_string(),
                    metadata::display_path(&path),
                    content,
                ));
            }
        }
        found
    })
    .await
    .map_err(|e| format!("扫描 Bot 文档快照失败：{e}"))?;

    let actor_id = actor.id.clone();
    let workspace_id = actor.workspace_id.clone();
    let reason = trigger_reason.to_string();
    let reason_out = reason.clone();
    let actor_out = actor_id.clone();

    let (saved_kinds, skipped_kinds) = with_db_async(&host.app_db, move |conn| {
        let mut saved = Vec::new();
        let mut skipped = Vec::new();
        let ts = now_ms() as i64;
        for (kind, file_path, content) in docs {
            let hash = content_hash(&content);
            let row = BotDocSnapshotRow {
                id: format!("snap-{}", new_id()),
                actor_id: actor_id.clone(),
                workspace_id: workspace_id.clone(),
                doc_kind: kind.clone(),
                file_path,
                content,
                content_hash: hash,
                trigger_reason: reason.clone(),
                created_at: ts,
            };
            if bot_knowledge::save_doc_snapshot_if_changed(
                conn,
                &row,
                DEFAULT_MAX_SNAPSHOTS_PER_DOC,
            )? {
                saved.push(kind);
            } else {
                skipped.push(kind);
            }
        }
        Ok((saved, skipped))
    })
    .await?;

    Ok(SnapshotCaptureResult {
        actor_id: actor_out,
        trigger_reason: reason_out,
        saved_kinds,
        skipped_kinds,
    })
}

/// Restore a previously archived snapshot back to disk (capturing the current file first as a safety net).
pub async fn restore_actor_doc_snapshot(
    host: &Host,
    actor: &BotActorRow,
    snapshot_id: &str,
) -> Result<BotDocSnapshotRow, String> {
    let id_owned = snapshot_id.to_string();
    let snap = with_db_async(&host.app_db, move |conn| {
        bot_knowledge::get_doc_snapshot(conn, &id_owned)
    })
    .await?
    .ok_or_else(|| format!("未找到快照：{snapshot_id}"))?;

    if snap.actor_id != actor.id {
        return Err("快照不属于当前 Bot，拒绝恢复".into());
    }
    let target_path = doc_path_for_actor(actor, &snap.doc_kind)
        .ok_or_else(|| format!("不支持的快照文档类型：{}", snap.doc_kind))?;

    // Save current version first so restoring is itself reversible.
    let _ = snapshot_actor_docs(host, actor, "pre_restore").await;

    let content_to_write = snap.content.clone();
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        if let Some(parent) = target_path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        std::fs::write(&target_path, content_to_write).map_err(|e| e.to_string())?;
        Ok(())
    })
    .await
    .map_err(|e| format!("恢复快照写入失败：{e}"))??;

    Ok(snap)
}

pub async fn list_actor_doc_snapshots(
    host: &Host,
    actor_id: &str,
    doc_kind: Option<String>,
) -> Result<Vec<BotDocSnapshotRow>, String> {
    let actor_owned = actor_id.to_string();
    with_db_async(&host.app_db, move |conn| {
        bot_knowledge::list_doc_snapshots(conn, &actor_owned, doc_kind.as_deref())
    })
    .await
}

pub async fn search_bot_docs(
    host: &Host,
    query: &str,
    actor_id: Option<String>,
    limit: usize,
) -> Result<Vec<BotDocSearchHit>, String> {
    let query_owned = query.to_string();
    with_db_async(&host.app_db, move |conn| {
        bot_knowledge::search_latest_docs(conn, &query_owned, actor_id.as_deref(), limit)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn content_hash_is_deterministic_and_sensitive() {
        assert_eq!(content_hash("hello"), content_hash("hello"));
        assert_ne!(content_hash("hello"), content_hash("hello "));
        assert_ne!(content_hash("abc"), content_hash("abd"));
    }

    #[test]
    fn resolves_known_doc_filenames() {
        assert_eq!(doc_filename_for_role("project", "soul"), Some("SOUL.md"));
        assert_eq!(doc_filename_for_role("project", "memory"), Some("MEMORY.md"));
        assert_eq!(
            doc_filename_for_role("project", "project_map"),
            Some("PROJECT-MAP.md")
        );
        assert_eq!(
            doc_filename_for_role("chief", "project_map"),
            Some("GLOBAL-PROJECT-MAP.md")
        );
        assert_eq!(doc_filename_for_role("project", "unknown"), None);
    }
}
