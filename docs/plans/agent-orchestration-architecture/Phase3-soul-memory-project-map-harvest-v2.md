# Phase 3 架构设计书（v2 · 极简务实版）：真源优先的 SOUL / MEMORY / PROJECT 体系与双层收菜反哺闭环

> **状态：v2 修正草案（待人类评估确认后分阶段施工）**  
> **前序版本**：[v1 深度设计书](Phase3-soul-memory-project-map-harvest-architecture.md)（已保留对照）  
> **所属总纲**：[README.md](README.md) · **工程红线**：[AGENTS.md](../../../AGENTS.md) · **产品边界**：[CODEV.md](../../../CODEV.md)  
> **代码基线**：`crates/codev-db` schema v9 · `crates/codev-host/src/agent_host/bot/` · `src/modules/agent/bot/`

---

## 0、v1 → v2 大方向设计修正（核心减法清单）

经过复盘，v1 在工程控制上偏重、限制过严。v2 回归**“信任 Agent 自主演进、用极简快照兜底、靠克制提示词定品位”**的第一性原理，砍掉所有不必要的重型机制：

| 维度 | v1 设计（过重，已废弃） | v2 修正（极简落地） |
| :--- | :--- | :--- |
| **Agent 读写权限** | `SOUL` 强制审批回滚、`MEMORY` 走 `staging.md` 审校流、宿主拦截写入 | **全面放开 Agent 自主 CRUD**：Bot 直接用原生文件工具自由增删改查 `SOUL.md` / `MEMORY.md` / `PROJECT-MAP.md` |
| **安全兜底机制** | `<appData>/bot-guard/` 外部防篡改目录 + 500 条行级审计日志 + 14 天防复写指纹守卫 + 自动分流 `archive.md` | **1 张极小 SQLite 快照表（`bot_doc_snapshots`）**：在 Bot 准备蒸馏最近沟通材料之前，宿主自动扫描当前项目的 `SOUL`/`MEMORY`/`PROJECT-MAP` 存档进库，**每项目每种文档最多保留最近 3 份备份**，改歪一键还原 |
| **记忆与跨项目检索** | 引入 SQLite FTS5 虚表 + 文件监听增量重建索引 | **去掉 FTS5**：直接对 `bot_doc_snapshots` 最新版本执行**简单 SQL `LIKE` 查询**，零索引维护成本、天然跨项目 |
| **反漂移与质量控制** | 重型 Spec 生命周期 + `watch_paths` 自动化漂移门禁 + 评测框架 | **轻量确定性采样 + 极度克制的 Skill 提示词**：只记录真正有价值的变更，不关注细枝末节；宁空勿假，无证据不落盘 |
| **结项流水** | 单独维护 `memory/journal/YYYY-MM.md` 自动流水目录 | **取消强制月度流水目录**：避免制造低价值流水账，只在真正有价值的变更时更新 `MEMORY.md` 或交接摘要 |

---

## 一、第一性原理与五条核心准则

Codev 的 Bot 管家体系不是“多开一个聊天窗口”，也不是“文档生成器”，而是一套**以真实行为证据为底座、极度克制、通过双层“收菜—上供—反哺”持续演化并反向赋能人类的工程认知系统**。

1. **唯一真源（Talk is cheap, show me your code）**
   - 代码项目中，**`git log / diff` 与真实代码**是第一真相源，历史对话中的用户纠偏与拍板是第二证据源；`README.md` / 旧文档一律视为待核验声明，冲突时标记漂移，绝不盲抄。
   - 非代码/文本工作区，先与用户确认该工作区的唯一真源（终稿、修订史、原始数据表）。
2. **双层收菜主轴**
   - **纵向（单项目 Bot）**：通过确定性真源采样与轻量校准，感知用户在当前项目中的真实演进、技术取舍与关键踩坑，极度克制地自主维护 `SOUL.md`、`MEMORY.md` 与 `PROJECT-MAP.md`。
   - **横向（跨项目总管家）**：各项目 Bot 将高信噪比、带证据指针的特征包单向上供给全局唯一总管家；总管家横向聚合多项目事实，沉淀用户级认知与经验框架，并通过定时/手动反哺辅助人类决策与成长。
