//! Top-level command router and session command handlers for `agent_host`.
//! Domain-specific handlers live in `admin_commands.rs`, `vcs_commands.rs`, and runtime
//! execution delegates to `adapter.rs`.

use super::{
    adapter::{SessionPhase, QUERY_TIMEOUT},
    bridge::{lock, Bridge, Wire},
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
                if runtime.bridge.wire == Wire::Pi && view.state == "working" && !view.queue_paused && payload["steer"] == true {
                    let images = payload["images"].as_array().map(Vec::as_slice).unwrap_or(&[]);
                    validate_prompt_payload(&text(payload, "text"), images)?;
                    if !images.is_empty() && !view.capabilities.supports_images {
                        return Err("当前代理没有声明图片能力".into());
                    }
                    if self.adapter_steer_prompt(id, &runtime, payload.clone()).await? {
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
                        Ok(true) => return Ok(json!({"steered": true})),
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
                if view.busy() {
                    return Err("运行中的会话不能删除，请先停止".into());
                }
                self.remove_session_record(id, &view, true).await?;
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
                    return self.compact_pi(id, &runtime, &payload["instructions"]).await;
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
                Ok(json!({}))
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
        {
            let store = lock(&self.store);
            if hide_native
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
        {
            let mut st = lock(&self.state);
            st.sessions.remove(id);
            st.published_messages.remove(id);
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
        st.dirty.remove(id);
        st.global_dirty = true;
        let _ = lock(&self.store).remove_session(id);
    }

    pub(super) async fn fork_session_raw(
        self: &Arc<Self>,
        id: &str,
        title: &str,
        mut entry_id: Option<String>,
    ) -> Result<String, String> {
        let source = self.view(id)?;
        let driver = driver_for(&source.binding.harness_id);
        if !driver.supports_native_fork() {
            return Err("当前代理不支持分叉".into());
        }
        if matches!(source.state.as_str(), "starting" | "compacting") {
            return Err("会话正在启动或压缩中，请稍后再分叉".into());
        }
        let live = source.busy();
        if live && !driver.supports_live_fork() {
            return Err("当前代理暂不支持运行中分叉，请等待当前回复完成".into());
        }
        if live {
            if let Some(ref eid) = entry_id {
                let in_progress = source.messages.iter().any(|m| {
                    (m.source_event_id.as_deref() == Some(eid.as_str()) || m.id == *eid)
                        && matches!(m.status.as_str(), "streaming" | "running" | "pending")
                });
                if in_progress {
                    return Err("该消息仍在生成中，请等待完成或从已完成的历史回复分叉".into());
                }
            }
        }
        if driver.uses_acp_fork() {
            let view = self.fork_acp(id, &source.binding, title, entry_id).await?;
            return Ok(view.binding.id);
        }
        let managed = driver.is_managed_pi();
        if !managed
            && (source.binding.native_session_path.is_none()
                || !source
                    .messages
                    .iter()
                    .any(|m| m.role == "user" || m.role == "assistant"))
        {
            return Err("会话尚未写入可分叉的原生消息".into());
        }
        if managed {
            let view = self
                .fork_pi_rust(id, &source.binding, title, entry_id, live)
                .await?;
            return Ok(view.binding.id);
        }
        if live && entry_id.is_none() {
            let source_file = source
                .binding
                .native_session_path
                .as_ref()
                .map(std::path::PathBuf::from)
                .ok_or("会话尚未写入可分叉的原生消息")?;
            let completed = tokio::task::spawn_blocking(move || {
                super::history::pi_latest_completed_assistant_entry(&source_file)
            })
            .await
            .map_err(|error| error.to_string())??
            .ok_or("首轮回复尚未完成，暂无可分叉的历史节点")?;
            entry_id = Some(completed);
        }
        let source_path = source.binding.native_session_path.clone();
        let branch_entry = entry_id
            .as_deref()
            .filter(|eid| {
                source_path
                    .as_deref()
                    .and_then(|path| {
                        super::history::pi_entry_is_user(std::path::Path::new(path), eid)
                    })
                    != Some(true)
            })
            .map(str::to_string);
        if let Some(eid) = branch_entry {
            let source_file = source_path
                .map(std::path::PathBuf::from)
                .ok_or("会话尚未写入可分叉的原生消息")?;
            let parent = source_file.parent().ok_or("会话目录不存在")?.to_path_buf();
            let native_id = new_id();
            let stamp = super::history::utc_timestamp_iso().replace(':', "-");
            let dest = parent.join(format!("{stamp}_{native_id}.jsonl"));
            let write_src = source_file.clone();
            let write_dest = dest.clone();
            let write_eid = eid.clone();
            let write_native = native_id.clone();
            let write_title = title.to_string();
            if let Err(error) = tokio::task::spawn_blocking(move || {
                super::history::write_pi_branch_until(
                    &write_src,
                    &write_dest,
                    &write_eid,
                    &write_native,
                    Some(&write_title),
                )
            })
            .await
            .map_err(|error| error.to_string())
            .and_then(|res| res)
            {
                let _ = trash::delete(&dest);
                return Err(error);
            }
            let next = self.create(&source.binding.workspace_id, "pi", title)?;
            let cleanup_branch_fork = |next_id: &str| {
                self.remove_uncommitted_session(next_id);
                let _ = trash::delete(&dest);
            };
            self.update(&next, None, |v| {
                v.binding.native_session_id = Some(native_id);
                v.binding.native_session_path = Some(super::metadata::display_path(&dest));
                v.binding.preferences = source.binding.preferences.clone();
                v.binding.read_only = false;
                v.binding.title_is_placeholder = false;
            });
            if let Err(error) = self.persist(&next) {
                cleanup_branch_fork(&next);
                return Err(error);
            }
            let runtime = match self.ensure_runtime(&next).await {
                Ok(rt) => rt,
                Err(error) => {
                    cleanup_branch_fork(&next);
                    return Err(error);
                }
            };
            let _gate = runtime.gate.lock().await;
            let title_owned = title.to_string();
            let prepared = async {
                self.refresh_pi(&next, &runtime, true).await?;
                self.update(&next, Some(&runtime.instance), |v| {
                    v.binding.read_only = false;
                    v.binding.title = title_owned;
                    v.binding.title_is_placeholder = false;
                });
                self.persist(&next)?;
                Ok(next.clone())
            }
            .await;
            drop(_gate);
            if prepared.is_err() {
                cleanup_branch_fork(&next);
            }
            return prepared;
        }
        let next = self.create(&source.binding.workspace_id, "pi", title)?;
        self.update(&next, None, |v| {
            v.binding.native_session_path = source.binding.native_session_path.clone();
            v.binding.preferences = source.binding.preferences.clone();
            v.binding.read_only = true;
        });
        self.persist(&next)?;
        let runtime = match self.ensure_fork_runtime(&next).await {
            Ok(rt) => rt,
            Err(error) => {
                self.remove_uncommitted_session(&next);
                return Err(error);
            }
        };
        let _gate = runtime.gate.lock().await;
        let title_owned = title.to_string();
        let prepared = async {
            request_pi_fork(&runtime.bridge, entry_id).await?;
            self.refresh_pi(&next, &runtime, true).await?;
            let new_path = self.view(&next)?.binding.native_session_path;
            if new_path.is_none() || new_path == source.binding.native_session_path {
                return Err("Pi 没有生成独立会话，分叉已撤销".into());
            }
            let _ = runtime
                .bridge
                .request(
                    "set_session_name",
                    json!({"name": &title_owned}),
                    Duration::from_secs(5),
                )
                .await;
            self.update(&next, Some(&runtime.instance), |v| {
                v.binding.read_only = false;
                v.binding.title = title_owned;
                v.binding.title_is_placeholder = false;
            });
            self.persist(&next)?;
            Ok(next.clone())
        }
        .await;
        drop(_gate);
        if prepared.is_err() {
            self.remove_uncommitted_session(&next);
        }
        prepared
    }

    async fn fork_pi_session(
        self: &Arc<Self>,
        id: &str,
        payload: &Value,
    ) -> Result<Value, String> {
        let source = self.view(id)?;
        let entry_id = payload
            .get("entryId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let source_subagent = source.binding.subagent.clone();
        let as_subagent = payload
            .get("asSubagent")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if as_subagent {
            let max_depth = self.orchestration_settings().max_depth;
            let parent_depth = source_subagent.as_ref().map(|m| m.depth).unwrap_or(0);
            if u32::from(parent_depth.saturating_add(1)) >= max_depth {
                return Err(format!(
                    "已达最大递归层级上限（max_depth={}，含顶层主会话）。如需更深层级，请在「设置 → 无限进化 → 子代理编排」调整最大递归层级（最高 5）。",
                    max_depth
                ));
            }
        }
        let title = {
            let state = lock(&self.state);
            super::session_ops::next_fork_title(&state, &source.binding)
        };
        let next_id = self.fork_session_raw(id, &title, entry_id).await?;
        let view = if as_subagent {
            self.attach_subagent(&next_id, id, None, None)?
        } else if let Some(meta) = source_subagent.as_ref() {
            self.attach_forked_subagent(meta, &next_id)?
        } else {
            self.view(&next_id)?
        };
        Ok(json!(view))
    }

    async fn fork_pi_rust(
        self: &Arc<Self>,
        id: &str,
        source: &SessionBinding,
        title: &str,
        entry_id: Option<String>,
        live: bool,
    ) -> Result<SessionView, String> {
        let cwd = self.session_cwd(id).ok_or("工作目录不存在")?;
        let next = new_id();
        let data = self.directory.clone();
        let runtime = if live {
            None
        } else {
            lock(&self.runtimes).get(id).cloned()
        };
        let source_gate = match runtime.as_ref() {
            Some(runtime) => Some(runtime.gate.lock().await),
            None => None,
        };
        let current = self.view(id)?;
        if matches!(current.state.as_str(), "starting" | "compacting") {
            return Err("会话正在启动或压缩中，请稍后再分叉".into());
        }
        let prepare_live = live || current.busy();
        let prepare = (data.clone(), source.clone(), next.clone(), cwd.clone(), entry_id);
        let (workspace, rpc_entry_id) = tokio::task::spawn_blocking(move || {
            super::pi_rust::ForkWorkspace::prepare(
                &prepare.0,
                &prepare.1,
                &prepare.2,
                &prepare.3,
                prepare.4.as_deref(),
                prepare_live,
            )
        }).await.map_err(|error| error.to_string())??;
        drop(source_gate);
        let _profile = self.pi_rust_profile.lock().await;
        let (bridge, mut frames) = workspace.launch(&data, &cwd)?;
        let drain = tokio::spawn(async move { while frames.recv().await.is_some() {} });
        let fork = async {
            request_pi_fork(&bridge, rpc_entry_id).await?;
            bridge.request("set_session_name", json!({"name": title}), QUERY_TIMEOUT).await?;
            let state = bridge.request("get_state", json!({}), QUERY_TIMEOUT).await?;
            let path = workspace.branch_path(&state)?;
            let entries = if path.exists() {
                None
            } else {
                let response = bridge.request("get_entries", json!({}), QUERY_TIMEOUT).await?;
                Some(response["entries"].as_array().cloned().ok_or("Pi Rust 未返回分叉条目")?)
            };
            Ok::<_, String>((state, path, entries))
        }.await;
        tokio::task::spawn_blocking(move || bridge.close_gracefully())
            .await.map_err(|error| error.to_string())?;
        drain.abort();
        drop(_profile);
        let (state, path, entries) = fork?;
        let native_id = text(&state, "sessionId");
        let path = tokio::task::spawn_blocking(move || {
            workspace.publish(&path, &native_id, entries.as_deref(), &cwd)
        }).await.map_err(|error| error.to_string())??;
        let (messages, offset) = match tokio::task::spawn_blocking({
            let path = path.clone();
            move || super::history::read_pi(&path, None)
        }).await {
            Ok(Ok(history)) => history,
            error => {
                let _ = trash::delete(&path);
                return Err(format!("无法读取新分叉：{error:?}"));
            }
        };
        let mut binding = super::coordinator::new_session_binding(next.clone(), &source.workspace_id, &source.harness_id, title);
        binding.native_session_id = Some(next.clone());
        binding.native_session_path = Some(super::metadata::display_path(&path));
        binding.preferences = source.preferences.clone();
        if let Err(error) = lock(&self.store).save_session(&binding) {
            let _ = trash::delete(&path);
            return Err(error);
        }
        let mut view = SessionView::new(binding);
        view.messages = messages;
        view.history_loaded = true;
        view.history_available = true;
        view.history_offset = offset;
        let mut state = lock(&self.state);
        state.sessions.insert(next, view.clone());
        state.global_dirty = true;
        Ok(view)
    }

    pub fn accept_prompt(self: &Arc<Self>, id: &str, payload: Value) -> Result<(), String> {
        let runtime = lock(&self.runtimes).get(id).cloned().ok_or("代理未连接")?;
        let msg_text = text(&payload, "text");
        let images = payload
            .get("images")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        validate_prompt_payload(&msg_text, &images)?;
        let (cleared_binding, item_to_schedule) = {
            let mut state = lock(&self.state);
            let view = state.sessions.get_mut(id).ok_or("会话不存在")?;
            if view.binding.read_only {
                return Err("此历史当前只读".into());
            }
            if !images.is_empty() && !view.capabilities.supports_images {
                return Err("当前代理没有声明图片能力".into());
            }
            let driver = driver_for_wire(runtime.bridge.wire, &view.binding.harness_id);
            if view.busy() {
                if !payload["browser"].is_null() { return Err("浏览任务不能排队或插队".into()); }
                let mut item = payload;
                if let Some(obj) = item.as_object_mut() {
                    obj.insert("id".into(), json!(new_id()));
                }
                if !driver.is_pi_family()
                    && item.get("steer").and_then(Value::as_bool) == Some(true)
                    && driver.supports_live_steer(&runtime)
                {
                    view.revision += 1;
                    view.binding.updated_at = now();
                    let cleared = clear_temporary(view);
                    if cleared.is_some() {
                        state.global_dirty = true;
                    }
                    state.dirty.insert(id.into());
                    (cleared, Some(item))
                } else if (view.state == "compacting" || item.get("queue").and_then(Value::as_bool) == Some(true))
                    && view.capabilities.supports_queue
                {
                    if view.queue.len() >= 20 {
                        return Err("队列最多 20 条消息".into());
                    }
                    if view
                        .queue
                        .iter()
                        .map(|p| p.to_string().len())
                        .sum::<usize>()
                        + item.to_string().len()
                        > 32 * 1024 * 1024
                    {
                        return Err("图片队列已满，请等待先前消息发送".into());
                    }
                    if item.get("steer").and_then(Value::as_bool) == Some(true) {
                        view.queue.insert(0, item);
                    } else {
                        view.queue.push(item);
                    }
                    // 用户主动加入新的排队消息，恢复队列自动出队，不再被历史停止状态锁死。
                    view.queue_paused = false;
                    view.revision += 1;
                    view.binding.updated_at = now();
                    let cleared = clear_temporary(view);
                    if cleared.is_some() {
                        state.global_dirty = true;
                    }
                    state.dirty.insert(id.into());
                    (cleared, None)
                } else {
                    return Err("会话正在运行，请加入队列或先停止".into());
                }
            } else {
                runtime.references.clear();
                view.state = SessionPhase::Working.as_str().into();
                view.queue_paused = false;
                view.binding.archived = false;
                view.error = None;
                view.binding.updated_at = now();
                let cleared = clear_temporary(view);
                view.revision += 1;
                if cleared.is_some() {
                    state.global_dirty = true;
                }
                state.dirty.insert(id.into());
                (cleared, Some(payload))
            }
        };
        if let Some(binding) = cleared_binding {
            let _ = lock(&self.store).save_session(&binding);
        }
        if let Some(item) = item_to_schedule {
            self.schedule_prompt(id.into(), item);
        }
        Ok(())
    }

    pub fn spawn_cancel_watchdog(
        self: &Arc<Self>,
        id: String,
        runtime: Arc<Runtime>,
        cancel_token: u64,
        timeout: Duration,
    ) {
        let host = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(timeout).await;
            if runtime.closing.load(std::sync::atomic::Ordering::Acquire) {
                return;
            }
            if runtime.cancel_seq.load(std::sync::atomic::Ordering::Acquire) != cancel_token {
                return;
            }
            let still_stopping = host.view(&id).is_ok_and(|v| {
                v.instance_id.as_deref() == Some(runtime.instance.as_str())
                    && v.state == SessionPhase::Stopping.as_str()
            });
            if still_stopping {
                host.runtime_failed(
                    &id,
                    &runtime,
                    "停止当前回合超时，已断开该代理进程，可重新发送消息以重连",
                );
            }
        });
    }

    pub fn schedule_prompt(self: &Arc<Self>, id: String, payload: Value) {
        let host = self.clone();
        let Some(runtime) = lock(&self.runtimes).get(&id).cloned() else { return };
        let cancel_seq = runtime.cancel_seq.load(std::sync::atomic::Ordering::Acquire);
        tokio::spawn(async move {
            let pi_gate = if runtime.bridge.wire == Wire::Pi {
                let guard = runtime.gate.lock().await;
                if runtime.cancel_seq.load(std::sync::atomic::Ordering::Acquire) != cancel_seq
                    || !host.view(&id).is_ok_and(|view| view.state == "working" && view.instance_id.as_deref() == Some(runtime.instance.as_str()))
                {
                    host.update(&id, None, |view| {
                        let mut item = payload;
                        if let Some(fields) = item.as_object_mut() {
                            fields.remove("browser");
                            fields.entry("id").or_insert_with(|| json!(new_id()));
                        }
                        view.messages.retain(|m| !(m.raw_kind == "pending_user_echo" && item["id"] == m.id));
                        view.queue.insert(0, item);
                        view.queue_paused = true;
                    });
                    return;
                }
                runtime.cancelled.store(false, std::sync::atomic::Ordering::Release);
                Some(guard)
            } else {
                None
            };
            if let Err(error) = host.prompt_now(&id, &runtime, payload, pi_gate).await {
                if runtime.bridge.wire == Wire::Pi && runtime.cancel_seq.load(std::sync::atomic::Ordering::Acquire) != cancel_seq {
                    return;
                }
                if runtime.active_prompts.load(std::sync::atomic::Ordering::Acquire) == 0 {
                    host.browser.finish(&id, &runtime.instance);
                    runtime.references.clear();
                }
                host.update(&id, Some(&runtime.instance), |v| {
                    if !error.ends_with("响应超时") && !error.contains("长时间无响应") {
                        v.state = SessionPhase::Idle.as_str().into();
                        for m in &mut v.messages {
                            m.streaming = false;
                        }
                    }
                    v.error = Some(error.clone());
                });
                host.on_subagent_turn_finished(&id, &runtime);
            }
        });
    }

    fn acp_setting_kind(
        view: &SessionView,
        operation: &str,
        payload: &Value,
    ) -> Result<(String, String), String> {
        if operation == "session.commands" {
            return Ok((String::new(), String::new()));
        }
        let config_id = if operation == "session.model" {
            view.config_options
                .iter()
                .find(|c| text(c, "category") == "model" || text(c, "id") == "model")
                .map(|c| text(c, "id"))
                .unwrap_or_default()
        } else if operation == "session.thinking" {
            view.config_options
                .iter()
                .find(|c| {
                    matches!(text(c, "category").as_str(), "thought_level" | "thinking")
                        || text(c, "id").contains("thinking")
                        || text(c, "id") == "thought_level"
                })
                .map(|c| text(c, "id"))
                .unwrap_or_default()
        } else {
            text(payload, "configId")
        };
        let value = if operation == "session.model" {
            text(payload, "modelId")
        } else if operation == "session.thinking" {
            text(payload, "level")
        } else {
            text(payload, "value")
        };
        if config_id.is_empty() && operation == "session.model" {
            return Ok(("__model__".into(), value));
        }
        let driver = driver_for(&view.binding.harness_id);
        if config_id.is_empty()
            && operation == "session.thinking"
            && driver.supports_thinking_fallback()
        {
            if value.is_empty()
                || (!view.thinking_levels.is_empty() && !view.thinking_levels.contains(&value))
            {
                return Err("该模型不支持此思考等级".into());
            }
            return Ok(("__thinking_fallback__".into(), value));
        }
        if config_id.is_empty()
            || !view
                .config_options
                .iter()
                .any(|c| text(c, "id") == config_id)
        {
            return Err("该代理没有声明此配置选项".into());
        }
        Ok((config_id, value))
    }

    #[cfg(test)]
    pub(super) fn acp_setting_kind_for_test(
        view: &SessionView,
        operation: &str,
        payload: &Value,
    ) -> Result<(String, String), String> {
        Self::acp_setting_kind(view, operation, payload)
    }

    pub(super) fn queue_session_setting(
        &self,
        id: &str,
        runtime: &Arc<Runtime>,
        operation: &str,
        payload: &Value,
    ) -> Result<(), String> {
        let view = self.view(id)?;
        if runtime.bridge.wire == Wire::Pi {
            let mut pending = lock(&runtime.pending_config);
            match operation {
                "session.model" => {
                    let provider = text(payload, "provider");
                    let model = text(payload, "modelId");
                    if !view
                        .models
                        .iter()
                        .any(|m| text(m, "provider") == provider && text(m, "id") == model)
                    {
                        return Err("模型不在当前 Pi 运行时清单中".into());
                    }
                    pending.model = Some((provider, model));
                }
                "session.thinking" => {
                    let level = text(payload, "level");
                    if !view.thinking_levels.contains(&level) {
                        return Err("该模型不支持此思考等级".into());
                    }
                    pending.thinking = Some(level);
                }
                _ => return Err("Pi 使用原生模型和思考等级设置".into()),
            }
            drop(pending);
            self.update(id, Some(&runtime.instance), |v| match operation {
                "session.model" => {
                    let provider = text(payload, "provider");
                    let model = text(payload, "modelId");
                    if let Some(found) = v
                        .models
                        .iter()
                        .find(|m| text(m, "provider") == provider && text(m, "id") == model)
                        .cloned()
                    {
                        v.model = Some(found);
                    }
                }
                "session.thinking" => {
                    v.thinking_level = text(payload, "level");
                }
                _ => {}
            });
            return Ok(());
        }
        let (config_id, value) = Self::acp_setting_kind(&view, operation, payload)?;
        let mut pending = lock(&runtime.pending_config);
        match operation {
            "session.model" => {
                pending.model = Some((String::new(), value.clone()));
            }
            "session.thinking" => {
                pending.thinking = Some(value.clone());
            }
            _ => {
                if let Some(existing) = pending.configs.iter_mut().find(|(cid, _)| cid == &config_id)
                {
                    existing.1 = value.clone();
                } else {
                    pending.configs.push((config_id.clone(), value.clone()));
                }
            }
        }
        drop(pending);
        self.update(id, Some(&runtime.instance), |v| {
            if operation == "session.model" {
                if let Some(found) = v.models.iter().find(|m| text(m, "id") == value).cloned() {
                    v.model = Some(found);
                }
            } else if operation == "session.thinking" {
                v.thinking_level = value.clone();
            } else if let Some(opt) = v
                .config_options
                .iter_mut()
                .find(|c| text(c, "id") == config_id)
            {
                if let Some(obj) = opt.as_object_mut() {
                    obj.insert("currentValue".into(), json!(value));
                }
            }
        });
        Ok(())
    }

    pub(super) async fn apply_session_setting(
        &self,
        id: &str,
        runtime: &Arc<Runtime>,
        operation: &str,
        payload: &Value,
    ) -> Result<Value, String> {
        if runtime.bridge.wire == Wire::Pi {
            let (method, params) = match operation {
                "session.model" => {
                    let provider = text(payload, "provider");
                    let model = text(payload, "modelId");
                    if !self
                        .view(id)?
                        .models
                        .iter()
                        .any(|m| text(m, "provider") == provider && text(m, "id") == model)
                    {
                        return Err("模型不在当前 Pi 运行时清单中".into());
                    }
                    lock(&runtime.pending_config).model = None;
                    ("set_model", json!({"provider": provider, "modelId": model}))
                }
                "session.thinking" => {
                    let level = text(payload, "level");
                    if !self.view(id)?.thinking_levels.contains(&level) {
                        return Err("该模型不支持此思考等级".into());
                    }
                    lock(&runtime.pending_config).thinking = None;
                    ("set_thinking_level", json!({"level": level}))
                }
                "session.compact" => (
                    "compact",
                    json!({"customInstructions": payload.get("instructions")}),
                ),
                "session.commands" => ("get_commands", json!({})),
                _ => return Err("Pi 使用原生模型和思考等级设置".into()),
            };
            if operation == "session.compact" {
                self.update(id, Some(&runtime.instance), |v| {
                    v.state = SessionPhase::Compacting.as_str().into()
                });
            }
            let result = runtime
                .bridge
                .request(
                    method,
                    params,
                    if operation == "session.compact" {
                        Duration::from_secs(3600)
                    } else {
                        Duration::from_secs(12)
                    },
                )
                .await;
            if operation == "session.compact" {
                self.update(id, Some(&runtime.instance), |v| {
                    v.state = SessionPhase::Idle.as_str().into()
                });
            }
            let result = result?;
            self.refresh_pi(id, runtime, operation == "session.compact")
                .await?;
            if operation == "session.model" {
                Ok(json!({"model": self.view(id)?.model}))
            } else {
                Ok(result)
            }
        } else {
            let view = self.view(id)?;
            if operation == "session.compact" {
                return Err("该代理没有声明压缩能力".into());
            }
            if operation == "session.commands" {
                return Ok(json!(view.commands));
            }
            let (config_id, value) = Self::acp_setting_kind(&view, operation, payload)?;
            if config_id == "__model__" {
                lock(&runtime.pending_config).model = None;
                let native = lock(&runtime.native_id).clone();
                let result = runtime
                    .bridge
                    .request(
                        "session/set_model",
                        json!({"sessionId": native, "modelId": value}),
                        QUERY_TIMEOUT,
                    )
                    .await?;
                self.update(id, Some(&runtime.instance), |v| {
                    v.model = v.models.iter().find(|m| text(m, "id") == value).cloned()
                });
                return Ok(result);
            }
            if config_id == "__thinking_fallback__" {
                lock(&runtime.pending_config).thinking = None;
                return self.apply_thinking_fallback(id, runtime, &value).await;
            }
            if operation == "session.model" {
                let model_id = text(payload, "modelId");
                let selected_model = view.models.iter().find(|m| text(m, "id") == model_id);
                let target_value = selected_model
                    .and_then(|m| m.get("acpValue"))
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| model_id.clone());
                lock(&runtime.pending_config).model = None;
                let res = self
                    .set_acp_config(id, runtime, &config_id, &target_value)
                    .await?;
                if let Some(model_obj) = selected_model.cloned() {
                    self.update(id, Some(&runtime.instance), |v| {
                        v.model = Some(model_obj);
                    });
                }
                return Ok(res);
            }
            {
                let mut pending = lock(&runtime.pending_config);
                if operation == "session.thinking" {
                    pending.thinking = None;
                } else {
                    pending.configs.retain(|(cid, _)| cid != &config_id);
                }
            }
            self.set_acp_config(id, runtime, &config_id, &value).await
        }
    }

    pub(super) fn save_setting_preference(
        &self,
        id: &str,
        wire: Wire,
        view: &SessionView,
        operation: &str,
        payload: &Value,
        save_harness: bool,
    ) -> Result<(), String> {
        if wire == Wire::Pi {
            return match operation {
                "session.model" => {
                    let provider = text(payload, "provider");
                    let model = text(payload, "modelId");
                    self.record_session_preference(id, save_harness, |prefs| {
                        prefs.model_provider = (!provider.is_empty()).then(|| provider.clone());
                        prefs.model_id = (!model.is_empty()).then(|| model.clone());
                    })
                }
                "session.thinking" => {
                    let level = text(payload, "level");
                    self.record_session_preference(id, save_harness, |prefs| {
                        prefs.thinking_level = (!level.is_empty()).then(|| level.clone());
                    })
                }
                _ => Ok(()),
            };
        }
        let (config_id, value) = Self::acp_setting_kind(view, operation, payload)?;
        let is_model = operation == "session.model"
            || config_id == "__model__"
            || view.config_options.iter().any(|c| {
                text(c, "id") == config_id
                    && (text(c, "category") == "model" || text(c, "id") == "model")
            });
        let is_thinking = !is_model
            && (operation == "session.thinking"
                || view.config_options.iter().any(|c| {
                    text(c, "id") == config_id
                        && (matches!(text(c, "category").as_str(), "thought_level" | "thinking")
                            || text(c, "id").contains("thinking")
                            || text(c, "id") == "thought_level")
                }));
        if is_model {
            let provider = text(payload, "provider");
            return self.record_session_preference(id, save_harness, |prefs| {
                prefs.model_id = (!value.is_empty()).then(|| value.clone());
                prefs.model_provider = if !provider.is_empty() {
                    Some(provider.clone())
                } else {
                    Some(view.binding.harness_id.clone())
                };
            });
        }
        if is_thinking {
            return self.record_session_preference(id, save_harness, |prefs| {
                prefs.thinking_level = (!value.is_empty()).then(|| value.clone());
            });
        }
        self.record_session_preference(id, save_harness, |prefs| {
            if value.is_empty() {
                prefs.configs.remove(&config_id);
            } else {
                prefs.configs.insert(config_id.clone(), value.clone());
            }
        })
    }

    pub async fn apply_pending_config(&self, id: &str, runtime: &Arc<Runtime>) -> Result<(), String> {
        let mut pending = std::mem::take(&mut *lock(&runtime.pending_config));
        if pending.is_empty() {
            return Ok(());
        }
        let result = async {
            if let Some((provider, model_id)) = &pending.model {
                self.apply_session_setting(id, runtime, "session.model", &json!({ "provider": provider, "modelId": model_id })).await?;
                pending.model = None;
            }
            if let Some(level) = &pending.thinking {
                self.apply_session_setting(id, runtime, "session.thinking", &json!({ "level": level })).await?;
                pending.thinking = None;
            }
            while let Some((config_id, value)) = pending.configs.first() {
                self.apply_session_setting(id, runtime, "session.config", &json!({ "configId": config_id, "value": value })).await?;
                pending.configs.remove(0);
            }
            Ok(())
        }.await;
        if result.is_err() {
            *lock(&runtime.pending_config) = pending;
        }
        if runtime.bridge.wire == Wire::Pi { self.refresh_pi_model_choices(id); }
        result
    }

    async fn prompt_now(
        self: &Arc<Self>,
        id: &str,
        runtime: &Arc<Runtime>,
        payload: Value,
        pi_gate: Option<tokio::sync::MutexGuard<'_, ()>>,
    ) -> Result<(), String> {
        if runtime.closing.load(std::sync::atomic::Ordering::Acquire) {
            return Err("代理已断开，请重新连接".into());
        }
        if runtime.bridge.wire != Wire::Pi {
            runtime.cancelled.store(false, std::sync::atomic::Ordering::Release);
        }
        let mut payload = payload;
        let mut message = text(&payload, "text");
        let browser_active = !payload["browser"].is_null() || payload["browserSession"].is_string();
        if browser_active {
            self.start_browser(id, runtime, &payload["browser"], payload["browserSession"].as_str(), &mut message).await?;
            payload["text"] = json!(message);
        }
        self.prepare_codev_capabilities(id, runtime, &mut message, browser_active).await?;
        self.prepare_bot_prompt(id, runtime, &mut message).await?;
        payload["text"] = json!(message);
        let images = payload
            .get("images")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        self.update(id, Some(&runtime.instance), |v| {
            v.state = SessionPhase::Working.as_str().into();
            if let Some(prev_err) = v.error.take() {
                let trimmed = prev_err.trim();
                if !trimmed.is_empty()
                    && v.messages
                        .last()
                        .is_some_and(|m| m.kind == "message" && m.role == "user")
                {
                    v.messages.push(Message {
                        id: new_id(),
                        kind: "notice".into(),
                        role: "system".into(),
                        text: trimmed.to_string(),
                        is_error: true,
                        status: "error".into(),
                        created_at: now_ms(),
                        raw_kind: "error_notice".into(),
                        ..Message::default()
                    });
                }
            }
            v.binding.updated_at = now();
            v.statuses.remove("turnGit");
            for m in &mut v.messages {
                m.streaming = false;
            }
            if v.binding.title == "新会话" {
                let truncated = super::coordinator::truncate_prompt_title(
                    super::session_refs::display_body(&message),
                );
                if !truncated.is_empty() {
                    v.binding.title = truncated;
                    v.binding.title_is_placeholder = true;
                }
            }
            v.echo_prompt(&payload);
        });
        self.persist(id)?;
        let turn_id = new_id();
        self.vcs.suppress_turn_baseline(id, &turn_id);
        let baseline_task = if self.vcs_background_enabled() && !self.is_chat_session(id) {
            self.session_cwd(id).and_then(|cwd| {
                if self.vcs.begin_turn_baseline(id, &turn_id, &cwd) {
                    None
                } else {
                    Some((cwd, turn_id.clone()))
                }
            })
        } else {
            None
        };
        if let Some((cwd, tid)) = baseline_task {
            let vcs = self.vcs.clone();
            let sid = id.to_string();
            tokio::spawn(async move {
                let _ = tokio::task::spawn_blocking(move || {
                    if let Ok(Some(snap)) = vcs.snapshot(&cwd) {
                        vcs.record_turn_baseline_from_snapshot(&sid, &tid, snap);
                    }
                })
                .await;
            });
        }
        self.capture_initial_session_preferences(id);
        runtime.references.grant(&payload);
        self.adapter_execute_prompt(id, runtime, &turn_id, message, images, pi_gate).await
    }

    pub(super) async fn read_session_image(
        &self,
        id: &str,
        uri: &str,
    ) -> Result<Value, String> {
        let uri = uri.trim();
        if uri.is_empty() {
            return Err("缺少图片地址".into());
        }
        let view = self.view(id)?;
        if uri.starts_with("native-history:") {
            let native_path = view
                .binding
                .native_session_path
                .as_deref()
                .ok_or("原生历史路径不存在")?;
            let path = std::path::PathBuf::from(native_path);
            let uri_owned = uri.to_string();
            return tokio::task::spawn_blocking(move || {
                super::history::read_native_history_image(&path, &uri_owned)
            })
            .await
            .map_err(|e| e.to_string())?;
        }
        let path = super::history::file_uri_to_path(uri).ok_or("图片地址格式无效")?;
        let session_refs: Vec<std::path::PathBuf> = view
            .messages
            .iter()
            .flat_map(|m| m.images.iter())
            .filter_map(|image| {
                image
                    .get("uri")
                    .and_then(Value::as_str)
                    .and_then(super::history::file_uri_to_path)
            })
            .collect();
        let session_cwd = self.session_cwd(id);
        let host_dir = self.directory.clone();
        let agy_roots = super::providers::agy_roots(self);
        let uri_hint = uri.to_string();
        tokio::task::spawn_blocking(move || -> Result<Value, String> {
            use std::io::Read;
            const MAX_IMAGE_FILE_BYTES: u64 = 12 * 1024 * 1024;
            let canonical = std::fs::canonicalize(&path).map_err(|_| "原图文件已不存在")?;
            let is_session_image_ref = session_refs
                .into_iter()
                .filter_map(|p| std::fs::canonicalize(p).ok())
                .any(|p| p == canonical);
            let allowed_root = is_session_image_ref
                || session_cwd
                    .and_then(|cwd| std::fs::canonicalize(cwd).ok())
                    .is_some_and(|root| canonical.starts_with(root))
                || std::fs::canonicalize(&host_dir)
                    .ok()
                    .is_some_and(|root| canonical.starts_with(root))
                || agy_roots
                    .into_iter()
                    .filter_map(|root| std::fs::canonicalize(root).ok())
                    .any(|root| canonical.starts_with(root));
            if !allowed_root {
                return Err("无权读取该路径的图片".into());
            }
            let file = std::fs::File::open(&canonical).map_err(|e| format!("读取原图失败：{e}"))?;
            let len = file.metadata().map_err(|e| e.to_string())?.len();
            if len > MAX_IMAGE_FILE_BYTES {
                return Err("原图体积超过 12 MiB 限制".into());
            }
            let mut bytes = Vec::with_capacity(len as usize);
            file.take(MAX_IMAGE_FILE_BYTES + 1)
                .read_to_end(&mut bytes)
                .map_err(|e| format!("读取原图失败：{e}"))?;
            let mime = super::history::sniff_image_mime_bytes(&bytes, Some(&uri_hint))
                .ok_or("目标文件不是有效图片")?;
            Ok(json!({
                "data": crate::util::base64_encode(&bytes),
                "mimeType": mime,
            }))
        })
        .await
        .map_err(|e| e.to_string())?
    }

    fn capture_initial_session_preferences(&self, id: &str) {
        let Ok(snapshot) = self.view(id) else {
            return;
        };
        if snapshot.binding.read_only {
            return;
        }
        let model_id = snapshot
            .model
            .as_ref()
            .map(|m| text(m, "id"))
            .filter(|s| !s.is_empty());
        let model_provider = snapshot
            .model
            .as_ref()
            .map(|m| text(m, "provider"))
            .filter(|s| !s.is_empty());
        let thinking = (!snapshot.thinking_level.is_empty()).then(|| snapshot.thinking_level.clone());
        let mode_val = snapshot
            .config_options
            .iter()
            .find(|c| text(c, "id") == "$mode" || text(c, "category") == "mode")
            .and_then(|c| {
                let cid = text(c, "id");
                let val = text(c, "currentValue");
                (!cid.is_empty() && !val.is_empty()).then_some((cid, val))
            });
        let _ = self.record_session_preference(id, false, |prefs| {
            if prefs.model_id.is_none() {
                prefs.model_id = model_id.clone();
                prefs.model_provider = model_provider.clone();
            }
            if prefs.thinking_level.is_none() {
                prefs.thinking_level = thinking.clone();
            }
            if let Some((ref cid, ref val)) = mode_val {
                prefs
                    .configs
                    .entry(cid.clone())
                    .or_insert_with(|| val.clone());
            }
        });
    }
}

fn validate_prompt_payload(text: &str, images: &[Value]) -> Result<(), String> {
    if text.trim().is_empty() && images.is_empty() {
        return Err("消息不能为空".into());
    }
    if text.len() > 1024 * 1024 || images.len() > 4 {
        return Err("每条消息最多 1 MiB 文字、4 张图片".into());
    }
    if images
        .iter()
        .filter_map(|v| v.get("data").and_then(Value::as_str))
        .map(str::len)
        .sum::<usize>()
        > 12 * 1024 * 1024
    {
        return Err("图片合计超过消息大小限制，请减少图片后发送".into());
    }
    if images.iter().any(|v| {
        !matches!(
            v.get("mimeType").and_then(Value::as_str),
            Some("image/png" | "image/jpeg" | "image/webp" | "image/gif")
        ) || v
            .get("data")
            .and_then(Value::as_str)
            .map(|s| s.len() > 5 * 1024 * 1024)
            .unwrap_or(true)
    }) {
        return Err("图片类型无效或单张图片超过限制".into());
    }
    Ok(())
}

async fn request_pi_fork(
    bridge: &Bridge,
    entry_id: Option<String>,
) -> Result<Value, String> {
    let result = match entry_id {
        Some(entry_id) => bridge.request("fork", json!({"entryId": entry_id}), Duration::from_secs(25)).await?,
        None => bridge.request("clone", json!({}), Duration::from_secs(25)).await?,
    };
    if result["cancelled"] == true {
        return Err("Pi 已取消分叉".into());
    }
    Ok(result)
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

fn is_read_only_operation(operation: &str) -> bool {
    matches!(
        operation,
        "client.hello"
            | "host.snapshot"
            | "host.resync"
            | "workspace.list"
            | "workspace.skills"
            | "harness.list"
            | "harness.diagnose"
            | "harness.runtime.status"
            | "harness.pi_rust.status"
            | "harness.docs.read"
            | "pi.models.read"
            | "pi.assets.list"
            | "harness.assets.list"
            | "harness.providers.list"
            | "host.project_harnesses.get"
            | "host.policy.get"
            | "session.list"
            | "session.open"
            | "runtime.subscribe"
            | "session.history"
            | "session.models.refresh"
            | "session.file.read"
            | "session.image.read"
            | "host.remote.status"
            | "host.devices"
            | "vcs.snapshot"
            | "vcs.diff"
            | "vcs.branches"
            | "vcs.log"
            | "vcs.commit.detail"
            | "vcs.commit.diff"
            | "vcs.stash.list"
            | "vcs.worktree.list"
            | "vcs.conflict.versions"
            | "vcs.doctor.check"
            | "vcs.turn.diff"
            | "forge.repos"
            | "forge.inbox"
            | "forge.issue.get"
            | "forge.comments"
            | "forge.pr.checks"
            | "forge.pr.files"
            | "forge.auth.status"
            | "forge.image"
            | "bot.snapshot"
            | "bot.files.ensure"
            | "cron.snapshot"
    )
}
