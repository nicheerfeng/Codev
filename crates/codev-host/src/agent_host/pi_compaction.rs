//! Pi emits a compaction_end event as well as a reply to a manual compact RPC.
//! Only the RPC owner settles a manual request, after history has been refreshed.
use super::{
    coordinator::{Host, Runtime},
    native_pi::model_for_context,
    protocol::{now_ms, SessionView},
};
use serde_json::{json, Value};
use std::{sync::atomic::Ordering, sync::Arc, time::Duration};

pub(super) fn manual(view: &SessionView) -> bool {
    view.state == "compacting" && view.statuses.get("compaction").is_some_and(|s| s["manual"] == true)
}

pub(super) fn begin(view: &mut SessionView, manual: bool) {
    view.state = "compacting".into();
    view.statuses.insert("compaction".into(), json!({
        "outcome": "running", "startedAt": now_ms(), "manual": manual,
    }));
}

pub(super) fn finish(view: &mut SessionView, result: &Value, aborted: bool, error: Option<&str>) {
    let status = if aborted {
        json!({"outcome": "aborted"})
    } else if let Some(error) = error.filter(|s| !s.is_empty()) {
        json!({"outcome": "failed", "error": error})
    } else {
        let before = result["tokensBefore"].as_u64().or_else(|| view.context["tokens"].as_u64());
        let after = result["estimatedTokensAfter"].as_u64();
        let window = model_for_context(view).as_ref().and_then(|m| m["contextWindow"].as_u64())
            .or_else(|| view.context["window"].as_u64());
        // Do not display the old turn's usage (or the summarizer's usage) as current context.
        view.context = json!({"window": window, "tokens": after, "estimated": after.is_some(), "pendingUsage": after.is_none()});
        json!({"outcome": "completed", "tokensBefore": before, "estimatedTokensAfter": after})
    };
    view.statuses.insert("compaction".into(), status);
}

impl Host {
    pub(super) async fn compact_pi(
        self: &Arc<Self>, id: &str, runtime: &Arc<Runtime>, instructions: &Value,
    ) -> Result<Value, String> {
        let pi = runtime.pi_state().ok_or("该代理没有声明压缩能力")?;
        {
            let _gate = runtime.gate.lock().await;
            let mut started = false;
            self.update(id, Some(&runtime.instance), |view| {
                if !view.busy() {
                    runtime.cancelled.store(false, Ordering::Release);
                    pi.compacting.store(true, Ordering::Release);
                    begin(view, true);
                    view.error = None;
                    started = true;
                }
            });
            if !started { return Err("当前会话正在运行，请稍后压缩上下文".into()); }
        }
        self.flush();
        // Leave the runtime gate free: new prompts belong in the host queue during compaction.
        let reply = runtime.bridge.request(
            "compact", json!({"customInstructions": instructions}), Duration::from_secs(3600),
        ).await;
        let refresh = match runtime.bridge.drain_events().await {
            Ok(()) if reply.is_ok() && self.view(id).is_ok_and(|v| {
                v.instance_id.as_deref() == Some(&runtime.instance) && manual(&v)
            }) => {
                self.refresh_pi(id, runtime, true).await
            }
            other => other,
        };
        let mut drain = false;
        {
            let _gate = runtime.gate.lock().await;
            self.update(id, Some(&runtime.instance), |v| {
                if !manual(v) { return; }
                pi.compacting.store(false, Ordering::Release);
                let aborted = runtime.cancelled.load(Ordering::Acquire);
                match &reply {
                    Ok(result) => finish(v, result, aborted, None),
                    Err(error) => finish(v, &Value::Null, aborted, Some(error)),
                }
                v.state = "idle".into();
                drain = !aborted && reply.is_ok() && refresh.is_ok();
                if !drain && !v.queue.is_empty() { v.queue_paused = true; }
            });
        }
        self.flush();
        if drain { self.turn_finished(id, runtime); }
        let result = reply?;
        refresh?;
        Ok(result)
    }
}
