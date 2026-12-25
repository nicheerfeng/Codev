//! Host-authoritative Bot conversation handoff engine & 70% auto-trigger.
use super::{
    default_home_dir,
    envelope::{truncate_utf8_bounded, MAX_HANDOFF_BYTES},
    handoff_summary::{
        append_custody_section, build_deterministic_fallback_summary, build_handoff_prompt,
        strip_bot_tags_for_excerpt, HandoffCustody, InboxCustody, SubagentCustody,
    },
    PendingHandoff,
};
pub(in crate::agent_host) use super::handoff_summary::HandoffTrigger;
use crate::agent_host::{
    bridge::lock,
    coordinator::Host,
    metadata,
    protocol::{new_id, now, now_ms, Message, Principal, SessionPreferences},
};
use codev_db::bot::{self, BotActorRow, FreedomInboxRow};
use serde_json::{json, Value};
use std::{path::PathBuf, sync::Arc, time::Duration};
use tokio::sync::Notify;

pub const DEFAULT_HANDOFF_THRESHOLD_PERCENT: u8 = 70;
pub const MIN_HANDOFF_THRESHOLD_PERCENT: u8 = 50;
pub const MAX_HANDOFF_THRESHOLD_PERCENT: u8 = 95;
const LLM_HANDOFF_TIMEOUT: Duration = Duration::from_secs(45);

struct HandoffInflightGuard {
    host: Arc<Host>,
    actor_id: String,
}

impl Drop for HandoffInflightGuard {
    fn drop(&mut self) {
        lock(&self.host.bot.handoff_inflight).remove(&self.actor_id);
    }
}

struct HandoffWaiterGuard {
    host: Arc<Host>,
    session_id: String,
}

impl Drop for HandoffWaiterGuard {
    fn drop(&mut self) {
        lock(&self.host.bot.handoff_waiters).remove(&self.session_id);
        lock(&self.host.bot.saved_handoff_drafts).remove(&self.session_id);
    }
}

pub(super) fn clamp_handoff_threshold(percent: u8) -> u8 {
    percent.clamp(MIN_HANDOFF_THRESHOLD_PERCENT, MAX_HANDOFF_THRESHOLD_PERCENT)
}

/// Resolve context window occupancy percentage (`0.0..=100.0`) from `SessionView.context`.
pub(crate) fn resolve_context_percent(context: &Value) -> Option<f64> {
    if context.get("pendingUsage").and_then(Value::as_bool) == Some(true) {
        return None;
    }
    if let Some(pct) = context
        .get("percent")
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite())
    {
        return Some(pct.clamp(0.0, 100.0));
    }
    let used = context
        .get("tokens")
        .or_else(|| context.get("used"))
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite() && *v >= 0.0)?;
    let window = context
        .get("window")
        .or_else(|| context.get("size"))
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite() && *v > 0.0)?;
    Some(((used / window) * 100.0).clamp(0.0, 100.0))
}

impl Host {
    /// Save a structured handoff draft submitted by the currently running handoff turn via `codev bot handoff save`.
    pub(super) fn save_handoff_draft_from_cli(
        &self,
        session_id: &str,
        actor: &BotActorRow,
        content: &str,
    ) -> Result<Value, String> {
        let trimmed = content.trim();
        if trimmed.is_empty() {
            return Err("交接摘要内容不能为空".into());
        }
        let bounded = truncate_utf8_bounded(trimmed, MAX_HANDOFF_BYTES);
        lock(&self.bot.saved_handoff_drafts).insert(session_id.to_string(), bounded.clone());
        Ok(json!({
            "saved": true,
            "actorId": actor.id,
            "sessionId": session_id,
            "bytes": bounded.len(),
        }))
    }

    /// Notify any in-flight `execute_bot_handoff` waiting on a summary turn in `session_id`.
    pub(crate) fn notify_handoff_turn(&self, session_id: &str) {
        let waiter = lock(&self.bot.handoff_waiters).get(session_id).cloned();
        if let Some(notify) = waiter {
            notify.notify_waiters();
        }
    }

