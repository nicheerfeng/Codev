<div align="center">
  <img src="public/logo.png" width="112" height="112" alt="Codev" />
  <h1>Codev 2.0</h1>
  <p><strong>轻量、闭环、专注：面向注意力、持续成长与多 Agent 协作的本地优先工作台</strong></p>
  <p>多根文件树 · 双阅读器 · 统一终端 · 统一 Agent 宿主 · Bot 管家与成长记忆 · 跨端远程工作台</p>
</div>

> 把注意力留给问题本身，让记忆与经验沉淀成复利，让多个 Agent 在同一套清晰秩序里协同运转。

---

## 一、从 1.x 到 2.0：为什么几乎重写了整套系统

早期版本的 Codev 解决了“在多个项目目录间轻量阅读、编辑与运行终端”的问题，但随着 Agent、远程控制、自动化和记忆能力不断叠加，系统曾面临四个瓶颈：多套设置与样式层叠、跨代理能力各自为战、运行中状态分散在前端影子变量里、以及“对话结束后经验就散落丢失”。

**Codev 2.0** 围绕一条主线完成彻底收敛：

| 核心维度 | 2.0 的系统设计 |
| --- | --- |
| **更轻** | 单一 Rust Workspace（`codev-db` + `codev-host` + 薄壳 `src-tauri`），前端 `Shared Core + Dual Shell`；单文件体积硬上限（1500 行）、模块桶出口与样式门禁自动化守护；运行时惰性按需连接、尾部按块分页、虚拟化长对话与 LRU 视口回收。 |
| **更闭环** | 所有会话、邮箱、审批、定时任务、子代理树、Bot 记忆与远程同步统一落入单一 `Arc<Host>` 与 SQLite v9（`codev.sqlite3`）；桌面端与远端 Web 共用同一控制面和强类型契约，不再各造一套状态真相。 |
| **更专注（面向注意力）** | 设置系统完成“统一原语 + 单源 CSS + 极弱圆点状态 + 默认折叠/披露”重构，清零冗余边框与噪声文字；Bot 从主工作区收口到轻量透明悬浮球/桌宠入口与独立气泡层；任务完成通知、待读角标、结构化阅读与双阅读器让视线始终停留在核心信息上。 |
| **面向成长** | 内置 **Bot 管家与认知成长闭环**：三文档滚动快照（`SOUL` / `MEMORY` / `playbook`）、五源对话收菜蒸馏（Harvest）、跨项目经验包反哺（Packets）、70% 上下文自动交接（Handoff）、SQL 记忆检索与可视化内置 Cron 调度。 |
| **多 Agent 协作** | 统一 `HarnessDriver` 抽象接入 **Pi**、**Pi Rust**、**Codex (ACP)** 与 **Antigravity (ACP)**，最多 6 视口并发；提供可靠会话邮箱（`agent_messages`）、跨线程 `@` 只读引用、多级子代理派生与统一实时插队（Steer）。 |

---

## 二、核心能力全景

### 1. 注意力优先的本地多项目工作台
- **多根工作区与直达分组**：多个真实目录并存、莫兰迪色区分、独立记忆展开态；工具栏分组按钮左键直达「新建项目分类」，支持跨分类拖拽、回收站安全删除与进度可中断的文件迁移。
- **双阅读器与编辑**：CodeMirror 6 编辑、语法高亮、自动保存、大文本/JSONL 按行窗口阅读、Parquet 预览、Markdown（含悬浮目录）与 HTML 原文/渲染切换、PDF 与图片全屏缩放、统一顶部检索与替换。
- **生成式 UI（OpenUI 1.0 + Canvas）**：内置精炼 OpenUI 1.0 渲染器、`Canvas` 与 `codev ui` 内置技能，让 Agent 直接在会话中输出结构化看板、图表与可交互界面。
- **统一终端与轻量化 Git / 记事本**：共享 `Arc<PtyManager>` 的多视口分屏终端（支持 WSL 与远端接续）；按需开启的工作区 Git（状态 / Diff / 提交图 / Worktree）与 SQLite 块级浮层记事本（含阅读/源码互切与软删除回收站）。
- **三套克制主题**：玻璃感（默认，Windows 原生毛玻璃，浅色/深色）、VSCode 质感、传统黑白。

### 2. 多 Agent 统一宿主与智能体编排
- **四类主流运行时统一接入**：
  - **Pi**（原生 RPC）
  - **Pi Rust**（独立托管目录、应用内一键安装/更新、同步 Pi 模型、保留用户技能与 MCP）
  - **Codex (ACP)**（托管 `codex-acp` 适配器与原生模型/思考等级映射）
  - **Antigravity (ACP)**（支持工作区技能发现与并发引导）
