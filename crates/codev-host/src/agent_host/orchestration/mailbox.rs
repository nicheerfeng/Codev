//! Reliable single-DB inter-session mailbox handlers (`agent mail send|ask|reply|inbox`).
use crate::agent_host::{
    bridge::lock,
    coordinator::{Host, Runtime},
    protocol::{new_id, now_ms},
};
use codev_db::mailbox::{
    get_mail, insert_mail_idempotent, list_inbox, mark_read, resolve_ask_cas,
    transition_status_cas, AgentMessageRow, InsertMailResult,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    sync::{atomic::Ordering, Arc},
    time::Duration,
};

const MAX_HOP_COUNT: u32 = 5;

pub(in crate::agent_host) fn payload_hash(kind: &str, to_id: &str, body: &str, wake: bool) -> String {
    let mut hasher = Sha256::new();
    hasher.update(kind.as_bytes());
    hasher.update(b"\0");
    hasher.update(to_id.as_bytes());
    hasher.update(b"\0");
    hasher.update(body.as_bytes());
    hasher.update(if wake { b"\x01" } else { b"\x00" });
    format!("{:x}", hasher.finalize())
}

fn resolve_target(
    host: &Host,
    caller_id: &str,
    raw_target: &str,
) -> Result<(String, String, String, String), String> {
    let target = raw_target
        .trim()
        .strip_prefix("codev://session/")
        .unwrap_or_else(|| raw_target.trim());
    let target_name = target.strip_prefix('@').unwrap_or(target);
    let allow_cross_ws = host.orchestration_settings().allow_cross_workspace_mail;
    let bot_actors = host.list_bot_actors().unwrap_or_default();
    let bot_target_session_id = bot_actors
        .iter()
        .find(|a| {
            a.id.eq_ignore_ascii_case(target_name)
                || a.display_name.eq_ignore_ascii_case(target_name)
        })
        .map(|a| a.active_session_id.clone());
    let caller_is_bot = bot_actors.iter().any(|a| a.active_session_id == caller_id);

    let state = lock(&host.state);
    let caller = state.sessions.get(caller_id).ok_or("发起会话不存在")?;
    let caller_ws = &caller.binding.workspace_id;
    let caller_trace = caller
        .binding
        .subagent
        .as_ref()
        .and_then(|m| m.trace_id.clone())
        .unwrap_or_else(|| caller_id.to_string());
    let target_view = state
        .sessions
        .get(target)
        .or_else(|| {
            bot_target_session_id
                .as_deref()
                .and_then(|sid| state.sessions.get(sid))
        })
        .or_else(|| {
            state.sessions.values().find(|v| {
                !v.binding.archived
                    && v.binding.subagent.as_ref().is_some_and(|m| {
                        m.origin_parent_session_id == caller_id
                            && m.agent_name.eq_ignore_ascii_case(target_name)
                    })
            })
        })
        .ok_or_else(|| format!("未找到目标会话：{raw_target}"))?;
    if target_view.binding.temporary {
        return Err("不能向临时空会话发送邮箱消息".into());
    }
    if target_view.binding.id == caller_id {
        return Err("不能给自己发送邮箱消息".into());
    }
    let target_is_bot = bot_actors
        .iter()
        .any(|a| a.active_session_id == target_view.binding.id);
    if !allow_cross_ws
        && !(caller_is_bot && target_is_bot)
        && &target_view.binding.workspace_id != caller_ws
    {
        return Err("跨工作区邮箱通信默认关闭，请在「设置 → 高级选项」中开启".into());
    }
    let trace_id = target_view
        .binding
        .subagent
        .as_ref()
        .and_then(|m| m.trace_id.clone())
        .unwrap_or(caller_trace);
    Ok((
        target_view.binding.id.clone(),
        target_view.binding.workspace_id.clone(),
        target_view.binding.title.clone(),
        trace_id,
    ))
}

fn caller_meta(host: &Host, caller_id: &str) -> (String, u32) {
    let state = lock(&host.state);
    let name = state
        .sessions
        .get(caller_id)
        .map(|v| {
            v.binding
                .subagent
                .as_ref()
                .map(|m| m.agent_name.clone())
                .unwrap_or_else(|| v.binding.title.clone())
        })
        .unwrap_or_else(|| caller_id.to_string());
    let depth = state
        .sessions
        .get(caller_id)
        .and_then(|v| v.binding.subagent.as_ref())
        .map(|m| u32::from(m.depth))
        .unwrap_or(0);
    (name, depth)
}

fn format_mail_block(row: &AgentMessageRow, from_name: &str) -> String {
    let escaped_name = from_name.replace('"', "'");
    format!(
        "<codev-mail id=\"{}\" from=\"{}\" fromName=\"{}\" kind=\"{}\" hop=\"{}\">\n{}\n</codev-mail>",
        row.id, row.from_session_id, escaped_name, row.kind, row.hop_count, row.body
    )
}

