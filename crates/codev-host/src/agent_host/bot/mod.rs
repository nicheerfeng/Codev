//! Host-authoritative Bot steward control plane (`agent_actors`, `bot_blackboard`, `freedom_inbox`).
mod cli;
mod commands;
mod dispatch;
mod envelope;
pub(super) mod handoff;
mod handoff_summary;
mod harvest;
pub(super) mod snapshots;

pub use cli::run_bot_cli;
pub(super) use dispatch::routes;

use super::{
    bridge::lock,
    builtin_skill,
    coordinator::{Host, Runtime},
    protocol::{new_id, now_ms},
};
use codev_db::{
    bot::{self, BlackboardRow, BotActorRow, FreedomInboxRow},
    schedules::{self, SchedulePolicy, ScheduleRow},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tokio::sync::Notify;

pub(super) const ROUTE: &str = "/v1/bot";
pub(super) const GUIDE: &str = include_str!("SKILL.md");
pub(super) const HANDOFF_GUIDE: &str = include_str!("HANDOFF_SKILL.md");
pub(super) const DISTILL_GUIDE: &str = include_str!("skills/DISTILL_SKILL.md");
pub(super) const CHIEF_REFLECT_GUIDE: &str = include_str!("skills/CHIEF_REFLECT_SKILL.md");
pub(super) const BOT_SKIN_GUIDE: &str = include_str!("skills/BOT_SKIN_SKILL.md");
pub(super) const PREFERENCE_KEY: &str = "botSteward";
const PENDING_HANDOFFS_PREF_KEY: &str = "botPendingHandoffs";
pub const CHIEF_ACTOR_ID: &str = "bot:chief";
const MAX_MEMORY_BYTES: usize = 4 * 1024;
const MAX_SOUL_BYTES: usize = 8 * 1024;
const FANOUT_COOLDOWN_MS: u64 = 1_500;

pub(in crate::agent_host) const PRESET_DISTILL_CREATOR: &str = "bot:distill";
pub(in crate::agent_host) const PRESET_HEARTBEAT_CREATOR: &str = "bot:heartbeat";

pub(in crate::agent_host) fn is_protected_preset_creator(created_by: &str) -> bool {
    created_by == PRESET_DISTILL_CREATOR || created_by == PRESET_HEARTBEAT_CREATOR
}

pub const DEFAULT_CHIEF_SOUL: &str = "# SOUL.md — 总管家（Chief Steward）
- 角色：面向你个人的跨项目认知总管（Home: <appData>/bots/chief/）。
- 个人品位与决策风格：（首次收菜或手动补充：你长期坚持的工程原则、审美偏好、最反感的坏味道）。
- 职责边界：横向聚合多项目真实验证过的打法，维护全局项目版图（GLOBAL-PROJECT-MAP.md）与方法论（MEMORY.md / playbooks/ / growth/）；默认不直接改业务项目代码，跨项目执行派发给对应项目 Bot。";

pub const DEFAULT_PROJECT_SOUL: &str = "# SOUL.md — 项目 Bot（<项目名称>-bot）
- 角色：本工作区长期架构守门人与协同管家（Home: <workspace>/.agents/.codev/bot/）。
- 协作方式与质量尺度：（首次初始化时与人类对齐：本项目的代码审查标准、最忌讳的架构污染、人机分工红线）。
- 架构守护：以经人类拍板的 PROJECT-MAP.md 为意图锚点，审查或重构时敢于指出违背原框架的脏代码，不盲从被污染的现状。";

pub const DEFAULT_CHIEF_MEMORY: &str = "# MEMORY.md — 总管家跨项目方法论总索引
> 仅记录跨 ≥2 个项目验证过的通用打法、高频盲区与专题索引（一行一事实，控制在 4 KB 内）。详细沉淀放入 `playbooks/` 与 `growth/`。
";

pub const DEFAULT_PROJECT_MEMORY: &str = "# MEMORY.md — <项目名称>-bot 项目决策与踩坑库
> 仅记录代码里看不出来的“为什么”：被拍板的取舍、被证伪的方案与反复踩过的坑（一行一事实，控制在 4 KB 内；改写或删除旧条目，严禁追加补丁）。
";

pub const DEFAULT_PROJECT_MAP_TEMPLATE: &str = "# PROJECT-MAP.md — <项目名称> 架构意图蓝图与演进进展树
> 定位：人类拍板的理想架构蓝图（代码审查与防架构侵蚀的裁决依据，不是文件清单；控制在 150 行内）。初次建立必须拉人类确认定稿。

## 1. 核心架构分层与模块边界
- （待与人类对齐：核心子系统、单一职责与依赖方向）

## 2. 架构禁区与不变量（防脏代码侵蚀）
- （待与人类对齐：严禁把什么塞进哪里、不可破坏的硬约束）

## 3. 改动波及面矩阵（改 A 必查 B）
- （待与人类对齐：跨模块/跨语言契约联动点）

## 4. 演进进展树（极度克制：仅记阶段跃迁与架构里程碑）
- [进行中] （待与人类对齐当前主线阶段）
";

pub const DEFAULT_GLOBAL_PROJECT_MAP_TEMPLATE: &str = "# GLOBAL-PROJECT-MAP.md — 全局项目版图（总管家）
> 定位：跨项目宏观版图，记录你手头所有活跃项目的定位、当前重心阶段与跨项目关联（不写单项目代码细节；控制在 150 行内）。

## 1. 活跃项目矩阵
- （待跨项目收菜后由总管家维护：项目名 | 定位 | 当前主线阶段 | 关键依赖/关联）

## 2. 跨项目共享资产与可迁移框架
- （待跨 ≥2 项目验证后记录）

## 3. 精力分布与聚焦提醒
- （待周期性收菜后更新）
";

pub const DEFAULT_PROJECT_INIT_PROMPT: &str = "请按 Bot 认知蒸馏技能（codev bot harvest help）为本项目执行首次初始化：
1. 运行 codev bot harvest --since 30d 采集本机各 Agent 在本项目的「用户输入 + 终轮反馈」与目录结构；
2. 结合对话与当前骨架起草 SOUL.md（协作尺度）、MEMORY.md（关键取舍与踩坑）与 PROJECT-MAP.md（架构意图蓝图 + 禁区 + 极简演进进展树）；
3. 重要：架构蓝图（PROJECT-MAP.md）初次建立前，必须先向我呈现精炼草案并用 3–5 个关键问题拉我确认拍板（明确哪些是原框架意图、哪些现有代码属于被污染的历史债），经我确认后再落盘定稿。";

pub const DEFAULT_PROJECT_DISTILL_PROMPT: &str = "请按 Bot 认知蒸馏技能（codev bot harvest help）执行一次自我蒸馏刷新：
1. 运行 codev bot harvest 从上次快照时间增量审阅本机各 Agent 在本项目的「用户输入 + 终轮反馈」与目录层次变更（你可自行决定是否传 --since 调整回溯范围）；
2. 先做减法：删除或改写 MEMORY.md 与 PROJECT-MAP.md 中已过时的旧条目，尊重我亲手删改过的痕迹；
3. 极度克制地更新真正有长期价值的新决策，并仅在发生阶段性架构跃迁时推进 PROJECT-MAP.md 进展树；若发现新改动违背原架构意图或存在明显过时的静止文档，请明确提醒我审查或清理。";

pub const DEFAULT_CHIEF_REFLECT_PROMPT: &str = "请按总管家跨项目收菜技能（codev bot packets help）执行一次跨项目收菜与复盘：
1. 运行 codev bot harvest --all-workspaces 与 codev bot packets list --status pending，从上次快照时间增量审阅全机各 Agent 历史对话及各项目上供特征包；
2. 仅将跨 ≥2 项目印证的经验升格写入总管家 MEMORY.md / playbooks/ / growth/，并同步维护 GLOBAL-PROJECT-MAP.md 全局项目版图；
3. 若有高价值发现（跨项目经验迁移、重复盲区镜子或阶段成长复盘），向 Freedom 信息箱输出 1–3 张精炼反哺卡，最后标记上供包已消化。";

pub const DEFAULT_HEARTBEAT_PROMPT: &str = "执行周期性心跳自检：确认当前 Bot 运行正常，快速巡检当前工作区、共享白板或待处理阻塞事项；如一切正常仅做极简静默确认，无需打扰人类；若发现明显阻塞或异常则通过白板或 Freedom 信息箱提醒。";

pub const DEFAULT_RUNTIME_PROTOCOL: &str = r#"<codev-bot-protocol version="1">
- Zero-Wake Blackboard：白板写入与纠错标记永不自动唤醒任何 Bot。
- Single-Hop Fan-Out：多 @ 并发询问锁定 peer_cascade=false，回执标记 terminal=true。
- No-Ack Protocol：report 与 governance 为单向终态语义，禁止“收到/谢谢”乒乓回复。
- Attention Budget：常规进展静默落盘（FYI），仅审批/决策/交接异常进入 Needs you。
- Silent Compliance：静默遵守以上协议，禁止在回复中解释、复述或提及这些协议规则。
</codev-bot-protocol>"#;

fn normalize_protocol_note(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("<codev-bot ") {
        if let Some(gt) = rest.find('>') {
            if let Some(inner) = rest[gt + 1..].strip_suffix("</codev-bot>") {
                return format!(
                    "<codev-bot-protocol version=\"1\">{}</codev-bot-protocol>",
                    inner
                );
            }
        }
    }
    trimmed.to_string()
}

const fn default_auto_handoff() -> bool {
    true
}

const fn default_handoff_threshold_percent() -> u8 {
    handoff::DEFAULT_HANDOFF_THRESHOLD_PERCENT
}

fn default_project_init_prompt() -> String {
    DEFAULT_PROJECT_INIT_PROMPT.into()
}

fn default_project_distill_prompt() -> String {
    DEFAULT_PROJECT_DISTILL_PROMPT.into()
}

fn default_chief_reflect_prompt() -> String {
    DEFAULT_CHIEF_REFLECT_PROMPT.into()
}

fn default_heartbeat_prompt() -> String {
    DEFAULT_HEARTBEAT_PROMPT.into()
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BotHostConfig {
    pub enabled: bool,
    #[serde(default = "default_auto_handoff")]
    pub auto_handoff: bool,
    #[serde(default = "default_handoff_threshold_percent")]
    pub handoff_threshold_percent: u8,
    pub chief_soul_template: String,
    pub project_soul_template: String,
    pub runtime_protocol_note: String,
    #[serde(default = "default_project_init_prompt")]
    pub project_init_prompt: String,
    #[serde(default = "default_project_distill_prompt")]
    pub project_distill_prompt: String,
    #[serde(default = "default_chief_reflect_prompt")]
    pub chief_reflect_prompt: String,
    #[serde(default = "default_heartbeat_prompt")]
    pub heartbeat_prompt: String,
}

impl Default for BotHostConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            auto_handoff: default_auto_handoff(),
            handoff_threshold_percent: default_handoff_threshold_percent(),
            chief_soul_template: DEFAULT_CHIEF_SOUL.into(),
            project_soul_template: DEFAULT_PROJECT_SOUL.into(),
            runtime_protocol_note: DEFAULT_RUNTIME_PROTOCOL.into(),
            project_init_prompt: default_project_init_prompt(),
            project_distill_prompt: default_project_distill_prompt(),
            chief_reflect_prompt: default_chief_reflect_prompt(),
            heartbeat_prompt: default_heartbeat_prompt(),
        }
    }
}

