//! Single-source session lifecycle mutations shared by UI RPC, `codev agent`, and `codev session`.
use super::{
    bridge::{lock, Wire},
    coordinator::{Host, State},
    protocol::{now, SessionBinding, SessionView, SubagentMeta},
};
use serde_json::json;
use std::{sync::Arc, time::Duration};

const QUERY_TIMEOUT: Duration = Duration::from_secs(10);

pub(super) fn valid_agent_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub(super) fn sanitize_agent_base(raw: &str, fallback_id: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('_');
    let base = if trimmed.is_empty() {
        let tail: String = fallback_id
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .rev()
            .take(8)
            .collect::<String>()
            .chars()
            .rev()
            .collect();
        format!("thread_{}", if tail.is_empty() { "sub" } else { &tail })
    } else {
        trimmed.to_string()
    };
    base.chars().take(52).collect()
}

pub(super) fn unique_subagent_name(
    state: &State,
    parent_id: &str,
    base: &str,
    exclude_id: Option<&str>,
) -> String {
    let taken = |candidate: &str| {
        state.sessions.values().any(|v| {
            exclude_id != Some(v.binding.id.as_str())
                && v.binding.subagent.as_ref().is_some_and(|m| {
                    m.origin_parent_session_id == parent_id
                        && m.agent_name.eq_ignore_ascii_case(candidate)
                })
        })
    };
    let head: String = base.chars().take(56).collect();
    if valid_agent_name(&head) && !taken(&head) {
        return head;
    }
    for n in 2..=999u32 {
        let suffix = n.to_string();
        let prefix: String = head
            .chars()
            .take(64usize.saturating_sub(suffix.len()))
            .collect();
        let candidate = format!("{prefix}{suffix}");
        if valid_agent_name(&candidate) && !taken(&candidate) {
            return candidate;
        }
    }
    format!("sub_{}", now() % 1_000_000)
}

pub(super) fn canonical_session_title(binding: &SessionBinding) -> &str {
    if let Some(meta) = binding.subagent.as_ref() {
        if let Some(role) = meta.agent_role.as_deref() {
            if binding.title == format!("{} ({role})", meta.agent_name) {
                return meta.agent_name.as_str();
            }
        }
    }
    binding.title.as_str()
}

pub(super) fn parse_fork_title(title: &str) -> (&str, u32) {
    let mut base = title;
    let mut total = 0u32;
    loop {
        if let Some(prefix) = base.strip_suffix(" · 分叉") {
            if !prefix.trim().is_empty() {
                base = prefix;
                total = total.saturating_add(1);
                continue;
            }
        }
        if let Some((prefix, count_str)) = base.rsplit_once(" · 分叉*") {
            if !prefix.trim().is_empty()
                && !count_str.is_empty()
                && count_str.bytes().all(|b| b.is_ascii_digit())
            {
                if let Ok(n) = count_str.parse::<u32>() {
                    if n >= 1 {
                        base = prefix;
                        total = total.saturating_add(n);
                        continue;
                    }
                }
            }
        }
        break;
    }
    (base, total)
}

pub(super) fn format_fork_title(base: &str, index: u32) -> String {
    if index <= 1 {
        format!("{base} · 分叉")
    } else {
        format!("{base} · 分叉*{index}")
    }
}

pub(super) fn next_fork_title(state: &State, source: &SessionBinding) -> String {
    let (base, source_idx) = parse_fork_title(canonical_session_title(source));
    let mut max_idx = source_idx;
    for v in state.sessions.values() {
        if v.binding.workspace_id != source.workspace_id {
            continue;
        }
        let (other_base, other_idx) = parse_fork_title(canonical_session_title(&v.binding));
        if other_base == base {
            max_idx = max_idx.max(other_idx);
        }
    }
    format_fork_title(base, max_idx.saturating_add(1))
}

fn strip_fork_agent_suffix(name: &str) -> &str {
    let mut base = name;
    loop {
        if let Some(prefix) = base.strip_suffix("_fork") {
            if !prefix.is_empty() {
                base = prefix;
                continue;
            }
        }
        if let Some((prefix, digits)) = base.rsplit_once("_fork") {
            if !prefix.is_empty()
                && !digits.is_empty()
                && digits.bytes().all(|b| b.is_ascii_digit())
            {
                base = prefix;
                continue;
            }
        }
        break;
    }
    base
}