3. **放开 Agent 自主 CRUD + 蒸馏前自动 3 份快照兜底**
   - `SOUL.md`、`MEMORY.md`、`PROJECT-MAP.md` 全部是纯文本 Markdown，Agent 用原生工具自由读写，人类在 Codev 阅读器随时审校。
   - 宿主不设繁琐审批拦截，只在**蒸馏/整理沟通材料之前**自动扫描并把有变化的文档备份进 `codev.sqlite3`（每项目每种文档最多保留最近 **3 份**），出问题随时一键回滚。
4. **极度克制（提示词的核心灵魂）**
   - **只记录真正有价值的变更，不关注细枝末节**。
   - 每一条记忆与升格认知都应有真实证据锚点（Commit、文件或会话事实）；没有足够证据的条目宁可不写，绝不堆砌正确的废话、目录清单或一次性任务琐事。
5. **复用现有单一控制面，零侵入演进**
   - 严格复用现有 `crates/codev-host`（`Arc<Host>`）、薄信封条件注入（`bot/envelope.rs`）、Zero-Wake 白板、No-Ack 上供协议、Freedom 信息箱、`schedules`（Cron）与单库 `codev.sqlite3`（v9 → v10）。

---

## 二、总体双层飞轮架构

```mermaid
flowchart TD
    subgraph Truth["唯一真源层"]
        Git["Git 提交历史 / Diff / 真实代码"]
        Chats["历史 Agent 会话（用户纠偏 / 拍板）"]
        Artifact["非代码项目唯一真源"]
    end

    subgraph Vertical["第一种收菜：纵向单项目（Project Bot 自主 CRUD）"]
        Snapshot["蒸馏前自动扫描存档\n(bot_doc_snapshots · 每文档保留最近 3 份)"]
        Harvest1["确定性采样 CLI + 极简蒸馏技能\n(codev bot harvest + bot-bootstrap)"]
        Triad["项目三件套（Agent 自由读写）\nSOUL.md / MEMORY.md / PROJECT-MAP.md"]
    end

    subgraph Tribute["单向上供通道（Zero-Wake / No-Ack）"]
        Packet["结构化特征包（HarvestPacket）"]
        PacketDB["bot_harvest_packets 表"]
    end

    subgraph Horizontal["第二种收菜：横向总管家（Chief Steward）"]
        ChiefHarvest["总管家横向聚合（跨 >=2 项目升格）"]
        UserModel["总管家认知（<appData>/bots/chief/）\nSOUL.md · MEMORY.md · playbooks/ · growth/"]
        Coach["定时 / 手动反哺（chief-reflect + Cron）"]
    end

    Human["人类（Freedom 信息箱 · Needs you / FYI）"]

    Git --> Harvest1
    Chats --> Harvest1
    Artifact --> Harvest1
    Triad -.->|"蒸馏 / 交接前自动触发"| Snapshot
    Harvest1 --> Triad
    Triad -->|"交接 / 里程碑 / 手动上供"| Packet
    Packet --> PacketDB
    PacketDB -->|"只读拉取（永不回 ping）"| ChiefHarvest
    ChiefHarvest --> UserModel
    UserModel --> Coach
    Coach -->|"高信噪比反哺卡"| Human
    Human -->|"随时直接编辑 / 必要时从3份快照一键恢复"| Triad
```

---

## 三、三件套边界、3 份滚动快照与简单 SQL 搜索

### 3.1 项目三件套的清晰边界（只记高价值，不关注细节）