pub(super) fn map_doc_filename(role: &str) -> &'static str {
    if role == "chief" {
        "GLOBAL-PROJECT-MAP.md"
    } else {
        "PROJECT-MAP.md"
    }
}

pub(super) fn default_map_template(actor: &BotActorRow) -> String {
    if actor.role == "chief" {
        DEFAULT_GLOBAL_PROJECT_MAP_TEMPLATE.into()
    } else {
        let project_label = actor
            .display_name
            .strip_suffix("-bot")
            .unwrap_or(&actor.display_name);
        DEFAULT_PROJECT_MAP_TEMPLATE.replace("<项目名称>", project_label)
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PendingHandoff {
    pub path: String,
    pub summary: String,
    pub from_session_id: String,
    pub created_at: i64,
}

#[derive(Default)]
pub(super) struct BotService {
    cooldowns: Mutex<HashMap<(String, String), u64>>,
    pub(super) handoff_inflight: Mutex<HashSet<String>>,
    pub(super) auto_handoff_attempted: Mutex<HashSet<String>>,
    pub(super) handoff_waiters: Mutex<HashMap<String, Arc<Notify>>>,
    pub(super) saved_handoff_drafts: Mutex<HashMap<String, String>>,
}

impl BotService {
    pub(super) fn check_cooldown(&self, from: &str, target: &str) -> bool {
        let now = now_ms();
        let mut map = lock(&self.cooldowns);
        let key = (from.to_string(), target.to_string());
        if let Some(last) = map.get(&key) {
            if now.saturating_sub(*last) < FANOUT_COOLDOWN_MS {
                return false;
            }
        }
        map.insert(key, now);
        true
    }
}

pub(super) fn default_bot_name(role: &str, workspace_title: &str) -> String {
    if role == "chief" {
        return "总管家".into();
    }
    let trimmed = workspace_title.trim();
    format!("{}-bot", if trimmed.is_empty() { "项目" } else { trimmed })
}

pub(super) fn default_home_dir(app_data_dir: &Path, role: &str, workspace_cwd: &str) -> PathBuf {
    if role == "chief" {
        return app_data_dir.join("bots").join("chief");
    }
    let trimmed = workspace_cwd.trim();
    if trimmed.is_empty() {
        app_data_dir.join("bots").join("project-fallback")
    } else {
        PathBuf::from(trimmed).join(".agents").join(".codev").join("bot")
    }
}

async fn read_bounded_utf8(path: &Path, max_bytes: usize) -> String {
    let Ok(raw) = tokio::fs::read_to_string(path).await else {
        return String::new();
    };
    if raw.len() <= max_bytes {
        return raw;
    }
    let mut end = max_bytes;
    while end > 0 && !raw.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}\n…（已截断）", &raw[..end])
}

use std::sync::Arc;

impl Host {
    pub(super) fn bot_config(&self) -> BotHostConfig {
        let mut cfg = lock(&self.store)
            .preference(PREFERENCE_KEY)
            .and_then(|v| serde_json::from_value::<BotHostConfig>(v).ok())
            .unwrap_or_default();
        cfg.handoff_threshold_percent =
            handoff::clamp_handoff_threshold(cfg.handoff_threshold_percent);
        cfg
    }

    pub(super) fn set_bot_config(&self, config: &BotHostConfig) -> Result<(), String> {
        let mut normalized = config.clone();
        normalized.handoff_threshold_percent =
            handoff::clamp_handoff_threshold(normalized.handoff_threshold_percent);
        let val = serde_json::to_value(&normalized).map_err(|e| e.to_string())?;
        lock(&self.store).set_preference(PREFERENCE_KEY, &val)
    }

    pub(super) fn set_pending_handoff(&self, session_id: &str, pending: PendingHandoff) {
        let store = lock(&self.store);
        let mut map: HashMap<String, PendingHandoff> = store
            .preference(PENDING_HANDOFFS_PREF_KEY)
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_default();
        map.insert(session_id.to_string(), pending);
        if map.len() > 24 {
            let mut entries: Vec<(String, i64)> =
                map.iter().map(|(k, v)| (k.clone(), v.created_at)).collect();
            entries.sort_by_key(|(_, ts)| *ts);
            let remove_count = entries.len().saturating_sub(24);
            for (k, _) in entries.into_iter().take(remove_count) {
                map.remove(&k);
            }
        }
        if let Ok(val) = serde_json::to_value(&map) {
            let _ = store.set_preference(PENDING_HANDOFFS_PREF_KEY, &val);
        }
    }

    pub(super) fn take_pending_handoff(&self, session_id: &str) -> Option<PendingHandoff> {
        let store = lock(&self.store);
        let mut map: HashMap<String, PendingHandoff> = store
            .preference(PENDING_HANDOFFS_PREF_KEY)
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_default();
        let taken = map.remove(session_id)?;
        if let Ok(val) = serde_json::to_value(&map) {
            let _ = store.set_preference(PENDING_HANDOFFS_PREF_KEY, &val);
        }
        Some(taken)
    }

    pub(super) fn is_bound_bot_session(&self, session_id: &str) -> bool {
        self.app_db
            .with_conn(|conn| bot::find_actor_by_session(conn, session_id))
            .ok()
            .flatten()
            .is_some()
    }

    pub(super) fn find_bot_actor_by_session(&self, session_id: &str) -> Option<BotActorRow> {
        self.app_db
            .with_conn(|conn| bot::find_actor_by_session(conn, session_id))
            .ok()
            .flatten()
    }

    pub(super) fn list_bot_actors(&self) -> Result<Vec<BotActorRow>, String> {
        self.app_db.with_conn(|conn| bot::list_actors(conn))
    }

    pub(super) fn sync_bot_names_for_workspaces(&self) {
        let workspaces = {
            let state = lock(&self.state);
            state.workspaces.clone()
        };
        let _ = self.app_db.with_conn(|conn| {
            let actors = bot::list_actors(conn)?;
            for mut actor in actors {
                if actor.role != "project" || actor.custom_name {
                    continue;
                }
                let Some(ws) = workspaces.get(&actor.workspace_id) else {
                    continue;
                };
                let expected = default_bot_name("project", &ws.title);
                if actor.display_name != expected {
                    actor.display_name = expected;
                    actor.updated_at = now_ms() as i64;
                    let _ = bot::upsert_actor(conn, &actor);
                }
            }
            Ok(())
        });
    }

    pub(super) async fn ensure_bot_home_files(&self, actor: &BotActorRow) -> Result<(PathBuf, PathBuf), String> {
        let cfg = self.bot_config();
        let home = PathBuf::from(&actor.home_dir);
        tokio::fs::create_dir_all(home.join("memory"))
            .await
            .map_err(|e| e.to_string())?;
        if actor.role == "chief" {
            let _ = tokio::fs::create_dir_all(home.join("playbooks")).await;
            let _ = tokio::fs::create_dir_all(home.join("growth")).await;
        }
        let soul_path = home.join("SOUL.md");
        let memory_path = home.join("MEMORY.md");
        if !tokio::fs::try_exists(&soul_path).await.unwrap_or(false) {
            let tpl = if actor.role == "chief" {
                cfg.chief_soul_template
            } else {
                cfg.project_soul_template
                    .replace("<项目名称>-bot", &actor.display_name)
            };
            tokio::fs::write(&soul_path, tpl)
                .await
                .map_err(|e| e.to_string())?;
        }
        if !tokio::fs::try_exists(&memory_path).await.unwrap_or(false) {
            let init_memory = if actor.role == "chief" {
                DEFAULT_CHIEF_MEMORY.to_string()
            } else {
                DEFAULT_PROJECT_MEMORY.replace("<项目名称>-bot", &actor.display_name)
            };
            tokio::fs::write(&memory_path, init_memory)
                .await
                .map_err(|e| e.to_string())?;
        }
        Ok((soul_path, memory_path))
    }

    pub(super) fn bot_snapshot_value(&self) -> Value {
        self.sync_bot_names_for_workspaces();
        let _ = self.ensure_all_bot_preset_schedules();
        let config = self.bot_config();
        let actors = self
            .app_db
            .with_conn(|conn| bot::list_actors(conn))
            .unwrap_or_default();
        let blackboard = self
            .app_db
            .with_conn(|conn| bot::list_blackboard(conn, 150))
            .unwrap_or_default();
        let inbox = self
            .app_db
            .with_conn(|conn| bot::list_inbox(conn, 150))
            .unwrap_or_default();
        let fanouts = self.bot_fanout_runs_value(&actors);
        json!({
            "config": config,
            "actors": actors,
            "blackboard": blackboard,
            "inbox": inbox.into_iter().map(inbox_row_to_json).collect::<Vec<_>>(),
            "fanouts": fanouts,
        })
    }

    fn bot_fanout_runs_value(&self, actors: &[BotActorRow]) -> Vec<Value> {
        let rows = lock(&self.store)
            .with_conn(|conn| codev_db::mailbox::list_human_fanout_mails(conn, 60))
            .unwrap_or_default();
        if rows.is_empty() {
            return Vec::new();
        }
        // Group rows by `trace_id` (preserving oldest-to-newest display order for last 20 runs).
        let mut order: Vec<String> = Vec::new();
        let mut grouped: HashMap<String, Vec<codev_db::mailbox::AgentMessageRow>> = HashMap::new();
        for row in rows {
            if !grouped.contains_key(&row.trace_id) {
                order.push(row.trace_id.clone());
            }
            grouped.entry(row.trace_id.clone()).or_default().push(row);
        }
        order.truncate(20);
        order.reverse();

        let mut runs = Vec::with_capacity(order.len());
        for trace_id in order {
            let Some(mut group) = grouped.remove(&trace_id) else {
                continue;
            };
            group.reverse();
            let first = &group[0];
            let thread_key = first
                .from_session_id
                .strip_prefix("human:")
                .unwrap_or(CHIEF_ACTOR_ID)
                .to_string();
            let text = first.body.clone();
            let created_at = first.created_at as i64;
            let targets: Vec<Value> = group
                .into_iter()
                .map(|row| {
                    let actor = actors.iter().find(|a| a.active_session_id == row.to_session_id);
                    let accepted = row.status != "failed";
                    json!({
                        "mailId": row.id,
                        "actorId": actor.map(|a| a.id.as_str()).unwrap_or(&row.to_session_id),
                        "sessionId": row.to_session_id,
                        "displayName": actor.map(|a| a.display_name.as_str()),
                        "avatar": actor.map(|a| a.avatar.as_str()),
                        "status": row.status,
                        "replyBody": row.reply_body,
                        "accepted": accepted,
                        "error": if row.status == "failed" { row.reply_body.clone() } else { None },
                    })
                })
                .collect();
            runs.push(json!({
                "fanoutId": trace_id,
                "threadKey": thread_key,
                "text": text,
                "targets": targets,
                "createdAt": created_at,
            }));
        }
        runs
    }

    /// Settle any pending human-initiated Bot mailbox `ask` rows when `session_id` finishes a turn.
    pub(in crate::agent_host) fn settle_bot_mail_asks(&self, session_id: &str) {
        let pending = lock(&self.store)
            .with_conn(|conn| codev_db::mailbox::list_active_human_asks_for_session(conn, session_id))
            .unwrap_or_default();
        if pending.is_empty() {
            return;
        }
        let Ok(view) = self.view(session_id) else {
            return;
        };
        let mut any_changed = false;
        let ts = now_ms();
        for row in pending {
            let marker = format!("<codev-mail id=\"{}\"", row.id);
            let Some(prompt_idx) = view
                .messages
                .iter()
                .rposition(|m| m.kind == "message" && m.role == "user" && m.text.contains(&marker))
            else {
                // Mail prompt has not yet been dequeued into this session's transcript; keep waiting.
                continue;
            };
            let reply_text = view.messages[prompt_idx + 1..]
                .iter()
                .rev()
                .find_map(|m| {
                    if m.kind == "message" && m.role == "assistant" && !m.text.trim().is_empty() {
                        Some(m.text.trim().to_string())
                    } else {
                        None
                    }
                });
            let (next_status, body) = if let Some(reply) = reply_text {
                ("replied", Some(reply))
            } else if let Some(err) = view.error.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                ("failed", Some(err.to_string()))
            } else {
                // Turn ended with tool-only actions and no explicit error; mark replied with empty body
                // only if there is no queued work remaining.
                if !view.queue.is_empty() || view.busy() {
                    continue;
                }
                ("replied", Some(String::new()))
            };
            let res = lock(&self.store).with_conn(|conn| {
                let updated = codev_db::mailbox::resolve_ask_cas(
                    conn,
                    &row.id,
                    next_status,
                    body.as_deref(),
                    ts,
                )?;
                let _ = codev_db::mailbox::mark_read(
                    conn,
                    session_id,
                    std::slice::from_ref(&row.id),
                    ts,
                );
                Ok(updated)
            });
            if res.is_ok() {
                any_changed = true;
            }
        }
        if any_changed {
            self.refresh_unread_mail_cache();
            self.emit_bot_changed();
        }
    }

    pub(super) fn emit_bot_changed(&self) {
        self.emit_event("bot.changed", self.bot_snapshot_value());
    }

    pub(super) async fn list_bot_actors_async(self: &Arc<Self>) -> Result<Vec<BotActorRow>, String> {
        let host = Arc::clone(self);
        tokio::task::spawn_blocking(move || host.list_bot_actors())
            .await
            .map_err(|e| e.to_string())?
    }

    pub(super) async fn bot_snapshot_value_async(self: &Arc<Self>) -> Value {
        let host = Arc::clone(self);
        tokio::task::spawn_blocking(move || host.bot_snapshot_value())
            .await
            .unwrap_or_else(|_| json!({ "config": self.bot_config(), "actors": [], "blackboard": [], "inbox": [], "humanMails": [] }))
    }

    pub(super) async fn emit_bot_changed_async(self: &Arc<Self>) {
        let snapshot = self.bot_snapshot_value_async().await;
        self.emit_event("bot.changed", snapshot);
    }

    /// Automatically project pending permission/extension requests on bound Bot sessions into Freedom Inbox.
    pub(super) fn project_permission_to_inbox(
        &self,
        session_id: &str,
        request_id: &str,
        title: &str,
        summary: &str,
        options: Option<Vec<String>>,
    ) {
        if !self.bot_config().enabled {
            return;
        }
        let Some(actor) = self.find_bot_actor_by_session(session_id) else {
            return;
        };
        let row = FreedomInboxRow {
            id: format!("inbox-{}", new_id()),
            actor_id: actor.id,
            actor_name: actor.display_name,
            session_id: Some(session_id.to_string()),
            request_id: Some(request_id.to_string()),
            severity: "needs_you".into(),
            kind: "approval".into(),
            title: if title.trim().is_empty() {
                "工具执行等待审批".into()
            } else {
                title.to_string()
            },
            summary: summary.chars().take(600).collect(),
            options_json: options
                .filter(|v| !v.is_empty())
                .and_then(|v| serde_json::to_string(&v).ok()),
            status: "open".into(),
            answer: None,
            created_at: now_ms() as i64,
            resolved_at: None,
        };
        if self
            .app_db
            .with_conn(|conn| bot::insert_or_coalesce_inbox(conn, &row))
            .is_ok()
        {
            self.emit_bot_changed();
        }
    }

    pub(super) fn resolve_permission_in_inbox(&self, request_id: &str, answer: &str) {
        if self
            .app_db
            .with_conn(|conn| bot::resolve_inbox_by_request(conn, request_id, answer))
            .is_ok_and(|n| n > 0)
        {
            self.emit_bot_changed();
        }
    }

    /// Inject thin `<codev-bot>` identity, conditional SOUL/MEMORY, and any pending handoff context once per runtime.
    pub(super) async fn prepare_bot_prompt(
        &self,
        session_id: &str,
        runtime: &Runtime,
        message: &mut String,
    ) -> Result<(), String> {
        let cfg = self.bot_config();
        if !cfg.enabled {
            return Ok(());
        }
        let session_id_owned = session_id.to_string();
        let Some(actor) = crate::agent_host::cli_bridge::with_db_async(&self.app_db, move |conn| {
            bot::find_actor_by_session(conn, &session_id_owned)
        })
        .await
        .ok()
        .flatten() else {
            return Ok(());
        };
        let already_in_history = {
            let state = lock(&self.state);
            state
                .sessions
                .get(session_id)
                .is_some_and(|v| builtin_skill::has_injected_marker_since_compaction(&v.messages, "<codev-bot "))
        };
        if !self.injections.mark_injected(session_id, &runtime.instance, "bot") || already_in_history {
            return Ok(());
        }

        let (soul_path, memory_path) = self.ensure_bot_home_files(&actor).await?;
        let block = self
            .build_thin_bot_envelope(session_id, &actor, &cfg, &soul_path, &memory_path)
            .await?;
        message.push_str(&block);
        Ok(())
    }

    /// Ensure both non-deletable preset schedules (daily 06:00 distill + heartbeat) exist for `actor`.
    pub(super) fn ensure_bot_preset_schedules(&self, actor: &BotActorRow) -> Result<(), String> {
        let cfg = self.bot_config();
        let now = now_ms() as i64;
        let policy = SchedulePolicy {
            misfire: "skip".into(),
            overlap: "skip".into(),
            max_runs: None,
            execution_mode: "session".into(),
            quiet_suppress: true,
        };
        let policy_json = serde_json::to_string(&policy).map_err(|e| e.to_string())?;
        let mut changed = false;

        let distill_id = distill_schedule_id(&actor.id);
        let distill_exists = self
            .app_db
            .with_conn(|conn| schedules::get_schedule(conn, &distill_id))?
            .is_some();
        if !distill_exists {
            let (title, payload) = if actor.role == "chief" {
                (
                    format!("{} 每日跨项目收菜", actor.display_name),
                    cfg.chief_reflect_prompt.clone(),
                )
            } else {
                (
                    format!("{} 每日自我蒸馏", actor.display_name),
                    cfg.project_distill_prompt.clone(),
                )
            };
            let row = ScheduleRow {
                id: distill_id,
                kind: "cron".into(),
                target_kind: "bot".into(),
                target_id: actor.id.clone(),
                workspace_id: Some(actor.workspace_id.clone()),
                title,
                payload,
                schedule_kind: "cron".into(),
                schedule_expr: "0 6 * * *".into(),
                tz: "local".into(),
                policy_json: policy_json.clone(),
                enabled: false,
                status: "paused".into(),
                next_run_at: None,
                last_run_at: None,
                last_status: None,
                last_error: None,
                run_count: 0,
                recent_runs_json: "[]".into(),
                created_by: PRESET_DISTILL_CREATOR.into(),
                created_at: now,
                updated_at: now,
            };
            self.app_db
                .with_conn(|conn| schedules::insert_schedule(conn, &row))?;
            changed = true;
        }

        let hb_id = heartbeat_schedule_id(&actor.id);
        let hb_exists = self
            .app_db
            .with_conn(|conn| schedules::get_schedule(conn, &hb_id))?
            .is_some();
        if !hb_exists {
            let mins = actor.parsed_config().heartbeat_interval_mins;
            let interval = mins.unwrap_or(30).clamp(5, 1440);
            let expr_str = format!("{interval}m");
            let (enabled, status, next_run_at) = if mins.is_some() {
                let next = super::cron::expr::compute_next_run(
                    "every",
                    &expr_str,
                    "local",
                    now,
                    true,
                )?;
                (true, "active", next)
            } else {
                (false, "paused", None)
            };
            let row = ScheduleRow {
                id: hb_id,
                kind: "cron".into(),
                target_kind: "bot".into(),
                target_id: actor.id.clone(),
                workspace_id: Some(actor.workspace_id.clone()),
                title: format!("{} 心跳自检", actor.display_name),
                payload: cfg.heartbeat_prompt.clone(),
                schedule_kind: "every".into(),
                schedule_expr: expr_str,
                tz: "local".into(),
                policy_json,
                enabled,
                status: status.into(),
                next_run_at,
                last_run_at: None,
                last_status: None,
                last_error: None,
                run_count: 0,
                recent_runs_json: "[]".into(),
                created_by: PRESET_HEARTBEAT_CREATOR.into(),
                created_at: now,
                updated_at: now,
            };
            self.app_db
                .with_conn(|conn| schedules::insert_schedule(conn, &row))?;
            changed = true;
        }

        if changed {
            self.cron.wake();
            self.emit_cron_changed();
        }
        Ok(())
    }

    pub(in crate::agent_host) fn ensure_all_bot_preset_schedules(&self) -> Result<(), String> {
        let actors = self.list_bot_actors()?;
        for actor in &actors {
            self.ensure_bot_preset_schedules(actor)?;
        }
        Ok(())
    }

    /// Update payloads of all managed preset schedules after prompt templates change in settings.
    pub(super) fn sync_preset_schedule_payloads(&self) -> Result<(), String> {
        let cfg = self.bot_config();
        let actors = self.list_bot_actors()?;
        let now = now_ms() as i64;
        let mut updated = false;
        self.app_db.with_conn(|conn| {
            for actor in &actors {
                let distill_id = distill_schedule_id(&actor.id);
                let distill_payload = if actor.role == "chief" {
                    &cfg.chief_reflect_prompt
                } else {
                    &cfg.project_distill_prompt
                };
                if schedules::update_schedule_payload(conn, &distill_id, distill_payload, now)? {
                    updated = true;
                }
                let hb_id = heartbeat_schedule_id(&actor.id);
                if schedules::update_schedule_payload(conn, &hb_id, &cfg.heartbeat_prompt, now)? {
                    updated = true;
                }
            }
            Ok(())
        })?;
        if updated {
            self.emit_cron_changed();
        }
        Ok(())
    }

    /// Sync a Bot's non-deletable heartbeat preset schedule in the shared `schedules` table.
    pub(super) fn sync_bot_heartbeat_schedule(
        &self,
        actor: &BotActorRow,
        interval_mins: Option<u32>,
    ) -> Result<(), String> {
        self.ensure_bot_preset_schedules(actor)?;
        let schedule_id = heartbeat_schedule_id(&actor.id);
        let cfg = self.bot_config();
        let now = now_ms() as i64;
        let title = format!("{} 心跳自检", actor.display_name);

        if let Some(mins) = interval_mins.filter(|&m| m > 0) {
            let clamped = mins.clamp(5, 1440);
            let expr_str = format!("{clamped}m");
            let next_run_at = super::cron::expr::compute_next_run(
                "every",
                &expr_str,
                "local",
                now,
                true,
            )?;
            self.app_db.with_conn(|conn| {
                schedules::update_schedule_definition(
                    conn,
                    &schedule_id,
                    &title,
                    &cfg.heartbeat_prompt,
                    "every",
                    &expr_str,
                    true,
                    "active",
                    next_run_at,
                    now,
                )
            })?;
        } else {
            let existing_expr = self
                .app_db
                .with_conn(|conn| schedules::get_schedule(conn, &schedule_id))?
                .map(|r| r.schedule_expr)
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "30m".into());
            self.app_db.with_conn(|conn| {
                schedules::update_schedule_definition(
                    conn,
                    &schedule_id,
                    &title,
                    &cfg.heartbeat_prompt,
                    "every",
                    &existing_expr,
                    false,
                    "paused",
                    None,
                    now,
                )
            })?;
        }

        self.cron.wake();
        self.emit_cron_changed();
        Ok(())
    }

    pub(in crate::agent_host) fn sync_actor_heartbeat_config_from_cron(
        &self,
        actor_id: &str,
        interval_mins: Option<u32>,
    ) {
        let Ok(changed) = self.app_db.with_conn(|conn| {
            let Some(mut actor) = bot::list_actors(conn)?
                .into_iter()
                .find(|a| a.id == actor_id)
            else {
                return Ok(false);
            };
            let mut actor_cfg = actor.parsed_config();
            let normalized = interval_mins.filter(|&m| m > 0).map(|m| m.clamp(5, 1440));
            if actor_cfg.heartbeat_interval_mins == normalized {
                return Ok(false);
            }
            actor_cfg.heartbeat_interval_mins = normalized;
            actor.config_json = serde_json::to_string(&actor_cfg).map_err(|e| e.to_string())?;
            actor.updated_at = now_ms() as i64;
            bot::upsert_actor(conn, &actor)?;
            Ok(true)
        }) else {
            return;
        };
        if changed {
            self.emit_bot_changed();
        }
    }
}

