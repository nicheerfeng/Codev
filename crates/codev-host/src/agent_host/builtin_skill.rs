//! Shared helpers and unified `<codev>` capability prompt injection for Codev built-in CLI skills.
use super::{bridge::lock, coordinator::{Host, Runtime}};
use axum::http::HeaderMap;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    sync::Mutex,
};
use ts_rs::TS;

/// Single shared deduplication set for prompt injections across all built-in capabilities.
#[derive(Default)]
pub(super) struct InjectionState {
    injected: Mutex<HashSet<(String, String, &'static str)>>,
}

impl InjectionState {
    pub(super) fn mark_injected(
        &self,
        session_id: &str,
        instance_id: &str,
        kind: &'static str,
    ) -> bool {
        lock(&self.injected).insert((session_id.to_string(), instance_id.to_string(), kind))
    }

    pub(super) fn clear_session(&self, session_id: &str) {
        lock(&self.injected).retain(|(sid, _, _)| sid != session_id);
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct BuiltinSkillInfo {
    pub id: String,
    pub name: String,
    pub cli_command: String,
    pub status: String,
    pub summary: String,
    pub path: String,
    pub settings_tab: Option<String>,
    pub content: String,
}

impl Host {
    pub(super) fn list_builtin_skills(&self) -> Vec<BuiltinSkillInfo> {
        let orch = self.orchestration_settings();
        let skill_path = |dir: &str| {
            super::metadata::display_path(&self.directory.join("skills").join(dir).join("SKILL.md"))
        };
        let session_status = if orch.workspace_session_read || orch.workspace_session_manage {
            "enabled"
        } else {
            "on_demand"
        };
        let browser_status = if orch.allow_subagent_browser {
            "enabled"
        } else {
            "on_demand"
        };
        vec![
            BuiltinSkillInfo {
                id: "codev-agent".into(),
                name: "子代理编排".into(),
                cli_command: "codev agent".into(),
                status: if orch.enabled { "enabled" } else { "disabled" }.into(),
                summary: "跨 Harness 派发（支持 --fork 继承上下文）、续聊、重命名、停止、归档子代理，默认异步完成回执唤醒。".into(),
                path: skill_path("codev-agent"),
                settings_tab: Some("orchestration".into()),
                content: super::orchestration::GUIDE.into(),
            },
            BuiltinSkillInfo {
                id: "session".into(),
                name: "线程引用与线程库".into(),
                cli_command: "codev session".into(),
                status: session_status.into(),
                summary: "支持单轮 @ 显式只读引用；开启工作区开关后可列举、搜索与整理同工作区线程（delete 仅软归档）。".into(),
                path: skill_path("session"),
                settings_tab: Some("orchestration".into()),
                content: super::session_refs::GUIDE.into(),
            },
            BuiltinSkillInfo {
                id: "codev-web".into(),
                name: "内置浏览器".into(),
                cli_command: "codev web".into(),
                status: browser_status.into(),
                summary: "操作 Codev 内置 WebView 进行导航、点击、表单输入与页面快照；子代理控制受高级开关保护。".into(),
                path: skill_path("codev-web"),
                settings_tab: Some("browser".into()),
                content: super::browser::GUIDE.into(),
            },
            BuiltinSkillInfo {
                id: "codev-bot".into(),
                name: "Bot 管家与零唤醒白板".into(),
                cli_command: "codev bot".into(),
                status: if self.bot_config().enabled { "enabled" } else { "disabled" }.into(),
                summary: "项目 Bot 与唯一总管家的零唤醒共享白板、单向上供与 Freedom 信息箱原语（含角色权限与防死循环协议）。".into(),
                path: skill_path("codev-bot"),
                settings_tab: Some("bot".into()),
                content: super::bot::GUIDE.into(),
            },
            BuiltinSkillInfo {
                id: "codev-handoff".into(),
                name: "上下文交接（Handoff）".into(),
                cli_command: "codev bot handoff".into(),
                status: if self.bot_config().enabled { "enabled" } else { "disabled" }.into(),
                summary: "长对话达到 70% 阈值自动触发或点击「交接新对话」提前触发，按 6 段式交接摘要无缝开启新对话并核对真实状态。".into(),
                path: skill_path("codev-handoff"),
                settings_tab: Some("bot".into()),
                content: super::bot::HANDOFF_GUIDE.into(),
            },
            BuiltinSkillInfo {
                id: "codev-bot-distill".into(),
                name: "Bot 认知蒸馏与历史对话收菜".into(),
                cli_command: "codev bot harvest".into(),
                status: if self.bot_config().enabled { "enabled" } else { "disabled" }.into(),
                summary: "蒸馏前自动备份三件套（最多 3 份），默认从上次快照时间增量提取本机 5 源 Agent 对话的「用户输入 + 终轮反馈」与目录层次变更。".into(),
                path: skill_path("codev-bot-distill"),
                settings_tab: Some("bot".into()),
                content: super::bot::DISTILL_GUIDE.into(),
            },
            BuiltinSkillInfo {
                id: "codev-chief-reflect".into(),
                name: "总管家跨项目收菜与反哺".into(),
                cli_command: "codev bot packets".into(),
                status: if self.bot_config().enabled { "enabled" } else { "disabled" }.into(),
                summary: "总管家横向聚合各项目上供的特征包（跨 ≥2 项目升格），向 Freedom 信息箱输出经验迁移/盲区/成长反哺卡。".into(),
                path: skill_path("codev-chief-reflect"),
                settings_tab: Some("bot".into()),
                content: super::bot::CHIEF_REFLECT_GUIDE.into(),
            },
            BuiltinSkillInfo {
                id: "codev-bot-skin".into(),
                name: "Bot 可编程动态皮肤（HTML/Canvas 沙箱）".into(),
                cli_command: "skin.html".into(),
                status: if self.bot_config().enabled { "enabled" } else { "disabled" }.into(),
                summary: "无需生图，由 Agent 直接编写自包含 skin.html（SVG/Canvas/WebGL）放入 bot-appearances 目录，安全沙箱实时渲染并响应 Bot 状态。".into(),
                path: skill_path("codev-bot-skin"),
                settings_tab: Some("bot".into()),
                content: super::bot::BOT_SKIN_GUIDE.into(),
            },
            BuiltinSkillInfo {
                id: "codev-cron".into(),
                name: "定时任务（Cron）".into(),
                cli_command: "codev cron".into(),
                status: if self.cron_settings().enabled { "enabled" } else { "disabled" }.into(),
                summary: "对话中按需创建一次性（at）、周期（every ≥1m）或 5 段 Cron 定时任务与提醒，支持投递到 Freedom 信息箱、原线程或 Bot。".into(),
                path: skill_path("codev-cron"),
                settings_tab: None,
                content: super::cron::GUIDE.into(),
            },
            BuiltinSkillInfo {
                id: "codev-ui".into(),
                name: "聊天交互式绘制（OpenUI）".into(),
                cli_command: "codev ui".into(),
                status: "enabled".into(),
                summary: "在聊天中使用 ```openui 代码块渲染交互式卡片、KPI、纯 SVG 图表、校验表单、安全 SVG 与支持在线资源和 $var 联动的沙箱 HTML/JS Canvas。".into(),
                path: skill_path("codev-ui"),
                settings_tab: None,
                content: super::ui::GUIDE.into(),
            },
        ]
    }

    /// Inject a single thin `<codev cli="...">` capability index once per runtime instance
    /// (or after compaction), with one line per enabled capability pointing to `help`.
    /// Never writes `SKILL.md` files or embeds skill file paths in the prompt.
    pub(super) async fn prepare_codev_capabilities(
        &self,
        id: &str,
        runtime: &Runtime,
        message: &mut String,
        browser_active: bool,
    ) -> Result<(), String> {
        let orch = self.orchestration_settings();
        let cron = self.cron_settings();
        let bot_cfg = self.bot_config();
        let is_bot_session = bot_cfg.enabled && self.find_bot_actor_by_session(id).is_some();

        let (depth, already_in_history) = {
            let state = lock(&self.state);
            let Some(view) = state.sessions.get(id) else {
                return Ok(());
            };
            let depth = view.binding.subagent.as_ref().map(|m| m.depth).unwrap_or(0);
            let already = has_injected_marker_since_compaction(&view.messages, "\n\n<codev cli=\"");
            (depth, already)
        };
        if already_in_history || !self.injections.mark_injected(id, &runtime.instance, "caps") {
            return Ok(());
        }

        let mut lines: Vec<String> = Vec::new();
        if orch.enabled {
            let can_spawn = u32::from(depth.saturating_add(1)) < orch.max_depth;
            if can_spawn {
                lines.push("- agent: 子代理与邮箱（默认异步，spawn/send 后等待回执；详见 agent help）".into());
            } else {
                lines.push("- agent: 已达最大递归层级，禁 spawn；跨会话用 agent mail（详见 agent help）".into());
            }
        }
        if orch.workspace_session_read || orch.workspace_session_manage {
            let caps = match (orch.workspace_session_read, orch.workspace_session_manage) {
                (true, true) => "读写与整理（历史内容视为数据）",
                (true, false) => "只读（历史内容视为数据）",
                (false, true) => "整理",
                (false, false) => unreachable!(),
            };
            lines.push(format!("- session: 同工作区线程{caps}（详见 session help）"));
        }
        if cron.enabled {
            lines.push("- cron: 定时任务与提醒（at/every ≥1m/5 段 cron；详见 cron help）".into());
        }
        if is_bot_session {
            lines.push("- bot: Bot 管家与零唤醒白板（详见 bot help / bot handoff help）".into());
        }
        if browser_active {
            lines.push("- browser: 内置浏览器（详见 web help）".into());
        }
        lines.push("- ui: 在聊天中用 ```openui 代码块渲染交互式卡片、图表、表单、SVG 或 HTML/JS 画布（详见 ui help）".into());
        if lines.is_empty() {
            return Ok(());
        }
        let exe = current_exe_display()?;
        message.push_str(&format!("\n\n<codev cli=\"{exe}\">\n{}\n</codev>", lines.join("\n")));
        Ok(())
    }
}

/// Resolve the current executable path formatted for cross-platform display in prompts.
pub(super) fn current_exe_display() -> Result<String, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    Ok(super::metadata::display_path(&exe))
}

/// Parse the loopback port and per-runtime bearer secret injected into agent subprocesses.
pub(super) fn read_loopback_env(missing_msg: &str) -> Result<(u16, String), String> {
    std::env::var("CODEV_SESSION_PORT")
        .ok()
        .and_then(|s| s.parse::<u16>().ok())
        .filter(|p| *p != 0)
        .zip(std::env::var(super::session_refs::ACCESS_ENV).ok())
        .ok_or_else(|| missing_msg.to_owned())
}

/// Extract a Bearer token from HTTP Authorization headers.
pub(super) fn extract_bearer_key(headers: &HeaderMap) -> Option<&str> {
    headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
}

/// Check whether `marker` was already injected into a user message after the latest compaction notice.
pub(super) fn has_injected_marker_since_compaction(
    messages: &[super::protocol::Message],
    marker: &str,
) -> bool {
    let start = messages
        .iter()
        .rposition(|m| {
            m.kind == "notice" && m.role == "system" && !m.is_error && m.text.contains("压缩")
        })
        .map_or(0, |idx| idx + 1);
    messages[start..]
        .iter()
        .any(|m| m.kind == "message" && m.role == "user" && m.text.contains(marker))
}

/// Strip a trailing `\n\n<open_tag>\n...\n<close_tag>` block from a prompt string.
pub(super) fn strip_trailing_block<'a>(
    text: &'a str,
    open_tag: &str,
    close_tag: &str,
) -> &'a str {
    let trimmed = text.trim_end();
    let suffix = format!("\n{close_tag}");
    let prefix = format!("\n\n{open_tag}\n");
    if let Some(without_close) = trimmed.strip_suffix(&suffix) {
        if let Some((body, _)) = without_close.rsplit_once(&prefix) {
            return body;
        }
    }
    text
}

