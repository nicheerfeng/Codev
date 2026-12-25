# Phase 3 深度架构设计书：真源优先的 SOUL / MEMORY / PROJECT 体系与双层收菜反哺闭环

> **状态：设计定稿（待分阶段实现）**  
> **所属总纲**：[README.md](README.md) · **前置底座**：[Phase 3 概要](Phase3-project-bot-board-memory.md)、[Bot 管家体系路线图](Phase3-bot-steward-architecture-roadmap.md)  
> **参考原型**：Orca（`docs/references/orca/src/main/bots/` 记忆治理与宿主护栏）、T3 Code（`docs/references/t3code/AGENTS.md` 反漂移文档与波及面哲学）、skills-tang（`vibe-engineer` 域模型分层、上下文指针经济学与 Spec 生命周期）  
> **工程红线**：[AGENTS.md](../../../AGENTS.md) · **产品边界**：[CODEV.md](../../../CODEV.md)

---

## 一、第一性原理与五条核心铁律

Codev 的 Bot 管家体系不是“多开一个聊天窗口”，也不是“再造一套项目文档生成器”，而是一套**以真实行为证据为底座、通过双层“收菜—上供—反哺”飞轮持续演化并反向赋能人类的个人工程认知系统**。

整套方案锚定在五条不可妥协的铁律上：

1. **唯一真源铁律（Talk is cheap, show me your code）**
   - 在代码类项目中，**`git log / diff` 与真实可运行代码**是第一真相源；历史对话中的纠偏与验收记录是第二证据源；`README.md`、`AGENTS.md` 与旧设计文档一律视为**待核验声明**——一旦与真实代码变更冲突，标记为“文档漂移”，绝不盲信抄录。
   - 在非代码/文本类工作区中，必须先由系统与用户共同锚定该领域的**唯一真源**（如最终定稿、版本修订记录、原始数据表），草稿与口头设想同样不作真相源。
2. **双层收菜核心主轴**
   - **第一种收菜（纵向 · 单项目）**：项目 Bot 通过证据采样与轻量校准，感知用户在当前项目既往迭代中的真实成长轨迹、技术取舍与踩坑历史，进而极度克制地初始化并演化该项目的 `SOUL`、`MEMORY` 与 `PROJECT`。
   - **第二种收菜（横向 · 跨项目总管家）**：各项目 Bot 将高信噪比、带证据指针的特征包单向“上供”给全局唯一总管家；总管家横向聚合多项目证据，构建用户级的总体人格、经验框架、行为盲区与成长轨迹，并通过定时辅助技能高信噪比反哺和指导人类。
3. **文件为真相源，SQLite 仅作派生索引与高并发控制面**
   - 所有 `SOUL`、`MEMORY`、`PROJECT`、`SPEC` 一律以纯文本 Markdown 落盘，天然跨 Harness（`pi-rust` / `pi` / `Codex` / `Antigravity`）、人类可在 Codev 阅读器直接审校纠偏、可用 Git 追踪演进。
   - 单库 `crates/codev-db`（`codev.sqlite3`）只承载控制面表（`agent_actors` / `bot_blackboard` / `freedom_inbox` / `schedules`）、FTS5 全文检索加速索引与宿主防篡改审计状态，绝不取代文件成为内容真相源。
4. **极度克制原则（宁空勿假，无证据不落盘）**
   - 每一条 `MEMORY`、每一条跨项目升格的全局认知、每一次反哺建议，都必须附带可追溯的**证据指针**（Commit SHA、文件路径、日期或会话锚点）。没有足够证据的槽位宁可留白或标为 `WIP`，绝不编造“看起来很专业”的空洞套话。
   - 重复出现的机械错误优先沉淀为**检查脚本或 Guard**，而不是往 `SOUL.md` 里继续堆砌自然语言禁令（借鉴 `skills-tang/writing-for-agents`：否定式禁令会激活被禁概念，且浪费常驻注意力）。
5. **复用现有单一控制面，零侵入演进**
   - 严格复用 `crates/codev-host`（`Arc<Host>`）、薄信封条件注入（`bot/envelope.rs`）、Zero-Wake 白板、No-Ack 上供协议、Freedom 信息箱（Attention Budget）与 `schedules` 定时调度器，绝不另起平行 Broker 或第二套数据库。