impl Host {
    /// Unified rename shared by UI `session.rename`, `codev agent rename`, and `codev session rename`.
    /// - When `require_agent_name` is true (CLI `agent rename`), enforces ASCII agent name & uniqueness.
    /// - When false (UI / `codev session rename`), Unicode titles are always allowed; if the new name
    ///   is also a valid unique ASCII agent name, `subagent.agent_name` stays synced with it.
    pub(super) async fn rename_session(
        self: &Arc<Self>,
        id: &str,
        raw_name: &str,
        role: Option<String>,
        require_agent_name: bool,
    ) -> Result<(SessionView, Option<String>), String> {
        let trimmed = raw_name.trim();
        let title: String = trimmed.chars().take(160).collect();
        if title.is_empty() {
            return Err("标题不能为空".into());
        }
        let view = self.view(id)?;
        let is_subagent = view.binding.subagent.is_some();
        if is_subagent && require_agent_name && !valid_agent_name(&title) {
            return Err("子代理 --name 仅允许字母、数字、-、_（最长 64 字符）".into());
        }
        if is_subagent && valid_agent_name(&title) {
            let parent_id = view
                .binding
                .subagent
                .as_ref()
                .map(|m| m.origin_parent_session_id.clone())
                .unwrap_or_default();
            let duplicate = {
                let state = lock(&self.state);
                state.sessions.values().any(|v| {
                    v.binding.id != id
                        && v.binding.subagent.as_ref().is_some_and(|m| {
                            m.origin_parent_session_id == parent_id
                                && m.agent_name.eq_ignore_ascii_case(&title)
                        })
                })
            };
            if duplicate && require_agent_name {
                return Err(format!("已存在同名子代理：{title}"));
            }
        }
        let runtime = { lock(&self.runtimes).get(id).cloned() };
        if let Some(r) = runtime {
            if r.bridge.wire == Wire::Pi && !view.binding.read_only {
                r.bridge
                    .request("set_session_name", json!({ "name": title }), QUERY_TIMEOUT)
                    .await?;
            }
        }
        let old_agent_name = {
            let mut state = lock(&self.state);
            let parent_id_opt = state
                .sessions
                .get(id)
                .and_then(|v| v.binding.subagent.as_ref())
                .map(|m| m.origin_parent_session_id.clone());
            let can_sync_agent_name = parent_id_opt.as_ref().is_some_and(|pid| {
                valid_agent_name(&title)
                    && !state.sessions.values().any(|v| {
                        v.binding.id != id
                            && v.binding.subagent.as_ref().is_some_and(|m| {
                                &m.origin_parent_session_id == pid
                                    && m.agent_name.eq_ignore_ascii_case(&title)
                            })
                    })
            });
            let v = state.sessions.get_mut(id).ok_or("会话不存在")?;
            let old_name = if let Some(meta) = v.binding.subagent.as_mut() {
                let old = meta.agent_name.clone();
                if let Some(raw_role) = role {
                    let rt = raw_role.trim();
                    meta.agent_role = if rt.is_empty() {
                        None
                    } else {
                        Some(rt.to_string())
                    };
                }
                if can_sync_agent_name {
                    meta.agent_name = title.clone();
                    v.binding.title = match &meta.agent_role {
                        Some(r) => format!("{title} ({r})"),
                        None => title.clone(),
                    };
                } else {
                    v.binding.title = title.clone();
                }
                Some(old)
            } else {
                v.binding.title = title.clone();
                None
            };
            v.binding.title_is_placeholder = false;
            v.binding.updated_at = now();
            state.dirty.insert(id.to_string());
            state.global_dirty = true;
            old_name
        };
        self.persist(id)?;
        Ok((self.view(id)?, old_agent_name))
    }

    pub(super) fn archive_session(&self, id: &str, archived: bool) -> Result<SessionView, String> {
        let view = self.view(id)?;
        if archived && view.busy() {
            return Err("运行中的会话不能归档".into());
        }
        self.update(id, None, |v| {
            v.binding.archived = archived;
            v.binding.updated_at = now();
        });
        if archived {
            self.browser.remove(id);
        }
        self.persist(id)?;
        self.view(id)
    }

    pub(super) fn pin_session(
        &self,
        id: &str,
        pinned: Option<bool>,
    ) -> Result<SessionView, String> {
        let current = self.view(id)?.binding.pinned;
        let next = pinned.unwrap_or(!current);
        self.update(id, None, |v| {
            v.binding.pinned = next;
            if next {
                v.binding.temporary = false;
            }
            v.binding.updated_at = now();
        });
        self.persist(id)?;
        self.view(id)
    }

