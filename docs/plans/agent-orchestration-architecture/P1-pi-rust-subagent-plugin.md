# P1 开发设计规划书：`pi-rust` 独立 Subagent 插件与 Codev 适配

> **优先级：P1（第一优先级，可作为独立开发任务立项推进）。**
> 所属总纲：[README.md](README.md)

---

## 一、定位与核心目标

1. **独立可用（脱离 Codev）**：以类似 [docs/pi-manager](../../pi-manager/README.md) 的**独立插件包**形态，为 `pi-rust` 提供原生 Subagent 编排能力。用户在任意终端通过 `pi install <path>` 或 `pi -e <path>` 即可直接拥有子代理派发、等待、续聊与级联停止能力。
2. **Codev 低侵入适配**：Codev 在 P1 阶段**不重写编排引擎**，只负责三件事：
   - 以受控方式精准加载该插件；
   - 以 **O(1) 只读方式**投影父子血缘树（零新增扫盘阻塞）；
   - 建立一套干净、未来可供 P2 直接复用的前端层级树与卡片可视化组件（`SubagentNodeView`）。
3. **明确边界（P1 不做什么）**：不做跨主会话邮箱（Mailbox）、不做项目留言板（Blackboard）、不做跨 Harness（Codex / AGY）、不做长期 Bot 与记忆索引。

---

## 二、载体形态与运行时选型（核心拍板项）

插件对外形态统一为标准 **Pi Extension 插件包**（类似 `docs/pi-manager`，提供原生 Tool 注册与生命周期钩子，而不是仅靠纯 Shell Prompt 拼接），但底层执行载体存在两个实现路线，需在开工前拍板：

### 方案 A（推荐）：QuickJS 极薄扩展壳 + 随包 Rust 轻量伴生 CLI（`pi-subagent-ctl`）

```text
pi-rust-subagent/
  ├── package.json             # Pi 插件清单
  ├── index.ts                 # 极薄 QuickJS 扩展（~120 行）：注册 6 个 Tool + 钩子，通过 pi.exec 转发
  ├── bin/pi-subagent-ctl.exe  # 零 Node 依赖 Rust 轻量控制程序（负责 Broker、SQLite 索引、子进程树与配额）
  └── README.md
```

- **优点**：
  - 直接运行在 `pi-rust` 默认的 **QuickJS** 扩展引擎中，**彻底零 Node 进程常驻内存**（避免此前踩过的 `pi-rust` 运行期间 `node-runtime` 内存高占用问题）；
  - 进程树强杀（Windows Job Object / `taskkill`）、SQLite WAL、本地 IPC 在 Rust 中远比 JS 稳定；
  - Rust 核心逻辑在 **P3 阶段可直接拆入共享 crate 合并进 `codev-host`**，零语言翻译重写成本。
- **代价**：需要随插件编译/分发一个平台二进制（在 Windows 开发环境下直接用现有 Rust 工具链构建，成本可控）。

### 方案 B（备选）：纯 Node Extension（`--extension-runtime node`，最贴近 `docs/pi-manager`）

```text
pi-rust-subagent/
  ├── package.json
  ├── index.ts                 # Node 扩展入口
  └── src/{broker,service,worker,store,sessions}.mjs
```

- **优点**：纯 JS/TS，可直接复用 `docs/pi-manager` 的大量设计结构，开发启动最快。
- **代价**：
  - 强制 `pi-rust` 切换 `--extension-runtime node`，每个活跃 `pi-rust` 会话都会拉起 Node 扩展运行时（重新引入内存开销）；
  - Windows 文件锁/进程树管理弱于 Rust；
  - 到 P3 与 Rust `codev-host` 合并时，Broker 核心逻辑需要用 Rust 重写一遍。

> **建议**：优先采用 **方案 A（QuickJS 薄扩展 + Rust Helper）**；仅当希望极速做原型验证且能接受 `--extension-runtime node` 时选方案 B。

---

## 三、插件内部架构设计

### 3.1 6 个最小原生 Tool 原语

聚焦纯树形父子协作，克制工具数量（告别 `pi-manager` 的 17 个工具）：

