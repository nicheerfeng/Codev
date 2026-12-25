use super::super::{bridge::lock, coordinator::Host, metadata, protocol::*};
use serde_json::{json, Value};
use std::path::PathBuf;

impl Host {
    pub(in crate::agent_host) async fn agent_file(
        &self,
        id: &str,
        params: &Value,
        write: bool,
        allow_outside_policy: bool,
    ) -> Result<Value, String> {
        let view = self.view(id)?;
        let policy = self.host_tools_policy(&view.binding.harness_id);
        if write && policy.write == "deny" {
            return Err("当前策略禁止代理写入工作区文件".into());
        }
        if !write && policy.read == "deny" {
            return Err("当前策略禁止代理读取工作区文件".into());
        }
        let root_raw = lock(&self.state)
            .workspaces
            .get(&view.binding.workspace_id)
            .map(|w| w.cwd.clone())
            .ok_or("工作区不存在")?;
        let req_raw = PathBuf::from(text(params, "path"));
        let (root, canonical) = tokio::task::spawn_blocking(move || {
            let root = std::fs::canonicalize(root_raw).map_err(|e| e.to_string())?;
            let requested = if req_raw.is_absolute() {
                req_raw
            } else {
                root.join(req_raw)
            };
            let canonical = if requested.exists() {
                std::fs::canonicalize(&requested).map_err(|e| e.to_string())?
            } else {
                // Walk up to the nearest existing ancestor so creating files inside
                // not-yet-created nested directories works while rejecting `..` escapes.
                let mut suffix = Vec::new();
                let mut cursor = requested.as_path();
                loop {
                    if cursor.exists() {
                        break;
                    }
                    let name = cursor.file_name().ok_or("父目录不存在")?;
                    if name == std::ffi::OsStr::new("..") {
                        return Err("文件路径不能包含 ..".into());
                    }
                    suffix.push(name.to_os_string());
                    cursor = cursor.parent().ok_or("父目录不存在")?;
                }
                let mut base = std::fs::canonicalize(cursor).map_err(|e| e.to_string())?;
                for part in suffix.into_iter().rev() {
                    if part == std::ffi::OsStr::new("..") {
                        return Err("文件路径不能包含 ..".into());
                    }
                    base.push(part);
                }
                base
            };
            Ok::<_, String>((root, canonical))
        })
        .await
        .map_err(|e| e.to_string())??;
        let outside_allowed = allow_outside_policy && policy.allow_outside_workspace;
        if !outside_allowed && !canonical.starts_with(&root) {
            return Err("代理文件请求超出绑定工作区".into());
        }
        if write {
            let content = text(params, "content");
            if content.len() > 8 * 1024 * 1024 {
                return Err("文件内容超过限制".into());
            }
            let runtime = lock(&self.runtimes).get(id).cloned();
            let auto_allow = policy.write == "allow"
                || runtime
                    .as_ref()
                    .and_then(|r| r.acp_state())
                    .is_some_and(|acp| acp.session_auto_write.load(std::sync::atomic::Ordering::Acquire));
            if !auto_allow {
                let Some(runtime) = runtime else {
                    return Err("写入需要运行时确认".into());
                };
                let rel = canonical
                    .strip_prefix(&root)
                    .map(metadata::display_path)
                    .unwrap_or_else(|_| metadata::display_path(&canonical));
                let existing = tokio::fs::read_to_string(&canonical).await.unwrap_or_default();
                let preview = if existing.is_empty() {
                    format!(
                        "新建文件 {rel}（{} 字节）\n{}",
                        content.len(),
                        content.lines().take(20).collect::<Vec<_>>().join("\n")
                    )
                } else {
                    format!(
                        "覆盖写入 {rel}（原 {} 字节 -> 新 {} 字节）\n{}",
                        existing.len(),
                        content.len(),
                        content.lines().take(20).collect::<Vec<_>>().join("\n")
                    )
                };
                let acp = runtime.acp_state().ok_or("非 ACP 运行时")?;
                let request_id = format!("fs-write:{}", new_id());
                let fs_title = format!("写入工作区文件：{rel}");
                let fs_preview = preview.clone();
                let (tx, rx) = tokio::sync::oneshot::channel();
                lock(&acp.fs_approvals).insert(request_id.clone(), tx);
                self.update(id, Some(&runtime.instance), |v| {
                    v.capabilities.supports_permission = true;
                    v.pending_requests.push(PendingRequest {
                        id: request_id.clone(),
                        kind: "permission".into(),
                        title: fs_title.clone(),
                        message: preview,
                        options: vec![
                            json!({"optionId":"allow_once","name":"允许本次写入","kind":"allow_once"}),
                            json!({"optionId":"allow_session","name":"本会话允许自动写入","kind":"allow_always"}),
                            json!({"optionId":"reject","name":"拒绝写入","kind":"reject_once"}),
                        ],
                        default_value: "reject".into(),
                    });
                });
                self.project_permission_to_inbox(
                    id,
                    &request_id,
                    &fs_title,
                    &fs_preview,
                    Some(vec![
                        "允许本次写入".into(),
                        "本会话允许自动写入".into(),
                        "拒绝写入".into(),
                    ]),
                );
                let approved = rx.await.unwrap_or(false);
                self.update(id, Some(&runtime.instance), |v| {
                    v.pending_requests.retain(|p| p.id != request_id);
                });
                if !approved {
                    return Err("用户拒绝写入文件".into());
                }
            }
            tokio::fs::write(canonical, content)
                .await
                .map_err(|e| e.to_string())?;
            Ok(json!({}))
        } else {
            let meta = tokio::fs::metadata(&canonical)
                .await
                .map_err(|e| e.to_string())?;
            if meta.len() > 8 * 1024 * 1024 {
                return Err("文件超过读取限制".into());
            }
            let content = tokio::fs::read_to_string(canonical)
                .await
                .map_err(|e| e.to_string())?;
            let start = params
                .get("line")
                .and_then(Value::as_u64)
                .unwrap_or(1)
                .saturating_sub(1) as usize;
            let limit = params
                .get("limit")
                .and_then(Value::as_u64)
                .unwrap_or(u64::MAX)
                .min(usize::MAX as u64) as usize;
            Ok(json!({
                "content": content.lines().skip(start).take(limit).collect::<Vec<_>>().join("\n")
            }))
        }
    }
}
