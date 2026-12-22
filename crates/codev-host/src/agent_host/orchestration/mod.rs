//! Host-authoritative single-layer (`depth = 1`) subagent orchestration control plane.
mod cli;
mod dispatch;
mod profiles;
#[cfg(test)]
mod tests;

pub use cli::run_agent_cli;
pub(super) use dispatch::routes;

use super::{
    bridge::lock,
    builtin_skill,
    coordinator::{Host, Runtime},
    protocol::{now_ms, OrchestrationSettings, RunOutcome},
    session_refs,
};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    sync::{atomic::Ordering, Arc, Mutex},
    time::Duration,
};
use tokio::sync::Notify;

pub(super) const ROUTE: &str = "/v1/agent-orchestration";
pub(super) const GUIDE: &str = include_str!("SKILL.md");
pub(super) const PREFERENCE_KEY: &str = "agentOrchestration";

#[derive(Default)]
pub(super) struct Service {
    injected: Mutex<HashSet<(String, String)>>,
    waiters: Mutex<HashMap<String, Vec<Arc<Notify>>>>,
    parent_wait_targets: Mutex<HashMap<String, HashSet<String>>>,
    idempotency: Mutex<HashMap<(String, String), Value>>,
}

pub(super) struct WaitGuard<'a> {
    service: &'a Service,
    parent_id: String,
    child_ids: Vec<String>,
    pub(super) notify: Arc<Notify>,
}

impl Drop for WaitGuard<'_> {
    fn drop(&mut self) {
        {
            let mut targets = lock(&self.service.parent_wait_targets);
            if let Some(set) = targets.get_mut(&self.parent_id) {
                for cid in &self.child_ids {
                    set.remove(cid);
                }
                if set.is_empty() {
                    targets.remove(&self.parent_id);
                }
            }
        }
        {
            let mut waiters = lock(&self.service.waiters);
            for cid in &self.child_ids {
                if let Some(list) = waiters.get_mut(cid) {
                    list.retain(|n| !Arc::ptr_eq(n, &self.notify));
                    if list.is_empty() {
                        waiters.remove(cid);
                    }
                }
            }
        }
    }
}

impl Service {
    pub(super) fn register_wait<'a>(
        &'a self,
        parent_id: &str,
        child_ids: &[String],
    ) -> WaitGuard<'a> {
        let notify = Arc::new(Notify::new());
        {
            let mut targets = lock(&self.parent_wait_targets);
            let entry = targets.entry(parent_id.to_string()).or_default();
            for cid in child_ids {
                entry.insert(cid.clone());
            }
        }
        {
            let mut waiters = lock(&self.waiters);
            for cid in child_ids {
                waiters
                    .entry(cid.clone())
                    .or_default()
                    .push(notify.clone());
            }
        }
        WaitGuard {
            service: self,
            parent_id: parent_id.to_string(),
            child_ids: child_ids.to_vec(),
            notify,
        }
    }

    pub(super) fn notify_settled(&self, child_id: &str) {
        let list = lock(&self.waiters)
            .get(child_id)
            .cloned()
            .unwrap_or_default();
        for notify in list {
            notify.notify_waiters();
        }
    }

    pub(super) fn is_parent_waiting(&self, parent_id: &str, child_id: &str) -> bool {
        lock(&self.parent_wait_targets)
            .get(parent_id)
            .is_some_and(|set| set.contains(child_id))
    }

    pub(super) fn mark_injected(&self, session_id: &str, instance_id: &str) -> bool {
        lock(&self.injected).insert((session_id.to_string(), instance_id.to_string()))
    }

    pub(super) fn get_idempotent(&self, parent_id: &str, request_id: &str) -> Option<Value> {
        lock(&self.idempotency)
            .get(&(parent_id.to_string(), request_id.to_string()))
            .cloned()
    }

    pub(super) fn put_idempotent(&self, parent_id: &str, request_id: &str, response: Value) {
        let mut map = lock(&self.idempotency);
        if map.len() >= 512 {
            map.clear();
        }
        map.insert((parent_id.to_string(), request_id.to_string()), response);
    }

    pub(super) fn clear_session(&self, session_id: &str) {
        lock(&self.injected).retain(|(sid, _)| sid != session_id);
        lock(&self.parent_wait_targets).remove(session_id);
        self.notify_settled(session_id);
    }
}

impl Host {
    pub(super) fn orchestration_settings(&self) -> OrchestrationSettings {
        lock(&self.store)
            .preference(PREFERENCE_KEY)
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_default()
    }

    pub(super) fn set_orchestration_settings(
        &self,
        mut settings: OrchestrationSettings,
    ) -> Result<OrchestrationSettings, String> {
        settings.max_concurrent = settings.max_concurrent.clamp(1, 16);
        settings.max_per_parent = settings.max_per_parent.clamp(1, 64);
        settings.idle_ttl_secs = settings.idle_ttl_secs.clamp(30, 3600);
        settings.max_depth = settings.max_depth.clamp(1, 5);
        let value = serde_json::to_value(&settings).map_err(|e| e.to_string())?;
        lock(&self.store).set_preference(PREFERENCE_KEY, &value)?;
        Ok(settings)
    }