---

## 二、总体双层飞轮架构

```mermaid
flowchart TD
    subgraph Truth["唯一真源层（Evidence Sources）"]
        Git["Git 提交历史 / Diff / 真实代码"]
        Chats["历史 Agent 会话（纠偏 / 拍板 / 返工）"]
        Artifact["非代码项目唯一真源（终稿 / 数据表 / 修订史）"]
    end

    subgraph Vertical["第一种收菜：纵向单项目演进（Project Bot）"]
        Harvest1["初始化与周期采样技能簇\n(bot-harvest → bot-calibrate → bot-seed)"]
        Triad["项目三件套（纯文本文件真相源）\nSOUL.md / MEMORY.md / PROJECT-MAP.md"]
        Guard["宿主侧轻量护栏\n外部审计历史 · 防复写守卫 · 自动月度 Journal"]
    end

    subgraph Tribute["单向上供通道（Zero-Wake / No-Ack）"]
        Packet["结构化特征包（HarvestPacket）\n能力框架 · 摩擦返工 · 演化重心 + 证据指针"]
        Board["bot_blackboard / codev bot report"]
    end

    subgraph Horizontal["第二种收菜：横向全局总管家（Chief Steward）"]
        ChiefHarvest["总管家收菜聚合（跨 >=2 项目升格门槛）"]
        UserModel["用户级全局认知（<appData>/bots/chief/）\nUser SOUL · Playbooks · Growth Ledger"]
        Coach["定时/按需反哺技能（chief-reflect）\n经验迁移 · 盲区镜子 · 周期成长复盘"]
    end

    Human["人类（Freedom 信息箱 · Needs you / FYI）"]

    Git --> Harvest1
    Chats --> Harvest1
    Artifact --> Harvest1
    Harvest1 -->|"草案审校 / 人类确认"| Triad
    Triad <-->|"写入拦截 / 确定性流水"| Guard
    Triad -->|"交接 / 里程碑 / 周期上供"| Packet
    Packet --> Board
    Board -->|"只读汇总（永不自动唤醒回 ping）"| ChiefHarvest
    ChiefHarvest --> UserModel
    UserModel --> Coach
    Coach -->|"高信噪比反哺卡（Attention Budget）"| Human
    Human -->|"确认 / 纠偏 / 采纳"| Triad
    Human -->|"校准全局准则"| UserModel
```

---

## 三、存储选型与四层知识边界

### 3.1 为什么不将 `SOUL` / `MEMORY` 以数据库作为真相源？

| 评估维度 | 纯数据库作真相源的缺陷 | 文件作真相源 + SQLite 作派生索引（本方案） |
| :--- | :--- | :--- |
| **跨 Harness 互操作** | 强绑定专有 CLI/MCP，脱离宿主后无法被原生工具直接读取 | 所有 Harness 用原生 `read/edit/grep` 即可读写，Bot 自由切换底层模型与执行器 |
| **人类审校与防幻觉** | 黑盒存储，Bot 写歪记忆难被第一时间察觉，易演变为静默幻觉累积 | Codev 双阅读器所见即所得，可直接手工编辑与 `git diff` 审校 |
| **长事务并发覆盖** | 误以为 ACID 能防冲突；实际 Agent 是“开局读取 → 思考多轮 → 整段写回”的语义覆盖，DB 行锁防不住 | 文件真相源 + 宿主单队列记录 + **防复写守卫**，专门解决旧上下文覆盖新清理的问题 |
| **上下文注入一致性** | 每次注入都要序列化回 Markdown，编辑 UI 又要反序列化，易出现状态漂移 | `envelope.rs` 直接有界读取原文件，保留现有 4KB/8KB 控长与未自定义跳过注入机制 |
| **故障与迁移成本** | Schema 迁移、锁库、跨设备同步冲突的爆炸半径大 | 纯文本零迁移成本；SQLite FTS5 索引损坏随时可从文件全量重建 |

### 3.2 四层知识严格分家（Single Source of Truth）

吸收 `skills-tang/domain-modeling` 与 T3 Code 的反漂移原则，每条事实只允许有**唯一归属层**，禁止在多层重复抄写：

