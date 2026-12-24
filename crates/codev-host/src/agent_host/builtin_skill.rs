//! Shared helpers for Codev built-in CLI skills (`session`, `web`, `agent`).
use super::coordinator::Host;
use axum::http::HeaderMap;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use ts_rs::TS;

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
                cli_command: "codev browser".into(),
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
        ]
    }
}

/// Materialize an embedded `SKILL.md` under `<base_dir>/skills/<skill_dir_name>/SKILL.md`
/// only when missing or content changed.
pub(super) async fn ensure_skill_file(
    base_dir: &Path,
    skill_dir_name: &str,
    guide: &str,
) -> Result<PathBuf, String> {
    let path = base_dir
        .join("skills")
        .join(skill_dir_name)
        .join("SKILL.md");
    if tokio::fs::read_to_string(&path).await.ok().as_deref() != Some(guide) {
        if let Some(parent) = path.parent() {
            tokio::fs::create_dir_all(parent)
                .await
                .map_err(|e| e.to_string())?;
        }
        tokio::fs::write(&path, guide)
            .await
            .map_err(|e| e.to_string())?;
    }
    Ok(path)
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

#[cfg(test)]
mod tests {
    use super::strip_trailing_block;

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
    }
}
