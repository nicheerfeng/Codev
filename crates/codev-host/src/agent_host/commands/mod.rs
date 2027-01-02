//! Top-level command router and session command handlers for `agent_host`.
//! Domain-specific handlers live in `admin_commands.rs`, `vcs_commands.rs`, and runtime
//! execution delegates to `adapter.rs`.

mod fork;
mod prompt;
mod settings;
use prompt::validate_prompt_payload;

use super::{
    adapter::{SessionPhase, QUERY_TIMEOUT},
    bridge::{lock, Bridge, Wire},
    contracts::is_read_only_operation,
    coordinator::{CachedRequest, Host, Runtime},
    driver::{driver_for, driver_for_wire},
    protocol::*,
};
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;

fn clear_temporary(view: &mut SessionView) -> Option<SessionBinding> {
    if view.binding.temporary {
        view.binding.temporary = false;
        Some(view.binding.clone())
    } else {
        None
    }
}

impl Host {
    /// Bounded mutation replay protection, scoped to one authenticated device and host lifetime.
    pub async fn dispatch(
        self: &Arc<Self>,
        principal: &Principal,
        command: Command,
    ) -> Result<Value, String> {
        if command.request_id.is_empty() || command.request_id.len() > 128 {
            return Err("请求标识无效".into());
        }
        if is_read_only_operation(command.operation.as_str()) {
            return self.execute(principal, command).await;
        }
        let key = format!("{}:{}", principal.id, command.request_id);
        let fingerprint = super::auth::hash(
            &json!([
                command.operation,
                command.session_id,
                command.instance_id,
                command.payload
            ])
            .to_string(),
        );
        let existing = {
            let mut cache = lock(&self.requests);
            if let Some(request) = cache.get(&key) {
                if request.fingerprint != fingerprint {
                    return Err("同一请求标识不能用于不同操作".into());
                }
                Some(request.reply.subscribe())
            } else {
                if cache.len() > 1024 {
                    return Err("请求过多，请稍后重试".into());
                }
                let (tx, _) = tokio::sync::watch::channel(None);
                cache.insert(
                    key.clone(),
                    CachedRequest {
                        fingerprint,
                        reply: tx,
                    },
                );
                None
            }
        };
        if let Some(mut receiver) = existing {
            loop {
                let result = { receiver.borrow().clone() };
                if let Some(result) = result {
                    return result;
                }
                receiver.changed().await.map_err(|_| "原请求已关闭")?;
            }
        }
        let result = self.execute(principal, command).await;
        if let Some(cached) = lock(&self.requests).get(&key) {
            cached.reply.send_replace(Some(result.clone()));
        }
        let mut done = lock(&self.completed);
        done.push_back(key);
        while done.len() > 128 {
            if let Some(key) = done.pop_front() {
                lock(&self.requests).remove(&key);
            }
        }
        result
    }

    async fn execute(
        self: &Arc<Self>,
        principal: &Principal,
        command: Command,
    ) -> Result<Value, String> {
        let operation = command.operation.as_str();
        if !is_read_only_operation(operation)
            && (operation.starts_with("session.")
                || matches!(operation, "permission.respond" | "extension.respond"))
        {
            self.require_device_write(principal)?;
        }
        if let Some(id) = &command.session_id {
            let view = self.view(id)?;
            if view.binding.read_only
                && matches!(
                    operation,
                    "session.prompt"
                        | "session.model"
                        | "session.thinking"
                        | "session.config"
                        | "session.compact"
                        | "session.fork"
                )
            {
                return Err("该会话当前只读，不能向原生会话写入操作".into());
            }
            if let Some(expected) = &command.instance_id {
                if self.view(id)?.instance_id.as_ref() != Some(expected) {
                    return Err("会话运行实例已变化，请刷新后重试".into());
                }
            }
        }

        match operation {
            "client.hello" | "host.snapshot" | "host.resync" => {
                Ok(self.snapshot_for(principal))
            }
            op if op.starts_with("workspace.") => {
                self.execute_workspace_command(principal, &command).await
            }
            op if op.starts_with("harness.")
                || op.starts_with("pi.")
                || op.starts_with("usage.") =>
            {
                self.execute_harness_and_settings_command(principal, &command)
                    .await
            }
            op if op.starts_with("host.") => {
                self.execute_host_admin_command(principal, &command).await
            }
            op if op.starts_with("vcs.") || op.starts_with("forge.") => {
                self.execute_vcs_or_forge(principal, &command).await
            }
            op if op.starts_with("fs.") => {
                self.execute_fs_command(principal, &command).await
            }
            op if op.starts_with("pty.") => {
                self.execute_pty_command(principal, &command).await
            }
            op if op.starts_with("bot.") => {
                Box::pin(self.execute_bot_command(principal, &command)).await
            }
            op if op.starts_with("cron.") => {
                Box::pin(self.execute_cron_command(principal, &command)).await
            }
            op if op.starts_with("session.")
                || matches!(op, "runtime.subscribe" | "permission.respond" | "extension.respond") =>
            {
                self.execute_session_command(principal, &command).await
            }
            _ => Err(format!("不支持的主机操作：{operation}")),
        }
    }