| 层级 | 物理位置 | 核心定位（只存什么） | 禁止写入 | 写入主体与门禁 | 上下文加载策略 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **L1 · 项目身份 `SOUL.md`** | `<workspace>/.agents/.codev/bot/SOUL.md` | 宿主协议继承区 + 本项目的协作边界、质量品位、人机分工红线 | 禁止抄写代码目录树、禁止堆砌长篇负面禁令 | 宿主建骨架；内容更新**必须经用户确认** | 仅非默认自定义时经 `envelope.rs` 注入（≤ 8KB） |
| **L2 · 项目经验 `MEMORY.md`** | `<workspace>/.agents/.codev/bot/MEMORY.md` + `memory/<topic>.md` + `memory/journal/YYYY-MM.md` | **代码本身看不出来的跨月经验**：踩过的坑、被用户拍板的取舍、有效打法与专题索引 | 禁止记录短期任务进度、禁止抄写 README 宣传语 | 索引与专题由 Bot 提草案（带证据指针）经审校/Staging 落盘；**`journal/` 由宿主确定性自动写入** | `MEMORY.md` 常驻索引（≤ 4KB）；`memory/*.md` 按需读取或 FTS5 检索 |
| **L3 · 项目地图 `PROJECT-MAP.md`** | `<workspace>/.codev/map/MAP.md` + `domains/`（`glossary.md`、`specs/<domain>.md`） | **代码可证实的客观结构与演进热点**：子系统边界、核心契约、不变量/禁区、改动波及面矩阵、高频变更热点 | 禁止维护全仓文件清单、禁止枚举字段/函数签名 | `project-map` 技能基于代码与 `git log` 语义合并，**永不静默覆盖用户编辑** | `MAP.md` 作为指针索引（≤ 150 行），按任务分支懒加载对应 `specs/*.md` |
| **L4 · 变更与活 Spec** | `<workspace>/.codev/specs/` + `.codev/changes/`（按需启用） | 复杂需求的稀疏变更提案、验收场景（WHEN/THEN）与交付后完整能力快照 | 普通小修与内部重构不强行建 Spec | 走 `propose → verify → archive` 流程，Git 历史即唯一修订日志 | 编码前仅加载命中的 capability Spec |

> **与总管家目录的隔离**：总管家持有用户级认知，位于 `<appData>/bots/chief/`（与单个项目工作区物理隔离），结构见第五章。

### 3.3 宿主侧三层轻量护栏（借鉴 Orca，Rust 极简实现）

为了弥补纯文本文件在多会话并发与长程运行中的脆弱性，在 `crates/codev-host` 侧引入三道低复杂度护栏，数据存放在 Bot Home 之外的 `<appData>/bot-guard/<actor_id>/`（模型工具无法篡改）：

1. **外部审计历史（Audit History）**：每次 `MEMORY.md` / `SOUL.md` 变更（无论来自人类编辑、Bot 写入还是 Tidy-Up）由宿主计算行级 diff 并追加记录（保留最近 500 条），支持在 UI 一键查看“谁在什么时候改了哪一行”及一键 Undo。
2. **14 天防复写守卫（Re-Add Guard）**：当某条记忆被人类删除或被整理归档后，宿主记录其规范化行指纹（TTL 14 天）。若某个旧上下文会话在回合结束时把该行重新写回 `MEMORY.md`，宿主自动拦截并分流至 `memory/archive.md`，彻底杜绝过时记忆“死灰复燃”。
3. **宿主确定性结项流水（Deterministic Journal）**：当项目 Bot 完成值班交接（`handoff`）、重要 PR/提交闭环或里程碑上供时，由宿主代码按固定格式 `- YYYY-MM-DD | <kind> | <ref> | <summary>` 追加到 `memory/journal/YYYY-MM.md`。**不让模型手写流水账**，零 Token 消耗且永不跑偏。

---

## 四、第一种收菜（纵向）：证据驱动的初始化与演进技能簇

替代当前 `ensure_bot_home_files` 仅写入空壳模板的做法，设计一套**“确定性采样 → 轻量校准对话 → 克制落盘”**的模块化技能簇。

### 4.1 技能簇拆分（1 个编排入口 + 3 个内聚子能力）

