//! Loopback HTTP dispatcher for `POST /v1/agent-orchestration`.
use super::{
    cli::{parse_cli_request, AgentCommand, CliEnvelope},
    receipts, spawn, ROUTE,
};
use crate::agent_host::{
    auth,
    bridge::lock,
    builtin_skill,
    coordinator::{Host, Runtime},
    driver::driver_for,
    protocol::{now, RunOutcome, SessionView},
};
use axum::{
    extract::{ConnectInfo, DefaultBodyLimit, State},
    http::{HeaderMap, StatusCode},
    routing::post,
    Json, Router,
};
use serde_json::{json, Value};
use std::{
    net::SocketAddr,
    path::PathBuf,
    sync::{atomic::Ordering, Arc},
    time::Duration,
};

const MAX_BODY_BYTES: usize = 1024 * 1024;

pub(in crate::agent_host) fn routes() -> Router<Arc<Host>> {
    Router::new()
        .route(ROUTE, post(dispatch))
        .layer(DefaultBodyLimit::max(MAX_BODY_BYTES))
}

fn bad(msg: impl Into<String>) -> (StatusCode, String) {
    (StatusCode::BAD_REQUEST, msg.into())
}

fn forbidden(msg: impl Into<String>) -> (StatusCode, String) {
    (StatusCode::FORBIDDEN, msg.into())
}

type AuthorizedCaller = (String, Arc<Runtime>, String, PathBuf);

fn authorize_caller(
    host: &Host,
    peer: SocketAddr,
    headers: &HeaderMap,
) -> Result<AuthorizedCaller, (StatusCode, String)> {
    if !peer.ip().is_loopback() {
        return Err(forbidden("仅允许本机回环请求"));
    }
    let key =
        builtin_skill::extract_bearer_key(headers).ok_or_else(|| forbidden("缺少访问凭据"))?;
    let (id, runtime) = lock(&host.runtimes)
        .iter()
        .find_map(|(id, r)| {
            (auth::equal(key, &r.references.key) && !r.closing.load(Ordering::Acquire))
                .then(|| (id.clone(), r.clone()))
        })
        .ok_or_else(|| forbidden("无效或已过期的代理凭据"))?;
    if !host.orchestration_settings().enabled {
        return Err(forbidden("子代理编排未在 Codev 设置中启用"));
    }
    let (workspace_id, cwd) = {
        let state = lock(&host.state);
        let view = state
            .sessions
            .get(&id)
            .ok_or_else(|| forbidden("发起会话不存在"))?;
        if !view.busy() || view.instance_id.as_ref() != Some(&runtime.instance) {
            return Err(forbidden("仅可在活跃回合内调用编排命令"));
        }
        let ws = state
            .workspaces
            .get(&view.binding.workspace_id)
            .ok_or_else(|| forbidden("工作区不存在"))?;
        (view.binding.workspace_id.clone(), PathBuf::from(&ws.cwd))
    };
    Ok((id, runtime, workspace_id, cwd))
}

