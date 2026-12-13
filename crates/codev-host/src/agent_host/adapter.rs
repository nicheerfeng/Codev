//! Adapter abstraction layer unifying Pi native RPC and ACP (Codex / Antigravity / custom)
//! runtimes, eliminating scattered `harness_id == "..."` branches and `Wire` conditionals.

use super::{
    bridge::{lock, Wire},
    coordinator::{Host, Runtime},
    protocol::*,
};
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;

pub(super) const QUERY_TIMEOUT: Duration = Duration::from_secs(120);
pub(super) const INTERACTIVE_PROMPT_TIMEOUT: Duration = Duration::from_secs(900);
pub(super) const ACP_CANCEL_TIMEOUT: Duration = Duration::from_secs(15);
pub(super) const ACP_INACTIVITY_TIMEOUT: Duration = Duration::from_secs(15 * 60);

/// Explicit session lifecycle state transitions enforced by the coordinator.
#[allow(dead_code)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SessionPhase {
    Idle,
    Working,
    Stopping,
    Compacting,
    Crashed,
}

#[allow(dead_code)]
impl SessionPhase {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Idle => "idle",
            Self::Working => "working",
            Self::Stopping => "stopping",
            Self::Compacting => "compacting",
            Self::Crashed => "crashed",
        }
    }

    pub fn from_str(s: &str) -> Self {
        match s {
            "working" | "streaming" | "starting" => Self::Working,
            "stopping" => Self::Stopping,
            "compacting" => Self::Compacting,
            "crashed" => Self::Crashed,
            _ => Self::Idle,
        }
    }

    pub fn is_busy(self) -> bool {
        matches!(self, Self::Working | Self::Stopping | Self::Compacting)
    }
}

/// Canonical harness adapter family — single source of truth for per-harness policy differences.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HarnessAdapter {
    Pi,
    Codex,
    Antigravity,
    GenericAcp,
}

#[allow(dead_code)]
impl HarnessAdapter {
    pub fn for_harness_id(harness_id: &str) -> Self {
        match harness_id {
            "pi" | "pi-rust" => Self::Pi,
            "acp:codex" => Self::Codex,
            "acp:antigravity" => Self::Antigravity,
            _ => Self::GenericAcp,
        }
    }

    pub fn for_wire(wire: Wire, harness_id: &str) -> Self {
        if wire == Wire::Pi {
            Self::Pi
        } else {
            Self::for_harness_id(harness_id)
        }
    }

    pub fn wire(self) -> Wire {
        match self {
            Self::Pi => Wire::Pi,
            Self::Codex | Self::Antigravity | Self::GenericAcp => Wire::Acp,
        }
    }

    /// Whether the adapter supports live steering while a turn is running.
    pub fn supports_live_steer(self, runtime: &Runtime) -> bool {
        match self {
            Self::Pi => true,
            _ => runtime
                .acp_state()
                .is_some_and(|acp| acp.supports_prompt_steer.load(std::sync::atomic::Ordering::Acquire)),
        }
    }

    /// Whether the adapter provides workspace-local skill discovery via host filesystem.
    pub fn supports_workspace_skill_scan(self) -> bool {
        matches!(self, Self::Antigravity)
    }

    /// Whether thinking level can fall back to host-managed config when no ACP config option is declared.
    pub fn supports_thinking_fallback(self) -> bool {
        matches!(self, Self::Codex | Self::Antigravity)
    }

    /// Whether this adapter supports session fork/clone via native RPC.
    pub fn supports_native_fork(self) -> bool {
        matches!(self, Self::Pi | Self::Codex | Self::Antigravity)
    }

    /// Whether this adapter supports session compaction.
    pub fn supports_compact(self) -> bool {
        matches!(self, Self::Pi)
    }
}

