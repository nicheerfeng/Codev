# Phase 1 代码级实施设计蓝图（前后端精确到文件与函数）

> **状态：实施执行中。** 架构总纲见 [README.md](README.md)，产品与验收边界见 [Phase1-unified-subagent-mvp.md](Phase1-unified-subagent-mvp.md)。
>
> 本方案在 **零新增外部 Cargo/npm 依赖**（`serde_yaml = "0.9"` 已在 `crates/codev-host/Cargo.toml`）、**零 SQLite Schema 版本迁移**（`host_sessions` 仅从 `body` JSON 列反序列化 `SessionBinding`）的前提下，落地全 Harness 通用的单层直属子代理控制面。

---

## 一、Rust 后端模块地图与函数签名

### 1.1 共享内置技能 helper：`crates/codev-host/src/agent_host/builtin_skill.rs`

收口 `session_refs`、`browser`、`orchestration` 三把内置能力共用的重复逻辑：

| 函数 | 职责 |
| --- | --- |
| `ensure_skill_file(base_dir: &Path, skill_dir_name: &str, guide: &str) -> Result<PathBuf, String>` | `tokio::fs` 惰性物化 `<base_dir>/skills/<skill_dir_name>/SKILL.md` |
| `current_exe_display() -> Result<String, String>` | 获取 `std::env::current_exe()` 并以 `metadata::display_path` 格式化 |
| `read_loopback_env(missing_msg: &str) -> Result<(u16, String), String>` | 解析 `CODEV_SESSION_PORT` + `CODEV_SESSION_ACCESS` |
| `extract_bearer_key(headers: &HeaderMap) -> Option<&str>` | 提取 `Authorization: Bearer <key>` |
| `strip_trailing_block<'a>(text: &'a str, open_tag: &str, close_tag: &str) -> &'a str` | 剥离尾部 `\n\n<tag>\n...\n</tag>` 引导块 |

`session_refs::body()` 改为循环剥离 `<codev-agent>`、`<codev-browser>`、`<codev-references>` 直到收敛，避免尾部顺序变化导致摘要/标题泄漏。

### 1.2 数据模型与契约：`protocol.rs` & `contracts.rs`

在 `crates/codev-host/src/agent_host/protocol.rs` 新增（全部导出 `ts-rs`）：
- `SubagentAccessMode`: `ReadOnly` (`"read_only"`, 默认) | `WorkspaceWrite` (`"workspace_write"`)
- `RunOutcome`: `Completed` | `Failed` | `Cancelled` | `BudgetExceeded` | `Interrupted`（serde `snake_case`）
- `SubagentMeta`: `origin_parent_session_id`, `root_session_id`, `depth`, `agent_name`, `agent_role?`, `access_mode`, `run_seq`, `completed_seq`, `last_request_id?`, `last_outcome?`, `max_cost_usd?`, `promoted`（含 `Option<f64>`，不 derive `Eq`）
- `OrchestrationSettings`: `enabled` (默认 `false`), `max_concurrent` (默认 `4`), `max_per_parent` (默认 `16`), `idle_ttl_secs` (默认 `180`)
- `SessionBinding` 新增唯一可选字段：`#[serde(default, skip_serializing_if = "Option::is_none")] pub subagent: Option<SubagentMeta>`（**不触碰 `temporary`**）

在 `crates/codev-host/src/agent_host/contracts.rs` 新增：
- `HOST_OPS`: `hostOrchestrationGet` (`"host.orchestration.get"`), `hostOrchestrationSet` (`"host.orchestration.set"`), `sessionPromote` (`"session.promote"`)
- `render_ts_contracts()` 导出 `SubagentAccessMode`, `RunOutcome`, `SubagentMeta`, `OrchestrationSettings`

### 1.3 Driver 诚实能力与 Pi Rust 硬只读：`driver.rs` & `pi_rust.rs`

在 `trait HarnessDriver` 新增：
- `supports_hard_readonly_subagent(&self) -> bool`：仅 `PiRustDriver` 返回 `true`（`--tools read,grep,find,ls --no-mcp --no-extensions` + `coordinator.rs` 剥离 `CODEV_SESSION_ACCESS` / `CODEV_SESSION_PORT`）；其余 Driver 诚实返回 `false`
- `supports_subagent_max_cost(&self) -> bool`（默认 `self.is_managed_pi()`）
- `supports_subagent_target(&self) -> bool`（默认 `true`）

`pi_rust::launch_args()` 检查 `binding.subagent`：
- `ReadOnly`：强制 `--no-approve --no-extensions --no-mcp --no-prompt-templates --no-themes --tools read,grep,find,ls`
- `WorkspaceWrite`：保持 `f9414ac` 用户级技能与 `mcp.json` 继承基线
- `max_cost_usd`：有限正数时追加 `--max-cost <usd:.4>`

### 1.4 编排引擎：`crates/codev-host/src/agent_host/orchestration/`