async fn dispatch(
    State(host): State<Arc<Host>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(body): Json<CliEnvelope>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let (parent_id, parent_rt, workspace_id, cwd) = authorize_caller(&host, peer, &headers)?;
    let cmd = parse_cli_request(&body.args, body.stdin_json).map_err(bad)?;
    let is_write = matches!(
        cmd,
        AgentCommand::Spawn { .. }
            | AgentCommand::Send { .. }
            | AgentCommand::Rename { .. }
            | AgentCommand::Stop { .. }
            | AgentCommand::Archive { .. }
            | AgentCommand::MailSend { .. }
            | AgentCommand::MailAsk { .. }
            | AgentCommand::MailReply { .. }
    );
    if is_write && parent_rt.device_read_only.load(Ordering::Acquire) {
        return Err(forbidden("当前远端设备为只读模式，禁止写向编排操作"));
    }
    let result = match cmd {
        AgentCommand::Models { harness } => handle_models(&host, &parent_id, cwd, harness).await,
        AgentCommand::Spawn {
            name,
            profile,
            role,
            harness,
            model,
            thinking,
            max_cost_usd,
            request_id,
            fork,
            entry_id,
            prompt,
        } => {
            spawn::handle_spawn(
                &host,
                &parent_id,
                &workspace_id,
                cwd,
                name,
                profile,
                role,
                harness,
                model,
                thinking,
                max_cost_usd,
                request_id,
                fork,
                entry_id,
                prompt,
            )
            .await
        }
        AgentCommand::List { include_archived } => {
            Ok(handle_list(&host, &parent_id, include_archived))
        }
        AgentCommand::Read {
            target,
            run_seq,
            cursor,
            limit,
        } => handle_read(&host, &parent_id, &target, run_seq, cursor, limit).await,
        AgentCommand::Wait {
            targets,
            run_seq,
            timeout_ms,
        } => handle_wait(&host, &parent_id, &parent_rt, &targets, run_seq, timeout_ms).await,
        AgentCommand::Send {
            target,
            mode,
            model,
            thinking,
            request_id,
            message,
        } => {
            handle_send(
                &host,
                &parent_id,
                &target,
                &mode,
                model,
                thinking,
                request_id,
                message,
            )
            .await
        }
        AgentCommand::Rename { target, name, role } => {
            handle_rename(&host, &parent_id, &target, name, role).await
        }
        AgentCommand::Stop { target, tree } => handle_stop(&host, &parent_id, &target, tree).await,
        AgentCommand::Archive { target, unarchive } => {
            handle_archive(&host, &parent_id, &target, unarchive)
        }
        AgentCommand::MailSend {
            target,
            wake,
            hop,
            request_id,
            message,
        } => {
            super::mailbox::handle_mail_send(
                &host, &parent_id, &target, wake, hop, request_id, message,
            )
            .await
        }
        AgentCommand::MailAsk {
            target,
            timeout_ms,
            request_id,
            message,
        } => {
            super::mailbox::handle_mail_ask(
                &host, &parent_id, &parent_rt, &target, timeout_ms, request_id, message,
            )
            .await
        }
        AgentCommand::MailReply { msg_id, message } => {
            super::mailbox::handle_mail_reply(&host, &parent_id, &msg_id, message)
        }
        AgentCommand::MailInbox { unread_only, limit } => {
            super::mailbox::handle_mail_inbox(&host, &parent_id, unread_only, limit)
        }
    };
    result.map(Json).map_err(bad)
}

fn resolve_child(host: &Host, parent_id: &str, target: &str) -> Result<String, String> {
    let state = lock(&host.state);
    let matches_target = |v: &&SessionView| {
        v.binding.subagent.as_ref().is_some_and(|m| {
            m.origin_parent_session_id == parent_id
                && (v.binding.id == target || m.agent_name.eq_ignore_ascii_case(target))
        })
    };
    state
        .sessions
        .values()
        .find(|v| matches_target(v) && !v.binding.archived)
        .or_else(|| state.sessions.values().find(matches_target))
        .map(|v| v.binding.id.clone())
        .ok_or_else(|| format!("未找到归属当前会话的子代理：{target}"))
}

fn child_json(view: &SessionView) -> Value {
    let meta = view.binding.subagent.as_ref();
    json!({
        "sessionId": view.binding.id,
        "name": meta.map(|m| m.agent_name.as_str()).unwrap_or(""),
        "role": meta.and_then(|m| m.agent_role.as_deref()),
        "harnessId": view.binding.harness_id,
        "model": view.binding.preferences.model_id,
        "runSeq": meta.map(|m| m.run_seq).unwrap_or(0),
        "deliveredSeq": meta.map_or(0, |m| m.delivered_seq),
        "completedSeq": meta.map(|m| m.completed_seq).unwrap_or(0),
        "state": view.state,
        "lastOutcome": meta.and_then(|m| m.last_outcome),
        "archived": view.binding.archived,
        "promoted": meta.is_some_and(|m| m.promoted),
        "updatedAt": view.binding.updated_at,
    })
}

fn sanitize_pi_models(raw: &[Value]) -> Vec<Value> {
    raw.iter()
        .filter_map(|m| {
            let id = m.get("id").and_then(Value::as_str).filter(|s| !s.is_empty())?;
            let provider = m.get("provider").and_then(Value::as_str).unwrap_or("");
            let qualified = if provider.is_empty() {
                id.to_string()
            } else {
                format!("{provider}/{id}")
            };
            Some(json!({
                "id": id,
                "provider": provider,
                "qualified": qualified,
                "name": m.get("name").and_then(Value::as_str).unwrap_or(id),
                "reasoning": m.get("reasoning").and_then(Value::as_bool).unwrap_or(false),
            }))
        })
        .collect()
}