    /// Promote a temporary side-chat fork into a permanent forked session (`tmp_fork = None`),
    /// promote a spawned subagent to top-level (`promoted = true`), or cleanly detach an adopted
    /// session (`subagent = None`).
    pub(super) fn detach_or_promote_session(
        &self,
        id: &str,
    ) -> Result<(SessionView, bool), String> {
        let was_adopted = {
            let mut state = lock(&self.state);
            let view = state.sessions.get_mut(id).ok_or("会话不存在")?;
            if view.binding.tmp_fork.is_some() {
                view.binding.tmp_fork = None;
                view.binding.updated_at = now();
                state.dirty.insert(id.to_string());
                state.global_dirty = true;
                false
            } else {
                let meta = view
                    .binding
                    .subagent
                    .as_mut()
                    .ok_or("仅临时旁路分叉或子代理会话支持转正或移出")?;
                let adopted = meta.adopted;
                if adopted {
                    if view.busy() {
                        return Err("运行中的会话不能变更归属，请先停止".into());
                    }
                    view.binding.subagent = None;
                } else {
                    meta.promoted = true;
                }
                view.binding.updated_at = now();
                state.dirty.insert(id.to_string());
                state.global_dirty = true;
                adopted
            }
        };
        self.persist(id)?;
        Ok((self.view(id)?, was_adopted))
    }

    /// Attach an existing top-level (or already-adopted) session under a top-level parent in the
    /// same workspace. Preserves original title, model, permissions, and transcript.
    pub(super) fn attach_subagent(
        &self,
        target_id: &str,
        parent_id: &str,
        preferred_name: Option<&str>,
        role: Option<String>,
    ) -> Result<SessionView, String> {
        if target_id == parent_id {
            return Err("不能将线程挂载到自身".into());
        }
        let max_depth = self.orchestration_settings().max_depth;
        {
            let mut state = lock(&self.state);
            let (parent_ws, parent_root_id, parent_depth) = {
                let parent = state.sessions.get(parent_id).ok_or("目标父会话不存在")?;
                if parent.binding.temporary {
                    return Err("不能挂载到临时空会话".into());
                }
                let root = parent
                    .binding
                    .subagent
                    .as_ref()
                    .map(|m| m.root_session_id.clone())
                    .unwrap_or_else(|| parent_id.to_string());
                let depth = parent
                    .binding
                    .subagent
                    .as_ref()
                    .map(|m| m.depth)
                    .unwrap_or(0);
                (parent.binding.workspace_id.clone(), root, depth)
            };

            // Reject cycles (cannot attach a session under one of its own descendants).
            let mut cursor = Some(parent_id.to_string());
            let mut seen = std::collections::HashSet::new();
            while let Some(cid) = cursor {
                if !seen.insert(cid.clone()) {
                    break;
                }
                if cid == target_id {
                    return Err("不能将线程挂载到其自身的后代线程下（会形成环）".into());
                }
                cursor = state
                    .sessions
                    .get(&cid)
                    .and_then(|v| v.binding.subagent.as_ref())
                    .map(|m| m.origin_parent_session_id.clone());
            }

            // Compute subtree height of target (0 if target has no active children) so attach
            // cannot bypass `max_depth` (total levels including root session, 1..=5).
            let mut target_subtree_height = 0u32;
            let mut stack = vec![(target_id.to_string(), 0u32)];
            let mut visited = std::collections::HashSet::new();
            visited.insert(target_id.to_string());
            while let Some((node_id, h)) = stack.pop() {
                target_subtree_height = target_subtree_height.max(h);
                for v in state.sessions.values() {
                    if v.binding.archived {
                        continue;
                    }
                    if let Some(m) = &v.binding.subagent {
                        if !m.promoted
                            && m.origin_parent_session_id == node_id
                            && visited.insert(v.binding.id.clone())
                        {
                            stack.push((v.binding.id.clone(), h + 1));
                        }
                    }
                }
            }
            let next_depth = parent_depth.saturating_add(1);
            if u32::from(next_depth).saturating_add(target_subtree_height) >= max_depth {
                return Err(format!(
                    "挂载后将超出最大递归层级上限（max_depth={}，含顶层主会话）。如需更深层级，请在设置中调整。",
                    max_depth
                ));
            }

            let (target_ws, target_title, target_busy, target_temp, existing_meta) = {
                let target = state.sessions.get(target_id).ok_or("目标线程不存在")?;
                (
                    target.binding.workspace_id.clone(),
                    target.binding.title.clone(),
                    target.busy(),
                    target.binding.temporary,
                    target.binding.subagent.clone(),
                )
            };
            if target_temp {
                return Err("不能收编临时空会话".into());
            }
            if target_ws != parent_ws {
                return Err("只能收编同一工作区内的线程".into());
            }
            if target_busy {
                return Err("运行中的线程不能变更归属，请先停止".into());
            }
            if let Some(meta) = &existing_meta {
                if !meta.adopted && meta.origin_parent_session_id != parent_id {
                    return Err("已由其他会话派发的子代理不可改挂来源，请先提升为顶层会话".into());
                }
            }

            let agent_name = match preferred_name.map(str::trim).filter(|s| !s.is_empty()) {
                Some(name) => {
                    if !valid_agent_name(name) {
                        return Err("子代理 --name 仅允许字母、数字、-、_（最长 64 字符）".into());
                    }
                    unique_subagent_name(&state, parent_id, name, Some(target_id))
                }
                None => {
                    let base = existing_meta
                        .as_ref()
                        .map(|m| m.agent_name.clone())
                        .unwrap_or_else(|| sanitize_agent_base(&target_title, target_id));
                    unique_subagent_name(&state, parent_id, &base, Some(target_id))
                }
            };
            let cleaned_role = role
                .map(|r| r.trim().to_string())
                .filter(|r| !r.is_empty())
                .or_else(|| existing_meta.as_ref().and_then(|m| m.agent_role.clone()));

            let target = state.sessions.get_mut(target_id).ok_or("目标线程不存在")?;
            target.binding.subagent = Some(SubagentMeta {
                origin_parent_session_id: parent_id.to_string(),
                root_session_id: parent_root_id,
                depth: parent_depth.saturating_add(1),
                agent_name,
                agent_role: cleaned_role,
                run_seq: existing_meta.as_ref().map(|m| m.run_seq).unwrap_or(0),
                completed_seq: existing_meta.as_ref().map(|m| m.completed_seq).unwrap_or(0),
                delivered_seq: existing_meta.as_ref().map_or(0, |m| m.delivered_seq),
                pending_summary: existing_meta.as_ref().and_then(|m| m.pending_summary.clone()),
                last_request_id: None,
                last_outcome: existing_meta.as_ref().and_then(|m| m.last_outcome),
                max_cost_usd: existing_meta.as_ref().and_then(|m| m.max_cost_usd),
                promoted: false,
                adopted: existing_meta.as_ref().map(|m| m.adopted).unwrap_or(true),
                trace_id: existing_meta.as_ref().and_then(|m| m.trace_id.clone()),
            });
            target.binding.updated_at = now();
            state.dirty.insert(target_id.to_string());
            state.global_dirty = true;
        }
        self.persist(target_id)?;
        self.view(target_id)
    }

