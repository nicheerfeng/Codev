//! Single `tokio` sleep_until + Notify scheduler loop for Cron jobs.
use super::expr;
use crate::agent_host::{
    bridge::lock,
    coordinator::Host,
    protocol::{new_id, now_ms, Command, Principal},
};
use codev_db::{
    bot::{self, FreedomInboxRow},
    schedules::{self, ScheduleRow, ScheduleRunEntry},
};
use serde_json::json;
use std::{sync::Arc, time::Duration};

const IDLE_POLL_CAP_SECS: u64 = 60;
const MISFIRE_GRACE_MS: i64 = 120_000;

fn format_cron_prompt(job: &ScheduleRow) -> String {
    let safe_title = job.title.replace('"', "'").replace('\n', " ");
    format!(
        "<codev-cron id=\"{}\" title=\"{safe_title}\"/>\n{}",
        job.id, job.payload
    )
}

pub(super) fn is_quiet_reply(text: &str) -> bool {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return true;
    }
    let lower = trimmed.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "(no output)" | "no_output" | "no output" | "heartbeat_ok" | "ok" | "无异常"
    )
}

impl Host {
    pub(in crate::agent_host) fn start_cron_scheduler(self: &Arc<Self>) {
        let weak = Arc::downgrade(self);
        let shutdown = self.shutdown.clone();
        let notify = self.cron.notify.clone();
        tokio::spawn(async move {
            loop {
                let Some(host) = weak.upgrade() else { break };
                let wait_dur = if !host.cron_settings().enabled {
                    Duration::from_secs(IDLE_POLL_CAP_SECS)
                } else {
                    let now = now_ms() as i64;
                    if let Err(err) = host.process_due_cron_jobs(now).await {
                        log::warn!("Cron 调度执行异常：{err}");
                    }
                    match crate::agent_host::cli_bridge::with_db_async(&host.app_db, |conn| {
                        schedules::next_due_at(conn, "cron")
                    })
                    .await
                    {
                        Ok(Some(due)) => {
                            let diff_ms = due.saturating_sub(now_ms() as i64);
                            if diff_ms <= 0 {
                                Duration::from_millis(50)
                            } else {
                                Duration::from_millis(
                                    (diff_ms as u64).min(IDLE_POLL_CAP_SECS * 1000),
                                )
                            }
                        }
                        _ => Duration::from_secs(IDLE_POLL_CAP_SECS),
                    }
                };
                drop(host);
                tokio::select! {
                    _ = shutdown.notified() => break,
                    _ = notify.notified() => continue,
                    _ = tokio::time::sleep(wait_dur) => continue,
                }
            }
        });
    }

    pub(super) async fn process_due_cron_jobs(self: &Arc<Self>, now: i64) -> Result<(), String> {
        let due_jobs = crate::agent_host::cli_bridge::with_db_async(&self.app_db, move |conn| {
            schedules::list_due_schedules(conn, "cron", now, 20)
        })
        .await?;
        for job in due_jobs {
            self.execute_due_job(&job, now).await;
        }
        Ok(())
    }