| 工具名 | 参数 | 行为与语义 |
| --- | --- | --- |
| `subagent_spawn` | `name`, `role?`, `prompt`, `model?`, `thinking?`, `readOnly?` (默认 `false`), `retention?` (`auto_archive` 默认 \| `keep`), `maxCostUsd?` | 校验 `depth < maxDepth`（默认 `3`）与同父 `name` 唯一；预建子会话 JSONL（第 2 行写 `codev-agent-meta`）；按配额拉起 `pi --mode rpc --session <path>`；返回 `{ sessionId, name, role, status, sessionPath }` |
| `subagent_list` | `includeArchived?` | 列出当前父会话名下所有子代理的血缘、角色、保留策略、状态与简要统计 |
| `subagent_read` | `target` (`name` 或 `sessionId`), `cursor?`, `limit?` | 按字节/条目游标增量读取子代理最新 assistant 输出（绝不一次倾倒全量原始日志） |
| `subagent_wait` | `targets[]`, `cursor?`, `timeoutMs?` | 事件驱动阻塞等待任意/全部目标进入 `agent_settled` 或 `failed`；**等待期间主动让出全局并发槽位 (`yielding`)** 防递归死锁；支持外部取消而不误杀子进程 |
| `subagent_followup` | `target`, `message`, `mode?` (`followUp` 默认 \| `steer`) | 向已有子代理追加指令；若子代理空闲进程已被回收，自动按原 `--session <path>` 惰性拉起续聊 |
| `subagent_stop` | `target`, `cascade?` (默认 `true`) | 中止目标子代理当前轮次、清空其排队消息并（可选）级联中止其后代进程树；保留会话存档供后续查看或 `followup` |

### 3.2 正交模型与执行层硬约束

1. **三正交维度（绝不混用）**：
   - `kind`: `session | subagent`
   - `retention`: `auto_archive`（一次性任务默认：结算后标记归档，不污染顶层列表，支持自动/手动 GC，随父删除时可级联清理） vs `keep`（长期子代理：不自动归档，常驻父节点折叠树，可随时一键提升为主会话）
   - `state`: 运行态内存投影（`queued | running | waiting | idle | failed | stopped`）
2. **真执行层只读（`readOnly: true`）**：
   - 启动子 `pi-rust` 时硬传 **`--tools read,grep,find,ls`**（已实测 `pi-rust 0.12.60` 生效）。
   - 子进程工具集中根本不存在 `bash / edit / write`，同时天然禁止只读子代理递归派生孙代理。
   - 若父会话本身是 `readOnly`，则强制向下继承（权限天花板，子绝不高于父）。
3. **成本与深度护栏**：
   - 强制 `depth <= 3`（可配上限）；
   - 透传 `pi-rust` 原生 `--max-cost <usd>`，防止失控子代理烧干余额。
4. **并发调度与防死锁**：
   - 全局 `maxWorkers` 配额（默认 `min(4, cpu_count / 2)`，可配置）；
   - `subagent_wait` 进入等待时立刻释放自身槽位（`yielding`），唤醒返回时按 **FIFO 队列**重新取回槽位，支持取消优先；
   - 严格以 **`agent_settled`**（而非 `agent_end`）作为结算信号，结算后若无排队消息则延迟回收子进程释放内存。
5. **OAuth vs API Key 并发策略**：
   - 检测生效 provider 认证方式：API Key 渠道默认放开并行；
   - OAuth 订阅认证默认开启保护（拒绝并发并明确提示可指定 API Key 模型或显式开启 `allowOAuthConcurrency` 配置项，风险自担）。

### 3.3 持久化与状态所有权（单写者 + 零脑裂）

- **独立状态库**：存放于 `<PI_CODING_AGENT_DIR>/subagents/state.sqlite`（WAL 模式），仅由插件本地 Broker 写入，**绝不触碰 Codev 的 `codev.sqlite3`**。
- **表结构（仅 1 张极简表 `subagent_sessions`）**：
  - `session_id TEXT PRIMARY KEY`
  - `parent_session_id TEXT NOT NULL`
  - `root_session_id TEXT NOT NULL`
  - `depth INTEGER NOT NULL`
  - `agent_name TEXT NOT NULL`
  - `agent_role TEXT`
  - `retention TEXT NOT NULL`（`auto_archive | keep`）
  - `read_only INTEGER NOT NULL`
  - `status TEXT NOT NULL`
  - `session_path TEXT NOT NULL`
  - `cwd TEXT NOT NULL`
  - `pid INTEGER`
  - `completed_seq INTEGER NOT NULL DEFAULT 0`
  - `created_at INTEGER NOT NULL`、`updated_at INTEGER NOT NULL`
- **物理平铺 JSONL + 第 2 行自描述锚点**：
  - 子会话仍落盘在 `pi-rust` 原生会话根目录下，严格遵循 **`1 UUID = 1 顶层目录`**（`<sessions>/<child_uuid>/<ts>_<child_uuid>.jsonl`），绝不嵌套子目录。
  - 启动子进程前，先原子创建初始 JSONL：
    - 第 1 行：`{"type":"session","version":3,"id":"<uuid>","timestamp":"...","cwd":"..."}`
    - 第 2 行：`{"type":"custom","id":"meta0001","parentId":null,"timestamp":"...","customType":"codev-agent-meta","data":{"v":1,"kind":"subagent","retention":"auto_archive","parentSessionId":"...","rootSessionId":"...","agentName":"...","role":"...","depth":1,"readOnly":false}}`
  - 启动 `pi-rust` 时传 `--session <path>`（已实测 `pi-rust 0.12.60` 零报错加载并自动将后续条目 `parentId` 接续至 `meta0001`）。

---

## 四、Codev 侧适配设计（低侵入、O(1) 零阻塞）