/// Runtime dispatch helpers delegated through `HarnessAdapter` so command handlers stay clean.
impl Host {
    /// Cancel all pending interactive approvals/UI requests and dispatch runtime cancel/abort.
    pub(super) async fn adapter_cancel_turn(
        self: &Arc<Self>,
        id: &str,
        runtime: Arc<Runtime>,
    ) -> Result<(), String> {
        let view = self.view(id)?;
        let adapter = HarnessAdapter::for_wire(runtime.bridge.wire, &view.binding.harness_id);
        let managed = view.binding.harness_id == super::pi_rust_install::ID;
        let pi_gate = if adapter == HarnessAdapter::Pi {
            Some(runtime.gate.lock().await)
        } else {
            None
        };
        let cancel_token = {
            let _replies = runtime.reply_gate.lock().await;
            runtime
                .cancelled
                .store(true, std::sync::atomic::Ordering::Release);
            let token = runtime
                .cancel_seq
                .fetch_add(1, std::sync::atomic::Ordering::AcqRel)
                + 1;
            runtime.drain_fs_approvals();
            match adapter {
                HarnessAdapter::Pi => {
                    for request in self.view(id)?.pending_requests {
                        let _ = runtime.bridge.send(json!({
                            "type": "extension_ui_response",
                            "id": request.id,
                            "cancelled": true
                        }));
                    }
                }
                _ => {
                    if let Some(acp) = runtime.acp_state() {
                        for (_, native) in lock(&acp.permission_ids).drain() {
                            let _ = runtime.bridge.send(json!({
                                "jsonrpc": "2.0",
                                "id": native,
                                "result": { "outcome": { "outcome": "cancelled" } }
                            }));
                        }
                    }
                }
            }
            self.update(id, Some(&runtime.instance), |v| {
                v.state = SessionPhase::Stopping.as_str().into();
                if adapter == HarnessAdapter::Pi {
                    // 仅当队列中已有待发送消息时暂停自动出队，避免空队列停止留下“永久暂停”暗雷。
                    if !v.queue.is_empty() {
                        v.queue_paused = true;
                    }
                } else {
                    v.queue.clear();
                }
                v.pending_requests.clear();
            });
            token
        };

        let result = match adapter {
            HarnessAdapter::Pi => self.stop_pi_turn(id, &runtime).await,
            _ => {
                let native = lock(&runtime.native_id).clone();
                runtime.bridge.send(json!({
                    "jsonrpc": "2.0",
                    "method": "session/cancel",
                    "params": { "sessionId": native }
                }))
            }
        };

        if let Err(e) = result {
            self.update(id, Some(&runtime.instance), |v| {
                v.error = Some(e.clone());
                if v.state == SessionPhase::Stopping.as_str() {
                    v.state = if adapter == HarnessAdapter::Pi
                        && runtime
                            .pi_state()
                            .is_some_and(|pi| pi.running.load(std::sync::atomic::Ordering::Acquire))
                    {
                        SessionPhase::Working
                    } else {
                        SessionPhase::Idle
                    }.as_str().into();
                }
            });
            return Err(e);
        }

        drop(pi_gate);
        if adapter != HarnessAdapter::Pi || managed {
            self.spawn_cancel_watchdog(id.to_string(), runtime, cancel_token, ACP_CANCEL_TIMEOUT);
        }
        Ok(())
    }

    async fn stop_pi_turn(&self, id: &str, runtime: &Runtime) -> Result<(), String> {
        let queued = runtime.bridge.request("clear_queue", json!({}), Duration::from_secs(8)).await?;
        runtime.bridge.drain_events().await?;
        let mut tracked = runtime
            .pi_state()
            .map(|pi| std::mem::take(&mut *lock(&pi.steering)))
            .unwrap_or_default();
        let mut restored = Vec::new();
        for (key, steer) in [("steering", true), ("followUp", false)] {
            for entry in queued[key].as_array().into_iter().flatten() {
                let text = entry.as_str().or_else(|| entry["text"].as_str()).or_else(|| entry["message"].as_str());
                let Some(text) = text else { continue };
                let original = if steer {
                    tracked.iter().position(|item| item["text"].as_str() == Some(text)).map(|index| tracked.remove(index))
                } else { None };
                restored.push(original.unwrap_or_else(|| json!({"id": new_id(), "text": text, "images": entry.get("images").cloned().unwrap_or(json!([])), "steer": steer})));
            }
        }
        if !restored.is_empty() {
            self.update(id, Some(&runtime.instance), |view| {
                view.queue.splice(..0, restored).for_each(drop);
                view.queue_paused = true;
            });
        }
        runtime.bridge.request("abort", json!({}), Duration::from_secs(15)).await?;
        runtime.bridge.drain_events().await?;
        if let Some(pi) = runtime.pi_state() {
            pi.running.store(false, std::sync::atomic::Ordering::Release);
            pi.compacting.store(false, std::sync::atomic::Ordering::Release);
        }
        // An idle process does not emit a settle event for abort.
        if self.view(id)?.state == SessionPhase::Stopping.as_str() {
            self.update(id, Some(&runtime.instance), |view| view.state = SessionPhase::Idle.as_str().into());
        }
        Ok(())
    }

