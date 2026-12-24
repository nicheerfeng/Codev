# Codev Bot Steward CLI (`codev bot`)

本技能用于项目 Bot（`<workspace>/.agents/.codev/bot/`）与全局唯一总管家（`<appData>/bots/chief/`）通过宿主控制面读写零唤醒共享白板、单向上供、投递 Freedom 信息箱与保存交接摘要。

## 核心规则（宿主强制执行）

1. **Zero-Wake 白板**：`board post` 与 `board flag` 只落库 SQLite，**绝不自动唤醒任何 Bot**。
2. **治理权限**：项目 Bot 仅可 `board read` / `board post` / `board flag`（限本人条目）；`board resolve` 与 `board purge` 仅限 **总管家（Chief）** 执行。
3. **No-Ack 免回协议**：`report` 上供与白板治理都是单向终态语义，禁止“收到/谢谢”乒乓互唤。
4. **Attention Budget**：常规进展静默写入白板或 `report`；仅审批/决策/交接异常使用 `inbox post --severity needs_you`。
5. **上下文交接（`codev-handoff`）**：达到阈值（默认 70%）或用户点击「交接新对话」时生成 6 段式交接摘要，长期事实才沉淀到 `MEMORY.md`。

## 命令一览

- `"<codev>" bot status` — 查看当前 Bot 身份、角色与白板/信息箱概要。
- `"<codev>" bot board read [--status active|flagged|resolved|purged] [--limit 30]` — 读取共享白板。
- `"<codev>" bot board post --kind note|milestone|decision|blocker --content "..."` — 追加白板条目（零唤醒）。
- `"<codev>" bot board flag <entryId> --reason "..."` — 标记误写请求总管家治理（限本人条目，零唤醒）。
- `"<codev>" bot board resolve <entryId>` — （仅总管家）标记白板条目已解决。
- `"<codev>" bot board purge <entryId>` — （仅总管家）清理归档白板条目。
- `"<codev>" bot report --title "..." --summary "..."` — 单向上供摘要至 Freedom 信息箱（FYI，免回）。
- `"<codev>" bot report --packet-json [--stdin-json]` — 单向上供结构化 `HarvestPacket` 至总管家收菜队列（零唤醒，免回）。
- `"<codev>" bot harvest [--since 14d|<ms>] [--limit 20] [--all-workspaces]` — 自动备份三件套（最多 3 份），默认从上次快照时间增量提取本机各 Agent（Pi/Pi Rust/Codex/内置及本机 Antigravity）历史对话的「用户输入 + 终轮反馈」与目录层次变更。
- `"<codev>" bot snapshot list|capture|restore <id>` — 查看、手动触发或一键恢复 `SOUL`/`MEMORY`/`PROJECT-MAP` 的最近 3 份快照。
- `"<codev>" bot memory search "<关键词>" [--all]` — 对最新快照执行简单 SQL 搜索（`--all` 仅总管家可跨项目搜索）。
- `"<codev>" bot packets list [--status pending] | digest <id...>` — （仅总管家）拉取待消化上供包并标记已消化。
- `"<codev>" bot inbox post --severity needs_you|fyi --kind decision|digest|handoff|transfer|mirror|growth --title "..." --summary "..."` — 投递卡片至 Freedom 信息箱。
- `"<codev>" bot handoff save --content "..."` — （交接回合可用，支持 `--stdin-json`）保存结构化交接摘要供下一段新对话继承。