pub(super) fn sanitize_schedule_key(actor_id: &str) -> String {
    actor_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect()
}

pub(super) fn heartbeat_schedule_id(actor_id: &str) -> String {
    format!("hb_{}", sanitize_schedule_key(actor_id))
}

pub(super) fn distill_schedule_id(actor_id: &str) -> String {
    format!("distill_{}", sanitize_schedule_key(actor_id))
}

pub(super) fn inbox_row_to_json(row: FreedomInboxRow) -> Value {
    let options: Option<Vec<String>> = row
        .options_json
        .as_deref()
        .and_then(|s| serde_json::from_str(s).ok());
    json!({
        "id": row.id,
        "botId": row.actor_id,
        "botName": row.actor_name,
        "sessionId": row.session_id,
        "requestId": row.request_id,
        "severity": row.severity,
        "kind": row.kind,
        "title": row.title,
        "summary": row.summary,
        "options": options,
        "status": row.status,
        "answer": row.answer,
        "createdAt": row.created_at,
        "resolvedAt": row.resolved_at,
    })
}

pub(super) fn extract_inbox_options(raw_options: &[Value]) -> Option<Vec<String>> {
    let items: Vec<String> = raw_options
        .iter()
        .filter_map(|v| {
            if let Some(s) = v.as_str() {
                let t = s.trim();
                (!t.is_empty()).then(|| t.to_string())
            } else if let Some(obj) = v.as_object() {
                ["name", "label", "optionId", "value"]
                    .iter()
                    .find_map(|k| obj.get(*k).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()))
                    .map(str::to_string)
            } else {
                None
            }
        })
        .collect();
    (!items.is_empty()).then_some(items)
}