| 技能 / 原语 | 职责 | 执行方式 | 关键产出 |
| :--- | :--- | :--- | :--- |
| **`bot-bootstrap`（编排入口）** | 串联首次绑定项目 Bot 或显式刷新时的完整冷启动闭环 | 用户显式触发（绑定项目 Bot 时引导，绝不在打开项目时静默烧 Token） | 引导完成 `SOUL` / `MEMORY` / `PROJECT-MAP` 首批落盘 |
| **`bot-harvest`（真源采集）** | 仅采集客观证据，**绝不直接修改三件套** | 调用宿主确定性 CLI（`codev bot harvest`）+ 只读采样 | 结构化《证据快照》（Evidence Snapshot）+ 文档漂移审计表 |
| **`bot-calibrate`（认知校准）** | 带着证据快照与用户进行 3–5 个高价值问题对齐 | HITL（人类必须在环，Agent 严禁自问自答） | 经用户拍板的边界共识与知行偏差结论 |
| **`bot-seed`（克制落盘与更新）** | 将已证实的证据按四层归属写入对应文件，支持语义合并 | 草案预览 → 用户确认（`SOUL` 必审；`MEMORY` 可先入 `staging`） | `SOUL.md`、`MEMORY.md`、`PROJECT-MAP.md` 增量更新 |

### 4.2 `bot-harvest` 确定性真源采集规范

不让大模型盲目 `ls` 全仓或通读过期文档，而是由宿主 CLI `codev bot harvest --workspace <id>` 先跑确定性采样，再交由模型综合提炼：

1. **Git 演化真相（代码类项目默认开启）**
   - **高频变更热点（Churn Hotspots）**：统计近 90 天 / 近 200 次提交中变更最密集的模块与目录，识别真正的活跃核心区与脆弱区。
   - **返工与踩坑信号（Friction Signals）**：筛选 `fix:` / `revert` / `hotfix` / 短期内反复修改同一文件的 commit 序列，提取真实发生过的工程痛点。
   - **架构拐点与提交习惯**：提取大范围重构提交、Commit 风格、真实使用的构建/测试/Lint 命令（从 `package.json` / `Cargo.toml` / CI workflow 验证，而非听信 README）。
2. **Codev 历史会话纠偏信号（同工作区，可选开关默认开）**
   - 仅扫描当前工作区历史会话中**高信噪比的用户纠偏片段**（如用户否定 Agent 方案、明确提出风格/架构要求、多次打断或返工的节点），不吞全量流水账。
3. **非代码/文本类工作区适配**
   - 若工作区无 `.git` 或主体为文档/研究/数据文件，采样器切换为“文件活跃度 + 修改时间聚类 + 目录角色识别”，首步即与用户确认**哪类文件是唯一真源**。
4. **声明审计（Drift Audit）**
   - 若工作区存在 `README.md`、`AGENTS.md` 或 `CLAUDE.md`，将其中的关键宣称与上述真实证据比对，单独输出一份**《疑似漂移清单》**（例如：“文档声明使用 X，但最近 30 天代码全部走 Y”），作为校准对话的切入点。

### 4.3 `project-map`（Spec-Coding 活地图）防漂移机制

融合 T3 Code 与 `skills-tang` 的设计，项目地图绝不做成“静态代码说明书”：

- **`MAP.md`（入口总图，严格 ≤ 150 行）** 只包含 4 块：
  1. **子系统边界与热点**：真实模块路径 + 一句话职责 + 来自 `git log` 的活跃度/稳定性标注；
  2. **绝对禁区与不变量（Invariants & Footguns）**：踩了必出事故的硬约束（带对应 commit 或事故证据）；
  3. **改动波及面矩阵（Impact Surface）**：例如“改 `crates/codev-host` RPC → 必查 `src/shared/host-rpc` + 前端 store + CLI”；
  4. **领域 Spec 路由表（Context Pointers）**：每条写明“触发分支条件 → 指向 `domains/specs/<domain>.md`”。
- **带 Git 锚点的增量漂移检测（`codev bot map drift`）**：
  - 每份 `domains/specs/<domain>.md` 的 frontmatter 携带 `watch_paths` 与 `last_verified_commit`。
  - 只需执行 `git diff --stat <last_verified_commit>..HEAD -- <watch_paths>`，即可在零 Token 成本下精确判断哪份地图可能过期，只局部更新受影响的领域 Spec。
