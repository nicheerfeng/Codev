//! Control-plane RPC handlers for `fs.*`, `pty.*`, and host-authoritative `host.notepad.*` / `host.org.*`.

use super::{
    coordinator::Host,
    protocol::{text, Command, Principal},
};
use crate::workspace::{list_host_roots, resolve_path, to_canon, WorkspaceEnv};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Arc;

impl Host {
    fn resolve_authorized_fs_path(&self, raw: &str) -> Result<PathBuf, String> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Err("路径不能为空".into());
        }
        let resolved = resolve_path(trimmed, &WorkspaceEnv::Local);
        self.workspace_registry
            .authorize_existing_or_parent(&resolved)
    }

    pub(super) async fn execute_fs_command(
        self: &Arc<Self>,
        principal: &Principal,
        command: &Command,
    ) -> Result<Value, String> {
        let payload = &command.payload;
        match command.operation.as_str() {
            "fs.roots" => Ok(json!({ "roots": list_host_roots() })),
            "fs.browseDir" => {
                // Authenticated host directory browsing for RemoteDirectoryPickerModal.
                let path = text(payload, "path");
                let show_hidden = payload
                    .get("showHidden")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let target = if path.trim().is_empty() {
                    dirs::home_dir()
                        .map(|p| to_canon(&p))
                        .unwrap_or_else(|| "/".into())
                } else {
                    path
                };
                let fs = self.fs.clone();
                let target_clone = target.clone();
                let entries = tokio::task::spawn_blocking(move || {
                    fs.read_dir(&target_clone, show_hidden, &WorkspaceEnv::Local)
                })
                .await
                .map_err(|e| e.to_string())??;
                let canonical = std::fs::canonicalize(&target)
                    .map(|p| to_canon(&p))
                    .unwrap_or(target);
                Ok(json!({
                    "path": canonical,
                    "entries": entries,
                }))
            }
            "fs.readDir" => {
                let raw = text(payload, "path");
                let canonical = self.resolve_authorized_fs_path(&raw)?;
                let show_hidden = payload
                    .get("showHidden")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let fs = self.fs.clone();
                let path_str = to_canon(&canonical);
                let entries = tokio::task::spawn_blocking(move || {
                    fs.read_dir(&path_str, show_hidden, &WorkspaceEnv::Local)
                })
                .await
                .map_err(|e| e.to_string())??;
                Ok(json!(entries))
            }
            "fs.stat" => {
                let raw = text(payload, "path");
                let canonical = self.resolve_authorized_fs_path(&raw)?;
                let fs = self.fs.clone();
                let path_str = to_canon(&canonical);
                let stat = tokio::task::spawn_blocking(move || {
                    fs.stat(&path_str, &WorkspaceEnv::Local)
                })
                .await
                .map_err(|e| e.to_string())??;
                Ok(json!(stat))
            }
            "fs.readText" => {
                let raw = text(payload, "path");
                let canonical = self.resolve_authorized_fs_path(&raw)?;
                let force = payload
                    .get("force")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let fs = self.fs.clone();
                let res = tokio::task::spawn_blocking(move || fs.read_text(&canonical, force))
                    .await
                    .map_err(|e| e.to_string())??;
                Ok(json!(res))
            }
            "fs.writeText" => {
                self.require_device_write(principal)?;
                let raw = text(payload, "path");
                let canonical = self.resolve_authorized_fs_path(&raw)?;
                let content = payload
                    .get("content")
                    .and_then(Value::as_str)
                    .ok_or("缺少文件内容")?
                    .to_owned();
                let encoding = payload.get("encoding").and_then(Value::as_str).map(str::to_owned);
                let expected_etag = payload
                    .get("expectedEtag")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let expected_mtime = payload.get("expectedMtime").and_then(Value::as_u64);
                let fs = self.fs.clone();
                let res = tokio::task::spawn_blocking(move || {
                    fs.write_text(
                        &canonical,
                        &content,
                        encoding.as_deref(),
                        expected_etag.as_deref(),
                        expected_mtime,
                    )
                })
                .await
                .map_err(|e| e.to_string())?;
                match res {
                    Ok(ok) => Ok(json!(ok)),
                    Err(crate::fs::WriteFileError::Conflict(conflict)) => {
                        Err(format!("CONFLICT: {}", serde_json::to_string(&conflict).unwrap_or(conflict.message)))
                    }
                    Err(crate::fs::WriteFileError::Io(e)) => Err(e),
                }
            }
            "fs.createFile" => {
                self.require_device_write(principal)?;
                let canonical = self.resolve_authorized_fs_path(&text(payload, "path"))?;
                let fs = self.fs.clone();
                tokio::task::spawn_blocking(move || fs.create_file(&canonical))
                    .await
                    .map_err(|e| e.to_string())??;
                Ok(json!({ "ok": true }))
            }
            "fs.createDir" => {
                self.require_device_write(principal)?;
                let canonical = self.resolve_authorized_fs_path(&text(payload, "path"))?;
                let fs = self.fs.clone();
                tokio::task::spawn_blocking(move || fs.create_dir(&canonical))
                    .await
                    .map_err(|e| e.to_string())??;
                Ok(json!({ "ok": true }))
            }
            "fs.rename" => {
                self.require_device_write(principal)?;
                let from = self.resolve_authorized_fs_path(&text(payload, "from"))?;
                let to = self.resolve_authorized_fs_path(&text(payload, "to"))?;
                let fs = self.fs.clone();
                tokio::task::spawn_blocking(move || fs.rename(&from, &to))
                    .await
                    .map_err(|e| e.to_string())??;
                Ok(json!({ "ok": true }))
            }
            "fs.delete" => {
                self.require_device_write(principal)?;
                let canonical = self.resolve_authorized_fs_path(&text(payload, "path"))?;
                let fs = self.fs.clone();
                tokio::task::spawn_blocking(move || fs.delete(&canonical))
                    .await
                    .map_err(|e| e.to_string())??;
                Ok(json!({ "ok": true }))
            }
            "fs.search" => {
                let root = self.resolve_authorized_fs_path(&text(payload, "root"))?;
                let query = text(payload, "query");
                let limit = payload
                    .get("limit")
                    .and_then(Value::as_u64)
                    .unwrap_or(100) as usize;
                let rid = payload
                    .get("requestId")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let fs = self.fs.clone();
                let hits = tokio::task::spawn_blocking(move || {
                    fs.search_files(&root, &query, limit, rid.as_deref())
                })
                .await
                .map_err(|e| e.to_string())??;
                Ok(json!({ "hits": hits }))
            }
            "fs.search.cancel" => {
                let rid = text(payload, "requestId");
                self.fs.cancel_search(&rid);
                Ok(json!({ "ok": true }))
            }
            "fs.grep" => {
                let root = self.resolve_authorized_fs_path(&text(payload, "root"))?;
                let pattern = text(payload, "pattern");
                let case_sensitive = payload
                    .get("caseSensitive")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let regex = payload
                    .get("regex")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let limit = payload
                    .get("limit")
                    .and_then(Value::as_u64)
                    .unwrap_or(200) as usize;
                let rid = payload
                    .get("requestId")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let fs = self.fs.clone();
                let matches = tokio::task::spawn_blocking(move || {
                    fs.grep(&root, &pattern, case_sensitive, regex, limit, rid.as_deref())
                })
                .await
                .map_err(|e| e.to_string())??;
                Ok(json!({ "matches": matches }))
            }
            "fs.watch.add" => {
                let paths: Vec<String> = payload
                    .get("paths")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|v| v.as_str().map(str::to_string))
                            .collect()
                    })
                    .unwrap_or_default();
                self.fs
                    .watch_add(&self.workspace_registry, paths, &WorkspaceEnv::Local)?;
                Ok(json!({ "ok": true }))
            }
            "fs.watch.remove" => {
                let paths: Vec<String> = payload
                    .get("paths")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|v| v.as_str().map(str::to_string))
                            .collect()
                    })
                    .unwrap_or_default();
                self.fs.watch_remove(paths, &WorkspaceEnv::Local)?;
                Ok(json!({ "ok": true }))
            }
            op => Err(format!("不支持的文件操作：{op}")),
        }
    }

    pub(super) async fn execute_pty_command(
        self: &Arc<Self>,
        principal: &Principal,
        command: &Command,
    ) -> Result<Value, String> {
        let payload = &command.payload;
        match command.operation.as_str() {
            "pty.list" => Ok(json!({ "sessions": self.pty.list() })),
            "pty.open" => {
                self.require_device_write(principal)?;
                let cols = payload
                    .get("cols")
                    .and_then(Value::as_u64)
                    .unwrap_or(100) as u16;
                let rows = payload
                    .get("rows")
                    .and_then(Value::as_u64)
                    .unwrap_or(30) as u16;
                let cwd = payload
                    .get("cwd")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let shell = payload
                    .get("shell")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let pty = self.pty.clone();
                let registry = self.workspace_registry.clone();
                let owner = principal.id.clone();
                let info = tokio::task::spawn_blocking(move || {
                    pty.open(
                        &registry,
                        cols,
                        rows,
                        cwd.as_deref(),
                        shell.as_deref(),
                        Some(&owner),
                    )
                    .map(|s| s.info())
                })
                .await
                .map_err(|e| e.to_string())??;
                self.emit_event("pty.changed", json!({ "sessions": self.pty.list() }));
                Ok(json!(info))
            }
            "pty.resize" => {
                self.require_device_write(principal)?;
                let id = payload
                    .get("id")
                    .and_then(Value::as_u64)
                    .ok_or("缺少终端会话 ID")? as u32;
                let cols = payload
                    .get("cols")
                    .and_then(Value::as_u64)
                    .unwrap_or(100) as u16;
                let rows = payload
                    .get("rows")
                    .and_then(Value::as_u64)
                    .unwrap_or(30) as u16;
                let force = payload
                    .get("force")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let session = self.pty.get(id).ok_or("终端会话不存在")?;
                let applied = session.resize(cols, rows, Some(&principal.id), force)?;
                Ok(json!({ "applied": applied }))
            }
            "pty.close" => {
                self.require_device_write(principal)?;
                let id = payload
                    .get("id")
                    .and_then(Value::as_u64)
                    .ok_or("缺少终端会话 ID")? as u32;
                self.pty.close(id)?;
                self.emit_event("pty.changed", json!({ "sessions": self.pty.list() }));
                Ok(json!({ "closed": true }))
            }
            op => Err(format!("不支持的终端操作：{op}")),
        }
    }
}
