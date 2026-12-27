//! Keep a submitted queue item visible until the runtime echoes the user message.
use super::{
    bridge::lock,
    coordinator::{Host, Runtime},
    history,
    protocol::{new_id, now_ms, text, Message, SessionView},
};
use serde_json::{json, Value};
use std::time::Duration;

fn echo(item: &Value, id: String, steering: bool) -> Message {
    Message {
        id,
        role: "user".into(),
        kind: "message".into(),
        text: text(item, "text"),
        images: item["images"].as_array().cloned().unwrap_or_default(),
        created_at: now_ms(),
        raw_kind: if steering { "pending_steer" } else { "pending_user_echo" }.into(),
        status: if steering { "steering" } else { "completed" }.into(),
        optimistic_id: item
            .get("optimisticId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        ..Message::default()
    }
}

impl SessionView {
    pub(super) fn take_next_prompt(&mut self) -> Value {
        let mut item = self.queue.remove(0);
        let id = item["id"].as_str().map(str::to_owned).unwrap_or_else(new_id);
        item["id"] = json!(id);
        self.messages.push(echo(&item, id, false));
        item
    }

    pub(super) fn echo_prompt(&mut self, item: &Value) {
        if let Some(pending) = self.messages.iter_mut().find(|m| m.raw_kind == "pending_user_echo" && item["id"] == m.id) {
            // A queued desktop prompt gets its browser instructions only when dispatched.
            pending.text = text(item, "text");
            return;
        }
        self.messages.push(echo(item, new_id(), false));
    }
}

impl Host {
    /// Called under the runtime gate for both Ctrl+Enter and the queue's priority button.
    pub(super) async fn steer_pi(
        &self, id: &str, runtime: &Runtime, payload: &Value, from_queue: bool,
    ) -> Result<bool, String> {
        let pi = runtime.pi_state().ok_or("非 Pi 运行时")?;
        let mut staged = None;
        let mut prioritized = false;
        self.update(id, Some(&runtime.instance), |v| {
            let (mut item, position) = if from_queue {
                let requested = text(payload, "id");
                let pos = if requested.is_empty() {
                    payload["index"].as_u64().map(|n| n as usize).filter(|i| *i < v.queue.len())
                } else {
                    v.queue.iter().position(|q| q["id"] == requested)
                };
                let Some(pos) = pos else { return };
                (v.queue.remove(pos), Some(pos))
            } else {
                (payload.clone(), None)
            };
            if v.state != "working" {
                if from_queue {
                    item["steer"] = json!(true);
                    v.queue.insert(0, item);
                    prioritized = true;
                }
                return;
            }
            v.queue_paused = false;
            let key = position.and_then(|_| item["id"].as_str().map(str::to_owned)).unwrap_or_else(new_id);
            let mut tracked = item.clone();
            tracked["id"] = json!(key);
            tracked["steer"] = json!(true);
            lock(&pi.steering).push(tracked);
            v.messages.push(echo(&item, key.clone(), true));
            staged = Some((key, position, item));
        });
        let Some((key, position, item)) = staged else {
            return if from_queue && !prioritized { Err("排队消息不存在".into()) } else { Ok(false) };
        };
        self.flush();
        let images = item["images"].as_array().map(Vec::as_slice).unwrap_or_default();
        let added = runtime.references.grant(&item);
        let result = runtime.bridge.request("steer", json!({
            "message": item["text"], "images": history::prompt_wire_images(images),
        }), Duration::from_secs(8)).await;
        // A command handled by an extension has no native user echo. A rejected item goes back.
        if result.is_err() || result.as_ref().is_ok_and(|r| r["disposition"] == "handled") {
            runtime.references.revoke(&added);
            self.update(id, Some(&runtime.instance), |v| {
                lock(&pi.steering).retain(|q| q["id"] != key);
                let Some(idx) = v.messages.iter().position(|m| m.id == key && m.raw_kind == "pending_steer") else { return };
                if result.is_err() {
                    v.messages.remove(idx);
                    if let Some(pos) = position { v.queue.insert(pos.min(v.queue.len()), item); }
                } else {
                    v.messages[idx].raw_kind = "confirmed_user".into();
                    v.messages[idx].status = "completed".into();
                }
            });
            self.flush();
        }
        result.map(|_| true)
    }
}