| 文档 | 物理路径 | 只记录什么（高价值） | 严禁写入（噪音） | 上下文加载方式 |
| :--- | :--- | :--- | :--- | :--- |
| **`SOUL.md`** | `<workspace>/.agents/.codev/bot/SOUL.md` | 本项目的协作方式、核心品位、人机分工边界与关键红线 | 禁止抄代码结构、禁止堆砌长篇负面禁令 | `envelope.rs` 非默认时条件注入（≤ 8KB） |
| **`MEMORY.md`** | `<workspace>/.agents/.codev/bot/MEMORY.md`（可选 `memory/*.md`） | **代码看不出来的跨月真经验**：反复踩过的坑、被用户拍板的取舍、真正有效的打法（附简短证据锚点） | 禁止流水账、禁止短期进度、禁止抄 README 宣传语 | `envelope.rs` 非默认时常驻注入（≤ 4KB） |
| **`PROJECT-MAP.md`** | `<workspace>/.agents/.codev/bot/PROJECT-MAP.md` | **高层次结构与波及面**：核心子系统边界、高频变更热点、绝对禁区/不变量、改 A 必查 B 的波及面 | 禁止文件列表、禁止函数签名/字段枚举、禁止复制配置文件 | `envelope.rs` 仅注入 1 行路径指针，按需读取 |

> 注：将 `PROJECT-MAP.md` 统一收口在 `<workspace>/.agents/.codev/bot/PROJECT-MAP.md`（与 `SOUL.md`、`MEMORY.md` 同目录），减少路径分散，便于扫描存档、阅读器打开与总管家检索。总管家位于 `<appData>/bots/chief/`，结构同构（`SOUL.md`、`MEMORY.md`、`playbooks/`、`growth/`）。

### 3.2 蒸馏前自动快照机制（最多 3 份备份）

- **核心原则**：不拦截、不审批、不搞文件监听常驻线程。
- **自动触发时机（在 Bot 开始蒸馏/整理之前自动执行）**：
  1. 调用 `codev bot harvest`（冷启动或周期蒸馏采样前）；
  2. 触发 `bot handoff`（上下文交接整理前）；
  3. 用户点击 UI 里的「初始化/刷新项目认知」或手动点击「立即备份」时；
  4. 调用 `codev bot memory search` 前可顺带触发一次轻量同步（可选，确保搜到最新人工编辑内容）。
- **存档策略**：
  - 扫描当前 actor 对应的 `SOUL.md`、`MEMORY.md`、`PROJECT-MAP.md`（存在且非空即读取）；
  - 计算 `content_hash`（简单 SHA-256 / FNV），与数据库中该 `(actor_id, doc_kind)` 最新一条快照对比：**内容完全一致则跳过，不写冗余记录**；
  - 内容有变化则插入新快照（附 `trigger_reason` 如 `pre_harvest` / `pre_handoff` / `manual`），并立即执行一条 `DELETE` 裁剪，**只保留最近 3 条**。
- **恢复方式**：UI（Bot Inspector）或 CLI（`codev bot snapshot restore <id>`）一键将历史快照写回磁盘文件（写回前同样可先存当前版为快照，防误操作）。

### 3.3 简单 SQL 搜索（无 FTS5）

- 既然每个项目与总管家的最新 `SOUL.md` / `MEMORY.md` / `PROJECT-MAP.md` 都已躺在 `bot_doc_snapshots` 表里，跨项目/单项目记忆搜索只需一条极简 SQL：
  - 按 `(actor_id, doc_kind)` 取最新一条快照，用 `WHERE content LIKE '%' || ? || '%'`（支持多关键词 `AND`）匹配并返回命中的项目、文档类型、匹配行上下文片段。
  - 个人与多项目规模（几十个项目 × 几 KB）下，SQLite 内存页扫描耗时 < 2ms，零 FTS5 维护负担、零中文分词踩坑。

---

## 四、第一种收菜（纵向）：确定性采样与极简蒸馏提示词

### 4.1 确定性采样（`codev bot harvest`）

不让模型盲目遍历全仓或盲信过期文档，先由宿主执行快速、确定性的只读采样，返回精炼 JSON 证据快照：

1. **自动快照**：采样前先对当前项目的 `SOUL.md` / `MEMORY.md` / `PROJECT-MAP.md` 执行一次 3 份滚动快照存档。
2. **Git 演化真相（代码项目默认）**：
   - 近 90 天 / 200 次提交的目录与模块 Churn Top-N（识别真正活跃区）；
   - `fix` / `revert` / `hotfix` 及短期反复改动的返工热点；
   - 大范围重构或架构拐点提交；
   - 从 `package.json` / `Cargo.toml` / CI workflow 提取真实构建与校验命令。
