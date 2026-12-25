//! WebSocket command handlers for `bot.*` operations on `Host`.
use super::{
    default_bot_name, default_home_dir, inbox_row_to_json, make_blackboard_row, BotHostConfig,
    CHIEF_ACTOR_ID,
};
use crate::agent_host::{
    bridge::lock,
    coordinator::Host,
    protocol::{new_id, now_ms, text, Command, Principal},
};
use codev_db::{
    bot::{self, BotActorRow, FreedomInboxRow},
    bot_knowledge,
};
use serde_json::{json, Value};
use std::sync::Arc;

impl Host {
    pub(in crate::agent_host) async fn execute_bot_command(
        self: &Arc<Self>,
        principal: &Principal,
        command: &Command,
    ) -> Result<Value, String> {
        let op = command.operation.as_str();
        let payload = &command.payload;

        match op {
            "bot.snapshot" => Ok(self.bot_snapshot_value_async().await),
            "bot.config.set" => {
                self.require_device_write(principal)?;
                let mut cfg = self.bot_config();
                if let Some(enabled) = payload.get("enabled").and_then(Value::as_bool) {
                    cfg.enabled = enabled;
                }
                if let Some(auto_handoff) = payload.get("autoHandoff").and_then(Value::as_bool) {
                    cfg.auto_handoff = auto_handoff;
                }
                if let Some(threshold) = payload
                    .get("handoffThresholdPercent")
                    .and_then(Value::as_u64)
                    .and_then(|v| u8::try_from(v.min(255)).ok())
                {
                    cfg.handoff_threshold_percent = super::handoff::clamp_handoff_threshold(threshold);
                }
                if let Some(s) = payload.get("chiefSoulTemplate").and_then(Value::as_str) {
                    cfg.chief_soul_template = s.to_string();
                }
                if let Some(s) = payload.get("projectSoulTemplate").and_then(Value::as_str) {
                    cfg.project_soul_template = s.to_string();
                }
                if let Some(s) = payload.get("runtimeProtocolNote").and_then(Value::as_str) {
                    cfg.runtime_protocol_note = s.to_string();
                }
                let mut prompts_changed = false;
                if let Some(s) = payload.get("projectInitPrompt").and_then(Value::as_str) {
                    cfg.project_init_prompt = s.to_string();
                }
                if let Some(s) = payload.get("projectDistillPrompt").and_then(Value::as_str) {
                    cfg.project_distill_prompt = s.to_string();
                    prompts_changed = true;
                }
                if let Some(s) = payload.get("chiefReflectPrompt").and_then(Value::as_str) {
                    cfg.chief_reflect_prompt = s.to_string();
                    prompts_changed = true;
                }
                if let Some(s) = payload.get("heartbeatPrompt").and_then(Value::as_str) {
                    cfg.heartbeat_prompt = s.to_string();
                    prompts_changed = true;
                }
                let next_cfg: BotHostConfig = cfg;
                let host = Arc::clone(self);
                let cfg_clone = next_cfg.clone();
                tokio::task::spawn_blocking(move || -> Result<(), String> {
                    host.set_bot_config(&cfg_clone)?;
                    if prompts_changed {
                        let _ = host.sync_preset_schedule_payloads();
                    }
                    Ok(())
                })
                .await
                .map_err(|e| e.to_string())??;
                self.emit_bot_changed_async().await;
                Ok(json!(next_cfg))
            }
            "bot.actor.config.set" => {
                self.require_device_write(principal)?;
                let actor_id = text(payload, "actorId");
                if actor_id.is_empty() {
                    return Err("缺少 actorId".into());
                }
                let raw_hb = payload.get("heartbeatIntervalMins").cloned();
                let host = Arc::clone(self);
                let updated = tokio::task::spawn_blocking(move || -> Result<BotActorRow, String> {
                    let (updated, next_actor_cfg, heartbeat_changed) =
                        host.app_db.with_conn(|conn| {
                            let mut actor = bot::list_actors(conn)?
                                .into_iter()
                                .find(|a| a.id == actor_id)
                                .ok_or("Bot 不存在")?;
                            let mut actor_cfg = actor.parsed_config();
                            let mut hb_changed = false;
                            if let Some(ref raw_hb) = raw_hb {
                                hb_changed = true;
                                actor_cfg.heartbeat_interval_mins = if raw_hb.is_null() {
                                    None
                                } else {
                                    raw_hb
                                        .as_u64()
                                        .and_then(|v| u32::try_from(v.min(1440)).ok())
                                        .filter(|&v| v > 0)
                                        .map(|v| v.clamp(5, 1440))
                                };
                            }
                            actor.config_json =
                                serde_json::to_string(&actor_cfg).map_err(|e| e.to_string())?;
                            actor.updated_at = now_ms() as i64;
                            bot::upsert_actor(conn, &actor)?;
                            Ok((actor, actor_cfg, hb_changed))
                        })?;
                    if heartbeat_changed {
                        host.sync_bot_heartbeat_schedule(
                            &updated,
                            next_actor_cfg.heartbeat_interval_mins,
                        )?;
                    }
                    Ok(updated)
                })
                .await
                .map_err(|e| e.to_string())??;
                self.emit_bot_changed_async().await;
                Ok(json!(updated))
            }
            "bot.bind" => {
                self.require_device_write(principal)?;
                let role = text(payload, "role");
                if role != "chief" && role != "project" {
                    return Err("role 必须为 chief 或 project".into());
                }
                let workspace_id = text(payload, "workspaceId");
                let session_id = text(payload, "sessionId");
                if workspace_id.is_empty() || session_id.is_empty() {
                    return Err("缺少 workspaceId 或 sessionId".into());
                }
                let (ws_title, ws_cwd, is_chat) = {
                    let state = lock(&self.state);
                    let ws = state.workspaces.get(&workspace_id).ok_or("工作区不存在")?;
                    (ws.title.clone(), ws.cwd.clone(), ws.is_chat())
                };
                if role == "chief" && !is_chat {
                    return Err("总管家必须绑定在聊天（chat）工作区的线程上".into());
                }
                if role == "project" && is_chat {
                    return Err("项目 Bot 必须绑定在项目工作区的线程上".into());
                }
                let session_harness = self.view(&session_id)?.binding.harness_id.clone();
                let actor_id = if role == "chief" {
                    CHIEF_ACTOR_ID.to_string()
                } else {
                    format!("bot:{workspace_id}")
                };
                let requested_name = text(payload, "displayName");
                let requested_avatar = text(payload, "avatar");
                let ts = now_ms() as i64;
                let base_dir = self.directory.clone();
                let role_q = role.clone();
                let ws_id_q = workspace_id.clone();
                let session_id_q = session_id.clone();
                let actor_id_q = actor_id.clone();
                let ws_title_q = ws_title.clone();
                let ws_cwd_q = ws_cwd.clone();
                let session_harness_q = session_harness.clone();
                let req_name_q = requested_name.clone();
                let req_avatar_q = requested_avatar.clone();
                let actor = crate::agent_host::cli_bridge::with_db_async(&self.app_db, move |conn| {
                    let existing = bot::list_actors(conn)?
                        .into_iter()
                        .find(|a| a.id == actor_id_q);
                    let home = crate::agent_host::metadata::display_path(&default_home_dir(
                        &base_dir,
                        &role_q,
                        &ws_cwd_q,
                    ));
                    let next = match existing {
                        Some(mut prev) => {
                            if prev.active_session_id != session_id_q {
                                prev.rotation_epoch = prev.rotation_epoch.saturating_add(1);
                            }
                            prev.workspace_id = ws_id_q;
                            prev.active_session_id = session_id_q;
                            prev.home_dir = home;
                            if !req_name_q.trim().is_empty() {
                                prev.display_name = req_name_q.trim().to_string();
                                prev.custom_name = true;
                            } else if !prev.custom_name {
                                prev.display_name = default_bot_name(&role_q, &ws_title_q);
                            }
                            if !req_avatar_q.is_empty() {
                                prev.avatar = req_avatar_q;
                            }
                            prev.preferred_harness = Some(session_harness_q);
                            prev.updated_at = ts;
                            prev
                        }
                        None => BotActorRow {
                            id: actor_id_q,
                            role: role_q.clone(),
                            workspace_id: ws_id_q,
                            display_name: if !req_name_q.trim().is_empty() {
                                req_name_q.trim().to_string()
                            } else {
                                default_bot_name(&role_q, &ws_title_q)
                            },
                            custom_name: !req_name_q.trim().is_empty()
                                && req_name_q.trim() != default_bot_name(&role_q, &ws_title_q),
                            avatar: if !req_avatar_q.is_empty() {
                                req_avatar_q
                            } else if role_q == "chief" {
                                "orbit".into()
                            } else {
                                "beacon".into()
                            },
                            home_dir: home,
                            active_session_id: session_id_q,
                            preferred_harness: Some(session_harness_q),
                            preferred_model: None,
                            rotation_epoch: 1,
                            config_json: "{}".into(),
                            created_at: ts,
                            updated_at: ts,
                        },
                    };
                    bot::upsert_actor(conn, &next)?;
                    Ok(next)
                })
                .await?;
                if let Err(err) = self.ensure_bot_home_files(&actor).await {
                    log::warn!("[agent_host] bot.bind ensure_bot_home_files failed: {err}");
                }
                let host_sched = Arc::clone(self);
                let actor_sched = actor.clone();
                if let Err(err) = tokio::task::spawn_blocking(move || host_sched.ensure_bot_preset_schedules(&actor_sched))
                    .await
                    .unwrap_or_else(|e| Err(e.to_string()))
                {
                    log::warn!("[agent_host] bot.bind ensure_bot_preset_schedules failed: {err}");
                }
                if let Err(err) = self.pin_session(&session_id, Some(true)) {
                    log::warn!("[agent_host] bot.bind pin_session failed: {err}");
                }
                if let Err(err) = self
                    .rename_session(&session_id, &actor.display_name, None, false)
                    .await
                {
                    log::warn!("[agent_host] bot.bind rename_session failed: {err}");
                }
                self.emit_bot_changed_async().await;
                Ok(json!(actor))
            }
            "bot.unbind" => {
                self.require_device_write(principal)?;
                let actor_id = text(payload, "actorId");
                if actor_id.is_empty() {
                    return Err("缺少 actorId".into());
                }
                let host = Arc::clone(self);
                let actor_id_q = actor_id.clone();
                tokio::task::spawn_blocking(move || -> Result<(), String> {
                    host.app_db.with_conn(|conn| bot::delete_actor(conn, &actor_id_q))?;
                    let _ = host.force_delete_cron_schedule(&super::heartbeat_schedule_id(&actor_id_q));
                    let _ = host.force_delete_cron_schedule(&super::distill_schedule_id(&actor_id_q));
                    Ok(())
                })
                .await
                .map_err(|e| e.to_string())??;
                self.emit_bot_changed_async().await;
                Ok(json!({ "unbound": true, "actorId": actor_id }))
            }
            "bot.rename" => {
                self.require_device_write(principal)?;
                let actor_id = text(payload, "actorId");
                let reset_default = payload
                    .get("resetDefault")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let raw_name = text(payload, "displayName");
                let ws_title = {
                    let actors = self.list_bot_actors_async().await?;
                    let actor = actors
                        .iter()
                        .find(|a| a.id == actor_id)
                        .ok_or("Bot 不存在")?;
                    let state = lock(&self.state);
                    state
                        .workspaces
                        .get(&actor.workspace_id)
                        .map(|w| w.title.clone())
                        .unwrap_or_default()
                };
                let actor_id_q = actor_id.clone();
                let updated = crate::agent_host::cli_bridge::with_db_async(&self.app_db, move |conn| {
                    let mut actor = bot::list_actors(conn)?
                        .into_iter()
                        .find(|a| a.id == actor_id_q)
                        .ok_or("Bot 不存在")?;
                    if reset_default {
                        actor.display_name = default_bot_name(&actor.role, &ws_title);
                        actor.custom_name = false;
                    } else {
                        let trimmed = raw_name.trim();
                        if trimmed.is_empty() {
                            return Err("名称不能为空".into());
                        }
                        actor.display_name = trimmed.chars().take(64).collect();
                        actor.custom_name = true;
                    }
                    actor.updated_at = now_ms() as i64;
                    bot::upsert_actor(conn, &actor)?;
                    Ok(actor)
                })
                .await?;
                let _ = self
                    .rename_session(&updated.active_session_id, &updated.display_name, None, false)
                    .await;
                self.emit_bot_changed_async().await;
                Ok(json!(updated))
            }
            "bot.avatar.set" => {
                self.require_device_write(principal)?;
                let actor_id = text(payload, "actorId");
                let avatar = text(payload, "avatar");
                if actor_id.is_empty() || avatar.is_empty() {
                    return Err("缺少 actorId 或 avatar".into());
                }
                let updated = crate::agent_host::cli_bridge::with_db_async(&self.app_db, move |conn| {
                    let mut actor = bot::list_actors(conn)?
                        .into_iter()
                        .find(|a| a.id == actor_id)
                        .ok_or("Bot 不存在")?;
                    actor.avatar = avatar;
                    actor.updated_at = now_ms() as i64;
                    bot::upsert_actor(conn, &actor)?;
                    Ok(actor)
                })
                .await?;
                self.emit_bot_changed_async().await;
                Ok(json!(updated))
            }
            "bot.handoff" | "bot.rotate" => {
                self.require_device_write(principal)?;
                let actor_id = text(payload, "actorId");
                let harness_override = payload
                    .get("harnessId")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let generate_summary = !payload
                    .get("skipSummary")
                    .and_then(Value::as_bool)
                    .unwrap_or(false)
                    && payload.get("handoff").and_then(Value::as_bool).unwrap_or(true);
                let updated = self
                    .execute_bot_handoff(
                        &actor_id,
                        super::handoff::HandoffTrigger::Manual,
                        harness_override,
                        generate_summary,
                        false,
                    )
                    .await?;
                Ok(json!(updated))
            }
            "bot.files.ensure" => {
                let actor_id = text(payload, "actorId");
                let actor = self
                    .list_bot_actors_async()
                    .await?
                    .into_iter()
                    .find(|a| a.id == actor_id)
                    .ok_or("Bot 不存在")?;
                let (soul, memory) = self.ensure_bot_home_files(&actor).await?;
                let map_name = super::map_doc_filename(&actor.role);
                let project_map = std::path::PathBuf::from(&actor.home_dir).join(map_name);
                if !tokio::fs::try_exists(&project_map).await.unwrap_or(false)
                    && text(payload, "ensureProjectMap") == "true"
                {
                    let init_map = super::default_map_template(&actor);
                    let _ = tokio::fs::write(&project_map, init_map).await;
                }
                Ok(json!({
                    "homeDir": actor.home_dir,
                    "soulPath": crate::agent_host::metadata::display_path(&soul),
                    "memoryPath": crate::agent_host::metadata::display_path(&memory),
                    "projectMapPath": crate::agent_host::metadata::display_path(&project_map),
                    "projectMapName": map_name,
                }))
            }
            "bot.fanout" => {
                self.require_device_write(principal)?;
                let prompt_text = text(payload, "text");
                if prompt_text.trim().is_empty() {
                    return Err("消息内容不能为空".into());
                }
                let thread_key = {
                    let raw = text(payload, "threadKey");
                    if raw.trim().is_empty() {
                        CHIEF_ACTOR_ID.to_string()
                    } else {
                        raw.trim().to_string()
                    }
                };
                let target_ids: Vec<String> = payload
                    .get("targets")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .map(str::to_string)
                            .collect()
                    })
                    .unwrap_or_default();
                if target_ids.is_empty() {
                    return Err("至少选择一个目标 Bot".into());
                }
                let actors = self.list_bot_actors()?;
                let fanout_id = format!("fanout-{}", new_id());
                let created_at = now_ms();
                let mut results: Vec<Option<Value>> = vec![None; target_ids.len()];
                let mut pending_tasks = Vec::new();
                for (idx, target_id) in target_ids.into_iter().enumerate() {
                    let Some(actor) = actors.iter().find(|a| a.id == target_id) else {
                        results[idx] = Some(json!({
                            "actorId": target_id,
                            "accepted": false,
                            "status": "failed",
                            "error": "Bot 未绑定",
                        }));
                        continue;
                    };
                    if !self.bot.check_cooldown("human", &actor.id) {
                        results[idx] = Some(json!({
                            "actorId": actor.id,
                            "sessionId": actor.active_session_id,
                            "displayName": actor.display_name,
                            "avatar": actor.avatar,
                            "accepted": false,
                            "status": "failed",
                            "error": "请求过于频繁，请稍候重试",
                        }));
                        continue;
                    }
                    let mail_row = codev_db::mailbox::AgentMessageRow {
                        id: new_id(),
                        trace_id: fanout_id.clone(),
                        workspace_id: actor.workspace_id.clone(),
                        from_session_id: format!("human:{thread_key}"),
                        to_session_id: actor.active_session_id.clone(),
                        kind: "ask".into(),
                        reply_to_id: None,
                        request_id: None,
                        payload_hash: crate::agent_host::orchestration::mailbox::payload_hash(
                            "ask",
                            &actor.active_session_id,
                            &prompt_text,
                            true,
                        ),
                        body: prompt_text.clone(),
                        reply_body: None,
                        wake: true,
                        hop_count: 1,
                        status: "queued".into(),
                        read_at: None,
                        deadline_at: None,
                        created_at,
                        updated_at: created_at,
                    };
                let host_mail = Arc::clone(self);
                let mail_row_q = mail_row.clone();
                let saved_res = tokio::task::spawn_blocking(move || {
                    lock(&host_mail.store).with_conn(|conn| {
                        match codev_db::mailbox::insert_mail_idempotent(conn, &mail_row_q)? {
                            codev_db::mailbox::InsertMailResult::Inserted(r)
                            | codev_db::mailbox::InsertMailResult::Deduplicated(r) => Ok(r),
                        }
                    })
                })
                .await
                .unwrap_or_else(|e| Err(e.to_string()));
                let saved_row = match saved_res {
                        Ok(r) => r,
                        Err(err) => {
                            results[idx] = Some(json!({
                                "actorId": actor.id,
                                "sessionId": actor.active_session_id,
                                "displayName": actor.display_name,
                                "avatar": actor.avatar,
                                "accepted": false,
                                "status": "failed",
                                "error": err,
                            }));
                            continue;
                        }
                    };
                    let actor_clone = actor.clone();
                    let host = Arc::clone(self);
                    pending_tasks.push(async move {
                        let send_res = crate::agent_host::orchestration::mailbox::deliver_wake(
                            &host,
                            &saved_row,
                            "人类",
                        )
                        .await;
                        let item = match send_res {
                            Ok(status) => json!({
                                "mailId": saved_row.id,
                                "actorId": actor_clone.id,
                                "sessionId": actor_clone.active_session_id,
                                "displayName": actor_clone.display_name,
                                "avatar": actor_clone.avatar,
                                "status": status,
                                "accepted": true,
                            }),
                            Err(err) => json!({
                                "mailId": saved_row.id,
                                "actorId": actor_clone.id,
                                "sessionId": actor_clone.active_session_id,
                                "displayName": actor_clone.display_name,
                                "avatar": actor_clone.avatar,
                                "status": "failed",
                                "accepted": false,
                                "error": err,
                            }),
                        };
                        (idx, item)
                    });
                }
                for (idx, item) in futures_util::future::join_all(pending_tasks).await {
                    results[idx] = Some(item);
                }
                self.refresh_unread_mail_cache();
                self.emit_bot_changed_async().await;
                let results: Vec<Value> = results.into_iter().flatten().collect();
                Ok(json!({
                    "fanoutId": fanout_id,
                    "threadKey": thread_key,
                    "text": prompt_text,
                    "targets": results,
                    "createdAt": created_at as i64,
                }))
            }
            "bot.board.post" => {
                self.require_device_write(principal)?;
                let content = text(payload, "content");
                if content.trim().is_empty() {
                    return Err("白板内容不能为空".into());
                }
                let kind = {
                    let k = text(payload, "kind");
                    if matches!(k.as_str(), "milestone" | "blocker" | "decision" | "note") {
                        k
                    } else {
                        "note".into()
                    }
                };
                let author_id = {
                    let a = text(payload, "authorActorId");
                    if a.is_empty() { "human".into() } else { a }
                };
                let actors = self.list_bot_actors_async().await.unwrap_or_default();
                let author_name = if author_id == "human" {
                    "人类".into()
                } else {
                    actors
                        .iter()
                        .find(|a| a.id == author_id)
                        .map(|a| a.display_name.clone())
                        .unwrap_or_else(|| author_id.clone())
                };
                let ws_id = payload
                    .get("workspaceId")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let row = make_blackboard_row(author_id, author_name, ws_id, kind, content.trim().into());
                let row_clone = row.clone();
                crate::agent_host::cli_bridge::with_db_async(&self.app_db, move |conn| {
                    bot::insert_blackboard(conn, &row_clone)
                })
                .await?;
                self.emit_bot_changed_async().await;
                Ok(json!(row))
            }
            "bot.board.flag" => {
                self.require_device_write(principal)?;
                let entry_id = text(payload, "entryId");
                let actor_id = {
                    let a = text(payload, "actorId");
                    if a.is_empty() { "human".into() } else { a }
                };
                let reason = {
                    let r = text(payload, "reason");
                    if r.trim().is_empty() {
                        "请求总管家治理核对".into()
                    } else {
                        r.trim().to_string()
                    }
                };
                let is_priv = actor_id == "human" || actor_id == CHIEF_ACTOR_ID;
                crate::agent_host::cli_bridge::with_db_async(&self.app_db, move |conn| {
                    bot::flag_blackboard(conn, &entry_id, &actor_id, is_priv, &reason)
                })
                .await?;
                self.emit_bot_changed_async().await;
                Ok(json!({ "ok": true }))
            }
            "bot.board.govern" => {
                self.require_device_write(principal)?;
                let entry_id = text(payload, "entryId");
                let action = text(payload, "action");
                let actor_id = {
                    let a = text(payload, "actorId");
                    if a.is_empty() { "human".into() } else { a }
                };
                if actor_id != "human" && actor_id != CHIEF_ACTOR_ID {
                    return Err("仅总管家或人类可执行白板清理与治理操作".into());
                }
                let resolved_by = if actor_id == "human" { "人类" } else { "总管家" };
                crate::agent_host::cli_bridge::with_db_async(&self.app_db, move |conn| {
                    bot::govern_blackboard(conn, &entry_id, &action, resolved_by)
                })
                .await?;
                self.emit_bot_changed_async().await;
                Ok(json!({ "ok": true }))
            }
            "bot.inbox.post" => {
                self.require_device_write(principal)?;
                let title = text(payload, "title");
                if title.trim().is_empty() {
                    return Err("标题不能为空".into());
                }
                let actor_id = {
                    let a = text(payload, "actorId");
                    if a.is_empty() { CHIEF_ACTOR_ID.into() } else { a }
                };
                let actors = self.list_bot_actors_async().await.unwrap_or_default();
                let actor_name = actors
                    .iter()
                    .find(|a| a.id == actor_id)
                    .map(|a| a.display_name.clone())
                    .unwrap_or_else(|| "总管家".into());
                let severity = if text(payload, "severity") == "needs_you" {
                    "needs_you"
                } else {
                    "fyi"
                };
                let kind = {
                    let k = text(payload, "kind");
                    if matches!(k.as_str(), "approval" | "decision" | "handoff" | "digest") {
                        k
                    } else {
                        "digest".into()
                    }
                };
                let row = FreedomInboxRow {
                    id: format!("inbox-{}", new_id()),
                    actor_id,
                    actor_name,
                    session_id: payload.get("sessionId").and_then(Value::as_str).map(str::to_string),
                    request_id: None,
                    severity: severity.into(),
                    kind,
                    title: title.trim().into(),
                    summary: text(payload, "summary"),
                    options_json: payload.get("options").and_then(|v| serde_json::to_string(v).ok()),
                    status: "open".into(),
                    answer: None,
                    created_at: now_ms() as i64,
                    resolved_at: None,
                };
                let saved = crate::agent_host::cli_bridge::with_db_async(&self.app_db, move |conn| {
                    bot::insert_or_coalesce_inbox(conn, &row)
                })
                .await?;
                self.emit_bot_changed_async().await;
                Ok(inbox_row_to_json(saved))
            }
            "bot.inbox.answer" => {
                self.require_device_write(principal)?;
                let item_id = text(payload, "itemId");
                let answer = text(payload, "answer");
                if item_id.is_empty() || answer.trim().is_empty() {
                    return Err("缺少 itemId 或回复内容".into());
                }
                let item_id_q = item_id.clone();
                let existing = crate::agent_host::cli_bridge::with_db_async(&self.app_db, move |conn| {
                    codev_db::inbox::get_inbox_item(conn, &item_id_q)
                })
                .await?
                .ok_or("信息箱条目不存在")?;
                if existing.status != "open" {
                    return Err("CONFLICT_STALE: 该信息箱条目已处理或已过期".into());
                }
                // Verify live pending request BEFORE marking DB resolved so stale approvals return conflict.
                if let (Some(session_id), Some(req_id)) =
                    (existing.session_id.as_deref(), existing.request_id.as_deref())
                {
                    let pending = self
                        .view(session_id)
                        .ok()
                        .and_then(|v| v.pending_requests.into_iter().find(|p| p.id == req_id))
                        .ok_or("CONFLICT_STALE: 实时审批请求已过期或已在其他端处理")?;
                    let respond_payload =
                        super::build_pending_answer_payload(&pending, req_id, &answer);
                    self.adapter_respond_pending(session_id, &respond_payload)
                        .await?;
                }
                let item_id_cas = item_id.clone();
                let answer_trimmed = answer.trim().to_string();
                let resolved = crate::agent_host::cli_bridge::with_db_async(&self.app_db, move |conn| {
                    codev_db::inbox::resolve_inbox_item_cas(
                        conn,
                        &item_id_cas,
                        "answered",
                        Some(&answer_trimmed),
                    )
                })
                .await?
                .ok_or("CONFLICT_STALE: 该信息箱条目已被并发处理")?;
                if resolved.request_id.is_none() && resolved.kind == "decision" {
                    if let Some(session_id) = resolved.session_id.as_deref() {
                        let _ = self
                            .dispatch(
                                principal,
                                Command {
                                    request_id: format!("bot-inbox-reply-{}", new_id()),
                                    operation: "session.prompt".into(),
                                    session_id: Some(session_id.to_string()),
                                    instance_id: None,
                                    payload: json!({
                                        "text": format!("[Freedom 信息箱回复 · {}] {}", resolved.title, answer.trim())
                                    }),
                                },
                            )
                            .await;
                    }
                }
                self.emit_bot_changed_async().await;
                Ok(inbox_row_to_json(resolved))
            }
            "bot.inbox.dismiss" => {
                self.require_device_write(principal)?;
                let item_id = text(payload, "itemId");
                let resolved = crate::agent_host::cli_bridge::with_db_async(&self.app_db, move |conn| {
                    bot::resolve_inbox_item(conn, &item_id, "dismissed", None)
                })
                .await?
                .ok_or("信息箱条目不存在")?;
                self.emit_bot_changed_async().await;
                Ok(inbox_row_to_json(resolved))
            }
            "bot.doc_snapshot.list" => {
                let actor_id = text(payload, "actorId");
                if actor_id.is_empty() {
                    return Err("缺少 actorId".into());
                }
                let doc_kind = payload
                    .get("docKind")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let rows =
                    super::snapshots::list_actor_doc_snapshots(self, &actor_id, doc_kind).await?;
                Ok(json!({ "snapshots": rows }))
            }
            "bot.doc_snapshot.capture" => {
                self.require_device_write(principal)?;
                let actor_id = text(payload, "actorId");
                let actor = self
                    .list_bot_actors_async()
                    .await?
                    .into_iter()
                    .find(|a| a.id == actor_id)
                    .ok_or("Bot 不存在")?;
                let reason = payload
                    .get("reason")
                    .and_then(Value::as_str)
                    .unwrap_or("manual");
                let res = super::snapshots::snapshot_actor_docs(self, &actor, reason).await?;
                Ok(json!(res))
            }
            "bot.doc_snapshot.restore" => {
                self.require_device_write(principal)?;
                let actor_id = text(payload, "actorId");
                let snapshot_id = text(payload, "snapshotId");
                if actor_id.is_empty() || snapshot_id.is_empty() {
                    return Err("缺少 actorId 或 snapshotId".into());
                }
                let actor = self
                    .list_bot_actors_async()
                    .await?
                    .into_iter()
                    .find(|a| a.id == actor_id)
                    .ok_or("Bot 不存在")?;
                let restored =
                    super::snapshots::restore_actor_doc_snapshot(self, &actor, &snapshot_id)
                        .await?;
                Ok(json!({ "restored": restored }))
            }
            "bot.memory.search" => {
                let query = text(payload, "query");
                let actor_id = payload
                    .get("actorId")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                    .map(str::to_string);
                let limit = payload
                    .get("limit")
                    .and_then(Value::as_u64)
                    .unwrap_or(20) as usize;
                let hits =
                    super::snapshots::search_bot_docs(self, &query, actor_id, limit).await?;
                Ok(json!({ "hits": hits }))
            }
            "bot.packet.list" => {
                let status = payload
                    .get("status")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let limit = payload
                    .get("limit")
                    .and_then(Value::as_u64)
                    .unwrap_or(30) as usize;
                let rows = crate::agent_host::cli_bridge::with_db_async(&self.app_db, move |conn| {
                    bot_knowledge::list_harvest_packets(conn, status.as_deref(), limit)
                })
                .await?;
                Ok(json!({ "packets": rows }))
            }
            "bot.digest" => {
                self.require_device_write(principal)?;
                let actors = self.list_bot_actors_async().await.unwrap_or_default();
                let project_count = actors.iter().filter(|a| a.role == "project").count();
                let entries = crate::agent_host::cli_bridge::with_db_async(&self.app_db, |conn| {
                    bot::list_blackboard(conn, 200)
                })
                .await
                .unwrap_or_default();
                let active_count = entries.iter().filter(|e| e.status == "active").count();
                let flagged_count = entries.iter().filter(|e| e.status == "flagged").count();
                let pending_packets = crate::agent_host::cli_bridge::with_db_async(&self.app_db, |conn| {
                    bot_knowledge::list_harvest_packets(conn, Some("pending"), 50)
                })
                .await
                .unwrap_or_default();
                let pending_packet_count = pending_packets.len();
                let chief_name = actors
                    .iter()
                    .find(|a| a.role == "chief")
                    .map(|a| a.display_name.clone())
                    .unwrap_or_else(|| "总管家".into());
                let row = FreedomInboxRow {
                    id: format!("inbox-{}", new_id()),
                    actor_id: CHIEF_ACTOR_ID.into(),
                    actor_name: chief_name,
                    session_id: actors
                        .iter()
                        .find(|a| a.role == "chief")
                        .map(|a| a.active_session_id.clone()),
                    request_id: None,
                    severity: if flagged_count > 0 { "needs_you" } else { "fyi" }.into(),
                    kind: "digest".into(),
                    title: format!(
                        "总管家收菜摘要：{project_count} 个项目 Bot · {pending_packet_count} 份待消化上供 · {flagged_count} 条待治理"
                    ),
                    summary: format!(
                        "当前共享白板有效条目 {active_count} 条，待治理标记 {flagged_count} 条，待消化跨项目特征包 {pending_packet_count} 份。常规汇报已静默聚合，不唤醒任何子代理。"
                    ),
                    options_json: if flagged_count > 0 {
                        Some(json!(["立即治理白板", "稍后处理"]).to_string())
                    } else {
                        None
                    },
                    status: "open".into(),
                    answer: None,
                    created_at: now_ms() as i64,
                    resolved_at: None,
                };
                let saved = crate::agent_host::cli_bridge::with_db_async(&self.app_db, move |conn| {
                    bot::insert_or_coalesce_inbox(conn, &row)
                })
                .await?;
                self.emit_bot_changed_async().await;
                Ok(inbox_row_to_json(saved))
            }
            _ => Err(format!("不支持的 Bot 操作：{op}")),
        }
    }
}
