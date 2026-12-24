# Phase 3 规划设计路线图：Codev Bot 管家体系（交互层 → 底层架构 → 递进开发）

> **状态：Stage 0–3 核心底座与端到端闭环已落地（SQLite v7 `agent_actors` / `bot_blackboard` / `freedom_inbox`、`codev-host` 控制面与 `codev bot` CLI、`SOUL.md`/`MEMORY.md` 自动初始化与冷启动注入、真实多 `@` 单跳流式扇出、三层 Bot 外观 + 独立透明悬浮窗、手机端 Bot/信息箱 Tab 与离线队列）**
> 所属总纲：[README.md](README.md) · 前置底座：[Phase 1](Phase1-unified-subagent-mvp.md)、[Phase 2](Phase2-multihop-and-mailbox.md)、[Phase 3 概要](Phase3-project-bot-board-memory.md)
> 产品边界见 [CODEV.md](../../../CODEV.md)，工程红线见 [AGENTS.md](../../../AGENTS.md)。

---

## 一、第一性原理与核心边界

### 1.1 设计目标（第一性原理）
设计 Bot 体系的唯一出发点不是“多做一个聊天窗口”，而是同时解决三件事：
1. **降低人类注意力成本**：把分散在多个项目、多个子代理中的状态、审批与决策收口到固定入口与分级信息箱，人不必反复巡检线程列表。
2. **提升跨项目处理效率**：每个项目有常驻项目管家，全局有唯一总管家负责“收菜”与跨项目统筹。
3. **维持长程任务稳定性**：Bot 作为跨 Session 永生的 `Actor`，通过纯文本 `SOUL.md` / `MEMORY.md` 与容错值班轮换抵抗上下文膨胀、模型切换与进程重启。

### 1.2 实施策略与架构红线
- **开发顺序**：**交互层与样式原型先行 → 底层数据与协议定稿 → 分阶段递进开发**。
- **不破坏现有 Agent 架构**：常规工作区、普通线程、`agent spawn [--fork]`、多视口与现有 Harness 链路保持完全不变。
- **Bot 是持久 `Actor`，不是 `HarnessDriver`**：严禁新增 `BotDriver`；Bot 可在 `pi-rust`、`pi`、`Codex (ACP)`、`Antigravity (ACP)` 与自定义 ACP 间切换底层执行器。
- **单一控制面与单库收口**：所有 Bot 元数据、共享白板、Freedom 信息箱统一收口在 `crates/codev-host`（`Arc<Host>`）与 `crates/codev-db`（`codev.sqlite3`），绝不另起 Broker 或第二套库。

---

## 二、交互层与视觉设计（先定样式与手感）

### 2.1 项目侧栏右键绑定机制（1 项目 = 0/1 项目 Bot）
在现有 Agent 侧边栏的项目线程列表中，为任意非临时普通线程增加右键菜单项：**「绑定为项目 Bot」**。

| 约束规则 | 具体交互与宿主保证 |
| --- | --- |
| **1:1 绑定上限** | 每个项目（Workspace）最多绑定 **1 个项目 Bot**；每个 Bot 同时只绑定 **1 条活跃线程**（`active_session_id`）。若该项目已有 Bot，菜单显示「替换为项目 Bot（值班轮换）」，旧线程自动退回普通/历史班次而不并存双 Bot。 |
| **自动命名与二改** | 绑定瞬间由宿主自动重命名为 **`<项目名称>-bot`**；当项目名称修改时，未手动二改过的 Bot **自动同步跟随改名**；同时支持用户手动二改（记录 `custom_name` 标记，二改后不再被项目改名覆盖，并支持恢复自动命名）。 |
| **专属头像** | 自动分配默认 Bot 头像（支持在 Bot 卡片中自定义图标/头像），在侧栏、对话气泡与 `@` 提及芯片中统一展示。 |
| **始终置顶** | 在所属项目的线程列表中**强制永久置顶**（优先级高于普通 `pinned` 线程），不随其他线程更新而沉底。 |
| **禁止删除** | 绑定态下禁用/拦截物理删除与常规删除（右键隐藏或置灰删除并提示「请先解绑 Bot」），防止误删长期管家记忆锚点。 |