- **可靠协作控制面**：
  - **子代理编排（智能体编排）**：在「代理 → 智能体编排」统一管理并发数、单会话上限、递归层级、空闲回收、工作区线程读取/管理权限与浏览器控制授权。
  - **会话邮箱与跨线程 `@` 引用**：支持派发、续聊、回执重试、提升/收编与历史只读检索（权限严格限定在当前运行实例本轮内）。
  - **队列与全代理即时插队（Steer）**：运行中默认「排队」等待本轮结束；同时在输入框与队列头提供显式 `排队 | 插队` 切换。Pi、Pi Rust、Codex（`_session/steering` 与并发回退）与 Antigravity 均支持 `↑ 插队` / `Ctrl+Enter` 立即注入当前 turn，不再被历史 `queue_paused` 误拦截。
  - **桌面浏览器协作**：Windows 桌面从对话框或网页工具栏发起线程级授权，基于 WebView2 原生子视图 + 虚拟指针与审批交接，按轮次隔离控制权限。

### 3. Bot 管家：从“对话工具”走向“持续成长”
- **轻量双入口**：启用 Bot 后默认在桌面启动透明悬浮入口（支持光学棱镜星核、动态精灵、内置道哥与 HTML/Canvas L4 沙箱皮肤），右键可切换隐藏并回落至 Agent 顶栏普通图标弹窗；独立 `bot-overlay` 气泡层承载悬停与通知推送。
- **认知成长闭环**：
  - **异构蓝图**：区分总管家（Chief）与项目 Bot（Project Bot），统一复用 `AgentTranscript` 与 `Mailbox` 协议。
  - **上下文自动交接（Handoff）**：达到阈值自动提炼交接摘要、切换新会话、迁移队列并只注入一次，避免长对话衰减。
  - **记忆蒸馏与跨项目反哺**：从 5 类源数据收菜提炼有效经验，维护 `SOUL` / `MEMORY` / `playbook` 滚动三文档快照，支持版本回滚、SQL 检索与跨项目经验包（Packets）汇总至 Freedom 信息箱。
  - **内置定时任务（Cron）**：独立「定时任务」标签页，采用纯文字「系统内置 / 自定义」分段切换器、可视化自然语言频率选择器（每天/工作日/每周/每月/每隔/指定时间/高级 Cron），支持暂停/恢复/立即执行与内置标题锁定编辑。

### 4. 语音与跨设备远程工作台
- **全局语音能力（独立 Tab）**：
  - **小米 MiMo**：在 HTTP 协议上内置 **VAD 静音自动分句 + 保序并行流水线**（650ms 自然停顿切分、250ms 预卷防吞字、7.5s 连续说话兜底），实现边说边转、流式上屏，并支持 TTS 朗读。
  - **Gemini Live（`gemini-4-live`）**：原生全双工 WebSocket 实时流式识别，与 MiMo 互斥切换、密钥分离存储（Windows DPAPI 加密）。
- **Tailscale 远程全能力工作台**：
  - 自动探测 Tailscale 虚拟网络并配置 `tailscale serve` HTTPS；新配置默认开启同账号免配对直连（SSO，可在「自定义远程连接」调整）。
  - 电脑浏览器、平板与手机共用 `/mobile.html`，按视口自适应：宽屏支持可拖拽分栏与左右换位，且**电脑端远程恢复 `Enter` 直接发送**（手机触屏窄屏保持回车换行）。
  - 三数据平面分离：`WS /v1/ws`（控制面，带 `seq` 断点增量回放）、`WS /v1/pty/{id}/ws`（256 KiB 环形缓冲终端数据面）、`HTTP /v1/fs/*`（乐观锁文件平面）。

### 5. 统一克制的设置系统
- 主设置（独立 OS 窗口）与 Agent 设置（应用内弹窗）彻底统一到同一套原语组件（`SettingCard` / `SettingRow` / `SettingDisclosure` / `SettingSegmentedControl` / `SettingSelect` / `SettingSlider` / `SettingNumberInput` / `SettingSecretInput` / `SettingsSidebarNav`）与单源样式表 `src/styles/settings-surface.css`。
- Agent 导航重整为三大清晰心智组：**智能体**（Pi / Pi Rust / Codex / Antigravity）、**智能体增强**（Bot 管家 / 智能体编排 / 定时任务 / 内置技能）、**智能体连接**（环境感知（+Web）/ 语音 / 远程连接）。
- 全面去除冗余边框、彩色药丸标签与本地绝对路径暴露，改用极弱 6px 状态点与按需展开说明；`scripts/check-boundaries.mjs` 内置设置风格门禁，防止未来回退。