    /// Check if `session_id` is an active Bot session that just reached the global auto-handoff threshold.
    pub(crate) fn try_begin_auto_handoff(&self, session_id: &str) -> Option<String> {
        let cfg = self.bot_config();
        if !cfg.enabled || !cfg.auto_handoff {
            return None;
        }
        let actor = self.find_bot_actor_by_session(session_id)?;
        let threshold = f64::from(clamp_handoff_threshold(cfg.handoff_threshold_percent));
        let view = self.view(session_id).ok()?;
        if view.busy() || view.error.is_some() {
            return None;
        }
        let percent = resolve_context_percent(&view.context)?;
        if percent < threshold {
            return None;
        }
        {
            let attempted = lock(&self.bot.auto_handoff_attempted);
            if attempted.contains(session_id) {
                return None;
            }
        }
        {
            let mut inflight = lock(&self.bot.handoff_inflight);
            if !inflight.insert(actor.id.clone()) {
                return None;
            }
        }
        lock(&self.bot.auto_handoff_attempted).insert(session_id.to_string());
        Some(actor.id)
    }

    pub(in crate::agent_host) async fn execute_bot_handoff(
        self: &Arc<Self>,
        actor_id: &str,
        trigger: HandoffTrigger,
        harness_override: Option<String>,
        generate_summary: bool,
        already_locked: bool,
    ) -> Result<BotActorRow, String> {
        if !already_locked {
            let mut inflight = lock(&self.bot.handoff_inflight);
            if !inflight.insert(actor_id.to_string()) {
                return Err("当前正在整理交接并开启新对话，请稍候".into());
            }
        }
        let _inflight_guard = HandoffInflightGuard {
            host: Arc::clone(self),
            actor_id: actor_id.to_string(),
        };

        let host_actors = Arc::clone(self);
        let actor = tokio::task::spawn_blocking(move || host_actors.list_bot_actors())
            .await
            .map_err(|e| e.to_string())??
            .into_iter()
            .find(|a| a.id == actor_id)
            .ok_or("Bot 不存在")?;
        // Auto-archive up to 3 rolling snapshots before handoff distillation begins.
        if let Err(err) = super::snapshots::snapshot_actor_docs(self, &actor, "pre_handoff").await {
            log::warn!("[agent_host] pre_handoff snapshot skipped ({actor_id}): {err}");
        }
        let old_session_id = actor.active_session_id.clone();
        lock(&self.bot.auto_handoff_attempted).insert(old_session_id.clone());

        let old_view = self.view(&old_session_id).ok();
        let old_harness = old_view
            .as_ref()
            .map(|v| v.binding.harness_id.clone())
            .or_else(|| actor.preferred_harness.clone())
            .unwrap_or_else(|| "pi-rust".into());
        let harness_id = harness_override
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| old_harness.clone());
        let prev_prefs: Option<SessionPreferences> = if harness_id == old_harness {
            old_view
                .as_ref()
                .map(|v| v.binding.preferences.clone())
                .filter(|p| !p.is_empty())
        } else {
            None
        };

        let old_context_percent = old_view
            .as_ref()
            .and_then(|v| resolve_context_percent(&v.context));

        // Hold any queued user prompts on `old_session_id` so they migrate cleanly to the new session.
        let mut migrated_queue: Vec<Value> = Vec::new();
        {
            let mut state = lock(&self.state);
            if let Some(view) = state.sessions.get_mut(&old_session_id) {
                if !view.queue.is_empty() {
                    migrated_queue = std::mem::take(&mut view.queue);
                    view.revision += 1;
                    state.dirty.insert(old_session_id.clone());
                }
            }
        }
        if !migrated_queue.is_empty() {
            self.flush();
        }

        let subagents = {
            let state = lock(&self.state);
            state
                .sessions
                .values()
                .filter(|v| {
                    !v.binding.archived
                        && v.binding
                            .subagent
                            .as_ref()
                            .is_some_and(|m| m.origin_parent_session_id == old_session_id)
                })
                .map(|v| {
                    let meta = v.binding.subagent.as_ref().expect("subagent checked");
                    SubagentCustody {
                        session_id: v.binding.id.clone(),
                        name: meta.agent_name.clone(),
                        state: v.state.clone(),
                        last_outcome: meta
                            .last_outcome
                            .map(|o| format!("{o:?}").to_lowercase()),
                    }
                })
                .collect::<Vec<_>>()
        };