### 2.2 全局唯一「总管家（Chief Steward）」
- **承载位置**：依托 Codev 现有的无项目**「聊天（`kind: "chat"`）」工作区**承载，无需额外造一套孤立的无项目文件系统概念。
- **全局唯一性**：整个 Codev 实例中**严格只允许存在 1 个总管家**（`role = "chief"`），默认命名 `总管家`（可自定义头像），同样遵守**始终置顶、不可删除**规则。
- **核心定位**：不直接承担具体项目的繁重代码修改，而是作为跨项目枢纽负责**收菜（汇总上供）、统筹协调、白板治理、以及向人类输出高信噪比决策**。

### 2.3 悬浮 Bot 动效入口 → 独立悬浮视口 + 专属 Bot 协作视图（附记事本让位清理）

#### A. 记事本归位（降低全局注意力负担）
- **改造前**：现有 `NotepadPopover`（[App.tsx](../../../src/app/App.tsx)）为全局自由悬浮可拖拽浮窗，与 Bot 悬浮球争夺悬浮注意力层。
- **改造后**：将记事本**固定停靠到顶部栏左侧文件树开关图标（`HeaderPanelToggleButton`）的右侧**（常驻 `NotepadHeaderButton`），清理原自由悬浮拖拽/坐标持久化等冗余代码，把「全局悬浮注意力通道」唯一留给 Bot 球。

#### B. 三层「Bot 外观」架构（内置极简 → 上传图片/GIF → 兼容 Codex Pets 桌宠包）
彻底将「宿主状态机」与「外观资源包」解耦，不往设置页塞调色盘和 SVG 代码框：
- **L1 内置极简符号**：默认 `30px` 星核双轨细线（及 `极简微点`），低饱和深石墨暗底（浅色对应陶瓷灰白）+ 鼠标视差微动。
- **L2 上传图片 / 动图**：直接选择本地透明 `PNG / WebP / GIF / JPG / SVG`（存入 `<appData>/bot-appearances/`），空闲态零边框，仅运行/待拍板叠加克制细环。
- **L3 兼容桌宠包（Sprite Sheet）**：支持导入或可选自动扫描本机 `~/.codex/pets/*/`（标准 `pet.json` + `spritesheet.webp/.png`，兼容 Codex Pets v1 `8×9` / v2 `8×11` 状态行与指针朝向）。
- **注意力精简三态视觉**：空闲低存在感（初始默认无红点）；运行中翡翠绿 `#6aab8b`；待拍板柔和琥珀 `#d99542` + `13px` 暗底琥珀小标。
- **定制右键与渐进式「无限进化 → Bot 管家」设置**：
  - 首屏仅展示 3 行核心设置（`启用 Bot 管家` / `Bot 外观` 含上传与导入按钮 / `悬浮入口`），`外观微调` 与 `提示词与协议声明` 默认全部折叠收纳。

#### C. 隐藏主窗口仍可悬浮对话：独立桌面悬浮窗口架构（严格单球互斥 + 彻底零方框）
Codev 现有架构天然支持「主窗口最小化/隐藏至托盘后，Bot 悬浮入口与对话视口依然独立悬浮在系统桌面」：
- **底层可行性**：
  1. 现有 `src-tauri/src/lib.rs` 已通过 `WebviewWindowBuilder` 运行独立窗口 `settings`（`settings.html`），且已启用系统托盘（`core:tray:default`）；
  2. 所有 Agent/Bot 状态均由后端 `Arc<Host>` 权威持有并经 `/v1/ws` 实时投影，**不依赖主窗口 React 内存**。
