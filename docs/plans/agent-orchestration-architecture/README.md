# Codev Agent 编排与协同体系总纲（P1–P4）

> **状态：正式分期规划草案（待审核对齐，尚未编码）。**
> 产品边界与运行时真相见 [CODEV.md](../../../CODEV.md)，工程红线见 [AGENTS.md](../../../AGENTS.md)。

本目录采用**渐进式纵向切片**思路，将“独立 `pi-rust` Subagent、Codev 跨 Agent 编排（A2A / A2Subagent）、双轨收敛去冗余、项目长期 Bot 与记忆”拆解为 **P1 → P4 四个独立可验收阶段**，避免在一期把所有远期假设一次性固化成迁移债务。

---

## 一、四阶段总览与推进顺序

| 阶段 | 文档 | 核心目标 | 边界与纪律 |
| --- | --- | --- | --- |
| **P1（第一优先级）** | [P1：Pi Rust 独立 Subagent 插件与 Codev 适配](P1-pi-rust-subagent-plugin.md) | 打造**脱离 Codev 也能独立使用**的 `pi-rust` Subagent 插件（类 `docs/pi-manager` 形态），并在 Codev 中提供低侵入、零阻塞的层级树可视化适配 | 纯父子 Subagent，**不做**跨主会话邮箱、留言板、Bot、记忆；插件与 Codev 严格单写者隔离 |
| **P2（第二优先级）** | [P2：Codev 跨 Agent 编排与可靠邮箱体系](P2-codev-cross-agent-orchestration.md) | 在 `crates/codev-host` 建立宿主权威控制面，覆盖 `pi-rust / pi / Codex / Antigravity` 跨 Harness 编排、执行层权限边界、可靠邮箱协议与全交互可视化 | 复用 P1 前端 `SubagentNodeView`；逐个声明 `HarnessDriver` 能力矩阵，绝不伪造能力 |
| **P3（第三优先级）** | [P3：双轨适配收敛与冗余接口合并](P3-unification-and-dedup.md) | 等 P1 与 P2 实战验证后，抽出共享最小 Rust 核心 crate，实现 **Fail-Closed 宿主接管**，清理过渡期旁路与冗余接口 | 绝不提前过度抽象；Codev 内接管失败直接报错中止，杜绝双头 Broker 脑裂 |
| **P4（第四优先级）** | [P4：项目长期运维 Bot、留言板与持久记忆](P4-project-bot-board-memory.md) | 为每个项目引入跨 Session 永生的长期运维 Bot（`SOUL.md` + `MEMORY.md`）、项目共享留言板（零唤醒）与单库 SQLite FTS5 记忆检索 | P1–P3 期间**不建表、不写 Bot 轮换代码**，仅守住前向兼容字段约定 |

---

## 二、已验证的技术基线（实机探针与源码核查）

以下事实均已通过源码阅读与本机 `pi-rust 0.12.60` 实机探针核实，作为全系列规划的硬前提：

1. **`pi-rust 0.12.60` 本体无原生 Subagent**：内置工具仅 `read / bash / edit / write / grep / find / ls`，内置扩展仅 `codemode / llama.cpp / mcp / tool-search`。
2. **`--no-extensions` 支持显式白名单 `-e`**：`pi --help` 明确声明 `--no-extensions` 仅禁用自动发现与内置扩展，**显式传入 `-e <path>` 的扩展依然加载**。这使 Codev 可以在保持安全隔离的前提下精准挂载受信任的 P1 插件。
3. **进程级硬只读已实测可用**：`pi-rust` 支持 `--tools read,grep,find,ls`（进程级不注册 `bash / edit / write`），以及 `--max-cost <usd>` 成本熔断。
4. **预建 JSONL 第 2 行 `custom` 已实测通过**：本机离线探针验证，预建包含第 1 行 `type: "session"` 与第 2 行 `type: "custom" (customType: "codev-agent-meta")` 的 JSONL 后，以 `--mode rpc --session <path> --tools read,grep,find,ls` 启动 `pi-rust 0.12.60`，返回 `exit 0` 零报错，且 `pi-rust` 后续自动追加的条目会将 `parentId` 正确衔接到该第 2 行节点。
5. **零阻塞扫盘前提已具备**：[native_history.rs](../../../crates/codev-host/src/agent_host/native_history.rs) 已有 `(modified, size)` 内存缓存与 `64KB` 头部早退机制；P1 以独立 SQLite 索引为 O(1) 主查询、JSONL 第 2 行为自描述兜底，不引入全文扫盘。
6. **`pi-rust` OAuth 并发约束**：[coordinator.rs](../../../crates/codev-host/src/agent_host/coordinator.rs) 的 `check_pi_rust_provider_concurrency()` 当前禁止 OAuth 订阅认证下并行启动多个 `pi-rust` 进程（API Key 渠道允许并行），P1/P2 必须显式处理该策略。

---

## 三、全局架构纪律（全阶段共用）

1. **正交模型，不混维度**：
   - **实体类型 `kind`**：`session | subagent`（P4 扩展 `bot`）
   - **保留策略 `retention`**：`auto_archive | keep`（不与现有 `SessionBinding.temporary` 混用，后者继续专指“新建尚未发消息的空会话”）
   - **运行状态 `state`**：仅属内存/运行时投影（`running | waiting | idle | failed`），不与保留策略混为一谈
2. **单写者所有权**：任何时刻每份存储只有一个权威写者。P1 独立插件不写 `codev.sqlite3`；Codev 在 P1 仅以只读方式观测插件索引。
3. **权限必须执行层强制**：不以元数据字段或提示词假装实现只读；不具备强制能力的 Harness 宁可显式拒绝，不静默降级。
4. **物理平铺、逻辑成树**：严格遵守 `pi-rust` 的 `1 UUID = 1 顶层目录` 规范，不嵌套子目录；“提升为主会话”仅修改元数据，零文件搬迁。
5. **反膨胀红线**：不在单一 `codev-db` 之外再拆多套长期主库；不做脱离实际使用验证的看板、DAG 或云端联邦。
