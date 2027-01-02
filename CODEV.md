# Codev 项目架构与产品边界

Codev 是一个基于 Tauri 2、Rust 和 React 19 的本地优先多项目开发工作台。核心工作流聚焦多根文件管理、代码与文档阅读编辑、集成终端、工作区 Git、块级记事本，以及默认关闭、按需开启的统一 Agent 工作区与跨设备远程工作台。

开发窗口、外置 Cargo 缓存、进程边界、发版规范与架构防退化红线见 [AGENTS.md](AGENTS.md)。更多文档导航见 [docs/README.md](docs/README.md)。

## 产品边界

- **核心工作台**：多项目空间与多根目录文件树、CodeMirror 6 编辑与语法高亮、Markdown/HTML/PDF/图片/大文本/Parquet 轻量阅读、双阅读器对照、统一顶部检索、Rust PTY 多分屏终端与 WSL、工作区 Git（状态/Diff/提交图/Worktree）、块级记事本、玻璃感等三套内置主题、后台预下载与一键原地热更新。
- **内置插件与统一 Agent 工作区**：默认关闭，开启后挂载在可左右镜像的 Dock 中；包含统一 Agent 工作区（原生 `Pi`、`Pi Rust`、`Codex (ACP)`、`Antigravity (ACP)` 与自定义 ACP）、GitHub 收件箱（Forge）、JSON 格式化和文本对照。
- **跨设备远程工作台**：通过 Tailscale 专网（优先 `tailscale serve` HTTPS + SSO）或受控局域网，远端提供 Agent、文件、Git 收件箱、终端和记事本。
- **明确不在边界内**：第三方插件市场/扩展宿主、LSP 语言服务器、代码诊断、自动格式化、独立全功能 Git 客户端、常驻全盘索引和账号遥测。

## Rust Workspace 与运行模型

仓库采用根 Cargo Workspace（`Cargo.toml`），将统一数据库、Agent/VCS/Forge 与远程宿主核心拆入独立 crate，同时桌面壳保留了一套历史演进而来的本机直通实现：

- **`crates/codev-db`**：统一的 SQLite 连接管理与版本化迁移底座（`codev.sqlite3` v9，桌面与 Host 共用），包含工作区/会话元数据、结构化记事本、`agent_messages` 可靠邮箱（`mailbox.rs`）、Bot 管家与共享白板（`agent_actors` / `bot_blackboard` / `freedom_inbox`）、`schedules` 定时任务表以及只读库检视器（`inspect.rs`）。
- **`crates/codev-host`**：共享宿主与远程服务核心（`Arc<Host>`），包含：
  - **已统一单一实现**：`agent_host`（会话、驱动抽象 `HarnessDriver`、原生协议桥、请求去重、审批、历史发现、子代理编排 `orchestration/`、内置 Cron 调度 `cron/`、Bot 管家控制面与自动换班 `bot/`、统一 `<codev>` 能力注入与技能清单 `builtin_skill.rs`、运行时版本探测与升级 `runtime_updates/`、Tailscale/设备认证与 Axum 服务）、`vcs`、`forge`、`pty`（共享会话、输出和尺寸控制）、`proc`（含 Windows Job Object）；同时提供无头独立服务 `codev-server` 与契约导出工具 `export-contracts`。
  - **Host/远端侧核心实现**：`fs`（含 `text_codec` 与带乐观锁的 `FsService`）、`workspace`（`WorkspaceRegistry`）、`app_db`（`HostAppDb`）。
- **`src-tauri`**：桌面原生壳与本机直通模块。承载 Tauri 窗口/托盘/毛玻璃材质、原生拖放、OS 剪贴板、子 WebView（`web.rs`）、桌面浏览器协作（`browser/`）、Bot 独立透明悬浮窗（`bot_window.rs`）、Bot 三层外观与桌宠包（`bot_skins.rs`）、语音（`voice.rs`）、原地热更新（`updater/`）、`agent_host` 薄桥接层，**以及当前仍独立维护的桌面端 `fs` / `workspace` / `app_db` 本机实现**。

### 当前双轨并存现状（修改前必读）

> 文件系统、工作区授权和本地库仍有独立实现。修改前请核对桌面与远端各自的调用路径。