- **关键实现方案（全局唯一独立悬浮窗，零黑框透明 + 无焦点启动 + 托盘联动）**：
  - 新增独立入口 `bot.html`（`data-bot-float="true"`）与 Tauri 窗口标签 `bot-float`，在 `capabilities/default.json` 与 `isTrustedTauriWebview()` 中加入白名单；
  - **统一唯一入口（取消主窗口 DOM 悬浮球）**：桌面端不再在 `AgentPane` 内部渲染受限的 DOM 悬浮球，也不再区分「弹出 / 收回」。由 `useDesktopBotFloatLifecycle` 在 `enabled && orbVisible` 时直接无焦点拉起唯一 OS 级透明窗口 `bot-float`（Windows 使用 `SW_SHOWNOACTIVATE` + `.focused(false)`），可自由拖到侧栏、顶栏、副屏或桌面任意位置；关闭开关或启用状态时立即销毁窗口（0 额外 WebView2 内存），系统托盘提供「显示 / 隐藏 Bot 悬浮」一键显隐；
  - **位置记忆与置顶开关**：拖动结束防抖持久化物理屏幕坐标 `(x, y)`，冷启动自动校验是否落在可用显示器工作区内（副屏拔除时回退主屏右下角）；右键菜单、展开态顶栏与「外观微调」均提供「始终置顶」开关与「重置位置」；
  - **彻底零方框透明**：`bot.html` 使用 `ThemeProvider manageWindowMaterial={false}` 并清除 `data-theme-material`，同时在 `frosted-glass.css` 排除 `data-bot-float="true"`（杜绝毛玻璃降级蓝紫渐变方块）；Windows 收起态强制 `set_effects(None)` + `shadow(false)` + `DWMWCP_DONOTROUND` + `DWMWA_BORDER_COLOR = DWMWA_COLOR_NONE` + `Color(0,0,0,0)`；
  - **绝不调用 `.parent(&main_window)`**（区别于 `settings` 窗口），从而在主窗口隐藏/最小化至托盘时保持独立存活；
  - **动态尺寸单窗变形**：收起态按外观尺寸自适应（极简 `44×44`、图片/桌宠最高 `96×96`），点击后原地平滑展开为 `760×620` 的悬浮 Bot 对话视口，再次收起变回紧凑悬浮态——只占 1 个额外 WebView2 实例，彻底规避 Windows 透明大窗口点击穿透（click-through）与抢焦点问题；点击 `SOUL.md` / `MEMORY.md` 或「打开原线程」可经 `open_file_in_main_from_bot` / `focus_session_in_main_from_bot` 直接唤起主窗口对应文件或线程。

#### D. 点击进入「Bot 专属工作台视图」
- **左侧：Bot 专属侧边栏**
  - 顶栏固定：**总管家**（头像 + 状态点 + `Needs you` 角标）；
  - 下方列表：**所有已绑定项目 Bot**（`<项目名称>-bot`，展示头像、运行态光点、最近上供摘要）；
  - 底部快捷入口：**「信息白板」**与**「Freedom 信息箱」**抽屉切换。
- **右侧：Bot 主对话区**
  - 默认展示当前选中 Bot（或总管家）的主对话流；
  - **自由多 `@` 提及**：输入框支持通过 `@` 一次引入**一个或多个 Bot**（例如 `@Codev-bot @TradeShell-bot 总结今天接口变更`）；
  - 多 `@` 响应采用**紧凑折叠/并排卡片**呈现每个被提及 Bot 的独立回复与状态，避免长文本互相穿插。

### 2.4 提醒与回信体系：Freedom 信息箱（Needs you 分级）
打破传统单一的“线程未读红点 + 系统弹窗”，建立**两层分级提醒**：

1. **静默态（FYI，零打扰）**
   - 项目 Bot 写入共享信息白板、常规阶段汇报、子代理内部过程均**静默落盘**，不弹系统通知、不播语音 TTS。
2. **主动分级态（Freedom 信息箱 / `Needs you`）**
   - 把**「等你拍板（Needs you）」**与**「刚完工（FYI）」**彻底分离；
   - 以下 4 类高价值事件进入 Freedom 信息箱，渲染为结构化卡片：
     - **权限审批卡**：子代理或 Bot 卡在工具/命令审批时，直接原地一键「批准 / 拒绝（可附理由）」，避免后台静默挂死；
     - **决策提问卡**：带建议选项与上下文链接，点击选项即完成回信，无需钻进深层子线程翻日志；
     - **交接异常卡**：换班失败遗留的 `pending_verification` 事项；
     - **总管家收菜摘要卡**：按需或定时汇总的跨项目进展与待办。
   - **合并防刷屏**：多个排队审批或同批完工通知合并为单条聚合提醒，避免桌面与手机通知风暴。