fn collect_live_harness_models(host: &Host, harness_id: &str) -> Vec<String> {
    let state = lock(&host.state);
    let mut out = Vec::new();
    for v in state.sessions.values() {
        if v.binding.harness_id != harness_id {
            continue;
        }
        for entry in &v.models {
            let id = entry
                .get("id")
                .and_then(Value::as_str)
                .or_else(|| entry.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty());
            if let Some(mid) = id {
                if !out.iter().any(|x| x == mid) {
                    out.push(mid.to_string());
                }
            }
        }
    }
    out
}

fn collect_provider_models(host: &Host, harness_id: &str, live_models: &[String]) -> Vec<Value> {
    let mut entries = Vec::new();
    let mut seen = std::collections::HashSet::<String>::new();
    let mut push = |id: &str, provider: &str, active: bool| {
        let mid = id.trim();
        if mid.is_empty() {
            return;
        }
        let key = format!("{provider}\0{mid}");
        if seen.insert(key) {
            entries.push(json!({
                "id": mid,
                "provider": provider,
                "active": active,
            }));
        }
    };
    if let Ok(listing) = crate::agent_host::providers::list(host, harness_id) {
        let active_id = listing["active"].as_str().unwrap_or("");
        let items = listing["items"].as_array().cloned().unwrap_or_default();
        let native = &listing["native"];
        let native_is_active = active_id.is_empty() || active_id == "@official";
        if native_is_active && native.is_object() {
            let pname = native["providerId"].as_str().unwrap_or("native");
            if let Some(m) = native["model"].as_str() {
                push(m, pname, true);
            }
            if let Some(arr) = native["models"].as_array() {
                for m in arr.iter().filter_map(Value::as_str) {
                    push(m, pname, true);
                }
            }
        }
        for item in &items {
            let is_active = item["id"].as_str() == Some(active_id) && !active_id.is_empty();
            if !is_active {
                continue;
            }
            let pname = item["name"]
                .as_str()
                .filter(|s| !s.is_empty())
                .or_else(|| item["id"].as_str())
                .unwrap_or("custom");
            if let Some(m) = item["model"].as_str() {
                push(m, pname, true);
            }
            if let Some(arr) = item["models"].as_array() {
                for m in arr.iter().filter_map(Value::as_str) {
                    push(m, pname, true);
                }
            }
        }
        if !native_is_active && native.is_object() {
            let pname = native["providerId"].as_str().unwrap_or("native");
            if let Some(m) = native["model"].as_str() {
                push(m, pname, false);
            }
            if let Some(arr) = native["models"].as_array() {
                for m in arr.iter().filter_map(Value::as_str) {
                    push(m, pname, false);
                }
            }
        }
        for item in &items {
            let is_active = item["id"].as_str() == Some(active_id) && !active_id.is_empty();
            if is_active {
                continue;
            }
            let pname = item["name"]
                .as_str()
                .filter(|s| !s.is_empty())
                .or_else(|| item["id"].as_str())
                .unwrap_or("custom");
            if let Some(m) = item["model"].as_str() {
                push(m, pname, false);
            }
            if let Some(arr) = item["models"].as_array() {
                for m in arr.iter().filter_map(Value::as_str) {
                    push(m, pname, false);
                }
            }
        }
    }
    for mid in live_models {
        push(mid, "runtime", false);
    }
    entries
}

fn current_session_info(host: &Host, session_id: &str) -> Value {
    let state = lock(&host.state);
    let Some(view) = state.sessions.get(session_id) else {
        return Value::Null;
    };
    let model = match (
        view.binding.preferences.model_provider.as_deref(),
        view.binding.preferences.model_id.as_deref(),
    ) {
        (Some(p), Some(m)) if !p.is_empty() && !m.is_empty() => Some(format!("{p}/{m}")),
        (_, Some(m)) if !m.is_empty() => Some(m.to_string()),
        _ => view
            .active_model
            .as_ref()
            .and_then(|m| m.get("id").and_then(Value::as_str))
            .map(str::to_string),
    };
    json!({
        "sessionId": session_id,
        "harnessId": view.binding.harness_id,
        "model": model,
        "thinking": view.binding.preferences.thinking_level,
    })
}