3. **同工作区历史会话纠偏信号（可选，默认开，上限 ≤ 6KB）**：
   - 复用现有 `session_refs` + `HarnessDriver` 统一读取，仅抽取用户明确纠偏、否定方案或提出硬偏好的高信噪比片段。
4. **非代码工作区自动降级**：
   - 无 `.git` 时改为顶层目录结构 + 最近修改文件活跃度聚类，标注 `isGitRepo: false`，由 Bot 与用户确认唯一真源。
5. **文档声明对照输入**：
   - 仅返回 `README.md` / `AGENTS.md` / `CLAUDE.md` 的路径与前段摘要，供 Bot 与 Git 事实交叉核验，标出明显漂移点。

### 4.2 极度克制的 Skill 提示词设计原则（质量核心）

既然工程侧放开了 Agent 自主 CRUD，**认知质量与克制度就由内置 Skill（`bot-bootstrap` / `bot-distill`）的提示词来锚定**。提示词必须短、硬、可执行：

1. **高价值过滤器（写前自问 3 题）**：
   - 这条信息 30 天后对新会话还有指导意义吗？（短期进度、一次性 bug 细节 → **不写**）
   - 这条信息能不能从代码或配置文件 3 秒查到？（文件清单、依赖版本、脚本名 → **不写**）
   - 这条结论有没有真实 commit / 文件 / 用户拍板作为依据？（纯猜测或套话 → **不写**）
2. **极简条目格式**：
   - 每条结论 1–2 句话，尾部附简短证据指针（如 `[commit:a36418b]` 或 `[2026-12-25 用户拍板]`）。
   - 更新时优先**合并、修订、删除过时条目**，保持 `MEMORY.md` 始终在 4KB 以内、`PROJECT-MAP.md` 在 150 行以内。
3. **首次初始化轻量校准**：
   - 跑完 `codev bot harvest` 后，先用 3–5 个直击痛点的问题（含发现的文档漂移点）与用户快速对齐，再直接落盘更新三件套；日常蒸馏时则可直接静默更新（因蒸馏前宿主已自动存好 3 份备份）。

---

## 五、第二种收菜（横向）：总管家上供与定时反哺

1. **项目 Bot 单向上供（`codev bot report --packet-json`）**：
   - 触发时机：值班交接（`handoff`）、里程碑收尾、或手动指令。
   - 通过 `bot_harvest_packets` 表落盘，严格遵循 **Zero-Wake + No-Ack**（绝不自动唤醒总管家或引发乒乓回复）。
   - `HarvestPacket` 只包含 4 块精炼字段：`capabilitiesAndFrameworks`（复用打法）、`frictionsAndReworks`（高频返工）、`focusAndMomentum`（真实重心）、`candidateUserTraits`（候选习惯），每条带证据指针。
2. **总管家横向聚合与克制升格**：
   - 单项目出现 1 次 → 仅观察记录，不升格；
   - 跨 `≥ 2` 个项目独立印证，或用户明确拍板 → 写入 `<appData>/bots/chief/` 的 `MEMORY.md` / `playbooks/` / `SOUL.md`（写入前同样自动触发总管家的 3 份快照备份）；
   - 连续 2 个周期不再复现的旧盲区 → 移入 `growth/` 记为已克服里程碑。
3. **定时 / 手动反哺（复用现有 `cron/` + Freedom 信息箱）**：
   - 结合现有 `schedules` 支持每周/每月定时触发，以及 Freedom 信息箱「总管家收菜」按钮一键触发；
   - 反哺输出收敛为 3 类短卡（`transfer` 跨项目经验迁移、`mirror` 盲区镜子、`growth` 周期成长复盘），只摆事实与 1 条可执行建议，无证据不发卡。

---

## 六、基于当前源码的工程实现逻辑（可直接施工蓝图）