---

## 三、底层架构规划

### 3.1 「上供与收菜」层级拓扑

```mermaid
flowchart TD
    Human["人类（桌面端 / 手机端 Freedom 信息箱）"]
    Chief["总管家 Chief Bot（全局唯一 · chat 工作区）"]
    Board["共享信息白板（bot_blackboard）"]
    Inbox["Freedom 信息箱（freedom_inbox）"]
    BotA["项目A-bot（绑定线程A · 工作区A）"]
    BotB["项目B-bot（绑定线程B · 工作区B）"]
    SubA["Worker 子代理（agent spawn / 未来 worktree）"]
    SubB["Worker 子代理（agent spawn / 未来 worktree）"]

    Human <-->|"直接对话 / 多 @ 扇出"| Chief
    Human -->|"一键审批 / 决策回复"| Inbox
    Chief -->|"治理清理（resolve / purge / compact）"| Board
    Chief -->|"收菜汇总 / 升级决策"| Inbox
    Chief <-->|"受限跨项目协调（单向/有界）"| BotA
    Chief <-->|"受限跨项目协调（单向/有界）"| BotB
    BotA -->|"追加写入 / 纠错标记（append / flag）"| Board
    BotB -->|"追加写入 / 纠错标记（append / flag）"| Board
    BotA -->|"上供（report · 免回）"| Chief
    BotB -->|"上供（report · 免回）"| Chief
    BotA -->|"派发代码执行"| SubA
    BotB -->|"派发代码执行"| SubB
```

### 3.2 信息白板权限与治理模型
所有 Bot 共用一张结构化**信息白板**（支持按项目过滤与全局视角）：

| 操作 | 项目 Bot | 总管家 | 人类（UI） | 说明 |
| --- | :---: | :---: | :---: | --- |
| `read`（读取/检索） | 允许 | 允许 | 允许 | 跨项目态势共享 |
| `post`（追加条目） | 允许 | 允许 | 允许 | **永远不自动唤醒任何 Bot** |
| `flag`（标记误写请求治理） | 允许（限本人条目） | 允许 | 允许 | 写错时提交单向治理标记，不聊天 |
| `resolve` / `purge` / `compact` | **禁止** | **允许** | **允许** | 仅总管家与人类可清理、归档、合并白板 |

### 3.3 彻底解决「回合制连续对话死循环」的四道防线
传统多 Bot 对话最大的隐患是“礼貌乒乓”（A 汇报 → 唤醒 B → B 回复收到 → 再唤醒 A → 无限烧 token）。本方案通过宿主层硬约束彻底封死：

```mermaid
sequenceDiagram
    participant H as "人类 / 主对话"
    participant Host as "codev-host 路由与熔断层"
    participant A as "项目A-bot"
    participant B as "项目B-bot"
    participant C as "总管家"

    Note over A,C: "场景1：项目Bot写错白板（单向免回治理）"
    A->>Host: "bot board flag entry_12 --reason 路径写错"
    Host-->>C: "记录待治理队列（wake=false，不触发即时回合）"
    C->>Host: "下次巡检/收菜时执行 bot board purge entry_12"
    Host-->>A: "仅更新白板状态为 purged（绝不回信唤醒项目A-bot）"

    Note over H,B: "场景2：人类一次 @项目A-bot @项目B-bot（单跳扇出）"
    H->>Host: "@项目A-bot @项目B-bot 汇报当前进度"
    par 单跳并发派发
        Host->>A: "派发回合（reply_to=human, peer_cascade=false）"
        Host->>B: "派发回合（reply_to=human, peer_cascade=false）"
    end
    A-->>Host: "返回结果卡片（terminal=true）"
    B-->>Host: "返回结果卡片（terminal=true）"
    Host-->>H: "聚合展示双卡片（禁止A/B互相再次唤醒）"
```

