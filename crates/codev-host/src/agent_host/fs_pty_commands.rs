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
    pub(super) fn resolve_authorized_fs_path(&self, raw: &str) -> Result<PathBuf, String> {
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
            "fs.roots" => {
                self.require_device_write(principal)?;
                Ok(json!({ "roots": list_host_roots() }))
            }
            "fs.browseDir" => {
                self.require_device_write(principal)?;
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
                let (canonical, entries) = tokio::task::spawn_blocking(move || {
                    let entries = fs.read_dir(&target, show_hidden, &WorkspaceEnv::Local)?;
                    let canonical = std::fs::canonicalize(&target)
                        .map(|p| to_canon(&p))
                        .unwrap_or(target);
                    Ok::<_, String>((canonical, entries))
                })
                .await
                .map_err(|e| e.to_string())??;
                Ok(json!({
                    "path": canonical,
                    "entries": entries,
                }))
            }
            "fs.readDir" => {
                let raw = text(payload, "path");
                let show_hidden = payload
                    .get("showHidden")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let host = self.clone();
                let entries = tokio::task::spawn_blocking(move || {
                    let canonical = host.resolve_authorized_fs_path(&raw)?;
                    let path_str = to_canon(&canonical);
                    host.fs.read_dir(&path_str, show_hidden, &WorkspaceEnv::Local)
                })
                .await
                .map_err(|e| e.to_string())??;
                Ok(json!(entries))
            }
            "fs.stat" => {
                let raw = text(payload, "path");
                let host = self.clone();
                let stat = tokio::task::spawn_blocking(move || {
                    let canonical = host.resolve_authorized_fs_path(&raw)?;
                    let path_str = to_canon(&canonical);
                    host.fs.stat(&path_str, &WorkspaceEnv::Local)
                })
                .await
                .map_err(|e| e.to_string())??;
                Ok(json!(stat))
            }
            "fs.readText" => {
                let raw = text(payload, "path");
                let force = payload
                    .get("force")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let host = self.clone();
                let res = tokio::task::spawn_blocking(move || {
                    let canonical = host.resolve_authorized_fs_path(&raw)?;
                    host.fs.read_text(&canonical, force)
                })
                .await
                .map_err(|e| e.to_string())??;
                Ok(json!(res))
            }
            "fs.writeText" => {
                self.require_device_write(principal)?;
                let raw = text(payload, "path");
                let content = payload
                    .get("content")
                    .and_then(Value::as_str)
                    .ok_or("缺少文件内容")?
                    .to_owned();
                let encoding = payload
                    .get("encoding")
                    .and_then(Value::as_str)
                    .map(str::to_owned);
                let expected_etag = payload
                    .get("expectedEtag")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let expected_mtime = payload.get("expectedMtime").and_then(Value::as_u64);
                let host = self.clone();
                let res = tokio::task::spawn_blocking(move || {
                    let canonical = host
                        .resolve_authorized_fs_path(&raw)
                        .map_err(crate::fs::WriteFileError::Io)?;
                    host.fs.write_text(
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
                    Err(crate::fs::WriteFileError::Conflict(conflict)) => Err(format!(
                        "CONFLICT: {}",
                        serde_json::to_string(&conflict).unwrap_or(conflict.message)
                    )),
                    Err(crate::fs::WriteFileError::Io(e)) => Err(e),
                }
            }
            "fs.createFile" => {
                self.require_device_write(principal)?;
                let raw = text(payload, "path");
                let host = self.clone();
                tokio::task::spawn_blocking(move || {
                    let canonical = host.resolve_authorized_fs_path(&raw)?;
                    host.fs.create_file(&canonical)
                })
                .await
                .map_err(|e| e.to_string())??;
                Ok(json!({ "ok": true }))
            }
            "fs.createDir" => {
                self.require_device_write(principal)?;
                let raw = text(payload, "path");
                let host = self.clone();
                tokio::task::spawn_blocking(move || {
                    let canonical = host.resolve_authorized_fs_path(&raw)?;
                    host.fs.create_dir(&canonical)
                })
                .await
                .map_err(|e| e.to_string())??;
                Ok(json!({ "ok": true }))
            }
            "fs.rename" => {
                self.require_device_write(principal)?;
                let raw_from = text(payload, "from");
                let raw_to = text(payload, "to");
                let host = self.clone();
                tokio::task::spawn_blocking(move || {
                    let from = host.resolve_authorized_fs_path(&raw_from)?;
                    let to = host.resolve_authorized_fs_path(&raw_to)?;
                    host.fs.rename(&from, &to)
                })
                .await
                .map_err(|e| e.to_string())??;
                Ok(json!({ "ok": true }))
            }
            "fs.delete" => {
                self.require_device_write(principal)?;
                let raw = text(payload, "path");
                let host = self.clone();
                tokio::task::spawn_blocking(move || {
                    let canonical = host.resolve_authorized_fs_path(&raw)?;
                    host.fs.delete(&canonical)
                })
                .await
                .map_err(|e| e.to_string())??;
                Ok(json!({ "ok": true }))
            }
            "fs.search" => {
                let raw_root = text(payload, "root");
                let query = text(payload, "query");
                let limit = payload
                    .get("limit")
                    .and_then(Value::as_u64)
                    .unwrap_or(100) as usize;
                let rid = payload
                    .get("requestId")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let host = self.clone();
                let hits = tokio::task::spawn_blocking(move || {
                    let root = host.resolve_authorized_fs_path(&raw_root)?;
                    host.fs.search_files(&root, &query, limit, rid.as_deref())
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
                let raw_root = text(payload, "root");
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
                let host = self.clone();
                let matches = tokio::task::spawn_blocking(move || {
                    let root = host.resolve_authorized_fs_path(&raw_root)?;
                    host.fs
                        .grep(&root, &pattern, case_sensitive, regex, limit, rid.as_deref())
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
                let host = self.clone();
                tokio::task::spawn_blocking(move || {
                    host.fs
                        .watch_add(&host.workspace_registry, paths, &WorkspaceEnv::Local)
                })
                .await
                .map_err(|e| e.to_string())??;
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
                let host = self.clone();
                tokio::task::spawn_blocking(move || {
                    host.fs.watch_remove(paths, &WorkspaceEnv::Local)
                })
                .await
                .map_err(|e| e.to_string())??;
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
                let info = tokio::task::spawn_blocking(move || {
                    pty.open_remote(&registry, cols, rows, cwd.as_deref(), shell)
                        .map(|s| s.info())
                })
                .await
                .map_err(|e| e.to_string())??;
                Ok(json!(info))
            }
            "pty.close" => {
                self.require_device_write(principal)?;
                let id = payload
                    .get("id")
                    .and_then(Value::as_u64)
                    .ok_or("缺少终端会话 ID")? as u32;
                self.pty.close(id)?;

                Ok(json!({ "closed": true }))
            }
            op => Err(format!("不支持的终端操作：{op}")),
        }
    }
}