        let open_inbox = crate::agent_host::cli_bridge::with_db_async(&self.app_db, |conn| {
            bot::list_inbox(conn, 100)
        })
        .await
        .unwrap_or_default()
            .into_iter()
            .filter(|item| item.actor_id == actor.id && item.status == "open")
            .map(|item: FreedomInboxRow| InboxCustody {
                id: item.id,
                severity: item.severity,
                title: item.title,
            })
            .collect::<Vec<_>>();

        let custody = HandoffCustody {
            subagents,
            open_inbox,
            migrated_queue_count: migrated_queue.len(),
        };

        let old_messages = old_view
            .as_ref()
            .map(|v| v.messages.clone())
            .unwrap_or_default();
        let has_completed_reply = old_messages.iter().any(|m| {
            m.kind == "message"
                && m.role == "assistant"
                && !m.streaming
                && !m.text.trim().is_empty()
        });
        let has_meaningful_history = has_completed_reply
            || old_messages
                .iter()
                .any(|m| m.kind == "message" && !strip_bot_tags_for_excerpt(&m.text).is_empty());

        let needs_handoff = generate_summary
            && (has_meaningful_history
                || !custody.subagents.is_empty()
                || !custody.open_inbox.is_empty()
                || custody.migrated_queue_count > 0);

        let sys_principal = Principal {
            id: "system:bot-handoff".into(),
            desktop: true,
        };
        let mut handoff_file_and_summary: Option<(String, String)> = None;
        if needs_handoff {
            let live_idle_runtime = lock(&self.runtimes).contains_key(&old_session_id)
                && old_view
                    .as_ref()
                    .is_some_and(|v| !v.busy() && v.error.is_none());

            let mut summary_text: Option<String> = None;
            let mut fallback_reason = if !has_completed_reply {
                "旧对话尚无已完成回复"
            } else if old_view.as_ref().is_some_and(|v| v.busy()) {
                "切换时旧对话仍在执行中"
            } else if old_view.as_ref().is_some_and(|v| v.error.is_some()) {
                "旧对话处于异常状态"
            } else {
                "旧对话当前未连接实时运行态"
            }
            .to_string();

            if has_completed_reply && live_idle_runtime {
                let baseline_len = self
                    .view(&old_session_id)
                    .map(|v| v.messages.len())
                    .unwrap_or(0);
                let notify = Arc::new(Notify::new());
                lock(&self.bot.handoff_waiters).insert(old_session_id.clone(), notify.clone());
                let _waiter_guard = HandoffWaiterGuard {
                    host: Arc::clone(self),
                    session_id: old_session_id.clone(),
                };
                let prompt = build_handoff_prompt(&actor, &custody, trigger);
                let prompt_cmd = super::super::protocol::Command {
                    request_id: format!("bot-handoff-turn-{}", new_id()),
                    operation: "session.prompt".into(),
                    session_id: Some(old_session_id.clone()),
                    instance_id: None,
                    payload: json!({ "text": prompt }),
                };
                match self.execute_session_command(&sys_principal, &prompt_cmd).await {
                    Ok(_) => {
                        let wait_res = tokio::time::timeout(LLM_HANDOFF_TIMEOUT, async {
                            loop {
                                if !self.view(&old_session_id).is_ok_and(|v| v.busy()) {
                                    break;
                                }
                                notify.notified().await;
                            }
                        })
                        .await;
                        if let Some(draft) =
                            lock(&self.bot.saved_handoff_drafts).remove(&old_session_id)
                        {
                            summary_text = Some(draft);
                        } else if wait_res.is_ok() {
                            if let Ok(latest_view) = self.view(&old_session_id) {
                                let reply = latest_view
                                    .messages
                                    .iter()
                                    .skip(baseline_len)
                                    .rev()
                                    .find(|m| {
                                        m.kind == "message"
                                            && m.role == "assistant"
                                            && !m.is_error
                                            && !m.text.trim().is_empty()
                                    })
                                    .map(|m| m.text.trim().to_string());
                                if let Some(text) = reply {
                                    summary_text = Some(text);
                                } else {
                                    fallback_reason = "交接总结回合未返回有效正文".into();
                                }
                            }
                        } else {
                            fallback_reason = "交接总结生成超时，已由宿主降级提取快照".into();
                        }
                    }
                    Err(err) => {
                        fallback_reason = format!("无法在旧对话执行交接总结（{err}）");
                    }
                }
            }

            let mut final_summary = summary_text.unwrap_or_else(|| {
                build_deterministic_fallback_summary(&old_messages, &custody, &fallback_reason)
            });
            append_custody_section(&mut final_summary, &custody);
            let bounded_summary = truncate_utf8_bounded(final_summary.trim(), MAX_HANDOFF_BYTES);

            let home_dir = if actor.home_dir.trim().is_empty() {
                default_home_dir(&self.directory, &actor.role, "")
            } else {
                PathBuf::from(&actor.home_dir)
            };
            let memory_dir = home_dir.join("memory");
            tokio::fs::create_dir_all(&memory_dir)
                .await
                .map_err(|e| e.to_string())?;
            let short_id: String = new_id().chars().take(8).collect();
            let file_name = format!("handoff-{}-{short_id}.md", now_ms());
            let file_path = memory_dir.join(&file_name);
            let file_body = format!(
                "# Handoff Note — {}\n- fromSession: `{}`\n- trigger: `{}`\n- createdAtMs: `{}`\n\n{}\n",
                actor.display_name,
                old_session_id,
                match trigger {
                    HandoffTrigger::Auto => "auto-70%",
                    HandoffTrigger::Manual => "manual",
                },
                now_ms(),
                bounded_summary,
            );
            tokio::fs::write(&file_path, file_body)
                .await
                .map_err(|e| e.to_string())?;
            handoff_file_and_summary = Some((metadata::display_path(&file_path), bounded_summary));
        }

