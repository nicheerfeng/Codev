use super::super::{bridge::lock, coordinator::Host, driver, protocol::Message};
use serde_json::{json, Value};
use std::sync::Arc;

pub(super) struct Query {
    pub action: Action,
    offset: usize,
    limit: usize,
}

pub(super) enum Action {
    Info { target: String },
    Tail { target: String },
    Search { target: String, needle: String },
    Read { target: String, message_id: String },
    List { include_archived: bool, harness: Option<String> },
    Rename { target: String, name: String, role: Option<String> },
    Archive { target: String, unarchive: bool },
    Pin { target: String, unpin: bool },
    Attach {
        target: String,
        parent: Option<String>,
        name: Option<String>,
        role: Option<String>,
    },
    Detach { target: String },
    Delete { target: String },
}

fn clean_id(raw: &str) -> Result<String, String> {
    let id = raw.strip_prefix("codev://session/").unwrap_or(raw);
    if !super::valid_id(id) {
        return Err("无效的线程标识".into());
    }
    Ok(id.to_owned())
}

impl Query {
    pub(super) fn target(&self) -> Option<&str> {
        match &self.action {
            Action::Info { target }
            | Action::Tail { target }
            | Action::Search { target, .. }
            | Action::Read { target, .. }
            | Action::Rename { target, .. }
            | Action::Archive { target, .. }
            | Action::Pin { target, .. }
            | Action::Attach { target, .. }
            | Action::Detach { target }
            | Action::Delete { target } => Some(target.as_str()),
            Action::List { .. } => None,
        }
    }

    pub(super) fn is_list(&self) -> bool {
        matches!(self.action, Action::List { .. })
    }

    pub(super) fn requires_manage(&self) -> bool {
        matches!(
            self.action,
            Action::Rename { .. }
                | Action::Archive { .. }
                | Action::Pin { .. }
                | Action::Attach { .. }
                | Action::Detach { .. }
                | Action::Delete { .. }
        )
    }