| 能力域 | 桌面端实际实现（`src-tauri`） | Host / 远端实际实现（`crates/codev-host`） | 当前复用与同步状态 |
| --- | --- | --- | --- |
| **Agent / VCS / Forge** | `src-tauri/src/modules/agent_host.rs`（薄启动桥） | `crates/codev-host/src/{agent_host,vcs,forge}/` | **已完全统一**：桌面与远端共用同一 `Arc<Host>` 与 `/v1/ws`，真正跨端实时同步 |
| **终端（PTY）** | `src-tauri/src/modules/pty/` 负责 IPC、Channel 和 WSL 启动准备 | `crates/codev-host/src/pty/` 管理进程、回放及尺寸 | 同一进程共用一个 `Arc<PtyManager>`。桌面终端可由远端接续。远端创建的终端暂不出现在桌面 |
| **文件系统（FS）** | `src-tauri/src/modules/fs/` | `crates/codev-host/src/fs/` | 桌面 `fs_read_dir`/`fs_stat`/`fs_write_file`/`fs_create_*`/`fs_rename`/`fs_delete`/`fs_watch_*` 与 `Host` 共用同一 `Arc<codev_host::fs::FsService>`；Parquet、剪贴板、传输与搜索仍走桌面本机实现 |
| **工作区授权** | `src-tauri/src/modules/workspace.rs`（复用 `codev_host::workspace::WorkspaceRegistry`） | `crates/codev-host/src/workspace/`（`WorkspaceRegistry`） | **共用同一类型、隔离两个实例**：桌面实例预授权 `$HOME` 与启动目录，Host 实例仅授权已注册工作区以防远端越权 |
| **本地库（AppDb）** | `src-tauri/src/modules/app_db.rs`（`AppDb`，含结构化记事本与 UI 状态 KV） | `crates/codev-host/src/app_db.rs`（`HostAppDb`） | **进程内共用同一 `codev_db::SharedDb` 连接**与 `crates/codev-db/src/notepad.rs` 结构化存储（`shell_history_entries` 已移除） |

### 核心初始化与传输平面

- **核心与网络解耦**　桌面 `AgentHostState` 直接持有 `Arc<PtyManager>`。按需初始化 Host 时，`Host::open_with_pty` 接收同一实例。网络监听独立启动，本机文件、终端和工作区操作不依赖端口绑定。
- **三数据平面（远端）**：
  - 控制面 `WS /v1/ws`：JSON-RPC（Agent、VCS、Forge、工作区、文件元数据、PTY 生命周期），带单调序号 `seq`、有界发送队列与断线增量回放。
  - 终端数据面 `WS /v1/pty/{id}/ws`：原始二进制帧直通 `xterm.js`，服务端维护 256 KiB RingBuffer 断点续传与单控制端防 `resize` 互抢。
  - 文件平面 `HTTP /v1/fs/blob`、`/v1/fs/text`、`/v1/fs/preview`、`/v1/fs/upload` 支持媒体流、文本读写、按字节偏移分页和上传。写入使用 `FsService` 乐观锁（`409 Conflict`）。
- **桌面连接**：桌面端通过 `agent_host_bootstrap` 取得本机回环地址与临时令牌后走 `/v1/ws` 接入 Agent/VCS/Forge；本地 `fs`/`pty`/`workspace`/`app_db` 仍走 `src/shared/ipc/` 直调 `src-tauri` Tauri 命令。

## 数据归属

- **桌面浏览器协作**　Windows 桌面从对话框或网页工具栏发起线程级授权，跨轮保留页面和暂停状态，结束协作、归档、删除或退出应用时解除。每轮只为当前桌面运行实例开放操作。[BrowserService](crates/codev-host/src/agent_host/browser/mod.rs) 权威管理工作页、动作许可、一次性审批、人工交接、步骤与来源，复用运行实例的本机 CLI 通道。[WebView2 适配器](src-tauri/src/modules/browser/) 复用原生子视图，隔离环境负责页面观察、目标复核与指针，CDP 负责输入。主窗口只投影视图与跟随偏好，查看不改工作页，静态引用不授予控制权。标签授权隔离，登录状态共享。无头与远程外壳不提供浏览器控制。使用方式见[代理指南](docs/guides/agent-usage.md)。

- **原生代理配置与历史保持原样**：Pi JSONL、Pi Rust 托管会话目录、Codex 历史及各 CLI 的认证文件均由原运行器维护，不复制为第二份消息真相。
- **统一元数据与本地库**：`codev.sqlite3`（schema v9）保存工作区、会话绑定、偏好、设备令牌哈希、记事本、可靠邮箱（`agent_messages`）、Bot 管家/共享白板/Freedom 信息箱与定时任务（`schedules`）；内存中的消息列表为有界展示投影，实时连接仅推送增量 patch。
- **跨线程引用**　桌面和远端共用 `@` 选择器，`session.prompt` 携带 `sessionRefs`。Host 将标题、`codev://session/{id}`、CLI 与指南路径随用户消息交给运行器，原生历史保存这段引用。引用不产生独立消息库或关系表。草稿沿用设备本地存储，检索授权只在当前运行实例的本轮内有效。
- **只读检索**　[session_refs](crates/codev-host/src/agent_host/session_refs/) 在本机回环上校验运行实例和选中的线程，按 `HarnessDriver` 读取原生历史。桌面和无头服务共用 `session` 子命令，首次引用时将内置指南写入应用数据目录的 `skills/session/SKILL.md`。见[输入区使用说明](docs/guides/agent-usage.md)。
- **状态分层**：Agent 会话、VCS/Forge 状态与主机已注册工作区归 `codev-host` 权威持有并跨端同步；窗口尺寸、分栏比例、字号与当前焦点面板归设备本地持久化；桌面启动时创建空的 PTY 管理器，Host 按需复用。记事本经 IPC / Host RPC 写入同一份数据，提交后通过 `host.notepad.changed` 通知其他端刷新。