pub(in crate::agent_host) async fn deliver_wake(
    host: &Arc<Host>,
    row: &AgentMessageRow,
    from_name: &str,
) -> Result<String, String> {
    let ts = now_ms();
    {
        let _ = lock(&host.store).with_conn(|conn| {
            let _ = transition_status_cas(conn, &row.id, &["queued"], "delivering", ts);
            Ok(())
        });
    }
    let wake_text = format_mail_block(row, from_name);
    let runtime_res = host.ensure_runtime(&row.to_session_id).await;
    if let Err(err) = runtime_res {
        let _ = lock(&host.store).with_conn(|conn| {
            let _ = transition_status_cas(conn, &row.id, &["delivering"], "failed", now_ms());
            Ok(())
        });
        return Err(err);
    }
    // Authoritatively track inbound hop depth on the recipient session so subsequent
    // `--wake` sends cannot bypass MAX_HOP_COUNT by omitting `--hop`.
    host.orchestration
        .record_inbound_hop(&row.to_session_id, row.hop_count.saturating_add(1));
    match host.accept_prompt(
        &row.to_session_id,
        json!({ "text": wake_text, "queue": true }),
    ) {
        Ok(()) => {
            let _ = lock(&host.store).with_conn(|conn| {
                let _ = transition_status_cas(
                    conn,
                    &row.id,
                    &["delivering"],
                    "accepted",
                    now_ms(),
                );
                Ok(())
            });
            Ok("accepted".into())
        }
        Err(err) => {
            let _ = lock(&host.store).with_conn(|conn| {
                let _ = transition_status_cas(conn, &row.id, &["delivering"], "failed", now_ms());
                Ok(())
            });
            Err(err)
        }
    }
}

