//! Host-authoritative subagent orchestration control plane (`yielding`, `trace_id`, mailbox).
mod cli;
mod dispatch;
pub(super) mod mailbox;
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
    yielding: Mutex<HashSet<String>>,
    wait_edges: Mutex<HashMap<String, HashSet<String>>>,
    mail_waiters: Mutex<HashMap<String, Vec<Arc<Notify>>>>,
    unread_mail: Mutex<HashMap<String, u32>>,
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

pub(super) struct YieldGuard<'a> {
    service: &'a Service,
    session_id: String,
}

impl Drop for YieldGuard<'_> {
    fn drop(&mut self) {
        lock(&self.service.yielding).remove(&self.session_id);
    }
}

pub(super) struct WaitEdgeGuard<'a> {
    service: &'a Service,
    from: String,
    targets: Vec<String>,
}

impl Drop for WaitEdgeGuard<'_> {
    fn drop(&mut self) {
        let mut edges = lock(&self.service.wait_edges);
        if let Some(set) = edges.get_mut(&self.from) {
            for target in &self.targets {
                set.remove(target);
            }
            if set.is_empty() {
                edges.remove(&self.from);
            }
        }
    }
}

pub(super) struct MailWaitGuard<'a> {
    service: &'a Service,
    msg_id: String,
    pub(super) notify: Arc<Notify>,
}

impl Drop for MailWaitGuard<'_> {
    fn drop(&mut self) {
        let mut waiters = lock(&self.service.mail_waiters);
        if let Some(list) = waiters.get_mut(&self.msg_id) {
            list.retain(|n| !Arc::ptr_eq(n, &self.notify));
            if list.is_empty() {
                waiters.remove(&self.msg_id);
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

    /// Temporarily yield a worker slot while blocked inside `wait` or `mail ask`.
    pub(super) fn enter_yield<'a>(&'a self, session_id: &str) -> YieldGuard<'a> {
        lock(&self.yielding).insert(session_id.to_string());
        YieldGuard {
            service: self,
            session_id: session_id.to_string(),
        }
    }

    pub(super) fn is_yielding(&self, session_id: &str) -> bool {
        lock(&self.yielding).contains(session_id)
    }

    /// Register directed blocking wait edges `from -> targets`, rejecting any cycle.
    pub(super) fn register_wait_edges<'a>(
        &'a self,
        from: &str,
        targets: &[String],
    ) -> Result<WaitEdgeGuard<'a>, String> {
        let mut edges = lock(&self.wait_edges);
        for target in targets {
            if target == from {
                return Err("WAIT_CYCLE_DETECTED: 会话不能阻塞等待自身".into());
            }
            // BFS/DFS from `target` checking whether `from` is already reachable.
            let mut stack = vec![target.clone()];
            let mut seen = HashSet::new();
            while let Some(cur) = stack.pop() {
                if !seen.insert(cur.clone()) {
                    continue;
                }
                if cur == from {
                    return Err(
                        "WAIT_CYCLE_DETECTED: 检测到阻塞等待环，请改用异步 mail send 或调整调用顺序"
                            .into(),
                    );
                }
                if let Some(nexts) = edges.get(&cur) {
                    for n in nexts {
                        stack.push(n.clone());
                    }
                }
            }
        }
        let entry = edges.entry(from.to_string()).or_default();
        for target in targets {
            entry.insert(target.clone());
        }
        Ok(WaitEdgeGuard {
            service: self,
            from: from.to_string(),
            targets: targets.to_vec(),
        })
    }

    pub(super) fn register_mail_wait<'a>(&'a self, msg_id: &str) -> MailWaitGuard<'a> {
        let notify = Arc::new(Notify::new());
        lock(&self.mail_waiters)
            .entry(msg_id.to_string())
            .or_default()
            .push(notify.clone());
        MailWaitGuard {
            service: self,
            msg_id: msg_id.to_string(),
            notify,
        }
    }

    pub(super) fn notify_mail(&self, msg_id: &str) {
        let list = lock(&self.mail_waiters)
            .get(msg_id)
            .cloned()
            .unwrap_or_default();
        for notify in list {
            notify.notify_waiters();
        }
    }

    pub(super) fn set_unread_counts(&self, counts: HashMap<String, u32>) {
        *lock(&self.unread_mail) = counts;
    }

    pub(super) fn unread_mail_for(&self, session_id: &str) -> u32 {
        lock(&self.unread_mail)
            .get(session_id)
            .copied()
            .unwrap_or(0)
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
        lock(&self.yielding).remove(session_id);
        lock(&self.wait_edges).remove(session_id);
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

    /// Refresh cached per-session unread mail counts from SQLite (O(1) lookup in `summary()`).
    pub(super) fn refresh_unread_mail_cache(&self) {
        if let Ok(counts) = codev_db::mailbox::unread_counts(lock(&self.store).connection()) {
            self.orchestration.set_unread_counts(counts);
        }
    }

    /// On Host startup, transition any leftover `delivering` mailbox messages to `unknown`.
    pub(super) fn recover_mailbox_on_start(&self) {
        let recovered = {
            let store = lock(&self.store);
            codev_db::mailbox::recover_delivering_messages(store.connection(), now_ms())
        };
        match recovered {
            Ok(rows) if !rows.is_empty() => {
                log::warn!(
                    "已将 {} 条重启遗留的 delivering 邮箱消息收口为 unknown（不自动重放）",
                    rows.len()
                );
                let mut state = lock(&self.state);
                state.global_dirty = true;
            }
            Err(err) => log::warn!("邮箱启动恢复失败：{err}"),
            _ => {}
        }
        self.refresh_unread_mail_cache();
    }

    /// Inject `<codev-agent>` instructions once per connected runtime instance.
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
            "\n\n<codev-agent>\n命令入口：\"{exe}\" agent help。首次派发前请阅读技能：{}\n支持子代理编排与可靠邮箱（spawn/list/read/wait/send/rename/stop/archive/models 及 mail send/ask/reply/inbox）。默认异步派发：spawn/send 后立即结束本回合等待 <codev-subagent-result> 自动回执；仅在需要短时卡点时使用 wait。请勿使用 sleep 轮询。\n</codev-agent>",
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
            // Only settle & wake parent once per dispatched run_seq.
            // Direct human chats or incoming mail turns do not increment run_seq,
            // so they must not overwrite last_outcome or re-notify the parent.
            if meta.completed_seq >= meta.run_seq {
                return;
            }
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
                        .take(10_000)
                        .collect::<String>()
                })
                .unwrap_or_default();
            let snapshot = (
                meta.origin_parent_session_id.clone(),
                meta.agent_name.clone(),
                meta.run_seq,
                meta.adopted,
                meta.promoted,
                outcome,
                summary_text,
            );
            state.dirty.insert(child_id.to_string());
            state.global_dirty = true;
            snapshot
        };
        let _ = self.persist(child_id);
        self.orchestration.notify_settled(child_id);

        let (parent_id, name, run_seq, adopted, promoted, outcome, summary_text) = info;
        if adopted || promoted || run_seq == 0 {
            return;
        }
        if self.orchestration.is_parent_waiting(&parent_id, child_id) {
            return;
        }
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
