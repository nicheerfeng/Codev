//! Runtime turn execution, cancellation, steering, and interactive response dispatch
//! delegated through `driver::HarnessDriver` (the single source of truth for per-harness policy).

use super::{
    bridge::{lock, Wire},
    coordinator::{Host, Runtime},
    driver::driver_for_wire,
    protocol::*,
};
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;

pub(super) const QUERY_TIMEOUT: Duration = Duration::from_secs(120);
pub(super) const ACP_CANCEL_TIMEOUT: Duration = Duration::from_secs(15);

/// Explicit session lifecycle state transitions enforced by the coordinator.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SessionPhase {
    Idle,
    Working,
    Stopping,
    Compacting,
}

impl SessionPhase {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Idle => "idle",
            Self::Working => "working",
            Self::Stopping => "stopping",
            Self::Compacting => "compacting",
        }
    }
}

/// Runtime dispatch helpers delegated through `HarnessDriver` so command handlers stay clean.
const STREAM_INACTIVITY_TIMEOUT: Duration = Duration::from_secs(300);
const TOOL_INACTIVITY_TIMEOUT: Duration = Duration::from_secs(600);

fn has_active_tool_calls(view: &SessionView) -> bool {
    view.messages.iter().any(|m| {
        m.kind == "toolCall" && matches!(m.status.as_str(), "running" | "pending" | "in_progress")
    })
}