    /// Steer an active turn with an urgent user prompt; returns `Ok(true)` if steered live.
    pub(super) async fn adapter_steer_prompt(
        self: &Arc<Self>,
        id: &str,
        runtime: &Arc<Runtime>,
        item: Value,
    ) -> Result<bool, String> {
        let view = self.view(id)?;
        let adapter = HarnessAdapter::for_wire(runtime.bridge.wire, &view.binding.harness_id);
        match adapter {
            HarnessAdapter::Pi => {
                if view.state != SessionPhase::Working.as_str() || view.queue_paused {
                    return Ok(false);
                }
                let msg_text = text(&item, "text");
                let imgs = item.get("images").and_then(Value::as_array).cloned().unwrap_or_default();
                let wire_imgs = super::history::prompt_wire_images(&imgs);
                let pi = runtime.pi_state().ok_or("非 Pi 运行时")?;
                let id = new_id();
                lock(&pi.steering).push(json!({"id": id, "text": msg_text, "images": imgs, "steer": true}));
                if let Err(error) = runtime.bridge.request("steer", json!({"message": msg_text, "images": wire_imgs}), Duration::from_secs(8)).await {
                    lock(&pi.steering).retain(|item| item["id"].as_str() != Some(id.as_str()));
                    return Err(error);
                }
                Ok(true)
            }
            _ if adapter.supports_live_steer(runtime) => {
                self.schedule_prompt(id.into(), item);
                Ok(true)
            }
            _ => Ok(false),
        }
    }

    /// Execute a prompt against the underlying Pi or ACP runtime bridge.
    pub(super) async fn adapter_execute_prompt(
        self: &Arc<Self>,
        id: &str,
        runtime: &Arc<Runtime>,
        turn_id: &str,
        message: String,
        images: Vec<Value>,
        pi_gate: Option<tokio::sync::MutexGuard<'_, ()>>,
    ) -> Result<(), String> {
        if runtime.bridge.wire == Wire::Pi {
            let pi = runtime.pi_state().ok_or("非 Pi 运行时")?;
            pi.running.store(true, std::sync::atomic::Ordering::Release);
            let wire_images = super::history::prompt_wire_images(&images);
            let reply = match runtime
                .bridge
                .request_with_send_hook(
                    "prompt",
                    json!({"message": message, "images": wire_images}),
                    INTERACTIVE_PROMPT_TIMEOUT,
                    || drop(pi_gate),
                )
                .await
            {
                Ok(reply) => reply,
                Err(e) => {
                    pi.running.store(false, std::sync::atomic::Ordering::Release);
                    self.vcs.suppress_turn_baseline(id, turn_id);
                    return Err(e);
                }
            };
            let managed = self.view(id)?.binding.harness_id == super::pi_rust_install::ID;
            let handled = if managed { reply["agentInvoked"] == false } else { reply["disposition"] == "handled" };
            if handled {
                let _ = runtime.bridge.drain_events().await;
                let _gate = runtime.gate.lock().await;
                if managed {
                    self.refresh_pi(id, runtime, false).await?;
                    if matches!(message.split_whitespace().next(), Some("/reload" | "/extensions")) {
                        self.refresh_pi_metadata(id, runtime).await;
                    }
                }
                if pi.running.swap(false, std::sync::atomic::Ordering::AcqRel)
                    && self.view(id)?.state == SessionPhase::Working.as_str()
                {
                    self.update(id, Some(&runtime.instance), |v| v.state = SessionPhase::Idle.as_str().into());
                    self.turn_finished(id, runtime);
                }
            }
            return Ok(());
        }

        let native = lock(&runtime.native_id).clone().ok_or("代理尚未初始化")?;
        let mut prompt = vec![json!({"type": "text", "text": message})];
        prompt.extend(super::history::prompt_wire_images(&images));
        runtime.touch_activity();
        runtime
            .active_prompts
            .fetch_add(1, std::sync::atomic::Ordering::AcqRel);
        let mut req_fut = Box::pin(runtime.bridge.request(
            "session/prompt",
            json!({"sessionId": native, "prompt": prompt}),
            Duration::from_secs(24 * 3600),
        ));
        let inactivity_ms = ACP_INACTIVITY_TIMEOUT.as_millis() as u64;
        let mut poll = tokio::time::interval(Duration::from_secs(15));
        poll.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let reply = loop {
            tokio::select! {
                res = &mut req_fut => break res,
                _ = poll.tick() => {
                    if runtime.closing.load(std::sync::atomic::Ordering::Acquire) {
                        break Err("代理已停止".into());
                    }
                    let waiting_user = runtime.acp_state().is_some_and(|acp| {
                        !lock(&acp.permission_ids).is_empty()
                            || !lock(&acp.fs_approvals).is_empty()
                    });
                    if waiting_user {
                        runtime.touch_activity();
                        continue;
                    }
                    let last = runtime.last_activity_ms.load(std::sync::atomic::Ordering::Acquire);
                    if now_ms().saturating_sub(last) >= inactivity_ms {
                        let err = "代理长时间无响应（超过 15 分钟未收到输出），已断开，请重新发送消息".to_string();
                        runtime.active_prompts.fetch_sub(1, std::sync::atomic::Ordering::AcqRel);
                        self.vcs.suppress_turn_baseline(id, turn_id);
                        self.runtime_failed(id, runtime, &err);
                        return Err(err);
                    }
                }
            }
        };
        let prev_prompts = runtime
            .active_prompts
            .fetch_sub(1, std::sync::atomic::Ordering::AcqRel);
        let is_outermost = prev_prompts <= 1;
        if is_outermost {
            runtime
                .cancel_seq
                .fetch_add(1, std::sync::atomic::Ordering::AcqRel);
            let was_cancelled = runtime
                .cancelled
                .swap(false, std::sync::atomic::Ordering::AcqRel);
            self.update(id, Some(&runtime.instance), |v| {
                v.state = SessionPhase::Idle.as_str().into();
                v.binding.updated_at = now();
                if was_cancelled {
                    v.error = None;
                }
                if let Ok(ref value) = reply {
                    if let Some(usage) = value.get("usage").filter(|u| u.is_object()) {
                        v.context = super::acp::merge_acp_prompt_usage(&v.context, usage);
                        v.capabilities.supports_context_usage = true;
                    }
                }
                for m in &mut v.messages {
                    m.streaming = false;
                }
            });
            match reply {
                Ok(_) => self.turn_finished(id, runtime),
                Err(_) if was_cancelled => self.turn_finished(id, runtime),
                Err(e) => {
                    self.vcs.suppress_turn_baseline(id, turn_id);
                    return Err(super::acp::format_acp_error(
                        &e,
                        &runtime.bridge.diagnostic_tail(),
                    ));
                }
            }
        } else if let Err(e) = reply {
            if !runtime.cancelled.load(std::sync::atomic::Ordering::Acquire) {
                return Err(super::acp::format_acp_error(
                    &e,
                    &runtime.bridge.diagnostic_tail(),
                ));
            }
        }
        Ok(())
    }