    /// Inject `<codev-agent>` instructions once per connected top-level runtime instance.
    pub(super) async fn prepare_orchestration(
        &self,
        id: &str,
        runtime: &Runtime,
        message: &mut String,
    ) -> Result<(), String> {
        if !self.orchestration_settings().enabled {
            return Ok(());
        }
        if !self.orchestration.mark_injected(id, &runtime.instance) {
            return Ok(());
        }
        let path = builtin_skill::ensure_skill_file(&self.directory, "codev-agent", GUIDE).await?;
        let exe = builtin_skill::current_exe_display()?;
        message.push_str(&format!(
            "\n\n<codev-agent>\n命令入口：\"{exe}\" agent help。首次派发前请阅读技能：{}\n支持子代理编排（spawn/list/read/wait/send/rename/stop/archive/models），子代理与父线程能力一致。默认异步派发：spawn/send 后应立即结束本回合，等待 <codev-subagent-result> 自动回执唤醒；除非确实需要短时同步卡点，否则不要调用 agent wait，避免阻塞用户对话。请勿使用 sleep 轮询。\n</codev-agent>",
            super::metadata::display_path(&path)
        ));
        Ok(())
    }

    /// Settle a subagent run, notify active waiters, and optionally wake its live parent.
    pub(super) fn on_subagent_turn_finished(
        self: &Arc<Self>,
        child_id: &str,
        runtime: &Arc<Runtime>,
    ) {
        let info = {
            let mut state = lock(&self.state);
            let Some(view) = state.sessions.get_mut(child_id) else {
                return;
            };
            let Some(meta) = view.binding.subagent.as_mut() else {
                return;
            };
            let outcome = if runtime.cancelled.load(Ordering::Acquire) {
                RunOutcome::Cancelled
            } else if view
                .error
                .as_deref()
                .is_some_and(|e| {
                    let lower = e.to_ascii_lowercase();
                    lower.contains("max-cost")
                        || lower.contains("max cost")
                        || lower.contains("budget")
                        || lower.contains("成本")
                })
            {
                RunOutcome::BudgetExceeded
            } else if view.error.is_some() {
                RunOutcome::Failed
            } else {
                RunOutcome::Completed
            };
            meta.completed_seq = meta.run_seq;
            meta.last_outcome = Some(outcome);
            let summary_text = view
                .messages
                .iter()
                .rev()
                .find(|m| m.kind == "message" && m.role == "assistant")
                .map(|m| {
                    session_refs::body(&m.text)
                        .chars()
                        .take(800)
                        .collect::<String>()
                })
                .unwrap_or_default();
            let snapshot = (
                meta.origin_parent_session_id.clone(),
                meta.agent_name.clone(),
                meta.run_seq,
                meta.adopted,
                outcome,
                summary_text,
            );
            state.dirty.insert(child_id.to_string());
            state.global_dirty = true;
            snapshot
        };
        let _ = self.persist(child_id);
        self.orchestration.notify_settled(child_id);

        let (parent_id, name, run_seq, adopted, outcome, summary_text) = info;
        if adopted || run_seq == 0 {
            return;
        }
        if self.orchestration.is_parent_waiting(&parent_id, child_id) {
            return;
        }
        // Only wake a parent that still has an active, non-closing runtime.
        let parent_live = lock(&self.runtimes)
            .get(&parent_id)
            .is_some_and(|r| !r.closing.load(Ordering::Acquire));
        if !parent_live {
            return;
        }
        let outcome_str = match outcome {
            RunOutcome::Completed => "completed",
            RunOutcome::Failed => "failed",
            RunOutcome::Cancelled => "cancelled",
            RunOutcome::BudgetExceeded => "budget_exceeded",
            RunOutcome::Interrupted => "interrupted",
        };
        let wake_text = format!(
            "<codev-subagent-result sessionId=\"{child_id}\" name=\"{name}\" runSeq=\"{run_seq}\" outcome=\"{outcome_str}\">\n{summary_text}\n</codev-subagent-result>"
        );
        let host = self.clone();
        let child_id = child_id.to_string();
        tokio::spawn(async move {
            if let Err(err) =
                host.accept_prompt(&parent_id, json!({ "text": wake_text, "queue": true }))
            {
                log::warn!(
                    "子代理完成回执投递失败（child={child_id}, parent={parent_id}）：{err}"
                );
            }
        });
    }

    /// Periodically reclaim idle subagent OS processes while keeping records intact.
    pub(super) fn spawn_subagent_idle_reaper(self: &Arc<Self>) {
        let host = self.clone();
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(30));
            interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                tokio::select! {
                    _ = host.shutdown.notified() => break,
                    _ = interval.tick() => {
                        let ttl_ms = u64::from(host.orchestration_settings().idle_ttl_secs).saturating_mul(1000);
                        let cutoff = now_ms().saturating_sub(ttl_ms);
                        let candidates: Vec<String> = {
                            let runtimes = lock(&host.runtimes);
                            let state = lock(&host.state);
                            runtimes
                                .iter()
                                .filter_map(|(id, rt)| {
                                    let view = state.sessions.get(id)?;
                                    view.binding.subagent.as_ref()?;
                                    if view.busy() || !view.queue.is_empty() {
                                        return None;
                                    }
                                    if rt.last_activity_ms.load(Ordering::Acquire) < cutoff {
                                        Some(id.clone())
                                    } else {
                                        None
                                    }
                                })
                                .collect()
                        };
                        for id in candidates {
                            let _ = host.stop_runtime_async(&id, false).await;
                        }
                    }
                }
            }
        });
    }
}