    pub(in crate::agent_host) async fn execute_session_command(
        self: &Arc<Self>,
        principal: &Principal,
        command: &Command,
    ) -> Result<Value, String> {
        let operation = command.operation.as_str();
        let payload = &command.payload;
        match operation {
            "session.list" => Ok(json!(lock(&self.state)
                .sessions
                .values()
                .map(super::coordinator::summary)
                .collect::<Vec<_>>())),
            "session.create" => {
                let harness_id = text(payload, "harnessId");
                let id = if text(payload, "kind") == "chat" {
                    self.create_chat_session(&harness_id, &text(payload, "title"))?
                } else {
                    self.create(
                        &text(payload, "workspaceId"),
                        &harness_id,
                        &text(payload, "title"),
                    )?
                };
                let harness_kind = self
                    .harnesses()
                    .into_iter()
                    .find(|d| d.id == harness_id)
                    .map(|d| d.kind)
                    .unwrap_or_else(|| "acp".to_string());
                let driver = super::driver::driver_for_kind(&harness_id, &harness_kind);
                if driver.wire() == Wire::Pi {
                    self.update(&id, None, |view| {
                        view.capabilities = driver.baseline_capabilities();
                    });
                    if lock(&self.pi_model_catalog).revision.is_empty() {
                        let _ = self.refresh_pi_model_catalog();
                    }
                    self.refresh_pi_model_choices(&id);
                } else if driver.supports_offline_model_config() {
                    self.refresh_acp_offline_choices(&id);
                }
                let should_connect = payload
                    .get("connect")
                    .and_then(Value::as_bool)
                    .unwrap_or(true)
                    && !driver.baseline_capabilities().is_desktop_only_managed;
                let auto_connect = payload
                    .get("autoConnect")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                if should_connect {
                    self.ensure_runtime(&id).await?;
                } else if auto_connect && driver.auto_connect_on_create() {
                    let host = self.clone();
                    let sid = id.clone();
                    tokio::spawn(async move {
                        if let Err(err) = host.start_runtime(&sid, true, false, None).await {
                            host.update(&sid, None, |view| {
                                if view.state != "idle" && view.error.is_none() {
                                    view.error = Some(err.clone());
                                }
                            });
                        }
                    });
                }
                Ok(json!(self.view(&id)?))
            }
            "session.open" | "runtime.subscribe" => {
                let id = command.session_id.as_deref().ok_or("缺少会话标识")?;
                let view = self.view(id)?;
                if super::driver::driver_for(&view.binding.harness_id).is_pi_family() && view.models.is_empty() {
                    if lock(&self.pi_model_catalog).revision.is_empty() {
                        let _ = self.refresh_pi_model_catalog();
                    }
                    self.refresh_pi_model_choices(id);
                } else if matches!(
                    view.binding.harness_id.as_str(),
                    "acp:antigravity" | "acp:codex"
                ) && view.instance_id.is_none()
                    && (view.models.is_empty() || view.thinking_levels.is_empty())
                {
                    self.refresh_acp_offline_choices(id);
                }
                let view = self.view(id)?;
                if payload.get("loadHistory").and_then(Value::as_bool) != Some(false)
                    && !view.history_loaded && view.instance_id.is_none()
                {
                    self.load_history(id, None).await?;
                }
                if payload.get("connect").and_then(Value::as_bool) == Some(true) {
                    self.require_device_write(principal)?;
                    self.ensure_runtime(id).await?;
                }
                let result = self.session_view_for(self.view(id)?, principal);
                Ok(result)
            }
            "session.history" => {
                let id = command.session_id.as_deref().ok_or("缺少会话标识")?;
                self.load_history(
                    id,
                    payload
                        .get("before")
                        .and_then(Value::as_u64)
                        .map(|n| n as usize),
                )
                .await
            }
            "session.models.refresh" => {
                let id = command.session_id.as_deref().ok_or("缺少会话标识")?;
                if !super::driver::driver_for(&self.view(id)?.binding.harness_id).is_pi_family() {
                    return Err("此操作仅适用于 Pi 模型目录".into());
                }
                let _ = self.refresh_pi_model_catalog();
                self.refresh_pi_model_choices(id);
                Ok(self.session_view_for(self.view(id)?, principal))
            }
            "session.connect" => {
                let id = command.session_id.as_deref().ok_or("缺少会话标识")?;
                self.ensure_runtime(id).await?;
                Ok(json!(self.view(id)?))
            }
            "session.prompt" => {
                let id = command.session_id.as_deref().ok_or("缺少会话标识")?;
                let optimistic_id = payload
                    .get("optimisticId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                if let Some(ref opt_id) = optimistic_id {
                    if self.check_and_record_send_dedupe(id, opt_id) {
                        return Ok(json!({"accepted": true, "deduped": true}));
                    }
                }
                if !payload["browser"].is_null() {
                    principal.require_desktop()?;
                    if payload["steer"] == true || payload["queue"] == true || self.view(id)?.busy() {
                        return Err("请在当前回合结束后发起浏览任务".into());
                    }
                }
                let prepared = self.prepare_references(id, payload).await?;
                let payload = prepared.as_ref();
                let _providers = tokio::time::timeout(Duration::from_secs(20), self.provider_gate.read())
                    .await.map_err(|_| "等待代理供应商配置超时，消息未发送")?;
                let runtime = self.start_runtime(id, false, false, command.instance_id.as_deref()).await?;
                runtime.device_read_only.store(
                    self.is_device_read_only(principal),
                    std::sync::atomic::Ordering::Release,
                );
                let runtime = self.refresh_pi_runtime_for_send(id, runtime).await?;
                let _gate = tokio::time::timeout(Duration::from_secs(20), runtime.gate.lock())
                    .await.map_err(|_| "等待会话配置超时，消息未发送")?;
                if runtime.closing.load(std::sync::atomic::Ordering::Acquire)
                    || self.view(id)?.instance_id.as_deref() != Some(runtime.instance.as_str())
                {
                    return Err("会话运行实例已变化，消息未发送".into());
                }
                let view = self.view(id)?;
                if runtime.bridge.wire == Wire::Pi && view.model.is_none() {
                    return Err("Pi 没有可用模型，请检查共享模型和登录配置，消息未发送".into());
                }
                if !view.busy() {
                    self.apply_pending_config(id, &runtime).await?;
                }
                if view.state == "working" && payload["steer"] == true {
                    let images = payload["images"].as_array().map(Vec::as_slice).unwrap_or(&[]);
                    validate_prompt_payload(&text(payload, "text"), images)?;
                    if !images.is_empty() && !view.capabilities.supports_images {
                        return Err("当前代理没有声明图片能力".into());
                    }
                    if self.adapter_steer_prompt(id, &runtime, payload.clone()).await? {
                        self.flush();
                        return Ok(json!({"accepted": true}));
                    }
                }
                let mut item = prepared.into_owned();
                // This marker is minted only by the host, never by the caller.
                if let Some(fields) = item.as_object_mut() {
                    fields.remove("browserSession");
                    if principal.desktop && (!view.busy() || fields.get("queue") == Some(&Value::Bool(true))) {
                        if let Some(session) = self.browser.session(id) {
                            fields.insert("browserSession".into(), json!(session));
                        }
                    }
                }
                self.accept_prompt(id, item)?;
                drop(_gate);
                self.flush();
                Ok(json!({"accepted": true}))
            }
            "session.cancel" => {
                let id = command.session_id.as_deref().ok_or("缺少会话标识")?;
                let runtime = lock(&self.runtimes)
                    .get(id)
                    .cloned()
                    .ok_or("会话没有运行")?;
                let managed = driver_for(&self.view(id)?.binding.harness_id).is_managed_pi();
                if managed && !matches!(self.view(id)?.state.as_str(), "working" | "compacting") {
                    return Ok(json!({}));
                }
                self.browser.finish(id, &runtime.instance);
                self.adapter_cancel_turn(id, runtime).await?;
                self.flush();
                Ok(json!({}))
            }
            "session.queue.flush" => {
                let id = command.session_id.as_deref().ok_or("缺少会话标识")?;
                let _providers = self.provider_gate.read().await;
                let runtime = self.start_runtime(id, false, false, command.instance_id.as_deref()).await?;
                runtime.device_read_only.store(
                    self.is_device_read_only(principal),
                    std::sync::atomic::Ordering::Release,
                );
                let runtime = self.refresh_pi_runtime_for_send(id, runtime).await?;
                let _gate = runtime.gate.lock().await;
                if !self.view(id)?.busy() {
                    self.apply_pending_config(id, &runtime).await?;
                }
                let next = {
                    let mut state = lock(&self.state);
                    let popped = state
                        .sessions
                        .get_mut(id)
                        .filter(|v| !v.busy() && !v.queue.is_empty())
                        .map(|v| {
                            v.state = SessionPhase::Working.as_str().into();
                            v.queue_paused = false;
                            v.error = None;
                            v.binding.updated_at = now();
                            v.revision += 1;
                            v.take_next_prompt()
                        });
                    if popped.is_some() {
                        state.dirty.insert(id.into());
                    }
                    popped
                };
                if let Some(next) = next {
                    self.flush();
                    self.schedule_prompt(id.to_string(), next);
                    return Ok(json!({ "flushed": true }));
                }
                Ok(json!({ "flushed": false }))
            }
            "session.queue.clear" => {
                let id = command.session_id.as_deref().ok_or("缺少会话标识")?;
                self.update(id, None, |v| { v.queue.clear(); v.queue_paused = false; });
                Ok(json!({}))
            }
            "session.mail.list" => {
                let id = command.session_id.as_deref().ok_or("缺少会话标识")?;
                let limit = payload
                    .get("limit")
                    .and_then(Value::as_u64)
                    .unwrap_or(50)
                    .clamp(1, 200) as usize;
                let unread_only = payload
                    .get("unreadOnly")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let rows = lock(&self.store)
                    .with_conn(|conn| codev_db::mailbox::list_inbox(conn, id, unread_only, limit))?;
                Ok(json!({ "messages": rows }))
            }
            "session.mail.read" => {
                let id = command.session_id.as_deref().ok_or("缺少会话标识")?;
                let ids: Vec<String> = payload
                    .get("ids")
                    .and_then(Value::as_array)
                    .map(|list| {
                        list.iter()
                            .filter_map(|value| value.as_str().map(str::to_string))
                            .collect()
                    })
                    .unwrap_or_default();
                if !ids.is_empty() {
                    lock(&self.store)
                        .with_conn(|conn| codev_db::mailbox::mark_read(conn, id, &ids, now_ms()))?;
                    self.refresh_unread_mail_cache();
                    lock(&self.state).global_dirty = true;
                }
                Ok(json!({}))
            }
            "session.queue.take" | "session.queue.remove" => {
                let id = command.session_id.as_deref().ok_or("缺少会话标识")?;
                let index = payload["index"].as_u64().map(|value| value as usize);
                let queue_id = text(payload, "id");
                let mut removed = None;
                self.update(id, None, |view| {
                    let index = if queue_id.is_empty() {
                        index.filter(|index| *index < view.queue.len())
                    } else {
                        view.queue.iter().position(|item| text(item, "id") == queue_id)
                    };
                    if let Some(index) = index {
                        removed = Some(view.queue.remove(index));
                    }
                });
                if operation == "session.queue.take" {
                    return removed.ok_or_else(|| "这条消息已开始发送或已移出队列".into());
                }
                Ok(json!({}))
            }
            "session.queue.update" => {
                let id = command.session_id.as_deref().ok_or("缺少会话标识")?;
                let edited = self.prepare_references(id, payload).await?;
                let next_text = text(&edited, "text");
                if next_text.trim().is_empty() {
                    return Err("内容不能为空".into());
                }
                let idx = payload
                    .get("index")
                    .and_then(Value::as_u64)
                    .map(|n| n as usize);
                let qid = text(payload, "id");
                self.update(id, None, |v| {
                    let target = if !qid.is_empty() {
                        v.queue.iter_mut().find(|item| text(item, "id") == qid)
                    } else {
                        idx.and_then(|i| v.queue.get_mut(i))
                    };
                    if let Some(item) = target {
                        if let Some(obj) = item.as_object_mut() {
                            obj.insert("text".into(), json!(next_text));
                            obj.insert("sessionRefs".into(), edited["sessionRefs"].clone());
                        }
                    }
                });
                Ok(json!({}))
            }
            "session.queue.move" => {
                let id = command.session_id.as_deref().ok_or("缺少会话标识")?;
                let from = payload.get("from").and_then(Value::as_u64).unwrap_or(0) as usize;
                let to = payload.get("to").and_then(Value::as_u64).unwrap_or(0) as usize;
                self.update(id, None, |v| {
                    if from < v.queue.len() && to < v.queue.len() && from != to {
                        let item = v.queue.remove(from);
                        v.queue.insert(to, item);
                    }
                });
                Ok(json!({}))
            }
            "session.queue.steer" => {
                let id = command.session_id.as_deref().ok_or("缺少会话标识")?;
                let idx = payload
                    .get("index")
                    .and_then(Value::as_u64)
                    .map(|n| n as usize);
                let qid = text(payload, "id");
                let active_runtime = { lock(&self.runtimes).get(id).cloned() };
                let _gate = if let Some(runtime) = &active_runtime { Some(runtime.gate.lock().await) } else { None };
                if let Some(runtime) = active_runtime.as_ref().filter(|rt| rt.bridge.wire == Wire::Pi) {
                    return if self.steer_pi(id, runtime, payload, true).await? {
                        Ok(json!({"steered": true}))
                    } else {
                        Ok(json!({"prioritized": true}))
                    };
                }
                let mut extracted: Option<(usize, Value)> = None;
                self.update(id, None, |v| {
                    let pos = if !qid.is_empty() {
                        v.queue.iter().position(|item| text(item, "id") == qid)
                    } else {
                        idx.filter(|i| *i < v.queue.len())
                    };
                    if let Some(i) = pos {
                        extracted = Some((i, v.queue.remove(i)));
                    }
                });
                let Some((position, mut item)) = extracted else {
                    return Err("排队消息不存在".into());
                };
                if let Some(runtime) = active_runtime.as_ref() {
                    match self.adapter_steer_prompt(id, runtime, item.clone()).await {
                        Ok(true) => {
                            self.flush();
                            return Ok(json!({"steered": true}));
                        }
                        Ok(false) => {}
                        Err(error) => {
                            self.update(id, None, |v| v.queue.insert(position.min(v.queue.len()), item));
                            return Err(error);
                        }
                    }
                }
                self.update(id, None, |v| {
                    if let Some(obj) = item.as_object_mut() {
                        obj.insert("steer".into(), json!(true));
                    }
                    v.queue.insert(0, item);
                });
                Ok(json!({ "prioritized": true }))
            }
            "session.error.clear" => {
                let id = command.session_id.as_deref().ok_or("缺少会话标识")?;
                self.update(id, None, |v| v.error = None);
                Ok(json!({}))
            }
            "session.close" => {
                let id = command.session_id.as_deref().ok_or("缺少会话标识")?;
                if self.view(id)?.busy()
                    && payload.get("force").and_then(Value::as_bool) != Some(true)
                {
                    return Err("运行中不能关闭进程，请先停止，或明确选择强制断开".into());
                }
                let managed = driver_for(&self.view(id)?.binding.harness_id).is_managed_pi();
                if managed {
                    let _profile = self.pi_rust_profile.lock().await;
                    self.stop_runtime_async(id, false).await?;
                } else {
                    self.stop_runtime_async(id, false).await?;
                }
                Ok(json!({}))
            }
            "session.promote" => {
                let id = command.session_id.as_deref().ok_or("缺少会话标识")?;
                let (_view, detached) = self.detach_or_promote_session(id)?;
                Ok(json!({ "id": id, "promoted": !detached, "detached": detached }))
            }
            "session.rename" | "session.archive" | "session.pin" => {
                let id = command.session_id.as_deref().ok_or("缺少会话标识")?;
                let view = match operation {
                    "session.rename" => {
                        let (renamed, _) =
                            self.rename_session(id, &text(payload, "title"), None, false).await?;
                        renamed
                    }
                    "session.pin" => {
                        let next_pin = payload.get("value").and_then(Value::as_bool);
                        if next_pin == Some(false) && self.is_bound_bot_session(id) {
                            return Err("Bot 绑定线程始终置顶，请先解绑 Bot".into());
                        }
                        self.pin_session(id, next_pin)?
                    }
                    _ => {
                        let current = self.view(id)?.binding.archived;
                        let next = payload
                            .get("value")
                            .and_then(Value::as_bool)
                            .unwrap_or(!current);
                        if next && self.is_bound_bot_session(id) {
                            return Err("该线程已绑定为 Bot 管家，请先解绑后再归档".into());
                        }
                        self.archive_session(id, next)?
                    }
                };
                Ok(json!(view))
            }
            "session.discard_empty" => {
                let id = command.session_id.as_deref().ok_or("缺少会话标识")?;
                if self.is_bound_bot_session(id) {
                    if let Ok(view) = self.view(id) {
                        if view.binding.temporary {
                            self.update(id, None, |v| {
                                v.binding.temporary = false;
                                v.binding.updated_at = now();
                            });
                            let _ = self.persist(id);
                            self.flush();
                        }
                    }
                    return Err("该线程已绑定为 Bot 管家，不能作为空会话清理".into());
                }
                let view = self.view(id)?;
                if view.busy() {
                    return Err("运行中的会话不能清理".into());
                }
                if view.binding.imported
                    || view.messages.iter().any(|message| message.role == "user")
                {
                    return Err("只能清理未发送消息的新会话".into());
                }
                self.remove_session_record(id, &view, false).await?;
                Ok(json!({"discarded": true}))
            }
            "session.delete" => {
                let id = command.session_id.as_deref().ok_or("缺少会话标识")?;
                if self.is_bound_bot_session(id) {
                    return Err("该线程已绑定为 Bot 管家，请先解绑后再删除".into());
                }
                let view = self.view(id)?;
                if view.busy() && view.binding.tmp_fork.is_none() {
                    return Err("运行中的会话不能删除，请先停止".into());
                }
                self.remove_session_record(id, &view, true).await?;
                let tmp_children: Vec<(String, SessionView)> = {
                    let st = lock(&self.state);
                    st.sessions
                        .iter()
                        .filter(|(_, child)| {
                            child
                                .binding
                                .tmp_fork
                                .as_ref()
                                .is_some_and(|m| m.parent_session_id == id)
                        })
                        .map(|(cid, cv)| (cid.clone(), cv.clone()))
                        .collect()
                };
                for (child_id, child_view) in tmp_children {
                    let _ = self.remove_session_record(&child_id, &child_view, true).await;
                }
                Ok(json!({"deleted": true}))
            }
            "session.file.read" => {
                let id = command.session_id.as_deref().ok_or("缺少会话标识")?;
                self.agent_file(id, payload, false, principal.desktop).await
            }
            "session.image.read" => {
                let id = command.session_id.as_deref().ok_or("缺少会话标识")?;
                self.read_session_image(id, &text(payload, "uri")).await
            }
            "session.model" | "session.thinking" | "session.config" | "session.compact"
            | "session.commands" => {
                let id = command.session_id.as_deref().ok_or("缺少会话标识")?;
                if operation == "session.model" {
                    let current = self.view(id)?;
                    if super::driver::driver_for(&current.binding.harness_id).is_pi_family() {
                        return self.select_pi_model(id, payload).await;
                    }
                    if matches!(
                        current.binding.harness_id.as_str(),
                        "acp:antigravity" | "acp:codex"
                    ) && current.instance_id.is_none()
                    {
                        let model_id = text(payload, "modelId");
                        if model_id.is_empty() {
                            return Err("缺少模型标识".into());
                        }
                        let matched = current
                            .models
                            .iter()
                            .find(|m| text(m, "id") == model_id)
                            .cloned()
                            .ok_or("模型不在当前可用列表中")?;
                        let provider = text(&matched, "provider");
                        self.record_session_preference(id, true, |prefs| {
                            prefs.model_id = Some(model_id.clone());
                            if !provider.is_empty() {
                                prefs.model_provider = Some(provider.clone());
                            }
                        })?;
                        self.update(id, None, |view| {
                            view.model = Some(matched.clone());
                        });
                        return Ok(json!({ "model": matched }));
                    }
                }
                if operation == "session.thinking" {
                    let current = self.view(id)?;
                    if matches!(
                        current.binding.harness_id.as_str(),
                        "pi" | "pi-rust" | "acp:antigravity" | "acp:codex"
                    ) && current.instance_id.is_none()
                    {
                        let level = text(payload, "level");
                        if level.is_empty() || (!current.thinking_levels.is_empty() && !current.thinking_levels.contains(&level)) {
                            return Err("无效的思考等级".into());
                        }
                        self.record_session_preference(id, true, |prefs| {
                            prefs.thinking_level = Some(level.clone());
                        })?;
                        self.update(id, None, |view| {
                            view.thinking_level = level.clone();
                        });
                        return Ok(json!({ "thinkingLevel": level }));
                    }
                }
                let runtime = self.ensure_runtime(id).await?;
                let _profile = if operation == "session.model"
                    && driver_for(&self.view(id)?.binding.harness_id).is_managed_pi()
                {
                    Some(self.pi_rust_profile.lock().await)
                } else { None };
                if operation == "session.compact" {
                    let view = self.view(id)?;
                    if driver_for(&view.binding.harness_id).is_pi_family() {
                        return self.compact_pi(id, &runtime, &payload["instructions"]).await;
                    }
                    let compact_cmd = view
                        .commands
                        .iter()
                        .filter_map(|cmd| cmd.get("name").and_then(Value::as_str))
                        .find(|name| matches!(name.to_ascii_lowercase().as_str(), "compact" | "compress"))
                        .map(str::to_string);
                    let Some(cmd_name) = compact_cmd else {
                        return Err("该代理没有声明压缩能力".into());
                    };
                    if view.busy() {
                        return Err("当前会话正在运行，请稍后再压缩".into());
                    }
                    let instructions = payload
                        .get("instructions")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    let prompt = if instructions.is_empty() {
                        format!("/{cmd_name}")
                    } else {
                        format!("/{cmd_name} {instructions}")
                    };
                    self.accept_prompt(id, json!({ "text": prompt }))?;
                    self.flush();
                    return Ok(json!({ "accepted": true, "command": cmd_name }));
                }
                let _gate = runtime.gate.lock().await;
                let view = self.view(id)?;
                if view.busy() {
                    if matches!(
                        operation,
                        "session.model" | "session.thinking" | "session.config"
                    ) {
                        self.queue_session_setting(id, &runtime, operation, payload)?;
                        let _ = self.save_setting_preference(
                            id,
                            runtime.bridge.wire,
                            &view,
                            operation,
                            payload,
                            true,
                        );
                        let updated = self.view(id)?;
                        return Ok(json!({
                            "deferred": true,
                            "model": updated.model,
                            "thinkingLevel": updated.thinking_level,
                        }));
                    }
                    return Err("当前会话正在运行，请稍后更改配置".into());
                }
                let result = self
                    .apply_session_setting(id, &runtime, operation, payload)
                    .await?;
                if matches!(
                    operation,
                    "session.model" | "session.thinking" | "session.config"
                ) {
                    let _ = self.save_setting_preference(
                        id,
                        runtime.bridge.wire,
                        &view,
                        operation,
                        payload,
                        true,
                    );
                }
                Ok(result)
            }
            "session.export_html" => {
                principal.require_desktop()?;
                let id = command.session_id.as_deref().ok_or("缺少会话标识")?;
                let view = self.view(id)?;
                let output = text(payload, "outputPath");
                let driver = driver_for(&view.binding.harness_id);
                if driver.is_managed_pi() {
                    let cwd = self.session_cwd(id).ok_or("工作目录不存在")?;
                    let data = self.directory.clone();
                    return tokio::task::spawn_blocking(move || {
                        let source = super::pi_rust::recover(&data, &view.binding, &cwd)?
                            .ok_or("该会话还没有原生历史可以导出")?;
                        let binary = super::pi_rust_install::resolve(&data)?;
                        let args = super::pi_rust_install::ISOLATED_FLAGS.iter().map(|flag| (*flag).into()).collect();
                        let profile = super::pi_rust_install::ensure_profile(&data)?;
                        let env = super::pi_rust_install::environment(&profile, None);
                        super::pi_settings::export_session(&binary, args, &super::metadata::display_path(&source), &output, Some((std::path::Path::new(&cwd), &env)))
                    }).await.map_err(|error| error.to_string())?;
                }
                if !driver.is_pi_family() {
                    return Err("仅 Pi 会话支持原生网页导出".into());
                }
                let source = view.binding.native_session_path.ok_or("该会话还没有原生历史可以导出")?;
                let descriptor = self.harnesses().into_iter().find(|item| item.id == "pi").ok_or("Pi 未配置")?;
                let (binary, args) = super::registry::launch(&descriptor)?;
                tokio::task::spawn_blocking(move || super::pi_settings::export_session(&binary, args, &source, &output, None))
                    .await.map_err(|error| error.to_string())?
            }
            "session.fork" => {
                let id = command.session_id.as_deref().ok_or("缺少会话标识")?;
                self.fork_pi_session(id, payload).await
            }
            "permission.respond" | "extension.respond" => {
                let id = command.session_id.as_deref().ok_or("缺少会话标识")?;
                self.adapter_respond_pending(id, payload).await?;
                let req_id = text(payload, "id");
                if !req_id.is_empty() {
                    self.resolve_permission_in_inbox(&req_id, "已在会话中处理");
                }
                self.emit_attention_changed();
                Ok(json!({}))
            }
            "session.mark_read" => {
                let ids: Vec<String> = payload
                    .get("sessionIds")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .map(str::to_string)
                            .collect()
                    })
                    .unwrap_or_else(|| {
                        command
                            .session_id
                            .clone()
                            .into_iter()
                            .collect()
                    });
                self.mark_sessions_read(&ids);
                Ok(json!({ "ok": true }))
            }
            "host.attention_prefs.get" => Ok(json!(self.attention_prefs())),
            "host.attention_prefs.set" => {
                self.require_device_write(principal)?;
                let mut next = self.attention_prefs();
                if let Some(level) = payload.get("level").and_then(Value::as_str) {
                    next.level = level.to_string();
                }
                if let Some(digest) = payload
                    .get("digestMinutes")
                    .and_then(Value::as_u64)
                    .and_then(|v| u32::try_from(v).ok())
                {
                    next.digest_minutes = digest;
                }
                let saved = self.set_attention_prefs(next)?;
                Ok(json!(saved))
            }
            _ => Err(format!("不支持的会话操作：{operation}")),
        }
    }

    async fn remove_session_record(
        self: &Arc<Self>,
        id: &str,
        view: &SessionView,
        hide_native: bool,
    ) -> Result<(), String> {
        let _refresh = self.native_refresh.lock().await;
        self.stop_runtime_async(id, false).await?;
        self.browser.remove(id);
        self.opening.lock().await.remove(id);
        let tmp_fork_cleaned = if hide_native && view.binding.tmp_fork.is_some() {
            let data = self.directory.clone();
            let binding = view.binding.clone();
            let other_bindings: Vec<SessionBinding> = lock(&self.state)
                .sessions
                .values()
                .filter(|v| v.binding.id != id)
                .map(|v| v.binding.clone())
                .collect();
            tokio::task::spawn_blocking(move || {
                super::coordinator::remove_tmp_fork_native_file(&data, &binding, &other_bindings)
            })
            .await
            .unwrap_or(false)
        } else {
            false
        };
        let scheduled_acp_cleanup = if hide_native
            && !tmp_fork_cleaned
            && view.binding.tmp_fork.is_some()
        {
            let driver = driver_for(&view.binding.harness_id);
            view.binding
                .native_session_id
                .as_deref()
                .map(str::trim)
                .filter(|nid| {
                    (driver.is_antigravity() || driver.is_codex())
                        && uuid::Uuid::parse_str(nid).is_ok()
                })
                .map(|nid| (view.binding.harness_id.clone(), nid.to_string()))
        } else {
            None
        };
        {
            let store = lock(&self.store);
            if hide_native
                && !tmp_fork_cleaned
                && scheduled_acp_cleanup.is_none()
                && (view.binding.native_session_id.is_some()
                    || driver_for(&view.binding.harness_id).is_managed_pi())
            {
                let mut hidden = store
                    .preference("hiddenNativeSessions")
                    .and_then(|v| serde_json::from_value::<std::collections::HashSet<String>>(v).ok())
                    .unwrap_or_default();
                hidden.insert(super::coordinator::native_session_key(&view.binding));
                let _ = store.set_preference("hiddenNativeSessions", &json!(hidden));
            }
            store.remove_session(id)?;
        }
        if let Some(item) = scheduled_acp_cleanup {
            self.spawn_acp_tmp_fork_cleanup(vec![item]);
        }
        {
            let mut st = lock(&self.state);
            st.sessions.remove(id);
            st.published_messages.remove(id);
            st.published_revisions.remove(id);
            st.dirty.remove(id);
            st.global_dirty = true;
        }
        self.retire_chat_workspace_if_unused(&view.binding.workspace_id);
        Ok(())
    }

    pub(super) fn remove_uncommitted_session(&self, id: &str) {
        let _ = self.stop_runtime(id);
        let mut st = lock(&self.state);
        st.sessions.remove(id);
        st.published_messages.remove(id);
        st.published_revisions.remove(id);
        st.dirty.remove(id);
        st.global_dirty = true;
        let _ = lock(&self.store).remove_session(id);
    }

}

impl Host {
    pub(super) fn session_view_for(&self, view: SessionView, principal: &Principal) -> Value {
        let mut result = json!(view);
        if !principal.desktop {
            if let Some(value) = result.as_object_mut() {
                value.remove("nativeSessionPath");
                value.remove("nativeSessionId");
                if self.is_device_read_only(principal) {
                    value.insert("readOnly".into(), Value::Bool(true));
                }
            }
        }
        result
    }
}