1. **防线 1：白板写入永远零唤醒（Zero-Wake Blackboard）**
   - `bot board post` 与 `bot board flag` 只写入 SQLite，不向任何 Bot 投递唤醒消息。总管家仅在人类找它收菜或显式触发治理时批量处理。
2. **防线 2：单向免回协议（No-Ack & `terminal: true`）**
   - Bot 间消息强制分为 4 类语义，由宿主而非提示词执行：
     - `report`（上供）：单向落库/入收菜箱，**禁止触发回复**；
     - `governance`（白板纠错工单）：总管家处理后仅改白板状态，**禁止回发确认消息唤醒提交者**；
     - `request`（跨项目问询）：最多允许 **1 跳回执**，回执自带 `terminal: true`，宿主拒绝任何基于终态回执的二次自动唤醒；
     - `escalation`（异常/审批升级）：直进人类 Freedom 信息箱，不唤醒其他 Bot。
3. **防线 3：多 `@` 单跳扇出（Single-Hop Fan-Out）**
   - 人类一次 `@` 多个 Bot 时，宿主并发向目标 Bot 各派发一个独立回合，并在该回合上下文中锁定 `peer_cascade = false`（不允许被 `@` 的 Bot 在本轮中再互相 `@` 唤醒）；跨项目整合统一收口至总管家或人类。
4. **防线 4：宿主级硬配额与环检测**
   - 沿用并收紧 Phase 2 的 `hop_count`（Bot 间默认上限 `2`）、`WAIT_CYCLE_DETECTED` 环检测，并增加**同对 Bot 冷却窗口**（防止短时间内重复唤醒）。

### 3.4 差异化技能体系与三层提示词 / 记忆管理

#### 角色差异化技能注入
- **项目 Bot 技能集**：
  - 本工作区文件/终端/Git 协作；
  - `codev agent` 子代理编排（`spawn [--fork]` / `send [--model]` / `models` / `stop`）；
  - 本 Bot 记忆读写（`SOUL.md` / `MEMORY.md` / `memory/`）；
  - 白板受限原语（`bot board post / read / flag`）与单向上供（`bot report`）。
- **总管家技能集**：
  - 全工作区只读态势感知（跨项目读取白板与各项目 Bot 摘要，默认不直接改业务项目源码）；
  - 白板治理原语（`bot board resolve / purge / compact`）；
  - 跨项目收菜与调度（向指定项目 Bot 下发单向任务或汇总各项目状态）；
  - Freedom 信息箱投递（`bot inbox post` 输出决策卡/汇总卡）。

#### 三层纯文本提示词与记忆解耦（拒绝巨型 System Prompt）
```text
# 项目 Bot Home（固定放项目内 <workspace>/.agents/.codev/bot/，与 .agents/subagents/、.agents/skills/ 统一收口）
# 总管家 Home（无项目绑定，固定放 <appData>/bots/chief/）
<bot_home>/
  ├── SOUL.md        # 第1层：静态身份、职责边界、架构红线、禁令（人类主控，双阅读器直接可编辑）
  ├── MEMORY.md      # 第2层：精炼长期记忆索引（严格控长 ≤ 4–8 KB，冷启动/换班自动注入）
  └── memory/        # 按专题沉淀的详细记录（按需读取，后续接 SQLite FTS5 检索）
        ├── decisions.md
        └── milestones.md
```
- **第 3 层（运行时动态注入）**：`<codev-agent>`、`<codev-bot>` 与当前精简白板摘要由 `codev-host` 按角色与递归深度动态注入并做压缩后去重，绝不写死进 `SOUL.md`。
- **记忆整理安全阀**：换班或人工触发整理 `MEMORY.md` 时，整理回合禁用危险写工具并保留文件版本/回退（Undo），防止模型幻觉覆盖核心记忆。
- **值班轮换与跨 Harness 移交**：支持一键「新班次（`--fresh` / `rotation_epoch + 1`）」或切换 Harness（如 `pi-rust` → `Codex`），由 Host 组装「`SOUL.md` + `MEMORY.md` + 有界近期交接摘要」无缝冷启动新会话，Bot 外部锚点与地址不变。