严格遵守 `AGENTS.md` 六条架构红线（单文件 ≤ 1500 行、Rust `async fn` 中 I/O 一律 `spawn_blocking`、契约单源 `contracts.rs` → `pnpm contracts:gen`、模块出口门禁）。

### 6.1 数据层改造：`crates/codev-db`（Schema v9 → v10）

在 `crates/codev-db/src/bot_knowledge.rs`（新增独立模块，保持 `bot.rs` 精简）中定义 2 张小表，并在 `crates/codev-db/src/lib.rs` 升级 `SCHEMA_VERSION = 10`（同时把两张表加入 `crates/codev-db/src/inspect.rs` 只读检视白名单）：

```sql
-- 1. 项目/总管家三件套滚动快照表（每 actor + doc_kind 最多保留最近 3 份）
CREATE TABLE IF NOT EXISTS bot_doc_snapshots (
    id TEXT PRIMARY KEY,
    actor_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL DEFAULT '',
    doc_kind TEXT NOT NULL,           -- 'soul' | 'memory' | 'project_map'
    file_path TEXT NOT NULL,
    content TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    trigger_reason TEXT NOT NULL DEFAULT 'pre_distill', -- 'pre_harvest' | 'pre_handoff' | 'manual'
    created_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_bot_doc_snapshots_actor_kind_time
    ON bot_doc_snapshots(actor_id, doc_kind, created_at DESC);

-- 2. 项目 Bot 单向上供特征包表
CREATE TABLE IF NOT EXISTS bot_harvest_packets (
    id TEXT PRIMARY KEY,
    actor_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL DEFAULT '',
    project_name TEXT NOT NULL DEFAULT '',
    window_start TEXT NOT NULL DEFAULT '',
    window_end TEXT NOT NULL DEFAULT '',
    payload_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'digested' | 'archived'
    created_at INTEGER NOT NULL DEFAULT 0,
    digested_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_bot_harvest_packets_status_time
    ON bot_harvest_packets(status, created_at DESC);
```

**核心数据操作函数（均极简纯 SQL）**：
- `save_doc_snapshot_if_changed(conn, row, max_keep = 3) -> Result<bool, String>`：
  1. 查 `(actor_id, doc_kind)` 最新 1 条的 `content_hash`，若相同直接返回 `Ok(false)`；
  2. `INSERT INTO bot_doc_snapshots ...`；
  3. 裁剪旧记录：
     ```sql
     DELETE FROM bot_doc_snapshots
     WHERE actor_id = ?1 AND doc_kind = ?2
       AND id NOT IN (
         SELECT id FROM bot_doc_snapshots
         WHERE actor_id = ?1 AND doc_kind = ?2
         ORDER BY created_at DESC, id DESC
         LIMIT ?3
       );
     ```
- `list_doc_snapshots(conn, actor_id, doc_kind_opt) -> Result<Vec<BotDocSnapshotRow>, String>`
- `get_doc_snapshot(conn, id) -> Result<Option<BotDocSnapshotRow>, String>`
- `search_latest_docs(conn, query, actor_id_opt, limit) -> Result<Vec<BotDocSearchHit>, String>`：
  - 先用窗口函数 `ROW_NUMBER() OVER (PARTITION BY actor_id, doc_kind ORDER BY created_at DESC, id DESC) = 1` 取每个项目每种文档的最新快照，再对拆分后的关键词做 `content LIKE '%' || ? || '%'`（支持大小写不敏感），在 Rust 侧提取命中行前后各 1 行作为精简片段返回。
- `insert_harvest_packet` / `list_harvest_packets` / `mark_harvest_packets_digested`。

### 6.2 后端控制面改造：`crates/codev-host/src/agent_host/bot/`

新增 3 个小而内聚的子模块，避免撑大现有 `mod.rs` / `commands.rs` / `handoff.rs`：

