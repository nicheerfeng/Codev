use super::{lock, Host, Ordering, RunOutcome};
use crate::agent_host::{protocol::{Message, SessionView}, session_refs};
use serde_json::json;
use std::sync::Arc;

pub(super) fn clipped(text: &str) -> String {
    match text.char_indices().nth(20_000) {
        Some((end, _)) => format!("{}\n[已截断：仅显示前 20,000 字符]", &text[..end]),
        None => text.to_owned(),
    }
}

// The native transcript survives a runtime restart; message IDs and array offsets do not.
pub(super) fn tagged(seq: u32, text: &str) -> String {
    format!("<codev-run seq=\"{seq}\"/>\n{text}")
}

pub(super) fn messages(rows: &[Message], wanted: Option<u32>) -> impl DoubleEndedIterator<Item = (&Message, &str)> {
    let mut current = None;
    let mut result = Vec::new();
    for row in rows.iter().filter(|m| m.kind == "message" && matches!(m.role.as_str(), "user" | "assistant")) {
        let mut text = session_refs::body(&row.text);
        if row.role == "user" {
            current = None;
            if let Some((seq, body)) = text.strip_prefix("<codev-run seq=\"").and_then(|s| s.split_once("\"/>\n")) {
                current = seq.parse::<u32>().ok();
                text = body;
                if wanted.is_some() && current == wanted {
                    result.clear();
                }
            }
        }
        if wanted.is_none() || current == wanted {
            result.push((row, text));
        }
    }
    result.into_iter()
}

pub(super) fn summary(view: &SessionView, seq: u32) -> String {
    if let Some(meta) = &view.binding.subagent {
        if meta.completed_seq == seq {
            if let Some(text) = &meta.pending_summary { return text.clone(); }
        }
    }
    messages(&view.messages, Some(seq)).rev().find(|(m, _)| m.role == "assistant")
        .map(|(_, text)| clipped(text)).unwrap_or_default()
}

pub(super) async fn dispatch_run(host: &Arc<Host>, id: &str, seq: u32, text: &str) -> Result<(), String> {
    let result = async {
        host.persist(id)?;
        host.ensure_runtime(id).await?;
        if !host.view(id)?.binding.subagent.is_some_and(|m| m.run_seq == seq && m.completed_seq < seq) {
            return Err("派发已取消".to_string());
        }
        host.accept_prompt(id, json!({"text": tagged(seq, text)}))
    }.await;
    if let Err(error) = &result {
        if host.view(id).is_ok_and(|v| v.binding.subagent.is_some_and(|m| m.run_seq == seq)) {
            host.settle_run(id, RunOutcome::Failed, Some(error));
        }
    }
    result
}

impl Host {
    pub(in crate::agent_host) fn recover_runs(self: &Arc<Self>) {
        let ids: Vec<_> = lock(&self.state).sessions.iter().filter_map(|(id, v)| {
            let m = v.binding.subagent.as_ref()?;
            (v.instance_id.is_none() && m.run_seq > m.completed_seq).then(|| id.clone())
        }).collect();
        for id in ids { self.settle_run(&id, RunOutcome::Interrupted, None); }
        self.retry_receipts(None);
    }
    pub(in crate::agent_host) fn settle_run(self: &Arc<Self>, id: &str, outcome: RunOutcome, failure: Option<&str>) {
        {
            let mut state = lock(&self.state);
            let Some(view) = state.sessions.get_mut(id) else { return };
            let Some(meta) = &view.binding.subagent else { return };
            if meta.completed_seq >= meta.run_seq { return; }
            let mut text = summary(view, meta.run_seq);
            if let Some(error) = failure {
                view.error = Some(error.into());
                if !view.busy() && view.instance_id.is_none() { view.state = "crashed".into(); }
            }
            if text.is_empty() && matches!(outcome, RunOutcome::Failed | RunOutcome::BudgetExceeded) {
                text = clipped(view.error.as_deref().unwrap_or_default());
            }
            let meta = view.binding.subagent.as_mut().unwrap();
            meta.completed_seq = meta.run_seq;
            meta.last_outcome = Some(outcome);
            if !meta.adopted && !meta.promoted { meta.pending_summary = Some(text); }
            state.dirty.insert(id.into());
            state.global_dirty = true;
        }
        if let Err(err) = self.persist(id) { log::warn!("保存子代理结果失败 {id}: {err}"); }
        self.orchestration.notify_settled(id);
        self.try_receipt(id);
    }