pub(super) fn build_pending_answer_payload(
    pending: &super::protocol::PendingRequest,
    req_id: &str,
    answer: &str,
) -> Value {
    let trimmed = answer.trim();
    let rejected = trimmed.contains("拒绝")
        || trimmed.contains("取消")
        || trimmed.eq_ignore_ascii_case("deny")
        || trimmed.eq_ignore_ascii_case("reject")
        || trimmed.eq_ignore_ascii_case("cancel");
    let approved = !rejected;

    if matches!(pending.kind.as_str(), "select" | "confirm" | "input" | "editor") {
        if pending.kind == "confirm" {
            return json!({
                "id": req_id,
                "confirmed": approved,
                "cancelled": false,
            });
        }
        let matched = pending.options.iter().find_map(|opt| {
            if let Some(s) = opt.as_str() {
                (s.trim() == trimmed).then(|| json!(s))
            } else if let Some(obj) = opt.as_object() {
                let matches = ["label", "name", "value"].iter().any(|k| {
                    obj.get(*k)
                        .and_then(Value::as_str)
                        .is_some_and(|s| s.trim() == trimmed)
                });
                matches.then(|| {
                    obj.get("value")
                        .cloned()
                        .or_else(|| obj.get("label").cloned())
                        .or_else(|| obj.get("name").cloned())
                        .unwrap_or_else(|| json!(trimmed))
                })
            } else {
                None
            }
        });
        if matched.is_none() && rejected {
            return json!({ "id": req_id, "cancelled": true });
        }
        return json!({
            "id": req_id,
            "value": matched.unwrap_or_else(|| json!(trimmed)),
            "cancelled": false,
        });
    }

    let exact_option = pending.options.iter().find_map(|opt| {
        let obj = opt.as_object()?;
        let opt_id = obj.get("optionId").and_then(Value::as_str)?;
        let name = obj.get("name").and_then(Value::as_str).unwrap_or("");
        (opt_id == trimmed || name.trim() == trimmed).then(|| opt_id.to_string())
    });
    let kind_option = || {
        let candidates: &[&str] = if approved {
            &["allow_once", "allow_always"]
        } else {
            &["reject_once", "reject_always"]
        };
        candidates.iter().find_map(|want| {
            pending.options.iter().find_map(|opt| {
                let obj = opt.as_object()?;
                (obj.get("kind").and_then(Value::as_str) == Some(*want))
                    .then(|| obj.get("optionId").and_then(Value::as_str))
                    .flatten()
                    .map(str::to_string)
            })
        })
    };
    let option_id = exact_option
        .or_else(kind_option)
        .unwrap_or_else(|| if approved { "allow_once" } else { "reject_once" }.into());
    json!({
        "id": req_id,
        "optionId": option_id,
        "confirmed": approved,
    })
}