    async fn execute_due_job(self: &Arc<Self>, job: &ScheduleRow, now: i64) {
        let policy = job.policy();
        let due_at = job.next_run_at.unwrap_or(now);
        let next_run =
            expr::compute_next_run(&job.schedule_kind, &job.schedule_expr, &job.tz, now, false)
                .ok()
                .flatten();

        // Misfire guard: skip overdue fires beyond grace window unless policy explicitly requests fire_once.
        if now.saturating_sub(due_at) > MISFIRE_GRACE_MS && policy.misfire != "fire_once" {
            let (next_en, next_st) = if next_run.is_none() {
                (Some(false), Some("completed"))
            } else {
                (None, None)
            };
            let job_id = job.id.clone();
            let _ = crate::agent_host::cli_bridge::with_db_async(&self.app_db, move |conn| {
                schedules::record_schedule_run(
                    conn,
                    &job_id,
                    ScheduleRunEntry {
                        at: now,
                        status: "skipped".into(),
                        trigger: "schedule".into(),
                        summary: Some("错过触发窗口，已跳过".into()),
                        error: None,
                    },
                    false,
                    next_run,
                    next_en,
                    next_st,
                    now,
                )
            })
            .await;
            self.emit_cron_changed();
            return;
        }

        // Advance next_run_at before async dispatch to prevent duplicate firing on crash,
        // without prematurely marking max_runs as completed before delivery succeeds.
        let job_id = job.id.clone();
        let pre_enabled = if next_run.is_none() {
            false
        } else {
            job.enabled
        };
        let pre_status = if next_run.is_none() {
            "completed".to_owned()
        } else {
            job.status.clone()
        };
        let _ = crate::agent_host::cli_bridge::with_db_async(&self.app_db, move |conn| {
            schedules::update_schedule_state(
                conn,
                &job_id,
                pre_enabled,
                &pre_status,
                next_run,
                now,
            )
        })
        .await;

        let (status, summary, error) = self.deliver_cron_job(job, &policy.overlap).await;
        if status == "error" && job.created_by == crate::agent_host::bot::PRESET_HEARTBEAT_CREATOR {
            let err_msg = error.as_deref().unwrap_or("未知错误");
            self.emit_heartbeat_offline_alert(job, err_msg).await;
        }
        let increment = status != "skipped";
        let next_count = if increment {
            job.run_count.saturating_add(1)
        } else {
            job.run_count
        };
        let reached_max = policy.max_runs.is_some_and(|m| next_count >= m);
        let (final_next, final_enabled, final_status) = if next_run.is_none() || reached_max {
            (None, Some(false), Some("completed"))
        } else {
            (next_run, None, None)
        };
        let job_id = job.id.clone();
        let st_clone = status.clone();
        let sum_clone = summary.clone();
        let err_clone = error.clone();
        let _ = crate::agent_host::cli_bridge::with_db_async(&self.app_db, move |conn| {
            schedules::record_schedule_run(
                conn,
                &job_id,
                ScheduleRunEntry {
                    at: now,
                    status: st_clone,
                    trigger: "schedule".into(),
                    summary: sum_clone,
                    error: err_clone,
                },
                increment,
                final_next,
                final_enabled,
                final_status,
                now_ms() as i64,
            )
        })
        .await;
        self.emit_event(
            "cron.triggered",
            json!({
                "id": job.id,
                "title": job.title,
                "targetKind": job.target_kind,
                "targetId": job.target_id,
                "status": status,
                "summary": summary,
            }),
        );
        self.emit_cron_changed();
    }

    pub(super) async fn trigger_cron_now(self: &Arc<Self>, id: &str) -> Result<(), String> {
        let id_owned = id.to_owned();
        let job = crate::agent_host::cli_bridge::with_db_async(&self.app_db, move |conn| {
            schedules::get_schedule(conn, &id_owned)
        })
        .await?
        .ok_or_else(|| "定时任务不存在".to_string())?;
        let now = now_ms() as i64;
        let policy = job.policy();
        let (status, summary, error) = self.deliver_cron_job(&job, &policy.overlap).await;
        if status == "error" && job.created_by == crate::agent_host::bot::PRESET_HEARTBEAT_CREATOR {
            let err_msg = error.as_deref().unwrap_or("未知错误");
            self.emit_heartbeat_offline_alert(&job, err_msg).await;
        }
        let job_id = job.id.clone();
        let st_clone = status.clone();
        let sum_clone = summary.clone();
        let err_clone = error.clone();
        let next_run = job.next_run_at;
        let increment = status != "skipped";
        crate::agent_host::cli_bridge::with_db_async(&self.app_db, move |conn| {
            schedules::record_schedule_run(
                conn,
                &job_id,
                ScheduleRunEntry {
                    at: now,
                    status: st_clone,
                    trigger: "manual".into(),
                    summary: sum_clone,
                    error: err_clone,
                },
                increment,
                next_run,
                None,
                None,
                now_ms() as i64,
            )
        })
        .await?;
        self.emit_cron_changed();
        if let Some(err) = error {
            return Err(err);
        }
        Ok(())
    }