    /// Attach sibling subagent metadata onto a freshly forked session using a unique `_fork` suffix.
    pub(super) fn attach_forked_subagent(
        &self,
        source_meta: &SubagentMeta,
        next_id: &str,
    ) -> Result<SessionView, String> {
        {
            let mut state = lock(&self.state);
            let base_name = strip_fork_agent_suffix(&source_meta.agent_name);
            let fork_base = format!(
                "{}_fork",
                base_name.chars().take(52).collect::<String>()
            );
            let next_name = unique_subagent_name(
                &state,
                &source_meta.origin_parent_session_id,
                &fork_base,
                Some(next_id),
            );
            let view = state.sessions.get_mut(next_id).ok_or("分叉会话不存在")?;
            view.binding.subagent = Some(SubagentMeta {
                origin_parent_session_id: source_meta.origin_parent_session_id.clone(),
                root_session_id: source_meta.root_session_id.clone(),
                depth: source_meta.depth,
                agent_name: next_name,
                agent_role: source_meta.agent_role.clone(),
                run_seq: 0,
                completed_seq: 0,
                delivered_seq: 0,
                pending_summary: None,
                last_request_id: None,
                last_outcome: None,
                max_cost_usd: source_meta.max_cost_usd,
                promoted: source_meta.promoted,
                adopted: source_meta.adopted,
                trace_id: source_meta.trace_id.clone(),
            });
            state.dirty.insert(next_id.to_string());
            state.global_dirty = true;
        }
        self.persist(next_id)?;
        self.view(next_id)
    }
}
