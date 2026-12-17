use super::super::{bridge::lock, coordinator::Host, driver, protocol::Message};
use serde_json::{json, Value};

pub(super) struct Query {
    pub target: String,
    action: Action,
    offset: usize,
    limit: usize,
}

enum Action {
    Info,
    Tail,
    Search(String),
    Read(String),
}

impl Query {
    pub(super) fn parse(args: &[String]) -> Result<Self, String> {
        let usage = "参数无效，请运行 session help";
        let [op, target, rest @ ..] = args else { return Err(usage.into()) };
        let target = target.strip_prefix("codev://session/").unwrap_or(target);
        if !super::valid_id(target) { return Err("无效的线程标识".into()); }
        let (action, opts) = match (op.as_str(), rest) {
            ("info", []) => (Action::Info, rest),
            ("tail", _) => (Action::Tail, rest),
            ("search", [q, options @ ..]) if !q.trim().is_empty() && q.len() <= 512 =>
                (Action::Search(q.to_lowercase()), options),
            ("read", [flag, id, options @ ..]) if flag == "--around" =>
                (Action::Read(id.clone()), options),
            _ => return Err(usage.into()),
        };
        let mut offset = 0;
        let mut limit = if matches!(action, Action::Read(_)) { 3 } else { 10 };
        let mut options = opts.iter();
        while let Some(flag) = options.next() {
            let n: usize = options.next().ok_or(usage)?.parse().map_err(|_| usage)?;
            match (flag.as_str(), &action) {
                ("--context", Action::Read(_)) if n <= 10 => limit = n,
                ("--limit", Action::Search(_) | Action::Tail) if (1..=20).contains(&n) => limit = n,
                ("--offset", Action::Search(_) | Action::Read(_)) => offset = n,
                _ => return Err(usage.into()),
            }
        }
        Ok(Self { target: target.to_owned(), action, offset, limit })
    }

    pub(super) fn run(self, host: &Host, source: &str) -> Result<Value, String> {
        let (binding, cwd) = host.reference_target(source, &self.target)?;
        let mut result = json!({
            "sessionId": binding.id, "title": binding.title,
            "harness": binding.harness_id, "workspaceId": binding.workspace_id,
        });
        if matches!(self.action, Action::Info) { return Ok(result); }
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
        if messages.is_empty() { return Err("该线程暂无可读取的对话正文".into()); }
        for m in &mut messages {
            if m.role == "user" {
                m.text.truncate(super::body(&m.text).len());
            }
        }
        let rows: Vec<Value> = match self.action {
            Action::Info => unreachable!(),
            Action::Tail => messages[messages.len().saturating_sub(self.limit)..].iter()
                .map(|m| excerpt(m, 0, 2000)).collect(),
            Action::Search(needle) => {
                let mut hits = messages.iter().rev().filter_map(|m| {
                    let lower = m.text.to_lowercase();
                    let index = lower.find(&needle)?;
                    let start = lower[..index].chars().count().saturating_sub(120);
                    Some(excerpt(m, start, 640))
                }).skip(self.offset);
                let page = hits.by_ref().take(self.limit).collect();
                result["hasMore"] = json!(hits.next().is_some());
                page
            }
            Action::Read(id) => {
                let center = messages.iter().position(|m| m.id == id).ok_or("找不到消息，请重新搜索")?;
                let start = center.saturating_sub(self.limit);
                let end = (center + self.limit + 1).min(messages.len());
                messages[start..end].iter().map(|m| {
                    if m.id == id { excerpt(m, self.offset, 8000) } else { excerpt(m, 0, 2000) }
                }).collect()
            }
        };
        result["messages"] = Value::Array(rows);
        Ok(result)
    }
}

fn visible(m: &Message) -> bool {
    m.kind == "message" && matches!(m.role.as_str(), "user" | "assistant")
        && !m.text.trim().is_empty() && !m.streaming && !m.is_error
        && (m.role != "user" || super::super::native_history::is_user_text(m.text.trim_start()))
        && !matches!(m.raw_kind.as_str(), "pending_steer" | "pending_user_echo")
}

fn excerpt(m: &Message, offset: usize, limit: usize) -> Value {
    let mut chars = m.text.chars().skip(offset);
    let text: String = chars.by_ref().take(limit).collect();
    json!({"id": m.id, "role": m.role, "text": text, "offset": offset,
        "hasMore": chars.next().is_some(), "createdAt": m.created_at})
}