## 前端模块地图（`src/`）

前端采用 **Shared Core + Dual Shell**。桌面与远端 Web 分别负责入口、导航和布局，共用业务模块、主机契约与可移植组件。后续按具体功能需求提取共享模块。边界与验收见 [远程工作台总规划](docs/plans/remote-workbench-architecture.md)。

前端采用严格分层与桶出口（`index.ts`）门禁，由 `pnpm check-boundaries` 自动校验：

- **`src/shared/`**：薄共享内核，禁止反向依赖业务模块。
  - `ipc/`：收口全部 Tauri `invoke()` 与 `invokeIpc()` 强类型门面（含 `browser.ts`，域外禁止裸调 `invoke` / `invokeIpc`）。
  - `host-rpc/`：纯跨端 WebSocket 客户端、事件总线与自动生成的 `HOST_OPS`/契约类型（`pnpm contracts:check`）。
  - `browser-view/`：桌面浏览器协作只读投影与跟随状态（依赖 `ipc/` 与 `host-rpc/`）。
  - `transport/`：保留 `WebRemoteTransport` 与 `isRemoteSession()`（已移除未启用的 `TauriLocalTransport` 与 `configureRemoteDesktopTransport()`）。桌面本机操作走 `src/shared/ipc/`。
  - `platform/`：宿主能力探测（Desktop vs Web）与状态分层。
  - 其余共享层：`file-icons`（懒加载图标包）、`language`、`overlay-lock`、`shortcuts`、`terminal-panes`、`text-search`、`ui-primitives`、`web-url`、`workspace-org`。
- **`src/modules/`**：按业务域拆分的独立模块。
  - `agent`：统一 Agent 工作区、多视口（最多 6 格）、输入区、Bot 管家工作台与设置面板（桌面收口到独立轻量化透明悬浮入口 `bot.html` / `bot-float`）、代理与远程设置、版本探测与一键升级。
  - `explorer`、`editor`、`markdown`、`html`、`reader`、`tabs`、`workspace`、`spaces`：多根文件树、双阅读器、代码编辑、大文本/Parquet 预览与远程目录选择器。
  - `terminal`：普通终端、多视口分屏、Shell 集成与搜索。
  - `vcs`、`forge`：工作区 Git（状态/Diff/提交图/Worktree/Doctor）与 GitHub 收件箱。
  - `plugins`：声明式 `DOCK_PANEL_DESCRIPTORS` 与右侧工具容器（JSON 格式化、文本对照）。
  - `notepad`、`voice`、`updater`、`web`、`command-palette`、`header`、`sidebar`、`settings`、`shortcuts`、`theme`：桌面体验与辅助模块。
- **桌面外壳**　`index.html` → `src/main.tsx` → `src/app/App.tsx`，组织原生窗口、Dock、分屏和标签，通过 `src/app/registries/` 引用 `TAB_REGISTRY` 与 Dock 面板描述符。
- **独立辅助外壳**　`settings.html` → `src/settings/main.tsx`（独立设置窗口与数据库检视器）；`bot.html` → `src/bot/main.tsx`（独立无边框透明悬浮窗 `bot-float`）。
- **远端 Web 外壳**　主机根路径 `/` 跳转到 `/mobile.html`，由 `src/mobile.tsx` 挂载 `src/mobile/MobileApp.tsx`。桌面浏览器、平板和手机共用该入口，按视口布局。`RemoteWorkbench` 组织文件树、阅读区和 Agent，宽屏可拖拽调宽、折叠和左右换位，窄屏按页切换；记事本复用 `NotepadPanel`。
  - 文件区按工作区搜索路径和内容，每个标签独立保留草稿和保存冲突。两端共用 `MarkdownDocument` 和 `TextPreviewRow`，文件访问、链接处理和标签导航由各自外壳负责。

## 构建、契约与审核

- **构建产物**：前端统一构建到仓库根目录 `dist/`（含桌面壳、设置页、`mobile.html` 与 `pdf-assets/`）；独立服务 `codev-server` 可通过 `CODEV_WEB_DIR` 指定静态目录。
- **契约同步**：修改 `crates/codev-host/src/agent_host/contracts.rs` 后运行 `pnpm contracts:gen`，并通过 `pnpm contracts:check` 校验一致。
- **Cargo 缓存**：所有 Rust / Tauri 命令统一走 `pnpm cargo ...` / `pnpm tauri ...`（经 `scripts/with-cargo-cache.mjs`），禁止写入仓库内 `target`。
- **应用更新**：`src-tauri/src/modules/updater/` 优先读取 Release 的 `latest.json`，备用为 `update-channel` 分支的同名文件。两者均用内置 Ed25519 公钥验证；清单绑定版本、附件名、长度和 SHA-256。Windows 默认使用 WinHTTP 自动代理，环境变量优先。构建和发布见 [更新清单](docs/guides/update-manifest.md)。
- **开发审核窗口**：统一通过 `pnpm tauri dev --config src-tauri/tauri.portable.conf.json` 或 `scripts/start-review.ps1` 启动，使用独立 identifier，不影响已安装版本。