- **反冗余原则（Pruning）**：一条命令或配置文件本身就能 1 秒查到的信息（依赖列表、文件清单、脚本列表）不入地图；机械规范优先通过 `retro` 沉淀为检查脚本/Guard。

### 4.4 三件套写入与审批门禁

- **`SOUL.md`（项目级 & 用户级）**：任何内容修改**必须经人类确认**后落盘；支持 Diff 预览与拒绝。
- **`MEMORY.md`**：每条事实须带 `[evidence: <commit/date/session>]` 尾部锚点；支持两种落盘模式（默认**草案确认后落盘**；高流转场景可先写入 `memory/staging.md` 待审区，确认后再合并进 `MEMORY.md`）。
- **`PROJECT-MAP.md`**：严格遵守**语义合并**原则（保留人类手写注释与自定义段落，只增补新边界、更新过期描述、删除已不存在的路径）。

---

## 五、第二种收菜（横向）：总管家跨项目上供与反哺飞轮

这是整套架构区别于常规 Coding Agent 工具的灵魂所在：**让多个项目的实战积累，沉淀为属于用户个人的、可跨项目迁移的“第二大脑与进化镜子”。**

### 5.1 项目 Bot → 总管家：结构化上供协议（`HarvestPacket`）

各项目 Bot 不向总管家倾倒聊天记录，而是在**触发时机**（值班交接 `handoff`、里程碑收尾、或周级/手动收菜指令）向总管家单向上供一份结构化特征包（通过扩展 `codev bot report` / `bot_blackboard`，严格遵守 **Zero-Wake** 与 **No-Ack**，绝不引发互唤死循环）：

```json
{
  "schemaVersion": 1,
  "actorId": "bot:ws-codev",
  "projectName": "Codev",
  "window": { "from": "2026-12-18", "to": "2026-12-25" },
  "capabilitiesAndFrameworks": [
    {
      "pattern": "文件真相源 + SQLite 仅作派生索引与高并发控制面",
      "context": "Bot 持久记忆与跨 Harness 协同",
      "evidence": ["commit:a1b2c3d", "file:crates/codev-host/src/agent_host/bot/envelope.rs"]
    }
  ],
  "frictionsAndReworks": [
    {
      "pattern": "先写大而全文档框架，后被纠偏回真源优先与克制最小模型",
      "count": 2,
      "evidence": ["session:s_9012", "commit:d4e5f6a"]
    }
  ],
  "focusAndMomentum": {
    "primaryThemes": ["Bot 管家架构", "记忆治理与项目地图"],
    "stalledOrDrifting": ["bot 界面局部样式对齐（已修复）"],
    "commitCount": 34
  },
  "candidateUserTraits": [
    {
      "trait": "偏好用代码变更与真实运行结果证伪文档声明（Show me your code）",
      "evidence": ["session:s_9012"]
    }
  ]
}
```

### 5.2 总管家的用户级认知目录（`<appData>/bots/chief/`）

总管家维护一套**跨项目、以人为中心**的持久文件系统，与各单项目 Bot 彻底隔离：

```text
<appData>/bots/chief/
  ├── SOUL.md                 # 用户级全局人格、审美标准、决策风格与协作红线（低频、必审）
  ├── MEMORY.md               # 跨项目核心经验、方法论与框架总索引（<= 4KB）
  ├── playbooks/              # 可跨项目直接复用的打法与框架（由 >=2 个项目印证后沉淀）
  │     ├── architecture-principles.md
  │     └── debug-and-validation.md
  ├── growth/                 # 真实演进与行为盲区账本（按季度归档，带证据指针）
  │     └── 2026-Q4.md
  └── harvest/                # 各项目 Bot 上供特征包的脱敏归档快照（用于横向比对与溯源）
        └── 2026-12.jsonl
```

### 5.3 跨项目升格与降级门槛（防噪点污染）

总管家绝不能把单个项目的偶发情绪或临时踩坑当成用户的“人格定论”，必须执行严格升格规则：