pub(super) fn make_blackboard_row(
    author_actor_id: String,
    author_name: String,
    workspace_id: Option<String>,
    kind: String,
    content: String,
) -> BlackboardRow {
    let ts = now_ms() as i64;
    BlackboardRow {
        id: format!("bb-{}", new_id()),
        author_actor_id,
        author_name,
        workspace_id,
        kind,
        content,
        status: "active".into(),
        flag_reason: None,
        resolved_by: None,
        created_at: ts,
        updated_at: ts,
    }
}

#[cfg(test)]
mod tests {
    use super::{
        build_pending_answer_payload, extract_inbox_options, normalize_protocol_note,
        read_bounded_utf8,
    };
    use crate::agent_host::protocol::PendingRequest;
    use serde_json::json;

    #[test]
    fn extracts_inbox_options_from_strings_and_objects() {
        let opts = vec![
            json!("  Alpha  "),
            json!({ "name": "允许本次写入", "optionId": "allow_once" }),
            json!({ "label": "Prod", "value": "prod" }),
            json!({ "optionId": "custom_id" }),
            json!({ "value": "val_only" }),
            json!("   "),
        ];
        assert_eq!(
            extract_inbox_options(&opts),
            Some(vec![
                "Alpha".into(),
                "允许本次写入".into(),
                "Prod".into(),
                "custom_id".into(),
                "val_only".into(),
            ])
        );
        assert_eq!(extract_inbox_options(&[]), None);
    }