---

## 三、架构总览（2.0 收敛形态）

```text
┌──────────────────────────────────────────────────────────────────────┐
│                           UI 双外壳（React 19）                        │
│  桌面壳 (index.html) · 设置窗 (settings.html) · 悬浮球 (bot.html)     │
│                 远端全能力 Web 工作台 (/mobile.html)                   │
├──────────────────────────────────────────────────────────────────────┤
│        共享业务模块（src/modules/*）· 共享原语（src/shared/*）          │
│     agent · genui · explorer · reader · terminal · vcs · voice       │
├──────────────────────────────┬───────────────────────────────────────┤
│   桌面直通桥 (src/shared/ipc) │   跨端强类型契约 (src/shared/host-rpc) │
├──────────────────────────────┴───────────────────────────────────────┤
│                       Rust Workspace 核心层                           │
│  ┌──────────────┐   ┌────────────────────────────────────────────┐   │
│  │  codev-db    │◄──│                codev-host                  │   │
│  │ SQLite v9    │   │  agent_host (HarnessDriver / orchestration │   │
│  │ mailbox      │   │  / bot / cron / browser / runtime_updates) │   │
│  │ actors/board │   │  pty · vcs · forge · fs · workspace · http │   │
│  │ schedules    │   └────────────────────────────────────────────┘   │
│  │ notepad      │   ┌────────────────────────────────────────────┐   │
│  └──────────────┘   │         src-tauri（轻量原生壳）              │   │
│                     │  窗口/托盘/毛玻璃 · WebView2 协作 · 悬浮窗   │   │
│                     │  DPAPI 语音 · Ed25519 原地热更新 · 本机 FS   │   │
│                     └────────────────────────────────────────────┘   │
└──────────────────────────────────────────────────────────────────────┘
```

### 工程防退化门禁
- **模块出口与分层门禁**（`pnpm check-boundaries`）：跨模块仅走 `index.ts` 桶出口，禁止反向依赖与双向循环，禁止散落裸 `invoke` / 裸事件 / 裸 RPC 字符串。
- **单文件体积线**：非测试业务文件硬上限 `1500` 行，超线强制按职责拆分。
- **设置风格门禁**：自动拦截未收口的裸控件、高饱和状态边框与废弃原语，以及非 toast 区的 `!important`。
- **契约单一来源**（`pnpm contracts:check`）：`HOST_OPS` 与所有跨语言数据结构由 Rust `ts-rs` 自动生成并校验同步。
- **外置 Cargo 缓存**：统一经 `scripts/with-cargo-cache.mjs` 解析到仓库外缓存目录，严禁污染仓库内 `target/`。

---

## 四、明确的产品边界

为了长期保持“轻、闭环、专注”，以下能力**明确不在 Codev 边界内**：
- 第三方插件市场 / 扩展宿主运行时
- LSP 语言服务器、全量代码诊断与自动格式化
- 独立全功能 Git 客户端
- 常驻全盘内容索引与账号遥测

---

## 五、快速开始与常用命令

### 前置依赖
- Rust stable、Node.js 22+、pnpm 及 Tauri 2 系统构建依赖
- 按需准备本地 Agent 运行时：`Pi`、`codex`、`agy`（`Pi Rust` 可在 Agent 设置中一键托管安装）

### 启动开发审核窗口（与已安装版本并存）
```bash
pnpm install
pnpm tauri dev --config src-tauri/tauri.portable.conf.json
```

### 质量校验
```bash
pnpm check-types
pnpm check-boundaries
pnpm contracts:check
pnpm test
pnpm cargo test -p codev-host
```

### 构建 Windows 安装包
```bash
# 本地快速体验安装包（fast-release + zlib）
pnpm build:fast

# 正式发布安装包（release + thin LTO）
pnpm build:release
```

### 相关文档
- [CODEV.md](CODEV.md) — 详细运行时模块地图与双轨现状
- [AGENTS.md](AGENTS.md) — 开发规范、缓存规则、进程边界与架构红线
- [docs/README.md](docs/README.md) — 文档总览、使用指南与版本发布说明
- [docs/guides/agent-usage.md](docs/guides/agent-usage.md) — Agent 工作区使用手册
- [docs/guides/update-manifest.md](docs/guides/update-manifest.md) — 更新清单与 Ed25519 签名说明

---

## 致谢与许可

Codev 基于 [Terax AI](https://github.com/crynta/terax-ai) 演化而来，集成 [Pi Coding Agent](https://github.com/badlogic/pi-mono)、ACP 协议与精炼版 OpenUI 1.0 渲染思想。遵循 **Apache-2.0 License**（见 [LICENSE](LICENSE)）。
