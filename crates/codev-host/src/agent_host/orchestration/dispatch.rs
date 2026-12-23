//! Loopback HTTP dispatcher for `POST /v1/agent-orchestration`.
use super::{
    cli::{parse_cli_request, AgentCommand, CliEnvelope},
    profiles, ROUTE,
};
use crate::agent_host::{
    auth,
    bridge::lock,
    builtin_skill,
    coordinator::{Host, Runtime},
    driver::driver_for,
    protocol::{
        new_id, now, RunOutcome, SessionBinding, SessionPreferences, SessionView,
        SubagentAccessMode, SubagentMeta,
    },
    session_ops::valid_agent_name,
    session_refs,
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

fn authorize_caller(
    host: &Host,
    peer: SocketAddr,
    headers: &HeaderMap,
) -> Result<(String, Arc<Runtime>, String, PathBuf), (StatusCode, String)> {
    if !peer.ip().is_loopback() {
        return Err(forbidden("仅允许本机回环请求"));
    }
    let key = builtin_skill::extract_bearer_key(headers).ok_or_else(|| forbidden("缺少访问凭据"))?;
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
        AgentCommand::Models { harness } => handle_models(&host, cwd, harness).await,
        AgentCommand::Spawn {
            name,
            profile,
            role,
            harness,
            model,
            thinking,
            access,
            max_cost_usd,
            request_id,
            prompt,
        } => {
            handle_spawn(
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
                access,
                max_cost_usd,
                request_id,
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
            request_id,
            message,
        } => handle_send(&host, &parent_id, &target, &mode, request_id, message).await,
        AgentCommand::Rename { target, name, role } => {
            handle_rename(&host, &parent_id, &target, name, role).await
        }
        AgentCommand::Stop { target, tree } => {
            handle_stop(&host, &parent_id, &target, tree).await
        }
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
            super::mailbox::handle_mail_send(&host, &parent_id, &target, wake, hop, request_id, message)
                .await
        }
        AgentCommand::MailAsk {
            target,
            timeout_ms,
            request_id,
            message,
        } => {
            super::mailbox::handle_mail_ask(
                &host,
                &parent_id,
                &parent_rt,
                &target,
                timeout_ms,
                request_id,
                message,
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
        "accessMode": meta.map(|m| &m.access_mode),
        "runSeq": meta.map(|m| m.run_seq).unwrap_or(0),
        "completedSeq": meta.map(|m| m.completed_seq).unwrap_or(0),
        "state": view.state,
        "lastOutcome": meta.and_then(|m| m.last_outcome),
        "archived": view.binding.archived,
        "promoted": meta.is_some_and(|m| m.promoted),
        "updatedAt": view.binding.updated_at,
    })
}

async fn handle_models(
    host: &Arc<Host>,
    cwd: PathBuf,
    harness_filter: Option<String>,
) -> Result<Value, String> {
    let harnesses: Vec<Value> = host
        .harnesses()
        .into_iter()
        .filter(|h| harness_filter.as_deref().is_none_or(|f| h.id == f))
        .map(|h| {
            let drv = driver_for(&h.id);
            json!({
                "id": h.id,
                "displayName": h.display_name,
                "installed": h.installed,
                "supportsHardReadOnly": drv.supports_hard_readonly_subagent(),
                "supportsMaxCost": drv.supports_subagent_max_cost(),
            })
        })
        .collect();
    let models = host
        .refresh_pi_model_catalog()
        .map(|c| c.models)
        .unwrap_or_default();
    let profiles = tokio::task::spawn_blocking(move || profiles::list_profiles(&cwd))
        .await
        .unwrap_or_default();
    Ok(json!({
        "harnesses": harnesses,
        "models": models,
        "profiles": profiles,
    }))
}

#[allow(clippy::too_many_arguments)]
async fn handle_spawn(
    host: &Arc<Host>,
    parent_id: &str,
    workspace_id: &str,
    cwd: PathBuf,
    name: String,
    profile_name: Option<String>,
    role: Option<String>,
    harness_override: Option<String>,
    model_override: Option<String>,
    thinking_override: Option<String>,
    access_override: Option<SubagentAccessMode>,
    max_cost_override: Option<f64>,
    request_id: Option<String>,
    prompt: String,
) -> Result<Value, String> {
    if !valid_agent_name(&name) {
        return Err("子代理 --name 仅允许字母、数字、-、_（最长 64 字符）".into());
    }
    if let Some(req_id) = request_id.as_deref() {
        if let Some(cached) = host.orchestration.get_idempotent(parent_id, req_id) {
            return Ok(cached);
        }
    }
    let profile = match profile_name {
        Some(pname) => {
            let cwd_clone = cwd.clone();
            Some(
                tokio::task::spawn_blocking(move || profiles::load_profile(&cwd_clone, &pname))
                    .await
                    .map_err(|e| e.to_string())??,
            )
        }
        None => None,
    };
    let (parent_harness, parent_root_id, parent_depth, trace_id) = lock(&host.state)
        .sessions
        .get(parent_id)
        .map(|v| {
            let root = v
                .binding
                .subagent
                .as_ref()
                .map(|m| m.root_session_id.clone())
                .unwrap_or_else(|| parent_id.to_string());
            let depth = v.binding.subagent.as_ref().map(|m| m.depth).unwrap_or(0);
            let trace = v
                .binding
                .subagent
                .as_ref()
                .and_then(|m| m.trace_id.clone())
                .unwrap_or_else(new_id);
            (v.binding.harness_id.clone(), root, depth, trace)
        })
        .ok_or("父会话不存在")?;
    let target_harness = harness_override
        .or_else(|| profile.as_ref().and_then(|p| p.harness.clone()))
        .unwrap_or(parent_harness);
    if !host
        .harnesses()
        .iter()
        .any(|h| h.id == target_harness && h.installed)
    {
        return Err(format!("目标代理不可用或未安装：{target_harness}"));
    }
    let driver = driver_for(&target_harness);
    if !driver.supports_subagent_target() {
        return Err(format!("代理 {target_harness} 暂不支持作为子代理目标"));
    }
    let access_mode = access_override
        .or_else(|| profile.as_ref().and_then(|p| p.access))
        .unwrap_or(SubagentAccessMode::WorkspaceWrite);
    let resolved_role = role.or_else(|| profile.as_ref().and_then(|p| p.role.clone()));
    let resolved_model = model_override.or_else(|| profile.as_ref().and_then(|p| p.model.clone()));
    let resolved_thinking =
        thinking_override.or_else(|| profile.as_ref().and_then(|p| p.thinking.clone()));
    let resolved_cost =
        max_cost_override.or_else(|| profile.as_ref().and_then(|p| p.max_cost_usd));
    if resolved_cost.is_some() && !driver.supports_subagent_max_cost() {
        return Err(format!("代理 {target_harness} 暂不支持 --max-cost 成本上限"));
    }

    let (model_provider, model_id) = match resolved_model.as_deref() {
        Some(raw) if raw.contains('/') => {
            let (p, m) = raw.split_once('/').unwrap();
            (Some(p.to_string()), Some(m.to_string()))
        }
        Some(raw) => (None, Some(raw.to_string())),
        None => (None, None),
    };

    let settings = host.orchestration_settings();
    let next_depth = parent_depth.saturating_add(1);
    if u32::from(next_depth) >= settings.max_depth {
        return Err(format!(
            "已达最大递归层级上限（max_depth={}，含顶层主会话）。如需更深层级，请在「设置 → 无限进化 → 子代理编排」调整最大递归层级（最高 5）。",
            settings.max_depth
        ));
    }
    {
        let state = lock(&host.state);
        let mut count = 0u32;
        let mut active_workers = 0u32;
        for v in state.sessions.values() {
            if let Some(m) = &v.binding.subagent {
                if m.origin_parent_session_id == parent_id && !v.binding.archived {
                    if m.agent_name.eq_ignore_ascii_case(&name) {
                        return Err(format!("已存在同名活跃子代理：{name}"));
                    }
                    if !m.adopted && !m.promoted {
                        count += 1;
                    }
                }
                if v.busy() && !host.orchestration.is_yielding(&v.binding.id) {
                    active_workers += 1;
                }
            }
        }
        if count >= settings.max_per_parent {
            return Err(format!(
                "已达单个主会话子代理上限（{}），请先复用现有子代理",
                settings.max_per_parent
            ));
        }
        if active_workers >= settings.max_concurrent {
            return Err(format!(
                "当前并发运行子代理已达上限（{}），请先 wait 现有任务完成",
                settings.max_concurrent
            ));
        }
    }

    if driver.is_managed_pi() {
        host.check_pi_rust_provider_concurrency("", model_provider.as_deref())
            .map_err(|_| {
                "Pi Rust 当前订阅认证（OAuth）不支持并行子代理。请先运行 agent models 选择已配置的 API Key 模型，或改用其他代理（例如 --harness acp:codex）。"
            })?;
    }

    let child_id = new_id();
    let title = match &resolved_role {
        Some(r) => format!("{name} ({r})"),
        None => name.clone(),
    };
    let binding = SessionBinding {
        id: child_id.clone(),
        workspace_id: workspace_id.to_string(),
        harness_id: target_harness.clone(),
        title,
        title_is_placeholder: false,
        native_session_id: None,
        native_session_path: None,
        archived: false,
        pinned: false,
        read_only: false,
        imported: false,
        temporary: false,
        updated_at: now(),
        preferences: SessionPreferences {
            model_id: model_id.clone(),
            model_provider,
            thinking_level: resolved_thinking,
            configs: Default::default(),
        },
        subagent: Some(SubagentMeta {
            origin_parent_session_id: parent_id.to_string(),
            root_session_id: parent_root_id,
            depth: parent_depth.saturating_add(1),
            agent_name: name.clone(),
            agent_role: resolved_role.clone(),
            access_mode,
            run_seq: 1,
            completed_seq: 0,
            last_request_id: request_id.clone(),
            last_outcome: None,
            max_cost_usd: resolved_cost,
            promoted: false,
            adopted: false,
            trace_id: Some(trace_id.clone()),
        }),
    };
    {
        let mut state = lock(&host.state);
        state.sessions.insert(child_id.clone(), SessionView::new(binding));
        state.dirty.insert(child_id.clone());
        state.global_dirty = true;
    }
    host.persist(&child_id)?;

    let full_prompt = match profile.as_ref().and_then(|p| p.instructions.as_deref()) {
        Some(inst) if !inst.trim().is_empty() => format!("{}\n\n{}", inst.trim(), prompt),
        _ => prompt,
    };
    let runtime_result = host.ensure_runtime(&child_id).await;
    if let Err(err) = runtime_result {
        let mut state = lock(&host.state);
        if let Some(view) = state.sessions.get_mut(&child_id) {
            view.error = Some(err.clone());
            view.state = "failed".into();
            if let Some(m) = view.binding.subagent.as_mut() {
                m.last_outcome = Some(RunOutcome::Failed);
            }
            state.dirty.insert(child_id.clone());
            state.global_dirty = true;
        }
        drop(state);
        let _ = host.persist(&child_id);
        return Err(err);
    }
    host.accept_prompt(&child_id, json!({ "text": full_prompt }))?;

    let resp = json!({
        "sessionId": child_id,
        "runId": format!("{child_id}:1"),
        "runSeq": 1,
        "name": name,
        "role": resolved_role,
        "harnessId": target_harness,
        "model": model_id,
        "accessMode": access_mode,
        "traceId": trace_id,
        "state": "working",
    });
    if let Some(req_id) = request_id.as_deref() {
        host.orchestration.put_idempotent(parent_id, req_id, resp.clone());
    }
    Ok(resp)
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
    _run_seq: Option<u32>,
    cursor: Option<usize>,
    limit: usize,
) -> Result<Value, String> {
    let child_id = resolve_child(host, parent_id, target)?;
    let _ = host.load_history(&child_id, None).await;
    let state = lock(&host.state);
    let view = state.sessions.get(&child_id).ok_or("子代理不存在")?;
    let msgs: Vec<Value> = view
        .messages
        .iter()
        .filter(|m| m.kind == "message" && matches!(m.role.as_str(), "user" | "assistant"))
        .map(|m| {
            json!({
                "role": m.role,
                "text": session_refs::body(&m.text).chars().take(4000).collect::<String>(),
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
    let _edge_guard = host.orchestration.register_wait_edges(parent_id, &child_ids)?;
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
                let summary_text = view
                    .messages
                    .iter()
                    .rev()
                    .find(|m| m.kind == "message" && m.role == "assistant")
                    .map(|m| {
                        session_refs::body(&m.text)
                            .chars()
                            .take(2000)
                            .collect::<String>()
                    })
                    .unwrap_or_default();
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
            return Ok(json!({ "settled": true, "timedOut": false, "results": results }));
        }
        if parent_rt.closing.load(Ordering::Acquire) || parent_rt.cancelled.load(Ordering::Acquire) {
            return Ok(json!({ "settled": false, "timedOut": false, "cancelled": true, "results": results }));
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

async fn handle_send(
    host: &Arc<Host>,
    parent_id: &str,
    target: &str,
    mode: &str,
    request_id: Option<String>,
    message: String,
) -> Result<Value, String> {
    let child_id = resolve_child(host, parent_id, target)?;
    if let Some(req_id) = request_id.as_deref() {
        if let Some(cached) = host.orchestration.get_idempotent(parent_id, req_id) {
            return Ok(cached);
        }
    }
    let (harness_id, model_provider, name, next_seq) = {
        let mut state = lock(&host.state);
        let view = state.sessions.get_mut(&child_id).ok_or("子代理不存在")?;
        let meta = view.binding.subagent.as_mut().ok_or("目标不是子代理")?;
        meta.run_seq = meta.run_seq.saturating_add(1);
        meta.last_outcome = None;
        meta.last_request_id = request_id.clone();
        let out = (
            view.binding.harness_id.clone(),
            view.binding.preferences.model_provider.clone(),
            meta.agent_name.clone(),
            meta.run_seq,
        );
        state.dirty.insert(child_id.clone());
        state.global_dirty = true;
        out
    };
    let is_live = lock(&host.runtimes).contains_key(&child_id);
    if !is_live && driver_for(&harness_id).is_managed_pi() {
        host.check_pi_rust_provider_concurrency(&child_id, model_provider.as_deref())
            .map_err(|_| "Pi Rust 当前订阅认证（OAuth）不支持并行唤醒子代理")?;
    }
    host.persist(&child_id)?;
    let runtime = host.ensure_runtime(&child_id).await?;
    let payload = json!({ "text": message });
    if mode == "steer" {
        let steered = host.steer_pi(&child_id, &runtime, &payload, false).await?;
        if !steered {
            host.accept_prompt(&child_id, payload)?;
        }
    } else {
        host.accept_prompt(&child_id, payload)?;
    }
    let resp = json!({
        "sessionId": child_id,
        "runId": format!("{child_id}:{next_seq}"),
        "runSeq": next_seq,
        "name": name,
        "state": "working",
    });
    if let Some(req_id) = request_id.as_deref() {
        host.orchestration.put_idempotent(parent_id, req_id, resp.clone());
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
    let (view, old_name) = host.rename_session(&child_id, &new_name, role, true).await?;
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
    }
    {
        let mut state = lock(&host.state);
        if let Some(view) = state.sessions.get_mut(child_id) {
            if let Some(m) = view.binding.subagent.as_mut() {
                m.last_outcome = Some(RunOutcome::Cancelled);
            }
            state.dirty.insert(child_id.to_string());
            state.global_dirty = true;
        }
    }
    let _ = host.persist(child_id);
    host.orchestration.notify_settled(child_id);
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
