# Codev 通用 Agent 编排控制面架构方案（Phase 1–3）

> **状态：Phase 1 与 Phase 2 的主体能力已落地运行；Phase 3（Bot 管家 Stage 0–3 主骨架）已落地运行，进阶治理/FTS5/离线推送按需迭代。**
> 产品边界与运行时真相见 [CODEV.md](../../../CODEV.md)，工程红线见 [AGENTS.md](../../../AGENTS.md)。

---

## 一、核心架构决定：单一控制面 + 薄适配器

经过前序对“独立 `pi-rust` 插件自建 Broker”方案的实机试错与复盘，本体系正式确立单一架构主线：

> **由 `crates/codev-host`（`Arc<Host>`）担任唯一的通用 Agent 编排与可观测控制面；`pi-rust`、`pi`、`Codex (ACP)`、`Antigravity (ACP)` 与自定义 ACP 只通过极薄的能力适配器接入，不再为任何单一 Harness 另建平行 Broker、独立二进制或第二套 `state.sqlite`。**

### 为什么放弃“独立 `pi-rust` 插件自建控制面”？

1. **消除双脑撕裂**：`codev-host` 已经统一掌握进程树回收（Windows Job Object）、单库 SQLite（`codev-db`）、脱敏模型目录（`pi_models.rs`）、运行配额与 `/v1/ws` 桌面/手机实时流。在插件内再起独立 Broker 与第二套数据库，必然引发所有权冲突、配置割裂与重复维护。
2. **一次投入、全 Agent 复用**：通过 Codev 已验证的本地能力总线（与 `codev-session` / `codev-web` 完全同构的 `"<codev.exe>" <cmd>` + `CODEV_SESSION_PORT` + `CODEV_SESSION_ACCESS` + 回环 Axum + 物化 `SKILL.md`），零扩展即可穿透全部 Harness，天然实现全 Agent 互相派发与协同。
3. **保留正确的独立性**：`pi-rust` 依然保留自身独立的二进制版本、`sessions/` 与 `agent/` 配置目录隔离；项目级角色预设 `.agents/subagents/*.yaml` 保持纯文本、无密钥、跨 Harness 复用。

---

## 二、六大正交概念（分阶段引入，绝不混叠）

```text
Harness      决定 Agent 如何运行（pi-rust / pi / Codex / Antigravity）
Session      决定 Agent 拥有什么对话历史与上下文
Run          决定某个 Session 内正在执行哪一次具体任务（及结束原因）
Workspace    决定 Agent 在哪里工作与文件权限边界
Host         决定统一调度、授权、休眠回收、实时投影与历史还原
Actor        决定跨 Session 永生的稳定寻址身份（仅 Phase 3 引入项目 Bot 时激活）
```

---

## 三、三阶段渐进路线图

| 阶段 | 文档 | 核心范围 | 刻意裁剪（防过度设计） |
| --- | --- | --- | --- |
| **Phase 1（已落地）** | [Phase 1：全 Harness 子代理与线程库 MVP](Phase1-unified-subagent-mvp.md)（[代码级设计](Phase1-code-level-design.md)） | `codev-host` 权威编排控制面（`max_depth` 默认 `2`、范围 `1–5`；`max_per_parent` 默认 `30`）、9 个 CLI 原语（含 `rename`）、`codev session` 工作区双开关（`list` + 受控整理 + 软归档 `delete`）、真归档正交化、`fork` 并存「分叉为子线程」（`adopted` 静默不唤醒）、`allowSubagentBrowser` 默认关、无限进化 → 「内置技能」总览页、`/v1/ws` 实时投影 | 不做留言板/Bot/记忆 |
| **Phase 2（主体已落地）** | [Phase 2：多级派生、能力交集与跨主会话邮箱](Phase2-multihop-and-mailbox.md) | 多级派生（`max_depth` 可配 `1–5`）、`wait`/`mail ask` 的 `yielding` 让出并发槽位与 `WAIT_CYCLE_DETECTED` 环检测、`trace_id` 整树 `agent stop --tree` 级联取消、可靠跨主会话邮箱（`codev-db` 的 `agent_messages` 表：`IDEMPOTENCY_CONFLICT` 载荷冲突检测、`hop_count` 上限 5 的唤醒降级、崩溃恢复 `unknown`、`ask/reply` 超时 CAS）、跨工作区邮件开关默认关 | 未做 FIFO 公平唤醒队列与取消优先、能力集合交集权限模型、人类必审权限请求防绕过 |
| **Phase 3（主骨架已落地）** | [Phase 3：项目长期运维 Bot、留言板与记忆](Phase3-project-bot-board-memory.md)（[Bot 管家体系交互与递进路线图](Phase3-bot-steward-architecture-roadmap.md) · [SOUL/MEMORY/项目地图与双层收菜反哺架构设计书](Phase3-soul-memory-project-map-harvest-architecture.md)） | 跨 Session 永生的项目长期 Bot（`SOUL.md / MEMORY.md` + 容错轮换）、全局唯一总管家（双层收菜/上供与定时反哺）、真源优先的 `PROJECT-MAP` 活地图与宿主记忆护栏、悬浮 Bot 专属视图与多 `@` 单跳扇出、零唤醒共享白板与 Freedom 信息箱、单库 `codev-db` SQLite FTS5 记忆索引 | Bot 属 `Actor` 身份，严禁新增 `BotDriver`；不做自由网状群聊室与重型看板 |

---

## 四、全局架构红线

1. **单一真相与单库收口**：所有会话血缘、轮次与未来邮箱/记忆索引全部收口在现有 [crates/codev-db](../../../crates/codev-db) 与 `Arc<Host>`，严禁引入第二套调度状态库。
2. **记录永存，进程按需休眠**：子代理会话记录不做系统自动物理删除，必须由主 Agent 或人类显式归档（`archive`）；但底层子进程在结算空闲后必须由 Host 延迟回收释放内存，下次 `send` 自动按原会话惰性拉起。
3. **技能/MCP 继承主基线，上下文窗口独立**：第一阶段子代理继承主会话的技能与 MCP 基线（只读模式按显式能力收紧），但保持**干净独立的上下文窗口**（不默认拷贝父会话全量历史，按需通过现有 `codev-session` 读取片段）。
4. **正交字段不混用**：`kind`（`session | subagent`）、`archived`（归档态）、`state`（当前运行态）与 `last_outcome`（上轮结束原因）严格分离，绝不混用现有 `SessionBinding.temporary`（专指新建未发消息的空会话）。
5. **诚实能力边界**：不靠提示词伪造只读或跨 Harness 能力；不具备执行层强制能力的约束必须诚实降级或明确拒绝。
