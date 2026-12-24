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
                    match host
                        .app_db
                        .with_conn(|conn| schedules::next_due_at(conn, "cron"))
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
        let due_jobs = self
            .app_db
            .with_conn(|conn| schedules::list_due_schedules(conn, "cron", now, 20))?;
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
            let _ = self.app_db.with_conn(|conn| {
                schedules::record_schedule_run(
                    conn,
                    &job.id,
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
            });
            self.emit_cron_changed();
            return;
        }

        // Advance next_run_at before async dispatch to prevent duplicate firing on crash.
        let projected_count = job.run_count.saturating_add(1);
        let reached_max = policy.max_runs.is_some_and(|m| projected_count >= m);
        let (final_next, final_enabled, final_status) = if next_run.is_none() || reached_max {
            (None, Some(false), Some("completed"))
        } else {
            (next_run, None, None)
        };
        let _ = self.app_db.with_conn(|conn| {
            schedules::update_schedule_state(
                conn,
                &job.id,
                final_enabled.unwrap_or(job.enabled),
                final_status.unwrap_or(&job.status),
                final_next,
                now,
            )
        });

        let (status, summary, error) = self.deliver_cron_job(job, &policy.overlap).await;
        let _ = self.app_db.with_conn(|conn| {
            schedules::record_schedule_run(
                conn,
                &job.id,
                ScheduleRunEntry {
                    at: now,
                    status: status.clone(),
                    trigger: "schedule".into(),
                    summary: summary.clone(),
                    error: error.clone(),
                },
                status != "skipped",
                final_next,
                final_enabled,
                final_status,
                now_ms() as i64,
            )
        });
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
        let job = self
            .app_db
            .with_conn(|conn| schedules::get_schedule(conn, id))?
            .ok_or_else(|| "定时任务不存在".to_string())?;
        let now = now_ms() as i64;
        let policy = job.policy();
        let (status, summary, error) = self.deliver_cron_job(&job, &policy.overlap).await;
        self.app_db.with_conn(|conn| {
            schedules::record_schedule_run(
                conn,
                &job.id,
                ScheduleRunEntry {
                    at: now,
                    status: status.clone(),
                    trigger: "manual".into(),
                    summary: summary.clone(),
                    error: error.clone(),
                },
                status != "skipped",
                job.next_run_at,
                None,
                None,
                now_ms() as i64,
            )
        })?;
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
                match self.app_db.with_conn(|conn| bot::insert_or_coalesce_inbox(conn, &row)) {
                    Ok(_) => {
                        self.emit_bot_changed();
                        ("ok".into(), Some("已投递到 Freedom 信息箱".into()), None)
                    }
                    Err(err) => ("error".into(), None, Some(err)),
                }
            }
            "session" => self.deliver_to_session(job, &job.target_id, overlap).await,
            "bot" => {
                let actor = self
                    .app_db
                    .with_conn(|conn| bot::list_actors(conn))
                    .ok()
                    .and_then(|list| list.into_iter().find(|a| a.id == job.target_id));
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
}