        let create_payload = if actor.role == "chief" {
            json!({ "kind": "chat", "harnessId": harness_id, "connect": false, "autoConnect": false })
        } else {
            json!({ "workspaceId": actor.workspace_id, "harnessId": harness_id, "connect": false, "autoConnect": false })
        };
        let created_cmd = super::super::protocol::Command {
            request_id: format!("bot-handoff-create-{}", new_id()),
            operation: "session.create".into(),
            session_id: None,
            instance_id: None,
            payload: create_payload,
        };
        let created = self
            .execute_session_command(&sys_principal, &created_cmd)
            .await?;
        let new_session_id = super::super::protocol::text(&created, "id");
        if new_session_id.is_empty() {
            return Err("创建新对话失败".into());
        }

        if let Some(prefs) = prev_prefs {
            let _ = self.record_session_preference(&new_session_id, false, |p| *p = prefs.clone());
        }

        if let Some((path, summary)) = handoff_file_and_summary.as_ref() {
            self.set_pending_handoff(
                &new_session_id,
                PendingHandoff {
                    path: path.clone(),
                    summary: summary.clone(),
                    from_session_id: old_session_id.clone(),
                    created_at: now_ms() as i64,
                },
            );
        }

        let notice_text = match (trigger, handoff_file_and_summary.is_some()) {
            (HandoffTrigger::Auto, _) => {
                let pct_str = old_context_percent
                    .map(|p| format!("（{}%）", p.round() as u32))
                    .unwrap_or_default();
                let thresh = clamp_handoff_threshold(self.bot_config().handoff_threshold_percent);
                format!(
                    "上一段对话上下文已达 {thresh}% 阈值{pct_str}，已自动整理交接摘要并开启新对话，直接继续提问即可。"
                )
            }
            (HandoffTrigger::Manual, true) => {
                "已根据上一对话生成交接摘要并开启新对话（旧对话保留在历史中），直接继续提问即可。"
                    .into()
            }
            (HandoffTrigger::Manual, false) => {
                "已开启全新对话（旧对话保留在历史中），直接继续提问即可。".into()
            }
        };