1. **`bot/snapshots.rs`（核心：扫描存档 + 恢复 + 简单搜索）**
   - `snapshot_actor_docs(host, actor, trigger_reason) -> Result<SnapshotSummary, String>`：
     - 在 `tokio::task::spawn_blocking` 中读取 `actor.home_dir` 下的 `SOUL.md`、`MEMORY.md`、`PROJECT-MAP.md`（各自有界读取 ≤ 64KB，文件不存在或空壳模板跳过）；
     - 计算 hash，调用 `save_doc_snapshot_if_changed(..., 3)`。
   - `restore_actor_doc_snapshot(host, actor, snapshot_id)`：
     - 校验 `snapshot.actor_id == actor.id`；先备份当前磁盘版（防误覆盖），再将目标快照写回对应路径。
   - **自动挂载点（零额外常驻进程）**：
     - `bot/harvest.rs` 执行采样前 → 调用 `snapshot_actor_docs(..., "pre_harvest")`；
     - `bot/handoff.rs` 开始生成交接摘要前 → 调用 `snapshot_actor_docs(..., "pre_handoff")`；
     - 前端或 CLI 显式调用 `bot.snapshot.capture` → 调用 `snapshot_actor_docs(..., "manual")`。

2. **`bot/harvest.rs`（确定性真源采样）**
   - `collect_workspace_harvest(host, actor, opts)`：全部文件与 `git` 子进程操作放进 `tokio::task::spawn_blocking`：
     - 检测 `.git`：有则跑 `git log`（固定参数、`--` 分隔，绝不拼接不可信 ref）统计近 N 天热点目录/文件、`fix|revert|hotfix` 返工提交、大改动拐点；扫描 `package.json`/`Cargo.toml`/`.github/workflows` 提取真实脚本命令；
     - 无 `.git`：扫描 2 层目录与最近修改 Top-15 文件，输出 `isGitRepo: false`；
     - 若 `include_chats = true`：复用 `session_refs` 读取当前工作区近期最多 10 个会话，过滤用户消息中含纠偏/决策特征的短片段（总计 ≤ 6KB）；
     - 检查 `README.md` / `AGENTS.md` / `CLAUDE.md` 并截取标题与前 40 行作为声明对照素材。