### 3.5 单库数据模型草案（`crates/codev-db`）
在现有 `codev.sqlite3` 中以版本化迁移增量新增 3 张核心表（不破坏现有会话表）：

1. **`agent_actors`（Bot 注册与动态绑定表）**
   - `id`（`bot:chief` 或 `bot:<uuid>`）、`role`（`chief | project`）、`workspace_id`（`NULL` 或唯一索引保证每项目最多 1 个项目 Bot，且 `role='chief'` 全局唯一）、`display_name`（默认 `<项目名>-bot` / `总管家`）、`custom_name`（布尔：是否经过人工二改，未二改时随项目名自动同步）、`avatar`、`home_dir`（项目 Bot 默认 `<workspace>/.agents/.codev/bot/`，总管家 `<appData>/bots/chief/`）、`active_session_id`、`preferred_harness`、`preferred_model`、`rotation_epoch`、`created_at`、`updated_at`。
2. **`bot_blackboard`（共享信息白板表）**
   - `id`、`author_actor_id`、`workspace_id`、`kind`（`milestone | blocker | decision | note`）、`content`、`status`（`active | flagged | resolved | purged`）、`flag_reason`、`resolved_by`、`created_at`、`updated_at`。
3. **`freedom_inbox`（Freedom 信息箱表）**
   - `id`、`actor_id`、`session_id`、`severity`（`needs_you | fyi`）、`kind`（`approval | decision | handoff | digest`）、`title`、`payload_json`（选项、建议回复、跳转定位）、`status`（`open | answered | dismissed`）、`answer_json`、`created_at`、`resolved_at`。
4. **消息来源审计字段（增量增强）**
   - 借鉴 T3 Code，在消息投影/日志中补充 `created_by`（`user | agent | system`）、`creation_source`（`desktop | mobile | bot_cli | subagent`）与 `sender_actor_id`，让多 Bot / 手机端协作全程可追溯。

---

## 四、手机端（`mobile.html`）联动设计

立足 Codev **本地优先 + Tailscale HTTPS / LAN 自托管 Web 壳（无自建云中继）** 的架构现实，分三层打通：

1. **窄屏首屏信息架构改造（最高 ROI）**
   - 在 `MobileApp` / `RemoteWorkbench` 增加顶层 **「Bot / Freedom 信息箱」** Tab（带 `Needs you` 红点计数）；
   - 首屏优先呈现需要你拍板的审批卡与决策卡，支持一键批准/拒绝/选方案/发短语音或短文本，不必在手机小屏里翻找多层目录与长日志。
2. **复用 `/v1/ws` 与 `FsService` 实现全功能控制**
   - 手机端同样提供 Bot 列表（总管家 + 各项目 Bot）、共享信息白板只读/清理视图、以及直接编辑 `SOUL.md` / `MEMORY.md`（走现有 `FsService` 乐观锁）；
   - 增加**弱网/断网待发队列**：手机切后台或网络抖动时缓存短回复，重连后按序投递。
3. **离线推送补齐（无需云中继）**
   - **优先方案（本机直连 IM 连接器）**：借鉴 Orca 的直连模式，由桌面 `codev-host` 直接对接**飞书 / Telegram Bot**（本机出站长连接，无需公网端口与云中继）。当 Freedom 信息箱产生 `Needs you` 或总管家完成收菜时，即时推送带 `https://<tailscale-host>/mobile.html#inbox=<id>` 的直达消息，并支持在飞书/Telegram 内直接回复确认。
   - **原生 Web 增强**：利用 Tailscale HTTPS 天然满足安全上下文的优势，为 `mobile.html` 补齐 PWA Manifest + Service Worker + Web Push。

---

## 五、分阶段开发递进路线图