- **观察态（Observing）**：仅在 1 个项目中出现过 1 次的特征，只停留在 `harvest/` 归档中，不进入总管家 `SOUL.md` / `MEMORY.md`。
- **候选取证态（Candidate）**：在同一项目重复出现 `≥ 2` 次，或跨 `≥ 2` 个不同项目独立出现，进入待升格候选列表。
- **正式升格（Promoted）**：
  - 进入 `playbooks/` / `MEMORY.md`：需跨 `≥ 2` 个项目独立印证（附双项目证据指针），或经用户明确点名“以后都按这套来”。
  - 进入用户级 `SOUL.md`：必须经总管家在反哺卡片中明确提出证据与拟定措辞，**由用户点击确认后才写入**。
- **自动衰减与推翻（Decay & Supersede）**：若某条盲区/习惯在连续 2 个统计周期内不再复现，或新行为证据直接推翻旧结论，总管家自动将其标记为“已演进/已克服”并移入 `growth/` 成长里程碑，而不是死板地贴永久标签。

### 5.4 定时反哺与指导体系（`chief-reflect` 辅助技能）

依托 Codev 现有的 `schedules`（Cron）与 Freedom 信息箱（Attention Budget），支持**定时自动触发（如每周日晚 / 每月末）+ 用户随时手动触发（“总管家收一下菜 / 给我做次复盘”）**双模式。

反哺输出严禁泛泛鸡汤与无证据说教，严格收敛为 **3 类高穿透力反哺卡**（按重要度走 `FYI` 或 `Needs you`）：

1. **跨项目经验迁移卡（Cross-Project Transfer）**
   - 触发条件：发现项目 B 近期出现的摩擦/架构问题，与项目 A 已验证过的 `playbook` 高度同构。
   - 卡片内容：指出两处具体证据指针，给出可直接复用的最小落地方案。
2. **行为偏差与盲区镜子卡（Blindspot Mirror）**
   - 触发条件：在 `≥ 2` 个项目或连续周期中，检测到同一类高成本返工模式或“文档宣称 vs 代码实际行为”的持续分裂。
   - 卡片内容：只摆事实与 commit/会话证据，提出 1 条可执行的护栏建议（例如加一个校验脚本或调整开工前检查步骤）。
3. **周期成长与聚焦复盘卡（Growth & Focus Digest）**
   - 触发条件：周/月定时调度。
   - 卡片内容：基于真实提交与交付事实，客观呈现这段时间的**能力跃迁（哪些旧坑不再踩了）、精力真实分布、以及建议收敛/止损的 1–2 个方向**；若沉淀出新的用户级 `SOUL` 候选条款，附带一键「采纳 / 忽略」动作按钮。

---

## 六、与 Codev 现有底座的精准集成点

本方案完全沿着 Codev 现有代码结构增量扩展，无破坏性重构：

### 6.1 后端控制面（`crates/codev-host/src/agent_host/bot/`）

| 现有模块 | 增量扩展内容 |
| :--- | :--- |
| `mod.rs` | 升级 `ensure_bot_home_files`：生成带结构化槽位的 `SOUL.md` / `MEMORY.md` 骨架与 `memory/journal/`、`memory/staging.md`；增加 `<appData>/bot-guard/<actor_id>/` 宿主护栏目录。 |
| `envelope.rs` | 保留现有薄信封条件注入；补充可选 `PROJECT-MAP.md` 路径指针注入（仅传 1 行触发指针，不把整份地图塞进系统提示词），以及 `staging.md` 待审条目数量提示。 |
| `handoff.rs` | 交接完成时自动触发两件事：① 由宿主确定性追加一条结项记录到 `memory/journal/YYYY-MM.md`；② 提醒/生成本次班次的 `HarvestPacket` 上供草案。 |
| `cli.rs` & `commands.rs` | 新增 `codev bot harvest`（确定性 Git + 会话采样）、`codev bot report --packet-json`（结构化上供）、`codev bot map drift`（基于 `last_verified_commit` 的零 Token 漂移检查）、`codev bot memory audit / undo`（读取/回滚宿主侧审计历史）。 |
| `SKILL.md` 及新增内置技能 | 将 `bot-bootstrap` / `bot-harvest` / `project-map` / `chief-reflect` 作为内置技能随 `codev-host` 物化分发，统一在「内置技能」总览页可观测。 |

### 6.2 单库数据层（`crates/codev-db`）

在现有 `codev.sqlite3`（v7 已有 `agent_actors` / `bot_blackboard` / `freedom_inbox`）上做极轻量增量扩展（v8 迁移）：