3. **`bot/skills/` + `builtin_skill.rs`（内置技能物化）**
   - 新增两份极简、高密度 Markdown 技能模板：
     - `bot/skills/DISTILL_SKILL.md`（`bot-distill`：涵盖项目首次冷启动 `harvest → 3-5题校准 → 自主落盘` 以及日常克制蒸馏规则）；
     - `bot/skills/CHIEF_REFLECT_SKILL.md`（`chief-reflect`：总管家拉取 `pending` 上供包 → 跨 `≥ 2` 项目升格判断 → 产出 3 类反哺卡）。
   - 在 [builtin_skill.rs](file:///d:/soft_own/Codev-main/crates/codev-host/src/agent_host/builtin_skill.rs) 的 `list_builtin_skills()` 中注册，随启动物化到 `<appData>/skills/`，并在「无限进化 → 内置技能」页直接可见。

4. **小幅增量修改现有文件**
   - `bot/envelope.rs`：保留现有薄信封注入；若 `PROJECT-MAP.md` 存在且非空，追加 1 行路径指针（`- PROJECT-MAP.md（按需阅读，勿全量复制）：<path>`）。
   - `bot/cli.rs` & `bot/dispatch.rs`：新增以下 CLI 子命令（统一走 `/v1/bot` 回环鉴权）：
     - `codev bot harvest [--days 90] [--max-commits 200] [--no-chats]`
     - `codev bot snapshot [list | capture | restore <id>]`
     - `codev bot memory search <query> [--all]`（`--all` 仅总管家可跨项目搜索）
     - `codev bot report --packet-json`（支持 `--stdin-json`，写入 `bot_harvest_packets`，Zero-Wake + No-Ack）
     - `codev bot packets [list --status pending | digest <id...>]`（仅总管家）
   - `bot/commands.rs` & `contracts.rs`：注册最小集前端 RPC（走 `ts-rs` + `pnpm contracts:gen`）：
     - `bot.snapshot.list` / `bot.snapshot.capture` / `bot.snapshot.restore`
     - `bot.memory.search`
     - `bot.packet.list`

### 6.3 前端轻量化改造：`src/modules/agent/bot/`

完全复用现有页面结构，零大改：
1. **[BotWorkspaceView.tsx](file:///d:/soft_own/Codev-main/src/modules/agent/bot/BotWorkspaceView.tsx)**：
   - 当项目 Bot 的 `SOUL.md` 与 `MEMORY.md` 均处于默认状态时，顶部显示一条可关闭的轻量引导条「采集项目历史并初始化认知」，点击直接向当前项目 Bot 发送触发 `bot-distill` 的引导消息。
2. **[BotInspectorDrawer.tsx](file:///d:/soft_own/Codev-main/src/modules/agent/bot/BotInspectorDrawer.tsx)**：
   - 在现有文件入口区补充 `PROJECT-MAP.md` 一键打开；
   - 新增精简的「最近快照备份（最多 3 份）」折叠块：展示 `SOUL` / `MEMORY` / `PROJECT-MAP` 的最近 3 份存档时间与触发原因，支持点击预览与**一键恢复**。
3. **[BotInboxPanel.tsx](file:///d:/soft_own/Codev-main/src/modules/agent/bot/BotInboxPanel.tsx)**：
   - 升级「总管家收菜」按钮，拉取待消化 `HarvestPacket` 并引导总管家执行 `chief-reflect`；
   - 按反哺卡类型（`transfer` / `mirror` / `growth`）增加轻量徽标区分。

---

## 七、精简三阶段落地路线

去掉重型护栏与 FTS5 后，整套体系只需 **3 个轻量阶段** 即可全量闭环：

| 阶段 | 核心交付 | 验收标准（DoD） |
| :--- | :--- | :--- |
| **Stage 1 · 快照底座 + 纵向收菜 MVP** | `codev-db` v10（`bot_doc_snapshots` + 3 份裁剪 + 简单 SQL `LIKE` 搜索）+ `bot/snapshots.rs` + `bot/harvest.rs` + `DISTILL_SKILL.md` + `envelope.rs` 指针 + `BotWorkspaceView` 初始化引导条 + `BotInspectorDrawer` 3 份快照恢复 | ① 触发 `codev bot harvest` 或 `handoff` 前自动存档且严格只留最近 3 份；② 在真实项目跑一次冷启动，产出克制、带证据的 `SOUL`/`MEMORY`/`PROJECT-MAP`；③ Bot 可自由 CRUD 三件套，人工在 UI 一键从 3 份快照恢复成功；④ `codev bot memory search` 正常命中返回。 |
| **Stage 2 · 横向收菜与总管家反哺** | `bot_harvest_packets` 写入/拉取 CLI（`report --packet-json` / `packets list|digest`）+ 总管家 `<appData>/bots/chief/` 子目录初始化 + `CHIEF_REFLECT_SKILL.md` + 接入现有 `cron/` 定时反哺 + `BotInboxPanel` 3 类反哺卡样式 | 至少 2 个项目 Bot 上供特征包后，总管家可手动或定时聚合并向 Freedom 信息箱输出带双项目证据指针的 `transfer`/`mirror`/`growth` 反哺卡，且全程零乒乓唤醒。 |
| **Stage 3 · 提示词精调与实机打磨** | 基于你在真实多项目上的使用反馈，微调 `DISTILL_SKILL.md` / `CHIEF_REFLECT_SKILL.md` 压缩率与信息密度、微调 `harvest` 噪音过滤规则 | 持续运行 1–2 周内，`MEMORY.md` 保持精炼不膨胀，反哺卡具备明显实用价值。 |

### 明确不做（Anti-Goals）
- 不做宿主写拦截、自动回滚审批流、14 天防复写指纹表、外部 `bot-guard` 审计目录；
- 不做 SQLite FTS5、向量数据库与后台常驻文件监听/Embedding；
- 不做强制月度流水账目录（`memory/journal/`）和 `staging.md` 多级审核流；
- 不做打开项目时静默扫描烧 Token；
- 不做 Bot 间网状群聊。
