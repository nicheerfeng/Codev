# Phase 1 开发设计规划书：全 Harness 单层直属子代理 MVP

> **状态：Phase 1 已落地并持续按实战反馈收敛（与源码同步）。**
> 所属总纲：[README.md](README.md)

## 当前落地口径修正（相对初版草案）

- **层级与配额**：`max_depth` 默认 `2`（含顶层主会话，即单层子代理），可在「设置 → 无限进化 → 子代理编排 → 高级选项」设为 `1–5`（同时作用于 `agent spawn` 与 `session attach`，附带环检测与子树高度校验）；`max_per_parent` 默认 `30`，仅统计 `!archived && !adopted && !promoted` 的活跃原生子代理。
- **能力与权限边界**：子代理默认 `workspace_write`，与父线程共享工具/技能/MCP 与 `CODEV_SESSION_*` 环境；**共享内置浏览器**由独立高级开关 `allowSubagentBrowser` 控制（默认 `false`）。
- **异步优先 + 必达回执**：`agent spawn` / `send` 立即返回；`agent wait` 默认超时收紧为 `30s` 并降级为可选短时卡点；`<codev-subagent-result>` 自动回执带 `queue: true` 防止主会话正忙丢通知。
- **真归档与正交语义**：主会话与子代理归档后**统一进入底部全局「已归档」抽屉**（移除父会话下局域「显示已归档」）；`attach / detach / promote` 绝不篡改 `archived`；`adopted` 子线程（收编老线程或人类「分叉为子线程」）不自动向父会话发回执唤醒，移出时干净还原 `subagent = None`。
- **CLI 与右键对齐**：新增 `codev agent rename`；抽出共享 `SessionContextMenu` 对齐主/子右键菜单（含并存的「分叉线程」与「分叉为子线程」）；移除「并排查看」按钮与自动双视口分屏；`codev session` 新增默认关闭的 `workspaceSessionRead` / `workspaceSessionManage` 双开关，`delete` 仅执行软归档，永久删除仅限人类右键确认。
- **内置技能总览**：在「无限进化 → 内置技能」统一预览后端单源下发的 `codev-agent`、`session`、`codev-web` 三份 `SKILL.md`。

---

## 一、目标与复杂度剪刀

Phase 1 直接在 `crates/codev-host` 建立全 Harness 通用的直属子代理控制面，让 `pi-rust`、`pi`、`Codex (ACP)`、`Antigravity (ACP)` 都能以**同一套协议、同一套 UI、同一套权限与回收机制**派发和管理子代理。

**首版明确剪裁（复杂度剪刀）**：
- **仅支持单层直属子代理（`depth = 1`）**：子代理不可继续派生孙代理，一期彻底避开多层递归死锁、嵌套 `yielding` 与多跳取消传播的复杂状态机（多级派生留给 Phase 2）。
- **不做跨主会话邮箱（Mailbox）、不做项目留言板、不做 Bot 与记忆**。
- **不建新二进制、不建第二套 SQLite、不写 QuickJS/Node 外挂 Broker**。

---

## 二、总体数据流与统一能力总线

完全复用 Codev 已验证的 `codev-session` / `codev-web` 本地能力架构：

```text
任意主会话 (Pi Rust / Pi / Codex / Antigravity / Custom ACP)
   │  Shell 调用: "<codev.exe>" agent <op>
   │  鉴权环境: CODEV_SESSION_PORT + CODEV_SESSION_ACCESS (已全 Harness 注入)
   ▼
crates/codev-host: POST 127.0.0.1:<port>/v1/agent-orchestration
   ├── Auth & Scope Guard      (回环校验 + per-runtime 密钥 + depth==0 校验 + 远端只读拦截)
   ├── SubagentManager         (Run 轮次管理、配额/预算、OAuth 认证校验、空闲进程回收)
   ├── HarnessDriver Adapter   (按目标 Harness 真实能力启动、取消、续聊)
   ├── codev-db (SQLite)       (扩展 host_sessions 血缘与 Run 摘要字段，单库权威)
   └── Live Event Bus (/v1/ws) (实时推送至桌面端与手机远端工作台)
```

### 顺手收口：`builtin_skill.rs`
将 [session_refs](../../../crates/codev-host/src/agent_host/session_refs/mod.rs)、[browser](../../../crates/codev-host/src/agent_host/browser/mod.rs) 与新增 `orchestration` 三把内置能力的 `SKILL.md` 物化、`current_exe()` 拼装与 `<codev-...>` 引导块剥离统一抽入极薄的 `builtin_skill.rs`（约 50 行），避免三份重复代码。

---

## 三、最小 CLI 原语与可选角色配置

### 3.1 8 个最小 CLI 原语（`"<codev.exe>" agent <op>`）

所有长文本参数（如 `prompt` / `message`）同时支持 `--stdin-json` 管道输入，规避 Windows 命令行长度与转义问题。