        let first_migrated = if !migrated_queue.is_empty() {
            Some(migrated_queue.remove(0))
        } else {
            None
        };

        self.update(&new_session_id, None, |view| {
            view.messages.push(Message {
                id: format!("handoff-notice-{}", new_id()),
                kind: "notice".into(),
                role: "system".into(),
                text: notice_text,
                status: "completed".into(),
                created_at: now_ms(),
                raw_kind: "bot_handoff_notice".into(),
                ..Message::default()
            });
            if !migrated_queue.is_empty() {
                view.queue.extend(migrated_queue);
                view.queue_paused = false;
            }
            view.binding.updated_at = now();
        });
        let _ = self.persist(&new_session_id);

        let next_ws_id = if actor.role == "chief" {
            self.view(&new_session_id)
                .map(|v| v.binding.workspace_id)
                .unwrap_or_else(|_| actor.workspace_id.clone())
        } else {
            actor.workspace_id.clone()
        };

        let next_actor = actor.clone();
        let updated = crate::agent_host::cli_bridge::with_db_async(&self.app_db, move |conn| {
            let mut next = next_actor;
            next.workspace_id = next_ws_id;
            next.active_session_id = new_session_id.clone();
            next.preferred_harness = Some(harness_id.clone());
            next.rotation_epoch = next.rotation_epoch.saturating_add(1);
            next.updated_at = now_ms() as i64;
            bot::upsert_actor(conn, &next)?;
            Ok(next)
        })
        .await?;

        if let Err(err) = self.ensure_bot_home_files(&updated).await {
            log::warn!("[agent_host] bot.handoff ensure_bot_home_files failed: {err}");
        }
        let old_sid_check = old_session_id.clone();
        let still_bound = crate::agent_host::cli_bridge::with_db_async(&self.app_db, move |conn| {
            Ok(bot::find_actor_by_session(conn, &old_sid_check)?.is_some())
        })
        .await
        .unwrap_or(false);
        if old_session_id != updated.active_session_id && !still_bound {
            let _ = self.pin_session(&old_session_id, Some(false));
        }
        if let Err(err) = self.pin_session(&updated.active_session_id, Some(true)) {
            log::warn!("[agent_host] bot.handoff pin_session failed: {err}");
        }
        if let Err(err) = self
            .rename_session(&updated.active_session_id, &updated.display_name, None, false)
            .await
        {
            log::warn!("[agent_host] bot.handoff rename_session failed: {err}");
        }
        self.flush();
        self.emit_bot_changed_async().await;

        if let Some(first_item) = first_migrated {
            let host = Arc::clone(self);
            let target_sid = updated.active_session_id.clone();
            tokio::spawn(async move {
                let cmd = super::super::protocol::Command {
                    request_id: format!("bot-handoff-queue-{}", new_id()),
                    operation: "session.prompt".into(),
                    session_id: Some(target_sid),
                    instance_id: None,
                    payload: first_item,
                };
                if let Err(err) = host.execute_session_command(&sys_principal, &cmd).await {
                    log::warn!("[agent_host] migrated handoff queue dispatch failed: {err}");
                }
            });
        }

        Ok(updated)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_host::protocol::SubagentMeta;
    use serde_json::json;

    #[test]
    fn resolves_context_percent_across_formats() {
        assert_eq!(resolve_context_percent(&json!({ "percent": 72.5 })), Some(72.5));
        assert_eq!(
            resolve_context_percent(&json!({ "tokens": 700, "window": 1000 })),
            Some(70.0)
        );
        assert_eq!(
            resolve_context_percent(&json!({ "used": 140, "size": 200 })),
            Some(70.0)
        );
        assert_eq!(
            resolve_context_percent(&json!({ "pendingUsage": true, "tokens": 900, "window": 1000 })),
            None
        );
        assert_eq!(
            resolve_context_percent(&json!({ "tokens": 100, "window": 0 })),
            None
        );
    }