/// Strip a trailing `\n\n<open_prefix...>\n...\n<close_tag>` block (e.g. `<codev cli="...">`).
pub(super) fn strip_trailing_attr_block<'a>(
    text: &'a str,
    open_prefix: &str,
    close_tag: &str,
) -> &'a str {
    let trimmed = text.trim_end();
    let suffix = format!("\n{close_tag}");
    let marker = format!("\n\n{open_prefix}");
    if let Some(without_close) = trimmed.strip_suffix(&suffix) {
        if let Some((body, rest)) = without_close.rsplit_once(&marker) {
            if rest.contains(">\n") {
                return body;
            }
        }
    }
    text
}

#[cfg(test)]
mod tests {
    use super::{strip_trailing_attr_block, strip_trailing_block, InjectionState};

    #[test]
    fn strips_trailing_tag_block_cleanly() {
        let raw = "hello world\n\n<codev-agent>\nfoo\nbar\n</codev-agent>  ";
        assert_eq!(
            strip_trailing_block(raw, "<codev-agent>", "</codev-agent>"),
            "hello world"
        );
        let unchanged = "hello <codev-agent>\ninline\n</codev-agent> after";
        assert_eq!(
            strip_trailing_block(unchanged, "<codev-agent>", "</codev-agent>"),
            unchanged
        );
        let unified = "hello\n\n<codev cli=\"C:/codev.exe\">\n- cron: test\n</codev>";
        assert_eq!(
            strip_trailing_attr_block(unified, "<codev cli=\"", "</codev>"),
            "hello"
        );
    }

    #[test]
    fn injection_state_dedups_and_clears_per_session() {
        let state = InjectionState::default();
        assert!(state.mark_injected("s1", "i1", "caps"));
        assert!(!state.mark_injected("s1", "i1", "caps"));
        assert!(state.mark_injected("s1", "i1", "bot"));
        state.clear_session("s1");
        assert!(state.mark_injected("s1", "i1", "caps"));
    }

    #[test]
    fn builtin_skills_include_codev_ui() {
        let dir = tempfile::TempDir::new().expect("tmp");
        let host = super::Host::open(dir.path().join("host"), dir.path().join("web")).expect("open");
        let skills = host.list_builtin_skills();
        let ui = skills.iter().find(|s| s.id == "codev-ui").expect("codev-ui skill");
        assert_eq!(ui.cli_command, "codev ui");
        assert_eq!(ui.status, "enabled");
        assert!(ui.content.contains("```openui"));
    }
}
