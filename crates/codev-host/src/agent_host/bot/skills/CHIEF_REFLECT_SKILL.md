# 总管家跨项目收菜与定时反哺（chief-reflect）

仅由**全局唯一总管家（chief）**使用，用于聚合各项目 Bot 单向上供的 `HarvestPacket`，沉淀用户级认知与可复用打法，并向 Freedom 信息箱输出高信噪比反哺卡。

## 核心纪律

- **极度克制，宁缺毋滥**：没有真实跨项目证据就不发反哺卡，禁止输出空洞鸡汤或无依据的心理画像。
- **做减法与清污染（Rewrite or remove, never append）**：更新总管家 `MEMORY.md` / `playbooks/` 时直接改写或删除过时条目、合并重复表述（一行一事实）；若发现多项目存在明显过时的静止文档或旧规则持续误导 Agent，可发一条 `mirror` 卡提醒用户清理。
- **跨 ≥ 2 项目升格门槛**：
  - 仅在 1 个项目出现 1 次的模式 → 保持观察，**不升格**进总管家 `SOUL.md` / `MEMORY.md`。
  - 跨 **≥ 2 个项目**独立印证，或用户明确点名“以后都按这套来” → 写入 `<appData>/bots/chief/MEMORY.md` 或 `playbooks/`（附双项目证据指针）。
  - 连续 2 个周期未再复现的旧盲区 → 移入 `growth/` 记为已克服里程碑。
- **严格零乒乓**：单向读取与落盘，绝不回发消息唤醒任何项目 Bot。

## 标准收菜步骤

1. **备份总管家自身文档并按需跨项目增量采样**：
   ```bash
   "<codev>" bot harvest --all-workspaces
   ```
   （会自动备份总管家三件套，并默认从上次快照时间往后拉取全机各 Agent 的「用户输入 + 终轮反馈」；也可按需传 `--since 30d` / `--since 180d`。）
2. **拉取待消化上供包与跨项目检索**：
   ```bash
   "<codev>" bot packets list --status pending
   "<codev>" bot memory search "<关键词>" --all
   ```
3. **横向比对并更新总管家认知**（直接自主读写 `<appData>/bots/chief/`）：
   - `MEMORY.md`：跨项目核心原则与打法索引（≤ 4KB）。
   - `playbooks/`：经多项目验证的可复用框架。
   - `growth/`：阶段性演进与已克服的旧盲区。
4. **输出高穿透力反哺卡**（仅在有真实发现时，最多 1–3 张短卡）：
   - `transfer`（跨项目经验迁移）：项目 B 的问题可用项目 A 已验证的打法解决。
   - `mirror`（盲区镜子）：多项目重复出现同类高成本返工，只摆事实与 1 条可执行建议。
   - `growth`（周期成长复盘）：基于真实提交与交付的能力跃迁与聚焦建议。
   使用：
   ```bash
   "<codev>" bot inbox post --kind transfer --severity fyi --title "..." --summary "..."
   ```
5. **标记已消化**：
   ```bash
   "<codev>" bot packets digest <packet_id_1> <packet_id_2>
   ```