    pub(super) fn acknowledge_run(&self, id: &str, seq: u32) {
        {
            let mut state = lock(&self.state);
            let Some(meta) = state.sessions.get_mut(id).and_then(|v| v.binding.subagent.as_mut()) else { return };
            if seq <= meta.delivered_seq || seq != meta.completed_seq { return; }
            meta.delivered_seq = seq;
            meta.pending_summary = None;
            state.dirty.insert(id.into());
            state.global_dirty = true;
        }
        if let Err(err) = self.persist(id) { log::warn!("保存回执确认失败 {id}: {err}"); }
    }

    pub(in crate::agent_host) fn retry_receipts(self: &Arc<Self>, parent: Option<&str>) {
        let ids: Vec<_> = lock(&self.state).sessions.iter().filter_map(|(id, v)| {
            let m = v.binding.subagent.as_ref()?;
            (m.completed_seq > m.delivered_seq && !m.adopted && !m.promoted
                && parent.is_none_or(|p| p == m.origin_parent_session_id)).then(|| id.clone())
        }).collect();
        for id in ids { self.try_receipt(&id); }
    }

    fn try_receipt(self: &Arc<Self>, id: &str) {
        if !lock(&self.orchestration.delivering).insert(id.into()) { return; }
        self.deliver_receipt(id);
        lock(&self.orchestration.delivering).remove(id);
    }

    fn deliver_receipt(self: &Arc<Self>, id: &str) {
        let Some(meta) = lock(&self.state).sessions.get(id).and_then(|v| v.binding.subagent.clone()) else { return };
        let parent = &meta.origin_parent_session_id;
        let seq = meta.completed_seq;
        if meta.adopted || meta.promoted || seq <= meta.delivered_seq
            || self.orchestration.is_parent_waiting(parent, id)
            || !lock(&self.runtimes).get(parent).is_some_and(|r| !r.closing.load(Ordering::Acquire))
            || !self.orchestration_settings().enabled { return; }
        let outcome = match meta.last_outcome.unwrap_or(RunOutcome::Interrupted) {
            RunOutcome::Completed => "completed",
            RunOutcome::Failed => "failed",
            RunOutcome::Cancelled => "cancelled",
            RunOutcome::BudgetExceeded => "budget_exceeded",
            RunOutcome::Interrupted => "interrupted",
        };
        let name = meta.agent_name;
        let body = meta.pending_summary.unwrap_or_else(|| "历史回执：请使用 agent read 查看记录".into());
        let text = format!("<codev-subagent-result sessionId=\"{id}\" name=\"{name}\" runSeq=\"{seq}\" outcome=\"{outcome}\">\n{body}\n</codev-subagent-result>");
        match self.accept_prompt(parent, json!({"text":text, "queue":true})) {
            Ok(()) => self.acknowledge_run(id, seq),
            Err(err) => log::warn!("子代理回执等待重试 {id}: {err}"),
        }
    }
}

#[test]
fn isolates_turns_and_marks_truncation() {
    let msg = |role: &str, text: String| Message { kind:"message".into(), role:role.into(), text, ..Default::default() };
    let rows = [msg("user", tagged(1,"a")), msg("assistant", "old".into()), msg("user", tagged(2,"b")), msg("user", "manual".into()), msg("assistant", "other".into())];
    assert_eq!(messages(&rows, Some(2)).map(|(_,s)| s).collect::<Vec<_>>(), ["b"]);
    assert_eq!(messages(&rows, Some(1)).count(), 2);
    assert!(clipped(&"中".repeat(20001)).contains("已截断"));

    let forked_rows = [
        msg("user", tagged(1, "parent-run")),
        msg("assistant", "parent-reply".into()),
        msg("user", tagged(1, "grandchild-run")),
        msg("assistant", "grandchild-reply".into()),
    ];
    assert_eq!(
        messages(&forked_rows, Some(1)).map(|(_, s)| s).collect::<Vec<_>>(),
        ["grandchild-run", "grandchild-reply"]
    );
}
