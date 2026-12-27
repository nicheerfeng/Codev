//! Prompt synthesis, custody formatting, and deterministic 6-section fallback summaries for Bot handoff.
use crate::agent_host::{
    protocol::Message,
    session_refs,
};
use codev_db::bot::BotActorRow;
use serde::{Deserialize, Serialize};

const HANDOFF_REQUEST_OPEN_TAG: &str = "<codev-bot-handoff-request>";
const HANDOFF_REQUEST_CLOSE_TAG: &str = "</codev-bot-handoff-request>";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(in crate::agent_host) enum HandoffTrigger {
    Manual,
    Auto,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct HandoffCustody {
    pub subagents: Vec<SubagentCustody>,
    pub open_inbox: Vec<InboxCustody>,
    pub migrated_queue_count: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SubagentCustody {
    pub session_id: String,
    pub name: String,
    pub state: String,
    pub last_outcome: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct InboxCustody {
    pub id: String,
    pub severity: String,
    pub title: String,
}

pub(super) fn strip_bot_tags_for_excerpt(raw: &str) -> String {
    let mut current = session_refs::display_body(raw).trim().to_string();
    loop {
        let trimmed = current.trim_end();
        if trimmed.ends_with("</codev-bot>") {
            if let Some(idx) = trimmed.rfind("<codev-bot ") {
                current = trimmed[..idx].trim().to_string();
                continue;
            }
        }
        if trimmed.ends_with("</codev-bot-turn>") {
            if let Some(idx) = trimmed.rfind("<codev-bot-turn") {
                current = trimmed[..idx].trim().to_string();
                continue;
            }
        }
        if trimmed.ends_with(HANDOFF_REQUEST_CLOSE_TAG) {
            if let Some(idx) = trimmed.rfind(HANDOFF_REQUEST_OPEN_TAG) {
                current = trimmed[..idx].trim().to_string();
                continue;
            }
        }
        break;
    }
    current.trim().to_string()
}

pub(super) fn build_handoff_prompt(
    actor: &BotActorRow,
    custody: &HandoffCustody,
    trigger: HandoffTrigger,
) -> String {
    let reason = match trigger {
        HandoffTrigger::Auto => "当前对话上下文已接近阈值，即将自动开启新对话。",
        HandoffTrigger::Manual => "用户发起了交接，即将开启新对话继续协作。",
    };
    let mut custody_hint = String::new();
    if !custody.subagents.is_empty() {
        custody_hint.push_str("\n当前直属子代理状态（宿主记录）：\n");
        for s in &custody.subagents {
            custody_hint.push_str(&format!(
                "- {} (sessionId: {}, state: {}{})\n",
                s.name,
                s.session_id,
                s.state,
                s.last_outcome
                    .as_deref()
                    .map(|o| format!(", outcome: {o}"))
                    .unwrap_or_default()
            ));
        }
    }
    if !custody.open_inbox.is_empty() {
        custody_hint.push_str("\n未结 Freedom 信息箱事项：\n");
        for item in &custody.open_inbox {
            custody_hint.push_str(&format!("- [{}] {} ({})\n", item.severity, item.title, item.id));
        }
    }
    format!(
        "{HANDOFF_REQUEST_OPEN_TAG}\n{reason}\n请为下一段新对话（{name}）生成一份精炼、准确、可直接承接工作的交接摘要。\n必须严格按以下 6 个标题输出，只写你在本对话中亲眼确认的事实、绝对文件路径、命令与结论，禁止猜测或补充未验证细节；若存在互相矛盾或未核验的结论，直接并行列在「不确定范围 / 未核验项」中，禁止自行选边或强行圆场：\n\n## 当前目标与最近讨论\n## 已拍板决策\n## 已完成或废弃事项\n## 待办与阻塞项\n## 长期规则与用户偏好\n## 不确定范围 / 未核验项\n{custody_hint}\n要求：不要再派发子代理、修改代码或执行破坏性操作；直接把这份 6 段 Markdown 摘要作为回复输出即可（总长控制在 3000 字以内）。\n{HANDOFF_REQUEST_CLOSE_TAG}",
        name = actor.display_name,
    )
}

pub(super) fn build_deterministic_fallback_summary(
    messages: &[Message],
    custody: &HandoffCustody,
    fallback_reason: &str,
) -> String {
    let mut turns: Vec<(String, String)> = Vec::new();
    for msg in messages {
        if msg.kind != "message" {
            continue;
        }
        let clean = strip_bot_tags_for_excerpt(&msg.text);
        if clean.is_empty() {
            continue;
        }
        let who = if msg.role == "user" { "用户" } else { "助手" };
        let clipped: String = clean.chars().take(360).collect();
        turns.push((who.to_string(), clipped));
    }
    let recent: Vec<(String, String)> = turns
        .into_iter()
        .rev()
        .take(6)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();

    let mut out = String::from("## 当前目标与最近讨论\n");
    if recent.is_empty() {
        out.push_str("- 上一段对话尚无有效正文记录。\n");
    } else {
        for (who, text) in &recent {
            let one_line = text.replace('\n', " ");
            out.push_str(&format!("- **{who}**：{one_line}\n"));
        }
    }
    out.push_str("\n## 已拍板决策\n- 请结合上方最近讨论与仓库当前真实状态核对。\n");
    out.push_str("\n## 已完成或废弃事项\n- 请查看旧对话完整记录确认细节。\n");
    out.push_str("\n## 待办与阻塞项\n");
    if custody.subagents.is_empty()
        && custody.open_inbox.is_empty()
        && custody.migrated_queue_count == 0
    {
        out.push_str("- 暂无宿主登记的在途子代理或待拍板项。\n");
    } else {
        for s in &custody.subagents {
            out.push_str(&format!(
                "- 子代理 `{}`（`{}`, state: `{}`{}）\n",
                s.name,
                s.session_id,
                s.state,
                s.last_outcome
                    .as_deref()
                    .map(|o| format!(", outcome: `{o}`"))
                    .unwrap_or_default()
            ));
        }
        for item in &custody.open_inbox {
            out.push_str(&format!("- 信息箱待处理：[{}] {}\n", item.severity, item.title));
        }
        if custody.migrated_queue_count > 0 {
            out.push_str(&format!(
                "- 已将旧对话的 {} 条排队消息迁移到本对话。\n",
                custody.migrated_queue_count
            ));
        }
    }
    out.push_str(
        "\n## 长期规则与用户偏好\n- 如需长期生效，请以 `SOUL.md` / `MEMORY.md` 与项目 `AGENTS.md` 为准。\n",
    );
    out.push_str(&format!(
        "\n## 不确定范围 / 未核验项\n- {fallback_reason}；继续工作前请先核对真实文件、`git status` 与子代理状态。\n"
    ));
    out
}

pub(super) fn append_custody_section(summary: &mut String, custody: &HandoffCustody) {
    if custody.subagents.is_empty()
        && custody.open_inbox.is_empty()
        && custody.migrated_queue_count == 0
    {
        return;
    }
    if summary.contains("## 宿主托管状态") {
        return;
    }
    summary.push_str("\n\n## 宿主托管状态（自动附加）\n");
    for s in &custody.subagents {
        summary.push_str(&format!(
            "- 子代理 `{}`：sessionId=`{}`，state=`{}`{}\n",
            s.name,
            s.session_id,
            s.state,
            s.last_outcome
                .as_deref()
                .map(|o| format!("，outcome=`{o}`"))
                .unwrap_or_default()
        ));
    }
    for item in &custody.open_inbox {
        summary.push_str(&format!(
            "- 未结信息箱：[{}] {}（`{}`）\n",
            item.severity, item.title, item.id
        ));
    }
    if custody.migrated_queue_count > 0 {
        summary.push_str(&format!(
            "- 已自动迁移排队消息：{} 条\n",
            custody.migrated_queue_count
        ));
    }
}