    pub(super) fn parse(args: &[String]) -> Result<Self, String> {
        let usage = "参数无效，请运行 session help";
        let Some((op, rest)) = args.split_first() else {
            return Err(usage.into());
        };
        let mut offset = 0;
        let mut limit = 10;
        let action = match op.as_str() {
            "list" => {
                let mut include_archived = false;
                let mut harness = None;
                limit = 50;
                let mut i = 0;
                while i < rest.len() {
                    match rest[i].as_str() {
                        "--include-archived" | "--all" => include_archived = true,
                        "--harness" => {
                            i += 1;
                            harness = Some(rest.get(i).ok_or(usage)?.clone());
                        }
                        "--limit" => {
                            i += 1;
                            let n: usize = rest.get(i).ok_or(usage)?.parse().map_err(|_| usage)?;
                            limit = n.clamp(1, 200);
                        }
                        _ => return Err(usage.into()),
                    }
                    i += 1;
                }
                Action::List {
                    include_archived,
                    harness,
                }
            }
            "info" => {
                let [raw_target] = rest else {
                    return Err(usage.into());
                };
                Action::Info {
                    target: clean_id(raw_target)?,
                }
            }
            "tail" => {
                let [raw_target, opts @ ..] = rest else {
                    return Err(usage.into());
                };
                let target = clean_id(raw_target)?;
                let mut it = opts.iter();
                while let Some(flag) = it.next() {
                    let n: usize = it.next().ok_or(usage)?.parse().map_err(|_| usage)?;
                    if flag == "--limit" && (1..=20).contains(&n) {
                        limit = n;
                    } else {
                        return Err(usage.into());
                    }
                }
                Action::Tail { target }
            }
            "search" => {
                let [raw_target, q, opts @ ..] = rest else {
                    return Err(usage.into());
                };
                if q.trim().is_empty() || q.len() > 512 {
                    return Err(usage.into());
                }
                let target = clean_id(raw_target)?;
                let mut it = opts.iter();
                while let Some(flag) = it.next() {
                    let n: usize = it.next().ok_or(usage)?.parse().map_err(|_| usage)?;
                    match flag.as_str() {
                        "--limit" if (1..=20).contains(&n) => limit = n,
                        "--offset" => offset = n,
                        _ => return Err(usage.into()),
                    }
                }
                Action::Search {
                    target,
                    needle: q.to_lowercase(),
                }
            }
            "read" => {
                let [raw_target, flag, id, opts @ ..] = rest else {
                    return Err(usage.into());
                };
                if flag != "--around" {
                    return Err(usage.into());
                }
                let target = clean_id(raw_target)?;
                limit = 3;
                let mut it = opts.iter();
                while let Some(opt_flag) = it.next() {
                    let n: usize = it.next().ok_or(usage)?.parse().map_err(|_| usage)?;
                    match opt_flag.as_str() {
                        "--context" if n <= 10 => limit = n,
                        "--offset" => offset = n,
                        _ => return Err(usage.into()),
                    }
                }
                Action::Read {
                    target,
                    message_id: id.clone(),
                }
            }
            "rename" => {
                let [raw_target, opts @ ..] = rest else {
                    return Err(usage.into());
                };
                let target = clean_id(raw_target)?;
                let mut name = None;
                let mut role = None;
                let mut i = 0;
                while i < opts.len() {
                    match opts[i].as_str() {
                        "--name" => {
                            i += 1;
                            name = Some(opts.get(i).ok_or(usage)?.clone());
                        }
                        "--role" => {
                            i += 1;
                            role = Some(opts.get(i).ok_or(usage)?.clone());
                        }
                        other if !other.starts_with("--") && name.is_none() => {
                            name = Some(other.to_string());
                        }
                        _ => return Err(usage.into()),
                    }
                    i += 1;
                }
                let name = name
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .ok_or("rename 必须提供新的名称（--name 或位置参数）")?;
                Action::Rename { target, name, role }
            }
            "archive" => {
                let [raw_target, opts @ ..] = rest else {
                    return Err(usage.into());
                };
                let target = clean_id(raw_target)?;
                let mut unarchive = false;
                for flag in opts {
                    if flag == "--unarchive" {
                        unarchive = true;
                    } else {
                        return Err(usage.into());
                    }
                }
                Action::Archive { target, unarchive }
            }
            "pin" => {
                let [raw_target, opts @ ..] = rest else {
                    return Err(usage.into());
                };
                let target = clean_id(raw_target)?;
                let mut unpin = false;
                for flag in opts {
                    if flag == "--unpin" {
                        unpin = true;
                    } else {
                        return Err(usage.into());
                    }
                }
                Action::Pin { target, unpin }
            }
            "attach" => {
                let [raw_target, opts @ ..] = rest else {
                    return Err(usage.into());
                };
                let target = clean_id(raw_target)?;
                let mut parent = None;
                let mut name = None;
                let mut role = None;
                let mut i = 0;
                while i < opts.len() {
                    match opts[i].as_str() {
                        "--parent" => {
                            i += 1;
                            parent = Some(clean_id(opts.get(i).ok_or(usage)?)?);
                        }
                        "--name" => {
                            i += 1;
                            name = Some(opts.get(i).ok_or(usage)?.clone());
                        }
                        "--role" => {
                            i += 1;
                            role = Some(opts.get(i).ok_or(usage)?.clone());
                        }
                        _ => return Err(usage.into()),
                    }
                    i += 1;
                }
                Action::Attach {
                    target,
                    parent,
                    name,
                    role,
                }
            }
            "detach" => {
                let [raw_target] = rest else {
                    return Err(usage.into());
                };
                Action::Detach {
                    target: clean_id(raw_target)?,
                }
            }
            "delete" => {
                let [raw_target] = rest else {
                    return Err(usage.into());
                };
                Action::Delete {
                    target: clean_id(raw_target)?,
                }
            }
            _ => return Err(usage.into()),
        };
        Ok(Self {
            action,
            offset,
            limit,
        })
    }