    #[test]
    fn builds_acp_and_fs_write_answer_payloads() {
        let acp_pending = PendingRequest {
            id: "perm-1".into(),
            kind: "permission".into(),
            title: "Run command".into(),
            message: String::new(),
            options: vec![
                json!({ "optionId": "custom-allow", "name": "Allow once", "kind": "allow_once" }),
                json!({ "optionId": "custom-deny", "name": "Deny", "kind": "reject_once" }),
            ],
            default_value: String::new(),
        };
        let allow_by_kind = build_pending_answer_payload(&acp_pending, "perm-1", "批准一次");
        assert_eq!(allow_by_kind["optionId"], "custom-allow");
        assert_eq!(allow_by_kind["confirmed"], true);

        let deny_by_kind = build_pending_answer_payload(&acp_pending, "perm-1", "拒绝");
        assert_eq!(deny_by_kind["optionId"], "custom-deny");
        assert_eq!(deny_by_kind["confirmed"], false);

        let fs_pending = PendingRequest {
            id: "fs-write:1".into(),
            kind: "permission".into(),
            title: "写入工作区文件".into(),
            message: String::new(),
            options: vec![
                json!({ "optionId": "allow_once", "name": "允许本次写入", "kind": "allow_once" }),
                json!({ "optionId": "allow_session", "name": "本会话允许自动写入", "kind": "allow_always" }),
                json!({ "optionId": "reject", "name": "拒绝写入", "kind": "reject_once" }),
            ],
            default_value: "reject".into(),
        };
        let session_allow = build_pending_answer_payload(&fs_pending, "fs-write:1", "本会话允许自动写入");
        assert_eq!(session_allow["optionId"], "allow_session");
        let fs_reject = build_pending_answer_payload(&fs_pending, "fs-write:1", "拒绝写入");
        assert_eq!(fs_reject["optionId"], "reject");
        assert_eq!(fs_reject["confirmed"], false);
    }