- **`bot_harvest_packets` 表**：存储各项目 Bot 上供的结构化 `HarvestPacket`（`id`, `actor_id`, `workspace_id`, `window_start`, `window_end`, `payload_json`, `status: pending|digested|archived`, `created_at`），供总管家增量拉取并记录收菜游标，避免重复消化。
- **`bot_memory_fts`（FTS5 虚表，Stage D 开启）**：监听 `MEMORY.md`、`memory/*.md`、`domains/*.md` 与总管家 `playbooks/*.md` 的变更增量重建索引，提供毫秒级跨项目检索。

### 6.3 前端交互面（`src/modules/agent/bot/`）

- **Bot 绑定与初始化引导**：在项目侧栏右键「绑定为项目 Bot」后，于 Bot 面板顶部提供非阻塞的「采集项目历史并初始化认知」轻量入口条（点击即启动 `bot-bootstrap` 闭环）。
- **Freedom 信息箱扩展**：支持渲染总管家的 3 类反哺卡（`transfer` / `mirror` / `growth`），以及 `SOUL.md` / `MEMORY.md` 升格提案的「查看 Diff / 采纳 / 忽略」原地操作。
- **Bot Inspector 抽屉**：增加 `PROJECT-MAP` 快捷入口、记忆审计历史查看与一键 Undo。

---

## 七、分阶段演进路线与 Anti-Goals

### 7.1 四阶段递进路线

| 阶段 | 核心交付 | 验收标准（DoD） |
| :--- | :--- | :--- |
| **Stage A · 纵向收菜 MVP** | `codev bot harvest` 确定性 Git/会话采样器 + `bot-bootstrap` 技能簇 + 结构化 `SOUL/MEMORY` 骨架 + 文档漂移审计 | 在任意真实 Git 项目上运行一次引导，能准确抽出近 90 天热点与返工提交、标出与 README 的冲突，并经用户确认产出克制、带证据锚点的 `SOUL.md` 与 `MEMORY.md`。 |
| **Stage B · 活地图与宿主护栏** | `project-map` 技能（`init` / `locate` / `drift`）+ `MAP.md` 语义合并 + 宿主侧外部审计历史、14 天防复写守卫与确定性 `memory/journal/` | 修改源码后 `codev bot map drift` 零 Token 精准报出受影响 Spec；删除一条 `MEMORY.md` 后旧会话无法将其死灰复燃写回；交接自动写月度 Journal。 |
| **Stage C · 横向收菜与反哺闭环** | `bot_harvest_packets` 表 + `codev bot report --packet-json` + 总管家用户级目录（`playbooks/` + `growth/`）+ 跨 `≥ 2` 项目升格门槛 + `chief-reflect` 定时/手动反哺卡 | 至少 2 个项目 Bot 上供特征包后，总管家可一键或按 Cron 聚合产出带双项目证据指针的经验迁移/盲区/成长反哺卡到 Freedom 信息箱，且全程零乒乓唤醒。 |
| **Stage D · 检索加速与质量评测** | `bot_memory_fts`（SQLite FTS5）+ 参考 T3 Code 的轻量 `evals/` 用例集（回归验证初始化克制度、证据引用率、反漂移约束） | 跨项目检索延迟 < 50ms；修改内置 Skill 模板时有自动化用例防退化（无证据幻觉、越权覆盖等）。 |

### 7.2 刻意不做（Anti-Goals，防止过度设计）

- **不做向量数据库与后台常驻 Embedding 服务**：纯文本 + 精炼索引 + SQLite FTS5 足以覆盖个人与多项目规模，坚持零外部依赖。
- **不做“打开项目自动静默扫描”**：初始化必须由用户显式触发或绑定时引导，尊重 Token 与注意力预算。
- **不做全仓代码 AST 级百科全书**：Agent 本身会读代码，项目地图只存边界、契约、不变量、波及面与热点。
- **不做无证据的心理画像与鸡汤式日更提醒**：没有跨项目/多周期事实证据就不发反哺卡，宁缺毋滥。
- **不做 Bot 间自由网状群聊**：始终坚持「项目 Bot → 零唤醒白板/上供 → 总管家聚合 → 人类拍板」的清晰层级拓扑。