    pub(super) fn run_list(self, host: &Host, source: &str) -> Result<Value, String> {
        let Action::List {
            include_archived,
            harness,
        } = self.action
        else {
            return Err("内部错误：非 list 请求".into());
        };
        let state = lock(&host.state);
        let caller_ws = state
            .sessions
            .get(source)
            .ok_or("发起会话不存在")?
            .binding
            .workspace_id
            .clone();
        let mut items: Vec<(u64, Value)> = state
            .sessions
            .values()
            .filter(|v| {
                v.binding.workspace_id == caller_ws
                    && !v.binding.temporary
                    && v.binding.tmp_fork.is_none()
                    && (include_archived || !v.binding.archived)
                    && harness
                        .as_deref()
                        .is_none_or(|h| v.binding.harness_id == h)
            })
            .map(|v| {
                let sub = v.binding.subagent.as_ref().map(|m| {
                    json!({
                        "originParentSessionId": m.origin_parent_session_id,
                        "agentName": m.agent_name,
                        "agentRole": m.agent_role,
                        "adopted": m.adopted,
                        "promoted": m.promoted,
                        "lastOutcome": m.last_outcome,
                    })
                });
                (
                    v.binding.updated_at,
                    json!({
                        "sessionId": v.binding.id,
                        "title": v.binding.title,
                        "harnessId": v.binding.harness_id,
                        "archived": v.binding.archived,
                        "pinned": v.binding.pinned,
                        "busy": v.busy(),
                        "isSelf": v.binding.id == source,
                        "updatedAt": v.binding.updated_at,
                        "subagent": sub,
                    }),
                )
            })
            .collect();
        items.sort_by_key(|b| std::cmp::Reverse(b.0));
        let total = items.len();
        let sessions: Vec<Value> = items.into_iter().take(self.limit).map(|(_, v)| v).collect();
        Ok(json!({
            "workspaceId": caller_ws,
            "total": total,
            "sessions": sessions,
        }))
    }

    pub(super) async fn run_manage(self, host: &Arc<Host>, source: &str) -> Result<Value, String> {
        let caller_ws = {
            let state = lock(&host.state);
            let caller = state.sessions.get(source).ok_or("发起会话不存在")?;
            caller.binding.workspace_id.clone()
        };
        let check_target = |target: &str, allow_self: bool| -> Result<(), String> {
            let state = lock(&host.state);
            let view = state.sessions.get(target).ok_or("目标线程不存在")?;
            if view.binding.temporary || view.binding.tmp_fork.is_some() {
                return Err("不能操作临时空会话".into());
            }
            if view.binding.workspace_id != caller_ws {
                return Err("仅可操作同一工作区内的线程".into());
            }
            if !allow_self && target == source {
                return Err("不能归档或删除当前正在执行的会话".into());
            }
            Ok(())
        };
        match self.action {
            Action::Rename { target, name, role } => {
                check_target(&target, true)?;
                let (view, _) = host.rename_session(&target, &name, role, false).await?;
                Ok(json!({
                    "sessionId": view.binding.id,
                    "title": view.binding.title,
                    "subagent": view.binding.subagent,
                    "renamed": true,
                }))
            }
            Action::Archive { target, unarchive } => {
                check_target(&target, unarchive)?;
                let view = host.archive_session(&target, !unarchive)?;
                Ok(json!({
                    "sessionId": view.binding.id,
                    "archived": view.binding.archived,
                }))
            }
            Action::Pin { target, unpin } => {
                check_target(&target, true)?;
                let view = host.pin_session(&target, Some(!unpin))?;
                Ok(json!({
                    "sessionId": view.binding.id,
                    "pinned": view.binding.pinned,
                }))
            }
            Action::Attach {
                target,
                parent,
                name,
                role,
            } => {
                check_target(&target, false)?;
                let parent_id = parent.unwrap_or_else(|| source.to_string());
                check_target(&parent_id, true)?;
                let view = host.attach_subagent(&target, &parent_id, name.as_deref(), role)?;
                Ok(json!({
                    "sessionId": view.binding.id,
                    "parentSessionId": parent_id,
                    "subagent": view.binding.subagent,
                    "attached": true,
                }))
            }
            Action::Detach { target } => {
                check_target(&target, false)?;
                let (view, detached) = host.detach_or_promote_session(&target)?;
                Ok(json!({
                    "sessionId": view.binding.id,
                    "detached": detached,
                    "promoted": !detached,
                    "subagent": view.binding.subagent,
                }))
            }
            Action::Delete { target } => {
                check_target(&target, false)?;
                let view = host.archive_session(&target, true)?;
                Ok(json!({
                    "sessionId": view.binding.id,
                    "softDeleted": true,
                    "archived": view.binding.archived,
                    "note": "已移入全局已归档；可随时恢复，永久物理删除仅限用户在界面右键确认执行。",
                }))
            }
            _ => Err("内部错误：非管理请求".into()),
        }
    }