    async fn deliver_cron_job(
        self: &Arc<Self>,
        job: &ScheduleRow,
        overlap: &str,
    ) -> (String, Option<String>, Option<String>) {
        match job.target_kind.as_str() {
            "inbox" => {
                let row = FreedomInboxRow {
                    id: new_id(),
                    actor_id: job.created_by.clone(),
                    actor_name: "定时提醒".into(),
                    session_id: None,
                    request_id: None,
                    severity: "fyi".into(),
                    kind: "cron_reminder".into(),
                    title: job.title.clone(),
                    summary: job.payload.clone(),
                    options_json: None,
                    status: "open".into(),
                    answer: None,
                    created_at: now_ms() as i64,
                    resolved_at: None,
                };
                match crate::agent_host::cli_bridge::with_db_async(&self.app_db, move |conn| {
                    codev_db::inbox::insert_or_coalesce_inbox(conn, &row)
                })
                .await
                {
                    Ok(_) => {
                        self.emit_bot_changed();
                        ("ok".into(), Some("已投递到 Freedom 信息箱".into()), None)
                    }
                    Err(err) => ("error".into(), None, Some(err)),
                }
            }
            "session" => self.deliver_to_session(job, &job.target_id, overlap).await,
            "bot" => {
                let target_id = job.target_id.clone();
                let actor = crate::agent_host::cli_bridge::with_db_async(&self.app_db, move |conn| {
                    bot::list_actors(conn)
                })
                .await
                .ok()
                .and_then(|list| list.into_iter().find(|a| a.id == target_id));
                let Some(actor) = actor else {
                    return (
                        "error".into(),
                        None,
                        Some(format!("目标 Bot 不存在：{}", job.target_id)),
                    );
                };
                self.deliver_to_session(job, &actor.active_session_id, overlap)
                    .await
            }
            other => (
                "error".into(),
                None,
                Some(format!("未知目标类型：{other}")),
            ),
        }
    }

    async fn deliver_to_session(
        self: &Arc<Self>,
        job: &ScheduleRow,
        session_id: &str,
        overlap: &str,
    ) -> (String, Option<String>, Option<String>) {
        let is_isolated = job.policy().execution_mode == "isolated";
        let (target_ws, target_harness) = {
            let state = lock(&self.state);
            let Some(view) = state.sessions.get(session_id) else {
                return (
                    "error".into(),
                    None,
                    Some(format!("目标会话不存在：{session_id}")),
                );
            };
            (view.binding.workspace_id.clone(), view.binding.harness_id.clone())
        };
        if is_isolated {
            return self
                .deliver_isolated(job, &target_ws, &target_harness)
                .await;
        }
        let is_busy = {
            let state = lock(&self.state);
            let Some(view) = state.sessions.get(session_id) else {
                return (
                    "error".into(),
                    None,
                    Some(format!("目标会话不存在：{session_id}")),
                );
            };
            view.busy()
        };
        if is_busy && overlap == "skip" {
            return (
                "skipped".into(),
                Some("目标会话忙碌，按 overlap=skip 跳过".into()),
                None,
            );
        }
        let prompt = format_cron_prompt(job);
        let principal = Principal {
            id: "desktop".into(),
            desktop: true,
        };
        let payload = if is_busy {
            json!({ "text": prompt, "queue": true })
        } else {
            json!({ "text": prompt })
        };
        let res = self
            .dispatch(
                &principal,
                Command {
                    request_id: new_id(),
                    operation: "session.prompt".into(),
                    session_id: Some(session_id.to_string()),
                    instance_id: None,
                    payload,
                },
            )
            .await;
        match res {
            Ok(_) => (
                "ok".into(),
                Some(if is_busy {
                    "已加入目标会话队列".into()
                } else {
                    "已投递至目标会话".into()
                }),
                None,
            ),
            Err(err) => ("error".into(), None, Some(err)),
        }
    }