    /// Respond to a pending permission or extension UI request for the session.
    pub(super) async fn adapter_respond_pending(
        &self,
        id: &str,
        payload: &Value,
    ) -> Result<(), String> {
        let runtime = lock(&self.runtimes)
            .get(id)
            .cloned()
            .ok_or("代理已经退出")?;
        let _gate = runtime.reply_gate.lock().await;
        let request_id = text(payload, "id");
        let pending = self
            .view(id)?
            .pending_requests
            .into_iter()
            .find(|p| p.id == request_id)
            .ok_or("该请求已处理或已失效")?;
        if runtime.bridge.wire == Wire::Pi {
            let cancelled = payload
                .get("cancelled")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            runtime.bridge.send(json!({
                "type": "extension_ui_response",
                "id": request_id,
                "value": payload.get("value"),
                "confirmed": payload.get("confirmed"),
                "cancelled": cancelled,
            }))?;
        } else if request_id.starts_with("fs-write:") {
            let acp = runtime.acp_state().ok_or("非 ACP 运行时")?;
            let option = text(payload, "optionId");
            let approved = match option.as_str() {
                "allow_once" => true,
                "allow_session" => {
                    acp.session_auto_write
                        .store(true, std::sync::atomic::Ordering::Release);
                    true
                }
                _ => false,
            };
            if let Some(tx) = lock(&acp.fs_approvals).remove(&request_id) {
                let _ = tx.send(approved);
            }
        } else {
            let acp = runtime.acp_state().ok_or("非 ACP 运行时")?;
            let option = text(payload, "optionId");
            if !option.is_empty()
                && !pending
                    .options
                    .iter()
                    .any(|o| text(o, "optionId") == option)
            {
                return Err("审批选项已失效".into());
            }
            let native = lock(&acp.permission_ids)
                .remove(&request_id)
                .ok_or("审批已处理")?;
            let outcome = if option.is_empty() {
                json!({"outcome": "cancelled"})
            } else {
                json!({"outcome": "selected", "optionId": option})
            };
            runtime
                .bridge
                .send(json!({"jsonrpc": "2.0", "id": native, "result": {"outcome": outcome}}))?;
        }
        self.update(id, Some(&runtime.instance), |v| {
            v.pending_requests.retain(|p| p.id != request_id)
        });
        Ok(())
    }
}
