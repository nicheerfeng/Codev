# P4 开发设计规划书：项目长期运维 Bot、共享留言板与持久记忆

> **优先级：P4（第四优先级 / 远期演进方向）。**
> 所属总纲：[README.md](README.md) · 前置依赖：[P2](P2-codev-cross-agent-orchestration.md)、[P3](P3-unification-and-dedup.md)
>
> **克制声明**：在 P1–P3 期间，**不建本文件涉及的任何数据库表，不编写 Bot 轮换或记忆索引代码**，只守住 P1–P3 已确立的正交字段约定（`kind` / `retention` 与预留寻址扩展位）。待前面的编排与邮箱底座经真实高频使用验证后，再按本规划推进。

---

## 一、核心理念：为什么 Bot、留言板与记忆自然长在 P2/P3 之上

1. **项目长期运维 Bot（吸收 Orca Bot 最核心的 10%）**：
   - 任何单次 LLM Session 都有上下文寿命（会压缩、老化或切换 Harness/Model），而“项目运维管家”需要跨 Session 永生。
   - **本质上，Bot 只是 P2/P3 通信体系上的一个持久逻辑地址（`bot:<bot_id>`）**：它拥有独立纯文本身份与记忆目录，动态映射到当前值班的 `active_session_id`。
2. **项目共享留言板（Blackboard）**：
   - 补齐 P2 定向邮箱无法优雅解决的“多对多异步态势同步”场景（例如分支锁、已知回归、阶段性结论交接），核心铁律是**写入永远零唤醒**，零 Token 乒乓风险。
3. **两阶段记忆机制（文件为真相源，SQLite 为检索加速层）**：
   - 记忆绝不锁死在黑盒数据库里：纯文本 Markdown 让人机共读（人类可直接在 Codev 双阅读器审阅纠偏），单库 [crates/codev-db](../../../crates/codev-db) 的 SQLite FTS5 负责毫秒级全文召回。

---

## 二、项目长期运维 Bot 设计草案

### 2.1 持久目录结构（纯文本真相源，天然跨 Harness）

每个项目按需启用项目 Bot，其 Home 目录仅含纯文本文件（具体默认存放于 `<appData>/bots/<workspace_hash>/` 还是项目内 `.codev/bot/`，在进入 P4 时按用户习惯拍板）：

```text
<bot_home>/
  ├── SOUL.md       # 职责边界、架构红线、工作风格与禁止事项
  ├── MEMORY.md     # 精炼长期记忆索引（严格控长，作为每次新值班会话的启动上下文）
  └── memory/       # 按专题或阶段沉淀的详细记忆（按需检索与读取）
        ├── architecture-decisions.md
        └── incident-log.md
```

- 今天用 `pi-rust` 值班，明天切到 `Codex` 或 `Antigravity`，读的都是同一份 `SOUL.md` + `MEMORY.md`，零供应商锁定。

### 2.2 寻址解析与值班 Session 轮换语义（回应评审第 2 点）

明确 Bot 身份与值班 Session 切换时的消息路由规则，避免冲突与丢消息：

1. **寻址映射表（`agent_actors`）**：
   - `actor_id`（`bot:<id>`）、`workspace_id`、`display_name`、`home_dir`、`preferred_harness`、`preferred_model`、`active_session_id`、`rotation_epoch`。
2. **排队消息路由铁律**：
   - 发往 `bot:<id>` 的未投递消息（`state = queued`），在进入 `delivering` 前**动态解析为当前最新 `active_session_id`**；
   - 已在旧值班 Session 中进入 `delivering / accepted` 的消息仍由旧 Session 完成收尾；
   - **值班交接协议（Handoff）**：当值班 Session 上下文接近阈值或用户切换 Harness 时，Host 先暂停向旧 Session 派发新队列，触发旧 Session 将本班要点沉淀至 `MEMORY.md / memory/`，随后递增 `rotation_epoch` 并切换 `active_session_id` 至新 Session，再恢复投递队列。

---

## 三、项目共享留言板（Blackboard）设计草案

- **数据落盘**：在 `crates/codev-db` 新增 `workspace_board` 表（`id, workspace_id, topic, author_actor, status[open|pinned|resolved], content, created_at, updated_at`）。
- **最小原语**：`agent board post / read / pin / resolve`。
- **核心约束**：
  - 写入留言板**永远不触发任何 Agent 唤醒**；
  - 在 Codev 工作区 Agent 顶栏提供轻量只读/可编辑弹窗，人类随时可置顶、改写或关闭条目（与面向人类个人碎片备忘的记事本职责严格分离）。

---

## 四、持久记忆索引设计草案

- **Stage 1（纯文件起步）**：Bot 与主会话通过标准文件读写维护 `MEMORY.md` 与 `memory/*.md`，验证真实检索痛点前不写索引引擎。
- **Stage 2（单库 SQLite FTS5 加速）**：
  - 在现有 `crates/codev-db`（绝不拆第二套主库）中新增 `agent_memories` 表与 `agent_memories_fts`（FTS5 虚表，`rusqlite` 原生支持、零外部服务依赖）；
  - 文件变更时增量更新索引，对外暴露 `agent memory search / save` 原语；
  - 抽象极薄 `MemoryStore` trait，为未来若确需接入本地/远端语义向量检索留出可替换后端，上层协议保持不变。

---

## 五、进入 P4 前的准入条件

满足以下条件后再启动 P4 编码：
1. P1–P3 均已稳定合入并经连续日常项目实战验证；
2. 跨会话邮箱的投递恢复、取消传播与权限边界无已知缺陷；
3. 明确确认项目 Bot 目录默认路径（项目内 `.codev/bot/` vs `<appData>/bots/`）与是否需要定时巡检/自动触发机制。
