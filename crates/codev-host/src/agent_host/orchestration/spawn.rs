//! Spawn handler for `codev agent spawn` (including `--fork` live context inheritance).
use super::{profiles, receipts};
use crate::agent_host::{
    bridge::lock,
    coordinator::Host,
    driver::driver_for,
    protocol::{
        new_id, now, SessionBinding, SessionPreferences, SessionView, SubagentMeta,
    },
    session_ops::valid_agent_name,
};
use serde_json::{json, Value};
use std::{path::PathBuf, sync::Arc};

fn check_spawn_admission(
    state: &crate::agent_host::coordinator::State,
    host: &Host,
    parent_id: &str,
    name: &str,
    settings: &crate::agent_host::protocol::OrchestrationSettings,
) -> Result<(), String> {
    let mut count = 0u32;
    let mut active_workers = 0u32;
    for v in state.sessions.values() {
        if let Some(m) = &v.binding.subagent {
            if m.origin_parent_session_id == parent_id && !v.binding.archived {
                if m.agent_name.eq_ignore_ascii_case(name) {
                    return Err(format!("已存在同名活跃子代理：{name}"));
                }
                if !m.adopted && !m.promoted {
                    count += 1;
                }
            }
            if (v.busy() || m.run_seq > m.completed_seq)
                && !host.orchestration.is_yielding(&v.binding.id)
            {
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
            "当前并发运行子代理已达上限（{}）。请结束本回合等待 <codev-subagent-result> 自动回执，或先用 agent archive 归档已完成的子代理释放名额；不要用 agent wait 长时间卡住并发槽位。",
            settings.max_concurrent
        ));
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn handle_spawn(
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
    max_cost_override: Option<f64>,
    request_id: Option<String>,
    fork: bool,
    entry_id: Option<String>,
    prompt: String,
) -> Result<Value, String> {
    if !valid_agent_name(&name) {
        return Err("子代理 --name 仅允许字母、数字、-、_（最长 64 字符）".into());
    }
    if entry_id.is_some() && !fork {
        return Err("--entry-id 仅可与 --fork 同时使用".into());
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
        .unwrap_or_else(|| parent_harness.clone());
    if fork {
        if target_harness != parent_harness {
            return Err(format!(
                "--fork 仅支持与父会话相同的代理（当前父会话为 {parent_harness}，不能跨代理分叉为 {target_harness}）"
            ));
        }
        let parent_driver = driver_for(&parent_harness);
        if !parent_driver.supports_native_fork() || !parent_driver.supports_live_fork() {
            return Err(format!(
                "当前父会话代理（{parent_harness}）暂不支持运行中分叉（--fork），请去掉 --fork 改用普通 agent spawn"
            ));
        }
    }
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
    let resolved_role = role.or_else(|| profile.as_ref().and_then(|p| p.role.clone()));
    let resolved_model = model_override.or_else(|| profile.as_ref().and_then(|p| p.model.clone()));
    let resolved_thinking =
        thinking_override.or_else(|| profile.as_ref().and_then(|p| p.thinking.clone()));
    let resolved_cost = max_cost_override.or_else(|| profile.as_ref().and_then(|p| p.max_cost_usd));
    if resolved_cost.is_some() && !driver.supports_subagent_max_cost() {
        return Err(format!(
            "代理 {target_harness} 暂不支持 --max-cost 成本上限"
        ));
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
    let title = match &resolved_role {
        Some(r) => format!("{name} ({r})"),
        None => name.clone(),
    };
    let (child_id, final_model) = if fork {
        {
            let _admission = lock(&host.orchestration.admission);
            let state = lock(&host.state);
            check_spawn_admission(&state, host, parent_id, &name, &settings)?;
        }
        let child_id = host.fork_session_raw(parent_id, &title, entry_id, false).await?;
        let has_pref_override = model_id.is_some() || resolved_thinking.is_some();
        let admission_result = {
            let _admission = lock(&host.orchestration.admission);
            let mut state = lock(&host.state);
            if let Err(err) = check_spawn_admission(&state, host, parent_id, &name, &settings) {
                Err(err)
            } else if let Some(view) = state.sessions.get_mut(&child_id) {
                if let Some(mid) = model_id.clone() {
                    view.binding.preferences.model_id = Some(mid);
                    view.binding.preferences.model_provider = model_provider.clone();
                }
                if let Some(thinking) = resolved_thinking.clone() {
                    view.binding.preferences.thinking_level = Some(thinking);
                }
                view.binding.title = title;
                view.binding.title_is_placeholder = false;
                view.binding.updated_at = now();
                view.binding.subagent = Some(SubagentMeta {
                    origin_parent_session_id: parent_id.to_string(),
                    root_session_id: parent_root_id,
                    depth: next_depth,
                    agent_name: name.clone(),
                    agent_role: resolved_role.clone(),
                    run_seq: 1,
                    completed_seq: 0,
                    delivered_seq: 0,
                    pending_summary: None,
                    last_request_id: request_id.clone(),
                    last_outcome: None,
                    max_cost_usd: resolved_cost,
                    promoted: false,
                    adopted: false,
                    trace_id: Some(trace_id.clone()),
                });
                let effective_model = view.binding.preferences.model_id.clone();
                state.dirty.insert(child_id.clone());
                state.global_dirty = true;
                Ok(effective_model)
            } else {
                Err("分叉子代理会话不存在".into())
            }
        };
        let effective_model = match admission_result {
            Ok(model) => model,
            Err(err) => {
                host.remove_uncommitted_session(&child_id);
                return Err(err);
            }
        };
        if has_pref_override {
            let _ = host.stop_runtime_async(&child_id, false).await;
        }
        (child_id, effective_model)
    } else {
        let child_id = new_id();
        {
            let _admission = lock(&host.orchestration.admission);
            let mut state = lock(&host.state);
            check_spawn_admission(&state, host, parent_id, &name, &settings)?;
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
                    depth: next_depth,
                    agent_name: name.clone(),
                    agent_role: resolved_role.clone(),
                    run_seq: 1,
                    completed_seq: 0,
                    delivered_seq: 0,
                    pending_summary: None,
                    last_request_id: request_id.clone(),
                    last_outcome: None,
                    max_cost_usd: resolved_cost,
                    promoted: false,
                    adopted: false,
                    trace_id: Some(trace_id.clone()),
                }),
                tmp_fork: None,
            };
            state
                .sessions
                .insert(child_id.clone(), SessionView::new(binding));
            state.dirty.insert(child_id.clone());
            state.global_dirty = true;
        }
        (child_id, model_id)
    };
    let full_prompt = match profile.as_ref().and_then(|p| p.instructions.as_deref()) {
        Some(inst) if !inst.trim().is_empty() => format!("{}\n\n{}", inst.trim(), prompt),
        _ => prompt,
    };
    receipts::dispatch_run(host, &child_id, 1, &full_prompt).await?;

    let mut resp = json!({
        "sessionId": child_id,
        "runId": format!("{child_id}:1"),
        "runSeq": 1,
        "name": name,
        "role": resolved_role,
        "harnessId": target_harness,
        "model": final_model,
        "traceId": trace_id,
        "state": "working",
    });
    if fork {
        resp["forked"] = json!(true);
        resp["forkedFrom"] = json!(parent_id);
    }
    if let Some(req_id) = request_id.as_deref() {
        host.orchestration
            .put_idempotent(parent_id, req_id, resp.clone());
    }
    Ok(resp)
}