impl Host {
    /// Cancel all pending interactive approvals/UI requests and dispatch runtime cancel/abort.
    pub(super) async fn adapter_cancel_turn(
        self: &Arc<Self>,
        id: &str,
        runtime: Arc<Runtime>,
    ) -> Result<(), String> {
        let view = self.view(id)?;
        let driver = driver_for_wire(runtime.bridge.wire, &view.binding.harness_id);
        let pi_gate = if driver.is_pi_family() {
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
            if driver.is_pi_family() {
                for request in self.view(id)?.pending_requests {
                    let _ = runtime.bridge.send(json!({
                        "type": "extension_ui_response",
                        "id": request.id,
                        "cancelled": true
                    }));
                }
            } else if let Some(acp) = runtime.acp_state() {
                for (_, native) in lock(&acp.permission_ids).drain() {
                    let _ = runtime.bridge.send(json!({
                        "jsonrpc": "2.0",
                        "id": native,
                        "result": { "outcome": { "outcome": "cancelled" } }
                    }));
                }
                for (_, meta) in lock(&acp.elicitation_ids).drain() {
                    if let Some(native) = meta.get("rpcId").cloned() {
                        let _ = runtime.bridge.send(json!({
                            "jsonrpc": "2.0",
                            "id": native,
                            "result": { "action": "decline" }
                        }));
                    }
                }
            }
            self.update(id, Some(&runtime.instance), |v| {
                if v.state == "compacting" {
                    super::pi_compaction::finish(v, &Value::Null, true, None);
                }
                v.state = SessionPhase::Stopping.as_str().into();
                if driver.is_pi_family() {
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

        let result = if driver.is_pi_family() {
            self.stop_pi_turn(id, &runtime).await
        } else {
            let native = lock(&runtime.native_id).clone();
            runtime.bridge.send(json!({
                "jsonrpc": "2.0",
                "method": "session/cancel",
                "params": { "sessionId": native }
            }))
        };

        if let Err(e) = result {
            self.update(id, Some(&runtime.instance), |v| {
                v.error = Some(e.clone());
                if v.state == SessionPhase::Stopping.as_str() {
                    v.state = if driver.is_pi_family()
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
        if driver.needs_cancel_watchdog() {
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
                view.messages.retain(|m| !(m.raw_kind == "pending_steer" && restored.iter().any(|q| q["id"] == m.id)));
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
            self.update(id, Some(&runtime.instance), |view| {
                view.state = SessionPhase::Idle.as_str().into();
                settle_unfinished_turn_messages(view, true);
            });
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
        if view.state != SessionPhase::Working.as_str() {
            return Ok(false);
        }
        let driver = driver_for_wire(runtime.bridge.wire, &view.binding.harness_id);
        if driver.is_pi_family() {
            self.steer_pi(id, runtime, &item, false).await
        } else if driver.supports_live_steer(runtime) {
            self.steer_acp(id, runtime, item).await
        } else {
            Ok(false)
        }
    }

    async fn steer_acp(
        self: &Arc<Self>,
        id: &str,
        runtime: &Arc<Runtime>,
        mut item: Value,
    ) -> Result<bool, String> {
        let use_steering_rpc = runtime.acp_state().is_some_and(|acp| {
            acp.supports_steering_rpc
                .load(std::sync::atomic::Ordering::Acquire)
        });
        self.update(id, Some(&runtime.instance), |v| {
            v.queue_paused = false;
        });
        if !use_steering_rpc {
            self.schedule_prompt(id.into(), item);
            return Ok(true);
        }
        let native = lock(&runtime.native_id)
            .clone()
            .ok_or("代理尚未初始化")?;
        let key = item["id"]
            .as_str()
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(new_id);
        item["id"] = json!(key);
        item["steer"] = json!(true);
        let msg_text = text(&item, "text");
        let images = item["images"].as_array().cloned().unwrap_or_default();
        let mut prompt = vec![json!({"type": "text", "text": msg_text})];
        prompt.extend(super::history::prompt_wire_images(&images));
        self.update(id, Some(&runtime.instance), |v| {
            v.messages.push(Message {
                id: key.clone(),
                role: "user".into(),
                kind: "message".into(),
                text: msg_text.clone(),
                images: images.clone(),
                created_at: now_ms(),
                raw_kind: "pending_steer".into(),
                status: "steering".into(),
                optimistic_id: item
                    .get("optimisticId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string),
                ..Message::default()
            });
        });
        let added = runtime.references.grant(&item);
        self.flush();
        let result = runtime
            .bridge
            .request(
                "_session/steering",
                json!({
                    "sessionId": native,
                    "prompt": prompt,
                    "_meta": { "steering": { "idleBehavior": "promptRequired" } }
                }),
                Duration::from_secs(15),
            )
            .await;
        match result {
            Ok(reply) => {
                let prompt_required = reply
                    .get("outcome")
                    .and_then(Value::as_str)
                    .or_else(|| reply.get("disposition").and_then(Value::as_str))
                    .or_else(|| {
                        reply
                            .pointer("/_meta/steering/outcome")
                            .and_then(Value::as_str)
                    })
                    == Some("promptRequired");
                if prompt_required {
                    runtime.references.revoke(&added);
                    self.update(id, Some(&runtime.instance), |v| {
                        v.messages
                            .retain(|m| !(m.id == key && m.raw_kind == "pending_steer"));
                    });
                    self.flush();
                    self.schedule_prompt(id.into(), item);
                }
                Ok(true)
            }
            Err(error) => {
                let lower = error.to_ascii_lowercase();
                let method_missing = error.contains("-32601")
                    || lower.contains("method not found")
                    || lower.contains("unknown method");
                runtime.references.revoke(&added);
                self.update(id, Some(&runtime.instance), |v| {
                    v.messages
                        .retain(|m| !(m.id == key && m.raw_kind == "pending_steer"));
                });
                self.flush();
                if method_missing {
                    if let Some(acp) = runtime.acp_state() {
                        acp.supports_steering_rpc
                            .store(false, std::sync::atomic::Ordering::Release);
                    }
                    self.schedule_prompt(id.into(), item);
                    Ok(true)
                } else {
                    Err(error)
                }
            }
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
            runtime.touch_activity();
            let wire_images = super::history::prompt_wire_images(&images);
            let mut req_fut = Box::pin(runtime.bridge.request_with_send_hook(
                "prompt",
                json!({"message": message, "images": wire_images}),
                Duration::from_secs(24 * 3600),
                || drop(pi_gate),
            ));
            let mut poll = tokio::time::interval(Duration::from_secs(15));
            poll.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            let reply = loop {
                tokio::select! {
                    res = &mut req_fut => break res,
                    _ = poll.tick() => {
                        if runtime.closing.load(std::sync::atomic::Ordering::Acquire) {
                            break Err("代理已停止".into());
                        }
                        let (waiting_user, compacting, tools_running) = self
                            .view(id)
                            .map(|v| {
                                (
                                    !v.pending_requests.is_empty(),
                                    v.state == SessionPhase::Compacting.as_str(),
                                    has_active_tool_calls(&v),
                                )
                            })
                            .unwrap_or((false, false, false));
                        if waiting_user || compacting {
                            runtime.touch_activity();
                            continue;
                        }
                        let budget = if tools_running {
                            TOOL_INACTIVITY_TIMEOUT
                        } else {
                            STREAM_INACTIVITY_TIMEOUT
                        };
                        let last = runtime.last_activity_ms.load(std::sync::atomic::Ordering::Acquire);
                        if now_ms().saturating_sub(last) >= budget.as_millis() as u64 {
                            let err = format!(
                                "代理长时间无响应（超过 {} 分钟未收到输出），已断开，请重新发送消息",
                                budget.as_secs() / 60
                            );
                            pi.running.store(false, std::sync::atomic::Ordering::Release);
                            self.vcs.suppress_turn_baseline(id, turn_id);
                            self.runtime_failed(id, runtime, &err);
                            return Err(err);
                        }
                    }
                }
            };
            let reply = match reply {
                Ok(reply) => reply,
                Err(e) => {
                    pi.running.store(false, std::sync::atomic::Ordering::Release);
                    self.vcs.suppress_turn_baseline(id, turn_id);
                    return Err(e);
                }
            };
            let managed = driver_for_wire(runtime.bridge.wire, &self.view(id)?.binding.harness_id)
                .is_managed_pi();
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
        let replay_prefix = runtime
            .acp_state()
            .and_then(|acp| lock(&acp.pending_replay_prefix).take());
        let final_message = match replay_prefix {
            Some(prefix) if !prefix.is_empty() => format!("{prefix}\n\n{message}"),
            _ => message,
        };
        let mut prompt = vec![json!({"type": "text", "text": final_message})];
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
                            || !lock(&acp.elicitation_ids).is_empty()
                            || !lock(&acp.fs_approvals).is_empty()
                    });
                    let (compacting, tools_running) = self
                        .view(id)
                        .map(|v| (v.state == SessionPhase::Compacting.as_str(), has_active_tool_calls(&v)))
                        .unwrap_or((false, false));
                    if waiting_user || compacting {
                        runtime.touch_activity();
                        continue;
                    }
                    let budget = if tools_running {
                        TOOL_INACTIVITY_TIMEOUT
                    } else {
                        STREAM_INACTIVITY_TIMEOUT
                    };
                    let last = runtime.last_activity_ms.load(std::sync::atomic::Ordering::Acquire);
                    if now_ms().saturating_sub(last) >= budget.as_millis() as u64 {
                        let err = format!(
                            "代理长时间无响应（超过 {} 分钟未收到输出），已断开，请重新发送消息",
                            budget.as_secs() / 60
                        );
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
                settle_unfinished_turn_messages(v, was_cancelled || reply.is_err());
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
        } else if request_id.starts_with("elicitation:") {
            let acp = runtime.acp_state().ok_or("非 ACP 运行时")?;
            let meta = lock(&acp.elicitation_ids)
                .remove(&request_id)
                .ok_or("交互请求已处理")?;
            let native = meta
                .get("rpcId")
                .cloned()
                .ok_or("交互请求缺少标识")?;
            let cancelled = payload
                .get("cancelled")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let result = if cancelled {
                json!({ "action": "decline" })
            } else {
                let field = text(&meta, "field");
                let field_type = text(&meta, "type");
                let value = if field_type == "boolean" {
                    json!(payload.get("confirmed").and_then(Value::as_bool).unwrap_or(false))
                } else {
                    let raw_val = payload
                        .get("value")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let mapped = meta
                        .get("options")
                        .and_then(Value::as_array)
                        .and_then(|opts| {
                            opts.iter()
                                .find(|o| text(o, "optionId") == raw_val || text(o, "name") == raw_val)
                                .map(|o| text(o, "optionId"))
                        })
                        .unwrap_or(raw_val);
                    json!(mapped)
                };
                let mut content = serde_json::Map::new();
                content.insert(field, value);
                json!({ "action": "accept", "content": content })
            };
            runtime
                .bridge
                .send(json!({"jsonrpc": "2.0", "id": native, "result": result}))?;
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