| 命令 | 核心参数 | 语义与行为 |
| --- | --- | --- |
| `agent models` | `[--harness <id>]` | 返回 `codev-host` 脱敏后的可用 Harness 与模型清单（复用 `pi_models.rs`，严禁暴露任何 API Key），供主 Agent 自主挑选合适模型 |
| `agent spawn` | `--name <short>` `[--profile <yaml_name>]` `[--role <role>]` `[--harness <id>]` `[--model <m>]` `[--thinking <t>]` `[--access read_only\|workspace_write]` `[--max-cost <usd>]` `[--request-id <id>]` `--prompt <text>` | 校验调用方 `depth == 0`、同父 `name` 唯一、树级上限、OAuth 认证合规与幂等 `request_id`；创建子会话并启动第 1 个 Run；返回 `{ sessionId, runId, runSeq, name, role, harnessId, state }` |
| `agent list` | `[--include-archived]` | 列出当前父会话名下全部直属子代理的血缘、Harness、模型、当前 `runSeq`、`state`、`lastOutcome`、`archived` |
| `agent read` | `<name_or_id>` `[--run-seq <n>]` `[--cursor <n>]` `[--limit <n>]` | 按游标增量读取指定子代理（或指定 Run）的 assistant 输出（复用现有分页历史读取器） |
| `agent wait` | `<name_or_id>...` `[--run-seq <n>]` `[--timeout <ms>]` | 事件驱动阻塞等待指定目标进入 `agent_settled`（若目标 Run 在 `wait` 前已结算则**立即返回不丢失通知**）；支持超时与取消（取消 `wait` 不误杀仍在运行的子代理） |
| `agent send` | `<name_or_id>` `[--mode followup\|steer]` `[--request-id <id>]` `--message <text>` | 为已有子会话开启新 `runSeq`（`run_id`）；若子代理空闲进程已休眠回收，自动按原会话与原权限策略惰性拉起 |
| `agent stop` | `<name_or_id>` | 中止目标子代理当前 Run 并清空排队消息，标记 `last_outcome = cancelled`，保留会话记录 |
| `agent archive` | `<name_or_id>` `[--unarchive]` | 由主 Agent（或人类在 UI）显式归档/取消归档子代理；**系统绝不自动物理删除子代理记录** |

### 3.2 可选角色预设：`.agents/subagents/*.yaml`（零配置也可直接 `spawn`）

- 项目目录支持放置无密钥、可进 Git、跨 Harness 复用的角色模板（例如 `.agents/subagents/reviewer.yaml`）：
  ```yaml
  name: reviewer
  role: code-reviewer
  harness: pi-rust          # 可选，默认继承父会话
  model: openai/gpt-4o-mini # 可选，按宿主脱敏模型清单校验
  access: read_only         # read_only | workspace_write
  instructions: |
    专注架构边界与回归风险审查，不直接修改业务代码。
  ```
- **不设硬门槛**：不写 YAML 时，主 Agent 依然可以随时零配置直接 `agent spawn --name ... --prompt ...`。

---

## 四、关键行为边界与工程护栏

### 4.1 记录永存 + 进程按需休眠
- **记录层面**：子代理一旦创建，会话记录与血缘元数据永久保留在 `codev-db` 与原生存档中，**不存在系统自动物理删除机制**；主 Agent 或人类可随时 `archive` 将其折叠收纳。
- **进程层面**：子代理结算（`agent_settled`）且无排队消息、且当前未被前端视口锁定观察时，Host 延迟回收其底层子进程释放内存；后续收到 `agent send` 或用户人工接管输入时，按原会话自动惰性拉起。

### 4.2 技能/MCP 继承与上下文隔离
- **技能与 MCP**：子代理默认继承与主会话一致的用户级技能与受信任配置基线（完全兼容提交 `f9414ac` 对 `pi-rust` 用户级技能与 `mcp.json` 的修复），仅在 `access = read_only` 时按执行层要求显式关闭写工具与未验证的写向 MCP。
- **上下文窗口**：子代理永远以**独立干净的上下文窗口**启动（不自动复制父会话全量历史，避免污染与爆 Token）；若需参考父会话细节，由父代理在 `prompt` 中摘要或通过现有 `codev-session` 按需读取。

### 4.3 执行层权限边界与 `HarnessDriver` 诚实矩阵
在 [driver.rs](../../../crates/codev-host/src/agent_host/driver.rs) 补充编排能力声明，**绝不靠提示词伪造只读**：
- **`pi-rust`**：`read_only` 强制组合 `--tools read,grep,find,ls` + `--no-mcp` + 剥离父浏览器/宿主引用授权；`workspace_write` 继承父会话技能/MCP 基线。
- **`acp:codex` / `acp:antigravity` / `pi` / 自定义 ACP**：按各自真实的执行层只读/写拦截能力诚实标注；若某 Harness 无法在执行层强制 `read_only`，显式报错拒绝或降级标注，绝不假装硬只读。
- **权限天花板与远端一致性**：子代理权限绝不超过父会话与工作区策略；远端只读设备（`remoteReadOnlyDevices`）在 Host 层统一禁止一切写向编排操作。