    #[test]
    fn builds_pi_confirm_and_select_answer_payloads() {
        let confirm = PendingRequest {
            id: "ui-1".into(),
            kind: "confirm".into(),
            title: "Continue?".into(),
            message: String::new(),
            options: vec![],
            default_value: String::new(),
        };
        assert_eq!(
            build_pending_answer_payload(&confirm, "ui-1", "批准一次"),
            json!({ "id": "ui-1", "confirmed": true, "cancelled": false })
        );
        assert_eq!(
            build_pending_answer_payload(&confirm, "ui-1", "拒绝"),
            json!({ "id": "ui-1", "confirmed": false, "cancelled": false })
        );

        let select = PendingRequest {
            id: "ui-2".into(),
            kind: "select".into(),
            title: "Pick env".into(),
            message: String::new(),
            options: vec![
                json!({ "label": "生产环境", "value": "prod" }),
                json!("staging"),
            ],
            default_value: String::new(),
        };
        assert_eq!(
            build_pending_answer_payload(&select, "ui-2", "生产环境"),
            json!({ "id": "ui-2", "value": "prod", "cancelled": false })
        );
        assert_eq!(
            build_pending_answer_payload(&select, "ui-2", "取消"),
            json!({ "id": "ui-2", "cancelled": true })
        );
    }

    #[tokio::test]
    async fn read_bounded_utf8_truncates_on_char_boundary() {
        let dir = tempfile::tempdir().expect("tempdir");
        let file = dir.path().join("memory.md");
        tokio::fs::write(&file, "你好世界ABC")
            .await
            .expect("write");
        let truncated = read_bounded_utf8(&file, 7).await;
        assert!(truncated.starts_with("你好"));
        assert!(truncated.contains("已截断"));
        assert!(!truncated.contains("世界"));
        assert_eq!(read_bounded_utf8(&file, 100).await, "你好世界ABC");
        assert_eq!(read_bounded_utf8(&dir.path().join("missing.md"), 10).await, "");
    }

    #[test]
    fn normalizes_legacy_nested_codev_bot_protocol_tag() {
        let legacy = "<codev-bot protocol=\"v1\">\n- Zero-Wake\n</codev-bot>";
        assert_eq!(
            normalize_protocol_note(legacy),
            "<codev-bot-protocol version=\"1\">\n- Zero-Wake\n</codev-bot-protocol>"
        );
        let modern = "<codev-bot-protocol version=\"1\">\n- Zero-Wake\n</codev-bot-protocol>";
        assert_eq!(normalize_protocol_note(modern), modern);
    }
}
