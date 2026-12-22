# Phase 3 开发设计规划书：项目长期运维 Bot、共享留言板与持久记忆

> **优先级：Phase 3（远期演进方向，Phase 1–2 期间严禁抢跑建表或写轮换代码）。**
> 所属总纲：[README.md](README.md) · 前置依赖：[Phase 1](Phase1-unified-subagent-mvp.md)、[Phase 2](Phase2-multihop-and-mailbox.md)

---

## 一、核心定位与两条铁律

1. **Bot 是持久身份与职责（`Actor`），绝不是一种特殊 `Harness`**：
   - 项目 Bot 可以在不同值班周期无缝切换 `pi-rust`、`Codex` 或 `Antigravity`；
   - **严禁在 `HarnessDriver` 中新增 `BotDriver` 承载 Bot 业务**——Bot 位于 `Actor` 层，完全复用 Phase 1–2 稳定的宿主编排与邮箱底座。
2. **文件为记忆真相源，SQLite 仅作检索加速层**：
   - 人类可直接在 Codev 双阅读器审阅、修改与纠偏 Bot 的长期记忆，避免黑盒幻觉累积；
   - 所有检索索引统一收口在现有单库 [crates/codev-db](../../../crates/codev-db)，绝不拆出多套主库。

---

## 二、项目长期运维 Bot 蓝图

### 2.1 持久 Home 目录（纯文本 Markdown，天然跨 Harness）

```text
<bot_home>/
  ├── SOUL.md       # 职责边界、架构红线、工作风格与禁止事项
  ├── MEMORY.md     # 精炼长期记忆索引（严格控长，作为每次新值班会话的启动锚点）
  └── memory/       # 按专题或阶段沉淀的详细记忆（按需查阅与检索）
        ├── architecture-decisions.md
        └── incident-log.md
```

*(默认放 `<appData>/bots/<workspace_hash>/` 还是项目内 `.codev/bot/`，进入 Phase 3 时拍板。)*

### 2.2 寻址映射与容错值班轮换

1. **注册表（`agent_actors`）**：`actor_id (bot:<id>)`、`workspace_id`、`home_dir`、`preferred_harness`、`preferred_model`、`active_session_id`、`rotation_epoch`。
2. **消息路由语义**：
   - 发往 `bot:<id>` 的未投递消息（`queued`）在进入 `delivering` 时动态解析为最新 `active_session_id`；
   - 已在旧值班 Session 中开始执行（`delivering / accepted`）的消息由旧 Session 收尾。
3. **容错交接协议（应对旧会话崩溃 / 上下文耗尽 / 模型不可用）**：
   - **正常轮换**：暂停旧 Session 新队列 → 触发旧 Session 沉淀本班要点至 `MEMORY.md / memory/` → 递增 `rotation_epoch` 并切换 `active_session_id` → 恢复投递队列。
   - **交接失败降级**：若旧会话崩溃或上下文耗尽无法完成摘要，严禁令 Bot 永久卡死。Host 递增 `rotation_epoch` 强制切班，新值班 Session 携带**最近一次成功落盘的 `MEMORY.md`** 恢复，旧会话未完成事项显式标为 **`pending_verification`（待确认）** 提示新班次或人类核查。

---

## 三、项目共享留言板（Blackboard）与持久记忆

1. **项目共享留言板（`workspace_board` 表）**：
   - 原语：`agent board post / read / pin / resolve`；
   - 核心铁律：**写入留言板永远不自动唤醒任何 Agent**，零 Token 乒乓风险；
   - 与面向人类个人碎片备忘的记事本职责严格分离。
2. **两阶段记忆演进**：
   - **Stage 1**：纯文件维护 `MEMORY.md` + `memory/*.md`；
   - **Stage 2**：在 `crates/codev-db` 增量开启 `agent_memories` + **SQLite FTS5**（`rusqlite` 原生支持、零外部服务），监听文件变更增量重建索引，提供 `agent memory search / save`。暂不做向量数据库、自动记忆提取与定时巡检。

---

## 四、进入 Phase 3 的准入条件

1. Phase 1–2 全部稳定落地并经连续日常项目实战验证；
2. 跨会话邮箱的崩溃恢复、环检测与能力集合权限边界无已知缺陷；
3. 明确确认 Bot 目录默认路径（`<appData>` vs `.codev/bot/`）。
