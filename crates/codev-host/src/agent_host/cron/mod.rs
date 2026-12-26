//! Host-authoritative built-in Cron control plane backed by the unified `schedules` table.
mod cli;
mod dispatch;
pub(super) mod expr;
mod scheduler;
#[cfg(test)]
mod tests;

pub use cli::run_cron_cli;
pub(super) use dispatch::routes;

use super::{
    bridge::lock,
    coordinator::Host,
    protocol::{now_ms, Command, Principal},
};
use codev_db::schedules::{self, SchedulePolicy, ScheduleRow};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Arc;
use tokio::sync::Notify;
use ts_rs::TS;

pub(super) const ROUTE: &str = "/v1/cron";
pub(super) const GUIDE: &str = include_str!("SKILL.md");
pub(super) const PREFERENCE_KEY: &str = "cronSettings";

const fn default_enabled() -> bool {
    true
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct CronSettings {
    #[serde(default = "default_enabled")]
    pub enabled: bool,
}

impl Default for CronSettings {
    fn default() -> Self {
        Self { enabled: true }
    }
}

#[derive(Default)]
pub(super) struct CronService {
    pub(super) notify: Arc<Notify>,
}

impl CronService {
    pub(super) fn wake(&self) {
        self.notify.notify_one();
    }
}

impl Host {
    pub(super) fn cron_settings(&self) -> CronSettings {
        lock(&self.store)
            .preference(PREFERENCE_KEY)
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_default()
    }

    pub(super) fn set_cron_settings(&self, next: CronSettings) -> Result<CronSettings, String> {
        lock(&self.store).set_preference(PREFERENCE_KEY, &json!(next))?;
        self.cron.wake();
        self.emit_cron_changed();
        Ok(next)
    }

    pub(super) fn cron_snapshot_value(&self) -> Value {
        let _ = self.ensure_all_bot_preset_schedules();
        let settings = self.cron_settings();
        let jobs = self
            .app_db
            .with_conn(|conn| schedules::list_schedules(conn, Some("cron"), None, 200))
            .unwrap_or_default();
        json!({
            "settings": settings,
            "jobs": jobs,
        })
    }

    pub(super) fn emit_cron_changed(&self) {
        self.emit_event("cron.changed", self.cron_snapshot_value());
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn create_cron_schedule(
        &self,
        title: String,
        payload: String,
        schedule_kind: String,
        schedule_expr: String,
        tz: String,
        target_kind: String,
        target_id: String,
        workspace_id: Option<String>,
        policy: SchedulePolicy,
        created_by: String,
    ) -> Result<ScheduleRow, String> {
        let title = title.trim().to_string();
        if title.is_empty() {
            return Err("任务标题不能为空".into());
        }
        let payload = payload.trim().to_string();
        if payload.is_empty() {
            return Err("任务内容不能为空".into());
        }
        if !matches!(target_kind.as_str(), "inbox" | "session" | "bot") {
            return Err(format!("不支持的目标类型：{target_kind}"));
        }
        if !matches!(policy.misfire.as_str(), "skip" | "fire_once") {
            return Err(format!("不支持的 misfire 策略：{}", policy.misfire));
        }
        if !matches!(policy.overlap.as_str(), "skip" | "queue") {
            return Err(format!("不支持的 overlap 策略：{}", policy.overlap));
        }
        let now = now_ms() as i64;
        let next_run_at = expr::compute_next_run(&schedule_kind, &schedule_expr, &tz, now, true)?;
        let row = ScheduleRow {
            id: format!("cron_{}", &super::protocol::new_id()[..8]),
            kind: "cron".into(),
            target_kind,
            target_id,
            workspace_id,
            title,
            payload,
            schedule_kind,
            schedule_expr,
            tz,
            policy_json: serde_json::to_string(&policy).map_err(|e| e.to_string())?,
            enabled: true,
            status: "active".into(),
            next_run_at,
            last_run_at: None,
            last_status: None,
            last_error: None,
            run_count: 0,
            recent_runs_json: "[]".into(),
            created_by,
            created_at: now,
            updated_at: now,
        };
        self.app_db
            .with_conn(|conn| schedules::insert_schedule(conn, &row))?;
        self.cron.wake();
        self.emit_cron_changed();
        Ok(row)
    }

    pub(super) fn pause_cron_schedule(&self, id: &str) -> Result<bool, String> {
        let now = now_ms() as i64;
        let existing = self
            .app_db
            .with_conn(|conn| schedules::get_schedule(conn, id))?;
        let ok = self
            .app_db
            .with_conn(|conn| schedules::update_schedule_state(conn, id, false, "paused", None, now))?;
        if ok {
            if let Some(row) = existing {
                if row.created_by == super::bot::PRESET_HEARTBEAT_CREATOR {
                    self.sync_actor_heartbeat_config_from_cron(&row.target_id, None);
                }
            }
            self.cron.wake();
            self.emit_cron_changed();
        }
        Ok(ok)
    }

    pub(super) fn resume_cron_schedule(&self, id: &str) -> Result<Option<ScheduleRow>, String> {
        let now = now_ms() as i64;
        let row = self
            .app_db
            .with_conn(|conn| schedules::get_schedule(conn, id))?
            .ok_or_else(|| "定时任务不存在".to_string())?;
        let next_run =
            expr::compute_next_run(&row.schedule_kind, &row.schedule_expr, &row.tz, now, true)?;
        let (status, enabled) = if next_run.is_some() {
            ("active", true)
        } else {
            ("completed", false)
        };
        self.app_db.with_conn(|conn| {
            schedules::update_schedule_state(conn, id, enabled, status, next_run, now)
        })?;
        if enabled && row.created_by == super::bot::PRESET_HEARTBEAT_CREATOR {
            let mins = row
                .schedule_expr
                .trim()
                .strip_suffix('m')
                .and_then(|s| s.parse::<u32>().ok())
                .unwrap_or(30);
            self.sync_actor_heartbeat_config_from_cron(&row.target_id, Some(mins));
        }
        self.cron.wake();
        self.emit_cron_changed();
        self.app_db
            .with_conn(|conn| schedules::get_schedule(conn, id))
    }

    pub(super) fn update_cron_schedule(
        &self,
        id: &str,
        title: Option<&str>,
        schedule_kind: Option<&str>,
        schedule_expr: Option<&str>,
        payload: Option<&str>,
    ) -> Result<Option<ScheduleRow>, String> {
        let now = now_ms() as i64;
        let row = self
            .app_db
            .with_conn(|conn| schedules::get_schedule(conn, id))?
            .ok_or_else(|| "定时任务不存在".to_string())?;
        let is_protected = super::bot::is_protected_preset_creator(&row.created_by);
        let next_title = if is_protected {
            row.title.clone()
        } else if let Some(raw_title) = title {
            let trimmed = raw_title.trim();
            if trimmed.is_empty() {
                return Err("任务标题不能为空".into());
            }
            trimmed.to_string()
        } else {
            row.title.clone()
        };
        let next_kind = schedule_kind
            .map(str::trim)
            .unwrap_or(&row.schedule_kind);
        if !matches!(next_kind, "cron" | "every" | "at") {
            return Err("不支持的调度类型，仅支持 cron / every / at".into());
        }
        let next_expr = schedule_expr
            .map(str::trim)
            .unwrap_or(&row.schedule_expr);
        if next_expr.is_empty() {
            return Err("调度规则不能为空".into());
        }
        let next_payload = if let Some(raw_payload) = payload {
            let trimmed = raw_payload.trim();
            if trimmed.is_empty() {
                return Err("任务内容不能为空".into());
            }
            trimmed.to_string()
        } else {
            row.payload.clone()
        };
        let computed_next = expr::compute_next_run(next_kind, next_expr, &row.tz, now, true)?;
        let (next_enabled, next_status, next_run_at) = if !row.enabled || row.status == "paused" {
            (false, "paused", None)
        } else if computed_next.is_some() {
            (true, "active", computed_next)
        } else {
            (false, "completed", None)
        };
        self.app_db.with_conn(|conn| {
            schedules::update_schedule_definition(
                conn,
                id,
                &next_title,
                &next_payload,
                next_kind,
                next_expr,
                next_enabled,
                next_status,
                next_run_at,
                now,
            )
        })?;
        if next_enabled
            && row.created_by == super::bot::PRESET_HEARTBEAT_CREATOR
            && next_kind == "every"
        {
            if let Some(mins) = next_expr.strip_suffix('m').and_then(|s| s.parse::<u32>().ok()) {
                self.sync_actor_heartbeat_config_from_cron(&row.target_id, Some(mins));
            }
        }
        self.cron.wake();
        self.emit_cron_changed();
        self.app_db
            .with_conn(|conn| schedules::get_schedule(conn, id))
    }

    pub(super) fn delete_cron_schedule(&self, id: &str) -> Result<bool, String> {
        if let Some(row) = self
            .app_db
            .with_conn(|conn| schedules::get_schedule(conn, id))?
        {
            if super::bot::is_protected_preset_creator(&row.created_by) {
                return Err(
                    "该定时任务为 Bot 系统预设任务，不可删除；如暂不需要请点击暂停关闭".into(),
                );
            }
        }
        self.force_delete_cron_schedule(id)
    }

    pub(super) fn force_delete_cron_schedule(&self, id: &str) -> Result<bool, String> {
        let ok = self
            .app_db
            .with_conn(|conn| schedules::delete_schedule(conn, id))?;
        if ok {
            self.cron.wake();
            self.emit_cron_changed();
        }
        Ok(ok)
    }

    pub(super) async fn cron_snapshot_value_async(self: &Arc<Self>) -> Value {
        let host = Arc::clone(self);
        tokio::task::spawn_blocking(move || host.cron_snapshot_value())
            .await
            .unwrap_or_else(|_| json!({ "enabled": false, "jobs": [] }))
    }

    pub(super) async fn execute_cron_command(
        self: &Arc<Self>,
        principal: &Principal,
        command: &Command,
    ) -> Result<Value, String> {
        let op = command.operation.as_str();
        let payload = &command.payload;
        match op {
            "cron.snapshot" => Ok(self.cron_snapshot_value_async().await),
            "cron.settings.set" => {
                principal.require_desktop()?;
                let enabled = payload.get("enabled").and_then(Value::as_bool);
                let host = Arc::clone(self);
                tokio::task::spawn_blocking(move || {
                    let mut next = host.cron_settings();
                    if let Some(enabled) = enabled {
                        next.enabled = enabled;
                    }
                    host.set_cron_settings(next)?;
                    Ok::<Value, String>(host.cron_snapshot_value())
                })
                .await
                .map_err(|e| e.to_string())?
            }
            "cron.pause" => {
                principal.require_desktop()?;
                let id = payload
                    .get("id")
                    .and_then(Value::as_str)
                    .ok_or("缺少任务 ID")?
                    .to_string();
                let host = Arc::clone(self);
                tokio::task::spawn_blocking(move || {
                    if !host.pause_cron_schedule(&id)? {
                        return Err("定时任务不存在".into());
                    }
                    Ok::<Value, String>(host.cron_snapshot_value())
                })
                .await
                .map_err(|e| e.to_string())?
            }
            "cron.resume" => {
                principal.require_desktop()?;
                let id = payload
                    .get("id")
                    .and_then(Value::as_str)
                    .ok_or("缺少任务 ID")?
                    .to_string();
                let host = Arc::clone(self);
                tokio::task::spawn_blocking(move || {
                    host.resume_cron_schedule(&id)?;
                    Ok::<Value, String>(host.cron_snapshot_value())
                })
                .await
                .map_err(|e| e.to_string())?
            }
            "cron.run" => {
                principal.require_desktop()?;
                let id = payload.get("id").and_then(Value::as_str).ok_or("缺少任务 ID")?;
                self.trigger_cron_now(id).await?;
                Ok(self.cron_snapshot_value_async().await)
            }
            "cron.update" => {
                principal.require_desktop()?;
                let id = payload
                    .get("id")
                    .and_then(Value::as_str)
                    .ok_or("缺少任务 ID")?
                    .to_string();
                let title = payload.get("title").and_then(Value::as_str).map(String::from);
                let schedule_kind = payload
                    .get("scheduleKind")
                    .and_then(Value::as_str)
                    .map(String::from);
                let schedule_expr = payload
                    .get("scheduleExpr")
                    .and_then(Value::as_str)
                    .map(String::from);
                let body = payload
                    .get("payload")
                    .and_then(Value::as_str)
                    .map(String::from);
                let host = Arc::clone(self);
                tokio::task::spawn_blocking(move || {
                    host.update_cron_schedule(
                        &id,
                        title.as_deref(),
                        schedule_kind.as_deref(),
                        schedule_expr.as_deref(),
                        body.as_deref(),
                    )?;
                    Ok::<Value, String>(host.cron_snapshot_value())
                })
                .await
                .map_err(|e| e.to_string())?
            }
            "cron.delete" => {
                principal.require_desktop()?;
                let id = payload
                    .get("id")
                    .and_then(Value::as_str)
                    .ok_or("缺少任务 ID")?
                    .to_string();
                let host = Arc::clone(self);
                tokio::task::spawn_blocking(move || {
                    if !host.delete_cron_schedule(&id)? {
                        return Err("定时任务不存在".into());
                    }
                    Ok::<Value, String>(host.cron_snapshot_value())
                })
                .await
                .map_err(|e| e.to_string())?
            }
            _ => Err(format!("不支持的定时任务操作：{op}")),
        }
    }
}