pub(super) async fn handle_mail_send(
    host: &Arc<Host>,
    caller_id: &str,
    target: &str,
    wake: bool,
    hop_override: Option<u32>,
    request_id: Option<String>,
    message: String,
) -> Result<Value, String> {
    let (to_id, target_ws, _to_title, trace_id) = resolve_target(host, caller_id, target)?;
    let (from_name, _) = caller_meta(host, caller_id);
    let hop = hop_override
        .unwrap_or(0)
        .max(host.orchestration.inbound_hop_for(caller_id));
    let effective_wake = wake && hop < MAX_HOP_COUNT;
    let downgraded = wake && !effective_wake;
    let now = now_ms();
    let row = AgentMessageRow {
        id: new_id(),
        trace_id,
        workspace_id: target_ws,
        from_session_id: caller_id.to_string(),
        to_session_id: to_id.clone(),
        kind: "send".into(),
        reply_to_id: None,
        request_id,
        payload_hash: payload_hash("send", &to_id, &message, wake),
        body: message,
        reply_body: None,
        wake: effective_wake,
        hop_count: hop,
        status: "queued".into(),
        read_at: None,
        deadline_at: None,
        created_at: now,
        updated_at: now,
    };
    let (saved, deduped) = lock(&host.store).with_conn(|conn| {
        match insert_mail_idempotent(conn, &row)? {
            InsertMailResult::Inserted(r) => Ok((r, false)),
            InsertMailResult::Deduplicated(r) => Ok((r, true)),
        }
    })?;
    let mut status = saved.status.clone();
    if !deduped && effective_wake {
        status = deliver_wake(host, &saved, &from_name).await.unwrap_or_else(|_| "failed".into());
    }
    host.refresh_unread_mail_cache();
    lock(&host.state).global_dirty = true;
    Ok(json!({
        "id": saved.id,
        "toSessionId": saved.to_session_id,
        "kind": saved.kind,
        "status": status,
        "wake": saved.wake,
        "hopCount": saved.hop_count,
        "hopDowngraded": downgraded,
        "deduplicated": deduped,
    }))
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn handle_mail_ask(
    host: &Arc<Host>,
    caller_id: &str,
    caller_rt: &Arc<Runtime>,
    target: &str,
    timeout_ms: u64,
    request_id: Option<String>,
    message: String,
) -> Result<Value, String> {
    let (to_id, target_ws, _to_title, trace_id) = resolve_target(host, caller_id, target)?;
    let (from_name, _) = caller_meta(host, caller_id);

    // Cycle check BEFORE inserting or yielding.
    let _edge_guard = host
        .orchestration
        .register_wait_edges(caller_id, std::slice::from_ref(&to_id))?;

    let hop = host.orchestration.inbound_hop_for(caller_id);
    if hop >= MAX_HOP_COUNT {
        return Err(format!(
            "MAX_HOP_EXCEEDED: 跨会话唤醒链已达上限 ({MAX_HOP_COUNT})，请停止继续 ask 并汇报结果"
        ));
    }
    let now = now_ms();
    let deadline_at = now.saturating_add(timeout_ms);
    let row = AgentMessageRow {
        id: new_id(),
        trace_id,
        workspace_id: target_ws,
        from_session_id: caller_id.to_string(),
        to_session_id: to_id.clone(),
        kind: "ask".into(),
        reply_to_id: None,
        request_id,
        payload_hash: payload_hash("ask", &to_id, &message, true),
        body: message,
        reply_body: None,
        wake: true,
        hop_count: hop,
        status: "queued".into(),
        read_at: None,
        deadline_at: Some(deadline_at),
        created_at: now,
        updated_at: now,
    };
    let (saved, deduped) = lock(&host.store).with_conn(|conn| {
        match insert_mail_idempotent(conn, &row)? {
            InsertMailResult::Inserted(r) => Ok((r, false)),
            InsertMailResult::Deduplicated(r) => Ok((r, true)),
        }
    })?;
    if deduped && matches!(saved.status.as_str(), "replied" | "timed_out" | "failed" | "unknown") {
        return Ok(json!({
            "id": saved.id,
            "status": saved.status,
            "reply": saved.reply_body,
            "deduplicated": true,
        }));
    }

    let mail_wait = host.orchestration.register_mail_wait(&saved.id);
    if !deduped {
        let _ = deliver_wake(host, &saved, &from_name).await;
    }
    host.refresh_unread_mail_cache();
    lock(&host.state).global_dirty = true;

    // Yield global worker slot while waiting so nested ask/wait cannot deadlock.
    let _yield_guard = host.orchestration.enter_yield(caller_id);
    let deadline = tokio::time::Instant::now() + Duration::from_millis(timeout_ms);
    loop {
        let latest = lock(&host.store).with_conn(|conn| get_mail(conn, &saved.id))?;
        if let Some(m) = latest {
            if matches!(m.status.as_str(), "replied" | "timed_out" | "failed" | "cancelled" | "unknown")
            {
                return Ok(json!({
                    "id": m.id,
                    "status": m.status,
                    "reply": m.reply_body,
                    "timedOut": m.status == "timed_out",
                }));
            }
        }
        if caller_rt.closing.load(Ordering::Acquire) || caller_rt.cancelled.load(Ordering::Acquire)
        {
            return Ok(json!({
                "id": saved.id,
                "status": "cancelled",
                "cancelled": true,
            }));
        }
        let sleep = tokio::time::sleep_until(deadline);
        tokio::select! {
            _ = mail_wait.notify.notified() => continue,
            _ = sleep => {
                let resolved = lock(&host.store).with_conn(|conn| {
                    resolve_ask_cas(conn, &saved.id, "timed_out", None, now_ms())
                })?;
                return Ok(json!({
                    "id": resolved.id,
                    "status": resolved.status,
                    "reply": resolved.reply_body,
                    "timedOut": resolved.status == "timed_out",
                }));
            }
        }
    }
}

pub(super) fn handle_mail_reply(
    host: &Host,
    caller_id: &str,
    msg_id: &str,
    message: String,
) -> Result<Value, String> {
    let existing = lock(&host.store)
        .with_conn(|conn| get_mail(conn, msg_id))?
        .ok_or_else(|| format!("未找到消息：{msg_id}"))?;
    // Redline: only the addressed recipient session can reply to its own mail (no proxy bypass).
    if existing.to_session_id != caller_id {
        return Err("仅收件会话本人可回复该消息".into());
    }
    let resolved = lock(&host.store).with_conn(|conn| {
        let row = resolve_ask_cas(conn, msg_id, "replied", Some(&message), now_ms())?;
        let _ = mark_read(conn, caller_id, &[msg_id.to_string()], now_ms());
        Ok(row)
    })?;
    host.orchestration.notify_mail(msg_id);
    host.refresh_unread_mail_cache();
    lock(&host.state).global_dirty = true;
    Ok(json!({
        "id": resolved.id,
        "status": resolved.status,
        "reply": resolved.reply_body,
    }))
}

pub(super) fn handle_mail_inbox(
    host: &Host,
    caller_id: &str,
    unread_only: bool,
    limit: usize,
) -> Result<Value, String> {
    let rows = lock(&host.store).with_conn(|conn| {
        let list = list_inbox(conn, caller_id, unread_only, limit)?;
        let ids: Vec<String> = list.iter().map(|r| r.id.clone()).collect();
        let _ = mark_read(conn, caller_id, &ids, now_ms());
        Ok(list)
    })?;
    host.refresh_unread_mail_cache();
    lock(&host.state).global_dirty = true;
    Ok(json!({
        "messages": rows,
        "count": rows.len(),
    }))
}

/// Origin tag carried on queued wake pointers so the UI can label system items
/// and so concurrent receipts can be coalesced into one pending wake.
pub(in crate::agent_host) const WAKE_ORIGIN: &str = "mail_wake";

fn queue_has_pending_wake(host: &Host, session_id: &str) -> bool {
    lock(&host.state).sessions.get(session_id).is_some_and(|view| {
        view.queue
            .iter()
            .any(|item| item.get("origin").and_then(Value::as_str) == Some(WAKE_ORIGIN))
    })
}

/// Deliver a subagent receipt through the mailbox, then wake the parent with a short pointer.
///
/// The receipt body lives in `agent_messages` so concurrent children accumulate there instead
/// of occupying one queue slot (and one turn) each; the parent pulls them all with a single
/// `agent mail inbox`.
pub(in crate::agent_host) fn deliver_receipt_mail(
    host: &Arc<Host>,
    child_id: &str,
    parent_id: &str,
    seq: u32,
    name: &str,
    outcome: &str,
    body: &str,
) -> Result<(), String> {
    let text = format!(
        "<codev-subagent-result sessionId=\"{child_id}\" name=\"{name}\" runSeq=\"{seq}\" outcome=\"{outcome}\">\n{body}\n</codev-subagent-result>"
    );
    let (workspace_id, trace_id) = {
        let state = lock(&host.state);
        let workspace_id = state
            .sessions
            .get(parent_id)
            .map(|v| v.binding.workspace_id.clone())
            .unwrap_or_default();
        let trace_id = state
            .sessions
            .get(child_id)
            .and_then(|v| v.binding.subagent.as_ref().and_then(|m| m.trace_id.clone()))
            .unwrap_or_else(|| child_id.to_string());
        (workspace_id, trace_id)
    };
    let now = now_ms();
    let row = AgentMessageRow {
        id: format!("subres-{child_id}-{seq}"),
        trace_id,
        workspace_id,
        from_session_id: child_id.to_string(),
        to_session_id: parent_id.to_string(),
        kind: "subagent_result".into(),
        reply_to_id: None,
        request_id: Some(format!("{child_id}:{seq}")),
        payload_hash: payload_hash("subagent_result", parent_id, &text, true),
        body: text,
        reply_body: None,
        wake: true,
        hop_count: 0,
        status: "queued".into(),
        read_at: None,
        deadline_at: None,
        created_at: now,
        updated_at: now,
    };
    let (saved, deduped) = lock(&host.store).with_conn(|conn| {
        match insert_mail_idempotent(conn, &row)? {
            InsertMailResult::Inserted(r) => Ok((r, false)),
            InsertMailResult::Deduplicated(r) => Ok((r, true)),
        }
    })?;
    if !deduped || saved.status != "accepted" {
        deliver_pointer_wake(host, &saved)?;
    }
    host.refresh_unread_mail_cache();
    lock(&host.state).global_dirty = true;
    Ok(())
}

/// Enqueue at most one wake pointer while another is already pending for the recipient.
fn deliver_pointer_wake(host: &Arc<Host>, row: &AgentMessageRow) -> Result<(), String> {
    let _gate = host.orchestration.wake_gate();
    if queue_has_pending_wake(host, &row.to_session_id) {
        let _ = lock(&host.store).with_conn(|conn| {
            let _ = transition_status_cas(
                conn,
                &row.id,
                &["queued", "delivering", "failed"],
                "accepted",
                now_ms(),
            );
            Ok(())
        });
        return Ok(());
    }
    let ts = now_ms();
    let _ = lock(&host.store).with_conn(|conn| {
        let _ = transition_status_cas(conn, &row.id, &["queued", "failed"], "delivering", ts);
        Ok(())
    });
    let unread = lock(&host.store)
        .with_conn(|conn| codev_db::mailbox::unread_counts(conn))
        .ok()
        .and_then(|counts| counts.get(&row.to_session_id).copied())
        .unwrap_or(1)
        .max(1);
    let text = format!(
        "<codev-mail-wake kind=\"subagent_result\" unread=\"{unread}\">\n有 {unread} 条未读的子代理回执，请运行 `agent mail inbox` 查看。\n</codev-mail-wake>"
    );
    match host.accept_prompt(
        &row.to_session_id,
        json!({ "text": text, "queue": true, "origin": WAKE_ORIGIN }),
    ) {
        Ok(()) => {
            let _ = lock(&host.store).with_conn(|conn| {
                let _ = transition_status_cas(conn, &row.id, &["delivering"], "accepted", now_ms());
                Ok(())
            });
            Ok(())
        }
        Err(err) => {
            let _ = lock(&host.store).with_conn(|conn| {
                let _ = transition_status_cas(conn, &row.id, &["delivering"], "failed", now_ms());
                Ok(())
            });
            Err(err)
        }
    }
}