| 阶段 | 名称 | 核心交付 | 验收标准（Gate） |
| --- | --- | --- | --- |
| **Stage 0** | **交互样式、记事本归位与独立悬浮原型（UI-First）** | ① 将原自由悬浮记事本固定到顶部栏左侧文件树开关图标右侧（全平台常驻 `NotepadHeaderButton`）并清理旧悬浮拖拽代码；② 纯 SVG/CSS 3D 拟物微动效 Bot 球（默认停靠 Agent 视口右下角可拖拽）+ Bot 专属视图壳（总管家 + 项目 Bot 侧栏 + 主对话 + 多 `@` 芯片 + 白板/Freedom 信息箱抽屉 Mock 态）；③ 项目线程右键「绑定为项目 Bot」交互流；④ `bot.html` 独立桌面悬浮窗（`bot-float`：`always_on_top` + `skip_taskbar` + `76×76`↔`760×620` 单窗变形，主窗隐藏时独立存活）原型验证。 | 在 Tauri 隔离开发窗口完成视觉、记事本布局与主窗隐藏后独立悬浮对话手感验收，确认后再动数据库与 Host。 |
| **Stage 1** | **Bot 绑定、总管家与 SOUL/MEMORY 底座** | ① `codev-db` 迁移 `agent_actors`；② 绑定约束（1:1 上限、自动改名 `<项目名>-bot` 且随项目改名同步 + 支持 `custom_name` 二改、头像、始终置顶、禁止删除）；③ 全局唯一总管家绑定 `chat` 工作区；④ `<workspace>/.agents/.codev/bot/` 与 `<appData>/bots/chief/` 的 `SOUL.md` / `MEMORY.md` 初始化、双阅读器一键打开、冷启动注入与 `--fresh` 换班轮换。 | 绑定/替换/解绑闭环稳定；重启后置顶与防删生效；项目改名同步与二改保护正确；换班保留入口且不丢记忆。 |
| **Stage 2** | **多 `@` 扇出、共享白板与防乒乓治理** | ① `bot_blackboard` 表与差异化 CLI 技能（项目 Bot `post/read/flag`、总管家 `resolve/purge/compact`）；② 主对话多 `@` 单跳并发扇出 + 并列回复卡；③ 单向免回协议（`report`/`governance`/`terminal: true`）与 `hop_count` 熔断。 | 实测多 `@` 并发与白板纠错零死循环、零多余唤醒；项目 Bot 无法删除他人白板条目。 |
| **Stage 3** | **Freedom 信息箱 + 手机端联动 + IM 推送** | ① `freedom_inbox` 表、审批/决策卡与合并通知；② `mobile.html` Bot 与 Freedom 信息箱视图 + 弱网队列；③ 可选飞书 / Telegram 本机直连推送与深链回跳；④ 后期按需接入 `memory/*.md` 的 SQLite FTS5 检索。 | 手机端可一键完成审批与收菜；桌面/手机 `/v1/ws` 实时同步一致。 |

---

## 六、已确认的设计拍板记录

1. **项目 Bot 路径**：统一落盘于 `<workspace>/.agents/.codev/bot/`（与 `.agents/subagents/`、`.agents/skills/` 同级收敛）；总管家位于 `<appData>/bots/chief/`。
2. **悬浮 Bot 球与记事本布局**：
   - 纯 SVG/CSS 轻量 3D 拟物微动效球，默认停靠 Agent 视口右下角（可拖拽避让输入框），并支持弹出为独立 Tauri 无边框置顶悬浮窗（`bot-float`，单窗 `76×76` ↔ `760×620` 变形，主窗口隐藏/最小化至托盘后仍独立可用）；
   - 原自由悬浮记事本固定到顶部栏左侧文件树开关图标（`HeaderPanelToggleButton`）的右侧（全平台常驻 `NotepadHeaderButton`），清理旧悬浮拖拽代码，释放全局悬浮注意力层。
3. **项目改名与 Bot 命名**：默认自动同步为 `<新项目名>-bot`，同时支持人工二改（标记 `custom_name` 后保留人工命名）。