    async fn deliver_isolated(
        self: &Arc<Self>,
        job: &ScheduleRow,
        workspace_id: &str,
        harness_id: &str,
    ) -> (String, Option<String>, Option<String>) {
        let title = format!("⏰ {}", job.title);
        let temp_id = match self.create(workspace_id, harness_id, &title) {
            Ok(id) => id,
            Err(err) => return ("error".into(), None, Some(err)),
        };
        {
            let mut state = lock(&self.state);
            if let Some(v) = state.sessions.get_mut(&temp_id) {
                v.binding.temporary = true;
                state.dirty.insert(temp_id.clone());
                state.global_dirty = true;
            }
        }
        let prompt = format_cron_prompt(job);
        let principal = Principal {
            id: "desktop".into(),
            desktop: true,
        };
        let dispatch_res = self
            .dispatch(
                &principal,
                Command {
                    request_id: new_id(),
                    operation: "session.prompt".into(),
                    session_id: Some(temp_id.clone()),
                    instance_id: None,
                    payload: json!({ "text": prompt }),
                },
            )
            .await;
        if let Err(err) = dispatch_res {
            let _ = self.stop_runtime_async(&temp_id, false).await;
            let _ = self.archive_session(&temp_id, true);
            return ("error".into(), None, Some(err));
        }

        // Wait up to 600s for the isolated turn to settle.
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(600);
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(2)).await;
            let busy = lock(&self.state)
                .sessions
                .get(&temp_id)
                .is_some_and(|v| v.busy());
            if !busy || tokio::time::Instant::now() >= deadline {
                break;
            }
        }
        let (reply_text, err_text) = {
            let state = lock(&self.state);
            let Some(v) = state.sessions.get(&temp_id) else {
                return ("error".into(), None, Some("隔离执行会话已丢失".into()));
            };
            let last_reply = v
                .messages
                .iter()
                .rev()
                .find(|m| m.role == "assistant" && m.kind == "message" && !m.text.trim().is_empty())
                .map(|m| m.text.clone())
                .unwrap_or_default();
            (last_reply, v.error.clone())
        };
        let _ = self.stop_runtime_async(&temp_id, false).await;
        let _ = self.archive_session(&temp_id, true);

        if let Some(err) = err_text {
            return ("error".into(), None, Some(err));
        }
        if job.policy().quiet_suppress && is_quiet_reply(&reply_text) {
            return ("ok".into(), Some("静默巡检无异常（已抑制通知）".into()), None);
        }
        let summary_text: String = reply_text.chars().take(400).collect();
        let inbox_row = FreedomInboxRow {
            id: format!("cron-iso-{}", new_id()),
            actor_id: job.created_by.clone(),
            actor_name: "定时巡检".into(),
            session_id: None,
            request_id: None,
            severity: "fyi".into(),
            kind: "cron_reminder".into(),
            title: job.title.clone(),
            summary: summary_text.clone(),
            options_json: None,
            status: "open".into(),
            answer: None,
            created_at: now_ms() as i64,
            resolved_at: None,
        };
        let _ = crate::agent_host::cli_bridge::with_db_async(&self.app_db, move |conn| {
            codev_db::inbox::insert_or_coalesce_inbox(conn, &inbox_row)
        })
        .await;
        self.emit_bot_changed_async().await;
        ("ok".into(), Some(summary_text), None)
    }

    async fn emit_heartbeat_offline_alert(self: &Arc<Self>, job: &ScheduleRow, err_msg: &str) {
        let now = now_ms() as i64;
        let inbox_row = FreedomInboxRow {
            id: format!("hb-alert-{}", new_id()),
            actor_id: "system".into(),
            actor_name: "系统监控".into(),
            session_id: None,
            request_id: Some(format!("hb-offline:{}", job.target_id)),
            severity: "needs_you".into(),
            kind: "decision".into(),
            title: format!("{}：Bot 疑似掉线或执行失败", job.title),
            summary: format!("心跳自检投递失败：{err_msg}\n请检查对应线程与运行器状态。"),
            options_json: None,
            status: "open".into(),
            answer: None,
            created_at: now,
            resolved_at: None,
        };
        let board_row = bot::BlackboardRow {
            id: format!("bb-{}", new_id()),
            author_actor_id: "system".into(),
            author_name: "系统监控".into(),
            workspace_id: job.workspace_id.clone(),
            kind: "blocker".into(),
            content: format!("{} 失败：{err_msg}", job.title),
            status: "active".into(),
            flag_reason: None,
            resolved_by: None,
            created_at: now,
            updated_at: now,
        };
        let _ = crate::agent_host::cli_bridge::with_db_async(&self.app_db, move |conn| {
            let _ = codev_db::inbox::insert_or_coalesce_inbox(conn, &inbox_row)?;
            bot::insert_blackboard(conn, &board_row)?;
            Ok(())
        })
        .await;
        self.emit_bot_changed();
    }
}