    #[tokio::test]
    async fn handoff_switches_session_migrates_queue_and_injects_once() {
        let dir = tempfile::tempdir().expect("tempdir");
        let host = Host::open(dir.path().join("host"), dir.path().join("web")).expect("host");
        let ws = host.workspace(dir.path().to_str().unwrap()).expect("ws");
        let old_sid = host.create(&ws.id, "pi", "旧对话").expect("old sid");
        let child_sid = host.create(&ws.id, "pi", "worker-1").expect("child sid");

        let bot_home = dir.path().join(".agents/.codev/bot");
        let actor = BotActorRow {
            id: format!("bot:{}", ws.id),
            role: "project".into(),
            workspace_id: ws.id.clone(),
            display_name: "Test-bot".into(),
            custom_name: false,
            avatar: "beacon".into(),
            home_dir: bot_home.to_string_lossy().into_owned(),
            active_session_id: old_sid.clone(),
            preferred_harness: Some("pi".into()),
            preferred_model: None,
            rotation_epoch: 1,
            config_json: "{}".into(),
            created_at: 10,
            updated_at: 10,
        };
        host.app_db
            .with_conn(|conn| bot::upsert_actor(conn, &actor))
            .expect("upsert");

        host.update(&old_sid, None, |v| {
            v.messages.push(Message {
                id: "u1".into(),
                kind: "message".into(),
                role: "user".into(),
                text: "请排查构建缓存\n\n<codev-bot role=\"project\" actor=\"bot:ws\">\nnoise\n</codev-bot>".into(),
                ..Default::default()
            });
            v.messages.push(Message {
                id: "a1".into(),
                kind: "message".into(),
                role: "assistant".into(),
                text: "已确认缓存位于 LOCALAPPDATA。".into(),
                status: "completed".into(),
                ..Default::default()
            });
            v.queue.push(json!({ "text": "继续检查下一步" }));
            v.context = json!({ "tokens": 750, "window": 1000, "percent": 75.0 });
        });
        host.update(&child_sid, None, |v| {
            v.state = "working".into();
            v.binding.subagent = Some(SubagentMeta {
                origin_parent_session_id: old_sid.clone(),
                root_session_id: old_sid.clone(),
                depth: 1,
                agent_name: "worker-1".into(),
                agent_role: None,
                run_seq: 1,
                completed_seq: 0,
                delivered_seq: 0,
                pending_summary: None,
                last_request_id: None,
                last_outcome: None,
                max_cost_usd: None,
                promoted: false,
                adopted: false,
                trace_id: None,
            });
        });

        let picked = host.try_begin_auto_handoff(&old_sid);
        assert_eq!(picked.as_deref(), Some(actor.id.as_str()));
        assert_eq!(host.try_begin_auto_handoff(&old_sid), None);

        let updated = host
            .execute_bot_handoff(&actor.id, HandoffTrigger::Auto, None, true, true)
            .await
            .expect("handoff ok");
        assert_ne!(updated.active_session_id, old_sid);
        assert_eq!(updated.rotation_epoch, 2);
        assert!(!host.view(&old_sid).unwrap().binding.pinned);
        assert!(host.view(&updated.active_session_id).unwrap().binding.pinned);
        assert!(host.view(&old_sid).unwrap().queue.is_empty());

        let new_view = host.view(&updated.active_session_id).unwrap();
        assert!(new_view
            .messages
            .iter()
            .any(|m| m.raw_kind == "bot_handoff_notice" && m.text.contains("70%")));

        let (soul_path, memory_path) = host.ensure_bot_home_files(&updated).await.unwrap();
        let cfg = host.bot_config();
        let first_env = host
            .build_thin_bot_envelope(
                &updated.active_session_id,
                &updated,
                &cfg,
                &soul_path,
                &memory_path,
            )
            .await
            .unwrap();
        assert!(first_env.contains("上一对话交接摘要"));
        assert!(first_env.contains("已确认缓存位于 LOCALAPPDATA"));
        assert!(first_env.contains("worker-1"));
        assert!(!first_env.contains("epoch="));
        assert!(!first_env.contains("默认不直接修改业务项目代码"));

        let second_env = host
            .build_thin_bot_envelope(
                &updated.active_session_id,
                &updated,
                &cfg,
                &soul_path,
                &memory_path,
            )
            .await
            .unwrap();
        assert!(!second_env.contains("上一对话交接摘要"));
    }
}