Codev 在 P1 阶段定位为**“受控加载器 + 只读可视化宿主”**，改动克制且完全面向 P2 复用：

### 4.1 插件的受控加载（不破现有隔离安全）

- 在 [pi_rust.rs](../../../crates/codev-host/src/agent_host/pi_rust.rs) 的 `launch_args()` 中：
  - 当用户在 Agent 设置开启“Pi Rust Subagent 插件”时，仍保留 `--no-extensions --no-mcp --no-skills` 安全基线，仅额外追加 **`-e <managed_plugin_entry>`**（已实测 `--no-extensions` 允许显式 `-e` 路径生效）。
  - 通过环境向插件传递 `PI_SUBAGENT_SESSION_ROOT`（指向 Codev 托管的 `pi-rust/sessions` 根目录），确保子会话落盘在 Codev 可观测的同一会话根下。

### 4.2 后端零阻塞投影（绝不新增全文扫盘）

1. **主路径（O(1) 只读 SQLite）**：
   - `crates/codev-host` 新增极薄的只读读取器，以 **`SQLITE_OPEN_READ_ONLY`** 读取 `<pi_rust_profile>/subagents/state.sqlite`，获取 `session_id -> SubagentMeta` 映射表（耗时 < 1ms，无锁竞争）。
2. **兜底路径（复用现有头部早退，0 新增 I/O）**：
   - 在 [native_history.rs](../../../crates/codev-host/src/agent_host/native_history.rs) 的 `parse_summary` 头部循环中，顺手识别第 2 行 `customType == "codev-agent-meta"`，在原有的 `id / cwd / first_user` 早退逻辑内零成本补全血缘（即使没有 `state.sqlite`，外部拷贝来的 JSONL 也能自动成树）。
3. **契约增量（`SessionSummary` / `contracts.rs`）**：
   - 仅增加一个可选嵌套对象 `subagent?: { parentSessionId, rootSessionId, depth, name, role, retention, readOnly, liveStatus? }`，**绝不触动现有 `temporary` 字段语义**。

### 4.3 前端可视化体系（`SubagentNodeView`，直接供 P2 复用）

1. **侧边栏层级树（[AgentSidebar.tsx](../../../src/modules/agent/AgentSidebar.tsx)）**：
   - 主列表仅显示顶层会话（`!subagent`），保持清爽不刷屏；
   - 有子代理的父会话行右侧展示轻量状态胶囊（运行中显示脉冲点与计数，如 `1 运行中 · 共 3`）；
   - 点击展开折叠层级树（支持最多 3 层缩进）：默认展示 `keep` 与 `running` 子代理，折叠区底部提供“显示一次性已归档（N）”轻量切换；
   - 右键/操作菜单支持 **“提升为主会话”**（清空父关联并改 `retention = keep`，零文件搬迁）与 **“打开只读查看”**。
2. **对话流统一子代理卡片（[AgentTranscript.tsx](../../../src/modules/agent/AgentTranscript.tsx) + [toolFormat.ts](../../../src/modules/agent/toolFormat.ts)）**：
   - 解析 `subagent_spawn / subagent_wait / subagent_followup / subagent_stop` 的结构化 `details` 字段，渲染统一的 **`SubagentInvocationCard`**（展示角色、短名、只读徽标、实时状态与结果摘要）；
   - 点击卡片可在 Codev 现有**并排多视口 / 右侧抽屉**中打开该子会话的完整历史与实时尾随输出。

---

## 五、P1 验收清单与待拍板项

### 验收标准

- [ ] **脱离 Codev 独立验收**：纯终端运行 `pi -e <plugin>`，能完成 `spawn`（含 `readOnly: true` 实测无法调用 `write/bash`）、并行 2 个子代理、`wait`（`maxWorkers=1` 下嵌套派生不死锁）、`followup`（空闲回收后重新拉起）、`stop`（级联中止无孤儿进程）。
- [ ] **Codev 适配验收**：在 Codev 中开启插件跑完多级 `pi-rust` 子代理后，左侧边栏正确显示折叠层级树、`auto_archive` 不污染主列表、点击对话流卡片可查看子会话内容、启动与刷新历史列表无明显卡顿。
- [ ] **隔离验收**：不污染 `codev.sqlite3` 写权，不破坏现有 `SessionBinding.temporary` 与普通会话交互。

### P1 开工前待拍板项

1. **载体实现路线**：选 **方案 A（QuickJS 薄扩展 + Rust Helper，零 Node 内存驻留，强烈推荐）** 还是 **方案 B（纯 Node 扩展 `--extension-runtime node`）**？
2. **源码仓库放置**：P1 插件源码先放在 `codev-dev` 仓库独立目录（如 `packages/pi-rust-subagent/` + 独立 crate，方便同步联调与 P3 合并），还是单独新建独立 Git 仓库？
3. **OAuth 并发默认策略**：默认保持串行保护并给显式设置开关，还是允许用户直接放开？
