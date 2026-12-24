use super::*;

impl Host {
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
                let truncated = crate::agent_host::coordinator::truncate_prompt_title(
                    crate::agent_host::session_refs::display_body(&message),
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

    pub(in crate::agent_host) async fn read_session_image(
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
                crate::agent_host::history::read_native_history_image(&path, &uri_owned)
            })
            .await
            .map_err(|e| e.to_string())?;
        }
        let path = crate::agent_host::history::file_uri_to_path(uri).ok_or("图片地址格式无效")?;
        let session_refs: Vec<std::path::PathBuf> = view
            .messages
            .iter()
            .flat_map(|m| m.images.iter())
            .filter_map(|image| {
                image
                    .get("uri")
                    .and_then(Value::as_str)
                    .and_then(crate::agent_host::history::file_uri_to_path)
            })
            .collect();
        let session_cwd = self.session_cwd(id);
        let host_dir = self.directory.clone();
        let agy_roots = crate::agent_host::providers::agy_roots(self);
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
            let mime = crate::agent_host::history::sniff_image_mime_bytes(&bytes, Some(&uri_hint))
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

pub(super) fn validate_prompt_payload(text: &str, images: &[Value]) -> Result<(), String> {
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