| 文件 | 职责与核心函数 |
| --- | --- |
| `profiles.rs` | `SubagentProfile`、`load_profile(cwd, name)`（严格白名单 `[a-zA-Z0-9_-]{1,64}` + canonical 越界校验）、`list_profiles(cwd)`（读取 `<cwd>/.agents/subagents/*.{yaml,yml}`） |
| `SKILL.md` | 内置 CLI 技能说明（8 个原语、`--stdin-json`、OAuth 回退、禁轮询） |
| `cli.rs` | `run_agent_cli()`（在 `src-tauri/src/main.rs` 与 `codev-server.rs` 入口拦截 `args[1] == "agent"`）、`parse_cli_request()`（8 个强类型 `AgentCommand` + 1 MiB `--stdin-json`） |
| `mod.rs` | `Service`（`injected`, `waiters`, `parent_wait_targets`, `idempotency`, `WaitGuard` RAII）；`Host::{orchestration_settings, set_orchestration_settings, prepare_orchestration, on_subagent_turn_finished, spawn_subagent_idle_reaper}` |
| `dispatch.rs` | `routes()`（`POST /v1/agent-orchestration`, 1 MiB body limit）、`authorize_caller`（回环 + bearer + `enabled` + `depth==0` 单层护栏 + `!device_read_only` 写护栏）、8 个 handler：`handle_models / spawn / list / read / wait / send / stop / archive` |

### 1.5 宿主接线点（最小胶水）

- `coordinator.rs`: `Host.orchestration`、`Runtime.device_read_only`、`start_runtime` 对只读 `pi-rust` 子代理剥离 `CODEV_SESSION_ACCESS`/`CODEV_SESSION_PORT`、`summary()` 透传 `"subagent"`、`start_background` 启动空闲回收、`prepare_stop_runtime` 调用 `clear_session`
- `commands.rs`: `prompt_now` 调用 `prepare_orchestration`、`session.prompt` 写入 `device_read_only`、新增 `"session.promote"` handler
- `admin_commands.rs`: 新增 `"host.orchestration.get"` 与 `"host.orchestration.set"`（desktop-only）
- `server.rs` & `session_refs::bind_local`: 挂载 `orchestration::routes()`
- `browser/dispatch.rs`: 拒绝 `binding.subagent.is_some()` 的浏览器调用
- `native_pi.rs`: `Host::turn_finished` 末尾调用 `self.on_subagent_turn_finished(id, runtime)`

---

## 二、前端模块地图与函数设计

| 文件 | 职责与核心符号 |
| --- | --- |
| `src/shared/host-rpc/types.ts` & `index.ts` | 导出 `SubagentAccessMode / RunOutcome / SubagentMeta / OrchestrationSettings`，`SessionSummary` 新增 `subagent?: SubagentMeta \| null` |
| `src/modules/agent/store/hostProjection.ts` | `toSessionSummary()` 显式透传 `subagent`（防 patch/snapshot 丢失） |
| `src/modules/agent/store/{types,store}.ts` | `orchestrationSettings` + `setOrchestrationSettings`（`host.orchestration.get/set` 水合）；`openSessionInSideViewport(id)`（桌面单栏自动分屏右开，移动单栏直接切换）；`promoteSubagent(id)` |
| `src/modules/agent/store/reminders.ts` | 对 `!subagent.promoted` 的子代理抑制桌面弹窗 / TTS / 未读角标噪音 |
| `src/modules/agent/sessionReferences.ts` | `splitReferences()` 增加剥离 `<codev-agent>` 与 `<codev-subagent-result>` |
| `src/modules/agent/subagentParser.ts` + `.test.ts` | `parseSubagentToolCall(message)` 识别 `codev(.exe)? agent <op>` 并解析结果 JSON；`toolFormat.ts` 归类为 `"subagent"` |
| `src/modules/agent/SubagentTree.tsx` | `SubagentParentCapsule`（父行右侧计数脉冲胶囊）、`SubagentChildList`（缩进直属子代理、显示已归档切换、右键停止/归档/提升） |
| `src/modules/agent/SubagentInvocationCard.tsx` | 订阅 `useAgentStore` 实时渲染 Harness 图标、角色、`runSeq`、只读/可写徽标、语义 `lastOutcome` 与并排查看/停止按钮 |
| `src/modules/agent/OrchestrationSettingsPanel.tsx` | `AgentSettings` → `"无限进化"` → `"orchestration"` 标签页（复用 `SettingCard`/`SettingRow`/`Switch`） |
| `src/modules/agent/AgentSidebar.tsx` | 顶层过滤 `!s.subagent \|\| s.subagent.promoted`；`activeProjectIds` 保留全量扫描；挂载胶囊与折叠子列表 |
| `src/modules/agent/AgentTranscript.tsx` & `turnTimeline.ts` | `SubagentInvocationCard` 渲染及折叠外可见；子代理视图顶部提供「返回父会话 / 提升为主会话」轻条 |
| `src/lib/i18n/index.ts` | 注册全部新增中英文文案键 |

---

## 三、验证门禁

1. `pnpm contracts:gen` && `pnpm contracts:check`
2. `node scripts/check-boundaries.mjs`
3. `pnpm check-types`
4. `pnpm vitest run src/modules/agent/subagentParser.test.ts`
5. `pnpm cargo check --workspace --tests`
6. `pnpm cargo test -p codev-host orchestration` && `pnpm cargo test -p codev-host ts_contracts_file_is_in_sync`