    pub(super) fn run(self, host: &Host, source: &str) -> Result<Value, String> {
        let target = self.target().ok_or("缺少目标线程标识")?;
        let allow_ws_read = host.orchestration_settings().workspace_session_read;
        let (binding, cwd) = host.reference_target(source, target, allow_ws_read)?;
        let mut result = json!({
            "sessionId": binding.id,
            "title": binding.title,
            "harness": binding.harness_id,
            "workspaceId": binding.workspace_id,
        });
        if matches!(self.action, Action::Info { .. }) {
            return Ok(result);
        }
        let native = driver::driver_for(&binding.harness_id)
            .transcript(&host.directory, &binding, &cwd)?;
        let mut messages = match native {
            Some(messages) if !messages.is_empty() => {
                result["source"] = json!("native");
                messages
            }
            _ => {
                result["source"] = json!("live-window");
                let state = lock(&host.state);
                let view = state.sessions.get(&binding.id).ok_or("线程已不可用")?;
                view.messages.iter().filter(|m| visible(m)).cloned().collect()
            }
        };
        messages.retain(visible);
        if messages.is_empty() {
            return Err("该线程暂无可读取的对话正文".into());
        }
        for m in &mut messages {
            if m.role == "user" {
                m.text.truncate(super::body(&m.text).len());
            }
        }
        let rows: Vec<Value> = match self.action {
            Action::Info { .. } => unreachable!(),
            Action::Tail { .. } => messages[messages.len().saturating_sub(self.limit)..]
                .iter()
                .map(|m| excerpt(m, 0, 2000))
                .collect(),
            Action::Search { needle, .. } => {
                let mut hits = messages
                    .iter()
                    .rev()
                    .filter_map(|m| {
                        let lower = m.text.to_lowercase();
                        let index = lower.find(&needle)?;
                        let start = lower[..index].chars().count().saturating_sub(120);
                        Some(excerpt(m, start, 640))
                    })
                    .skip(self.offset);
                let page = hits.by_ref().take(self.limit).collect();
                result["hasMore"] = json!(hits.next().is_some());
                page
            }
            Action::Read { message_id, .. } => {
                let center = messages
                    .iter()
                    .position(|m| m.id == message_id)
                    .ok_or("找不到消息，请重新搜索")?;
                let start = center.saturating_sub(self.limit);
                let end = (center + self.limit + 1).min(messages.len());
                messages[start..end]
                    .iter()
                    .map(|m| {
                        if m.id == message_id {
                            excerpt(m, self.offset, 8000)
                        } else {
                            excerpt(m, 0, 2000)
                        }
                    })
                    .collect()
            }
            _ => unreachable!(),
        };
        result["messages"] = Value::Array(rows);
        Ok(result)
    }
}

fn visible(m: &Message) -> bool {
    m.kind == "message"
        && matches!(m.role.as_str(), "user" | "assistant")
        && !m.text.trim().is_empty()
        && !m.streaming
        && !m.is_error
        && (m.role != "user" || super::super::native_history::is_user_text(m.text.trim_start()))
        && !matches!(m.raw_kind.as_str(), "pending_steer" | "pending_user_echo")
}

fn excerpt(m: &Message, offset: usize, limit: usize) -> Value {
    let mut chars = m.text.chars().skip(offset);
    let text: String = chars.by_ref().take(limit).collect();
    json!({
        "id": m.id,
        "role": m.role,
        "text": text,
        "offset": offset,
        "hasMore": chars.next().is_some(),
        "createdAt": m.created_at,
    })
}