### 4.4 `Run` 轮次模型、防失控护栏与 OAuth 并发保护
1. **数据模型（扩展现有 `host_sessions`，零新建主库）**：
   - 新增可选字段：`origin_parent_session_id`（不可变派生来源）、`root_session_id`、`depth`（Phase 1 固定 `0` 或 `1`）、`agent_name`、`agent_role`、`access_mode`、`run_seq`、`completed_seq`、`last_request_id`、`last_outcome`（`completed | failed | cancelled | budget_exceeded | interrupted`）、`promoted`（提升为主会话标记）。
   - **严禁触碰现有 `SessionBinding.temporary`**（保留“空会话”原义）。
2. **防失控护栏**：单根会话最大直属子代理数（默认 `16`）、全局并行 Worker 槽位上限（默认 `min(4, cpu/2)`）、单 Run 超时上限、`pi-rust` 透传 `--max-cost`。
3. **响应式完成唤醒（无轮询）**：子代理 `agent_settled` 时，若父会话正在 `wait` 该 Run 则直接返回；若父会话未在 `wait`，Host 自动向父会话投递一条结构化完成回执（含 `sessionId / runSeq / lastOutcome / summary`）并排队唤醒父会话。
4. **OAuth 认证并发保护**：复用并统一走 `codev-host` 现有认证判定——API Key 渠道允许配额内并行；OAuth 订阅认证派发同 OAuth 身份时**立即明确拒绝**（不自动切换计费模型、不静默排队死锁），引导父代理通过 `agent models` 显式选用已配置的 API Key 模型或其它 Harness（如 `acp:codex`）。

---

## 五、前端一体化可视化（复用 `/v1/ws` 实时流）

因为完全收口在 `codev-host`，桌面端与远端 `mobile.html` **天然零轮询获得完整实时流**：

1. **侧边栏折叠层级树（[AgentSidebar.tsx](../../../src/modules/agent/AgentSidebar.tsx)）**：
   - 主列表默认仅展示顶层会话（`!origin_parent_session_id || promoted`），保持清爽不刷屏；
   - 有子代理的父会话右侧展示轻量状态胶囊（运行中带脉冲点与计数），点击展开直属子代理列表（含 Harness 徽标、`lastOutcome` 语义状态、以及“显示已归档”折叠开关）；
   - 右键/操作菜单支持 **“归档 / 取消归档”**、**“停止当前轮次”** 与 **“提升为主会话（Promote）”**（保持 `origin_parent_session_id` 不可变，仅置 `promoted = true`，零文件搬迁）。
2. **对话流统一子代理卡片（[AgentTranscript.tsx](../../../src/modules/agent/AgentTranscript.tsx)）**：
   - 将 `agent spawn / wait / send / stop` 渲染为统一结构化 `SubagentInvocationCard`（展示目标 Harness 图标、角色名、`runSeq`、只读/可写徽标、实时状态与摘要）；
   - 点击卡片直接在 Codev 现有**并排多视口 / 右侧抽屉**打开子代理实时对话流，人类随时可观战、人工插话接管或一键停止。
3. **按需注入开关**：在 Agent 设置提供显式开关控制是否向会话注入 `<codev-agent>` 引导块（普通单轮问答零额外 Token 开销）。

---

## 六、Phase 1 验收清单

- [ ] **全 Harness 互通**：`pi-rust → pi-rust`（API Key）、`pi-rust → acp:codex`、`acp:codex → pi-rust` 均可通过同一套 `"<codev.exe>" agent ...` 完成 `spawn / wait / send / stop / archive`。
- [ ] **脱敏模型与 YAML**：`agent models` 返回完整可用模型且零密钥泄露；`.agents/subagents/*.yaml` 与零配置临时 `spawn` 均可用。
- [ ] **权限与 OAuth 护栏**：`pi-rust` `read_only` 子代理无法调用 `write/edit/bash/mcp`；OAuth 派发同 OAuth 立即清晰拒绝不死锁；远端只读设备无法触发写向编排。
- [ ] **记录永存 + 进程休眠**：子代理结算空闲后底层进程按预期回收释放内存；再次 `agent send` 自动惰性拉起原会话并正确递增 `runSeq`；系统绝不自动删除子代理记录。
- [ ] **实时可视化与零回归**：桌面端与手机端实时可见子代理流式输出、状态胶囊、折叠树与手动归档/提升；关闭编排开关时普通会话零额外 Token 与性能开销。
- [ ] **工程门禁**：`pnpm check-boundaries`、`pnpm contracts:check`、`pnpm check-types`、`pnpm cargo check --workspace --tests` 全绿。