pub(super) async fn handle_models(
    host: &Arc<Host>,
    parent_id: &str,
    cwd: PathBuf,
    harness_filter: Option<String>,
) -> Result<Value, String> {
    let include_pi_catalog = harness_filter.as_deref().is_none_or(|f| {
        let drv = driver_for(f);
        drv.is_managed_pi() || f == "pi"
    });
    let raw_pi_models = if include_pi_catalog {
        let host_clone = host.clone();
        tokio::task::spawn_blocking(move || host_clone.refresh_pi_model_catalog())
            .await
            .map_err(|e| e.to_string())?
            .map(|c| c.models)
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    let pi_models = sanitize_pi_models(&raw_pi_models);
    let harnesses: Vec<Value> = host
        .harnesses()
        .into_iter()
        .filter(|h| harness_filter.as_deref().is_none_or(|f| h.id == f))
        .map(|h| {
            let drv = driver_for(&h.id);
            let h_models = if drv.is_managed_pi() || h.id == "pi" {
                pi_models.clone()
            } else {
                let live = collect_live_harness_models(host, &h.id);
                if matches!(h.id.as_str(), "acp:codex" | "acp:antigravity") {
                    collect_provider_models(host, &h.id, &live)
                } else {
                    live.into_iter()
                        .map(|id| json!({ "id": id, "provider": "runtime", "active": false }))
                        .collect()
                }
            };
            json!({
                "id": h.id,
                "displayName": h.display_name,
                "installed": h.installed,
                "supportsMaxCost": drv.supports_subagent_max_cost(),
                "supportsFork": drv.supports_native_fork() && drv.supports_live_fork(),
                "models": h_models,
            })
        })
        .collect();
    let current_session = current_session_info(host, parent_id);
    let profiles = tokio::task::spawn_blocking(move || super::profiles::list_profiles(&cwd))
        .await
        .unwrap_or_default();
    Ok(json!({
        "currentSession": current_session,
        "harnesses": harnesses,
        "models": pi_models,
        "profiles": profiles,
    }))
}

fn handle_list(host: &Host, parent_id: &str, include_archived: bool) -> Value {
    let state = lock(&host.state);
    let mut items: Vec<Value> = state
        .sessions
        .values()
        .filter(|v| {
            v.binding.subagent.as_ref().is_some_and(|m| {
                m.origin_parent_session_id == parent_id && (include_archived || !v.binding.archived)
            })
        })
        .map(child_json)
        .collect();
    items.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    json!({ "subagents": items })
}

async fn handle_read(
    host: &Arc<Host>,
    parent_id: &str,
    target: &str,
    run_seq: Option<u32>,
    cursor: Option<usize>,
    limit: usize,
) -> Result<Value, String> {
    let child_id = resolve_child(host, parent_id, target)?;
    let _ = host.load_history(&child_id, None).await;
    let state = lock(&host.state);
    let view = state.sessions.get(&child_id).ok_or("子代理不存在")?;
    let msgs: Vec<Value> = receipts::messages(&view.messages, run_seq)
        .map(|(m, text)| {
            json!({
                "role": m.role,
                "text": receipts::clipped(text),
                "createdAt": m.created_at,
            })
        })
        .collect();
    let total = msgs.len();
    let start = cursor.unwrap_or_else(|| total.saturating_sub(limit));
    let slice: Vec<Value> = msgs.into_iter().skip(start).take(limit).collect();
    let next_cursor = start + slice.len();
    Ok(json!({
        "sessionId": child_id,
        "meta": child_json(view),
        "total": total,
        "cursor": start,
        "nextCursor": next_cursor,
        "messages": slice,
    }))
}

async fn handle_wait(
    host: &Arc<Host>,
    parent_id: &str,
    parent_rt: &Arc<Runtime>,
    targets: &[String],
    run_seq: Option<u32>,
    timeout_ms: u64,
) -> Result<Value, String> {
    let mut child_ids = Vec::with_capacity(targets.len());
    for t in targets {
        child_ids.push(resolve_child(host, parent_id, t)?);
    }
    let _edge_guard = host
        .orchestration
        .register_wait_edges(parent_id, &child_ids)?;
    let _yield_guard = host.orchestration.enter_yield(parent_id);
    let guard = host.orchestration.register_wait(parent_id, &child_ids);
    let deadline = tokio::time::Instant::now() + Duration::from_millis(timeout_ms);
    loop {
        let (all_settled, results) = {
            let state = lock(&host.state);
            let mut settled = true;
            let mut rows = Vec::with_capacity(child_ids.len());
            for cid in &child_ids {
                let Some(view) = state.sessions.get(cid) else {
                    continue;
                };
                let meta = view.binding.subagent.as_ref();
                let target_seq = run_seq.unwrap_or_else(|| meta.map(|m| m.run_seq).unwrap_or(0));
                let completed_seq = meta.map(|m| m.completed_seq).unwrap_or(0);
                let is_done = !view.busy() && completed_seq >= target_seq;
                if !is_done {
                    settled = false;
                }
                let summary_text = receipts::summary(view, target_seq);
                rows.push(json!({
                    "sessionId": cid,
                    "name": meta.map(|m| m.agent_name.as_str()).unwrap_or(""),
                    "runSeq": meta.map(|m| m.run_seq).unwrap_or(0),
                    "completedSeq": completed_seq,
                    "state": view.state,
                    "lastOutcome": meta.and_then(|m| m.last_outcome),
                    "summary": summary_text,
                }));
            }
            (settled, rows)
        };
        if all_settled {
            for row in &results {
                if let (Some(id), Some(seq)) = (row["sessionId"].as_str(), row["completedSeq"].as_u64()) {
                    host.acknowledge_run(id, run_seq.unwrap_or(seq as u32));
                }
            }
            return Ok(json!({ "settled": true, "timedOut": false, "results": results }));
        }
        if parent_rt.closing.load(Ordering::Acquire) || parent_rt.cancelled.load(Ordering::Acquire)
        {
            return Ok(
                json!({ "settled": false, "timedOut": false, "cancelled": true, "results": results }),
            );
        }
        let sleep = tokio::time::sleep_until(deadline);
        tokio::select! {
            _ = guard.notify.notified() => continue,
            _ = sleep => {
                return Ok(json!({ "settled": false, "timedOut": true, "results": results }));
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn handle_send(
    host: &Arc<Host>,
    parent_id: &str,
    target: &str,
    mode: &str,
    model_override: Option<String>,
    thinking_override: Option<String>,
    request_id: Option<String>,
    message: String,
) -> Result<Value, String> {
    let child_id = resolve_child(host, parent_id, target)?;
    if let Some(req_id) = request_id.as_deref() {
        if let Some(cached) = host.orchestration.get_idempotent(parent_id, req_id) {
            return Ok(cached);
        }
    }
    let has_pref_override = model_override.is_some() || thinking_override.is_some();
    if mode == "steer" && has_pref_override {
        return Err(
            "--mode steer 暂不支持同时切换 --model 或 --thinking，请等待回合结束后使用默认 followup 模式发送"
                .into(),
        );
    }
    let max = host.orchestration_settings().max_concurrent as usize;
    if mode == "steer" && host.view(&child_id)?.busy() {
        let runtime = host.ensure_runtime(&child_id).await?;
        if host.steer_pi(&child_id, &runtime, &json!({"text":message}), false).await? {
            let mut result = child_json(&host.view(&child_id)?);
            result["steered"] = json!(true);
            if let Some(key) = &request_id { host.orchestration.put_idempotent(parent_id, key, result.clone()); }
            return Ok(result);
        }
    }
    let (name, next_seq, effective_model, effective_thinking) = {
        let _admission = lock(&host.orchestration.admission);
        let mut state = lock(&host.state);
        let active = state.sessions.values().filter(|v| v.binding.subagent.as_ref().is_some_and(|m| {
            (v.busy() || m.run_seq > m.completed_seq) && !host.orchestration.is_yielding(&v.binding.id)
        })).count();
        let view = state.sessions.get_mut(&child_id).ok_or("子代理不存在")?;
        if view.busy() { return Err("子代理仍在运行，请等待回执或使用 --mode steer".into()); }
        if active >= max { return Err(format!("当前并发运行子代理已达上限（{max}），请等待回执")); }
        if let Some(raw_model) = model_override.as_deref() {
            let (provider, model_id) = match raw_model.split_once('/') {
                Some((p, m)) => (Some(p.to_string()), Some(m.to_string())),
                None => (None, Some(raw_model.to_string())),
            };
            view.binding.preferences.model_provider = provider;
            view.binding.preferences.model_id = model_id;
        }
        if let Some(thinking) = thinking_override.clone() {
            view.binding.preferences.thinking_level = Some(thinking);
        }
        let meta = view.binding.subagent.as_mut().ok_or("目标不是子代理")?;
        if meta.run_seq > meta.completed_seq || (!meta.adopted && !meta.promoted && meta.completed_seq > meta.delivered_seq) {
            return Err("上一轮尚未结束或回执待确认，请先使用 agent wait 获取结果".into());
        }
        meta.run_seq = meta.run_seq.saturating_add(1);
        meta.last_outcome = None;
        meta.last_request_id = request_id.clone();
        let eff_model = match (
            view.binding.preferences.model_provider.as_deref(),
            view.binding.preferences.model_id.as_deref(),
        ) {
            (Some(p), Some(m)) if !p.is_empty() && !m.is_empty() => Some(format!("{p}/{m}")),
            (_, Some(m)) if !m.is_empty() => Some(m.to_string()),
            _ => None,
        };
        let out = (
            meta.agent_name.clone(),
            meta.run_seq,
            eff_model,
            view.binding.preferences.thinking_level.clone(),
        );
        state.dirty.insert(child_id.clone());
        state.global_dirty = true;
        out
    };
    if has_pref_override {
        let _ = host.stop_runtime_async(&child_id, false).await;
    }
    receipts::dispatch_run(host, &child_id, next_seq, &message).await?;
    let resp = json!({
        "sessionId": child_id,
        "runId": format!("{child_id}:{next_seq}"),
        "runSeq": next_seq,
        "name": name,
        "model": effective_model,
        "thinking": effective_thinking,
        "state": "working",
    });
    if let Some(req_id) = request_id.as_deref() {
        host.orchestration
            .put_idempotent(parent_id, req_id, resp.clone());
    }
    Ok(resp)
}

async fn handle_rename(
    host: &Arc<Host>,
    parent_id: &str,
    target: &str,
    new_name: String,
    role: Option<String>,
) -> Result<Value, String> {
    let child_id = resolve_child(host, parent_id, target)?;
    let (view, old_name) = host
        .rename_session(&child_id, &new_name, role, true)
        .await?;
    let meta = view.binding.subagent.as_ref();
    Ok(json!({
        "sessionId": child_id,
        "oldName": old_name.unwrap_or_default(),
        "name": meta.map(|m| m.agent_name.as_str()).unwrap_or(&new_name),
        "role": meta.and_then(|m| m.agent_role.as_deref()),
        "state": view.state,
        "renamed": true,
    }))
}

async fn stop_single_session(host: &Arc<Host>, child_id: &str) -> Result<(), String> {
    let maybe_rt = lock(&host.runtimes).get(child_id).cloned();
    if let Some(runtime) = maybe_rt {
        host.adapter_cancel_turn(child_id, runtime).await?;
    } else {
        host.update(child_id, None, |v| { v.state = "stopped".into(); v.queue.clear(); });
    }
    host.settle_run(child_id, RunOutcome::Cancelled, None);
    Ok(())
}

async fn handle_stop(
    host: &Arc<Host>,
    parent_id: &str,
    target: &str,
    tree: bool,
) -> Result<Value, String> {
    if !tree {
        let child_id = resolve_child(host, parent_id, target)?;
        stop_single_session(host, &child_id).await?;
        return Ok(json!({ "sessionId": child_id, "stopped": true }));
    }
    let target_ids: Vec<String> = {
        let maybe_child = resolve_child(host, parent_id, target).ok();
        let state = lock(&host.state);
        let match_trace = maybe_child
            .as_deref()
            .and_then(|cid| state.sessions.get(cid))
            .and_then(|v| v.binding.subagent.as_ref())
            .and_then(|m| m.trace_id.clone())
            .unwrap_or_else(|| target.to_string());
        let mut ids: Vec<String> = state
            .sessions
            .values()
            .filter(|v| {
                v.binding
                    .subagent
                    .as_ref()
                    .and_then(|m| m.trace_id.as_deref())
                    == Some(match_trace.as_str())
            })
            .map(|v| v.binding.id.clone())
            .collect();
        if ids.is_empty() {
            if let Some(cid) = maybe_child {
                ids.push(cid);
            } else {
                return Err(format!("未找到匹配的子代理或协作链：{target}"));
            }
        }
        ids
    };
    for cid in &target_ids {
        let _ = stop_single_session(host, cid).await;
    }
    Ok(json!({ "stopped": true, "tree": true, "stoppedSessionIds": target_ids }))
}

fn handle_archive(
    host: &Host,
    parent_id: &str,
    target: &str,
    unarchive: bool,
) -> Result<Value, String> {
    let child_id = resolve_child(host, parent_id, target)?;
    {
        let mut state = lock(&host.state);
        let view = state.sessions.get_mut(&child_id).ok_or("子代理不存在")?;
        view.binding.archived = !unarchive;
        view.binding.updated_at = now();
        state.dirty.insert(child_id.clone());
        state.global_dirty = true;
    }
    host.persist(&child_id)?;
    Ok(json!({ "sessionId": child_id, "archived": !unarchive }))
}
