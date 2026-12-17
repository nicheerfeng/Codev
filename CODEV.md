# Codev 项目架构与产品边界

Codev 是一个基于 Tauri 2、Rust 和 React 19 的本地优先多项目开发工作台。核心工作流聚焦多根文件管理、代码与文档阅读编辑、集成终端、工作区 Git、块级记事本，以及默认关闭、按需开启的统一 Agent 工作区与跨设备远程工作台。

开发窗口、外置 Cargo 缓存、进程边界、发版规范与架构防退化红线见 [AGENTS.md](AGENTS.md)。更多文档导航见 [docs/README.md](docs/README.md)。

## 产品边界

- **核心工作台**：多项目空间与多根目录文件树、CodeMirror 6 编辑与语法高亮、Markdown/HTML/PDF/图片/大文本/Parquet 轻量阅读、双阅读器对照、统一顶部检索、Rust PTY 多分屏终端与 WSL、工作区 Git（状态/Diff/提交图/Worktree）、块级记事本、玻璃感等三套内置主题、后台预下载与一键原地热更新。
- **内置插件与统一 Agent 工作区**：默认关闭，开启后挂载在可左右镜像的 Dock 中；包含统一 Agent 工作区（原生 `Pi`、`Pi Rust`、`Codex (ACP)`、`Antigravity (ACP)` 与自定义 ACP）、GitHub 收件箱（Forge）、JSON 格式化和文本对照。
- **跨设备远程工作台**：通过 Tailscale 专网（优先 `tailscale serve` HTTPS + SSO）或受控局域网，将主机的 Agent、文件浏览/编辑、终端与 Git/Forge 能力映射到远端浏览器或移动设备。
- **明确不在边界内**：第三方插件市场/扩展宿主、LSP 语言服务器、代码诊断、自动格式化、独立全功能 Git 客户端、常驻全盘索引和账号遥测。

## Rust Workspace 与运行模型

仓库采用根 Cargo Workspace（`Cargo.toml`），将统一数据库、Agent/VCS/Forge 与远程宿主核心拆入独立 crate，同时桌面壳保留了一套历史演进而来的本机直通实现：

- **`crates/codev-db`**：统一的 SQLite 连接管理与版本化迁移底座（`codev.sqlite3`，桌面与 Host 共用）。
- **`crates/codev-host`**：共享宿主与远程服务核心（`Arc<Host>`），包含：
  - **已统一单一实现**：`agent_host`（会话、驱动抽象 `HarnessDriver`、原生协议桥、请求去重、审批、历史发现、Tailscale/设备认证与 Axum 服务）、`vcs`、`forge`、`proc`（含 Windows Job Object）；同时提供无头独立服务 `codev-server` 与契约导出工具 `export-contracts`。
  - **Host/远端侧核心实现**：`fs`（含 `text_codec` 与带乐观锁的 `FsService`）、`pty`（`PtyManager` + 256 KiB RingBuffer + 单控制端防 `resize` 互抢）、`workspace`（`WorkspaceRegistry`）、`app_db`（`HostAppDb`）。
- **`src-tauri`**：桌面原生壳与本机直通模块。承载 Tauri 窗口/托盘/毛玻璃材质、原生拖放、OS 剪贴板、子 WebView（`web.rs`）、语音（`voice.rs`）、原地热更新（`updater/`）、`agent_host` 薄桥接层，**以及当前仍独立维护的桌面端 `pty` / `fs` / `workspace` / `app_db` 本机实现**。

### 当前双轨并存现状（修改前必读）

> **防误判红线**：截至 1.3.0，以下四项能力尚未完全收敛为“单一 Host 实现 + `src-tauri` 薄转发”，**修改 `crates/codev-host` 中的远端实现并不会自动作用于桌面端**（反之亦然），改动前必须核对影响面：

| 能力域 | 桌面端实际实现（`src-tauri`） | Host / 远端实际实现（`crates/codev-host`） | 当前复用与同步状态 |
| --- | --- | --- | --- |
| **Agent / VCS / Forge** | `src-tauri/src/modules/agent_host.rs`（薄启动桥） | `crates/codev-host/src/{agent_host,vcs,forge}/` | **已完全统一**：桌面与远端共用同一 `Arc<Host>` 与 `/v1/ws`，真正跨端实时同步 |
| **终端（PTY）** | `src-tauri/src/modules/pty/`（`PtyState` + `Session` + `da_filter` + `shell_init`） | `crates/codev-host/src/pty/`（`PtyManager` + `HostPtySession` + RingBuffer） | **两套独立会话表**：桌面仅复用 `codev_host::proc::job::ProcessJob`；桌面打开的终端与远端打开的终端**尚未跨端共享/镜像** |
| **文件系统（FS）** | `src-tauri/src/modules/fs/`（`tree`/`file`/`mutate`/`search`/`grep`/`watch`/`transfer`/`parquet`/`properties`/`text_rows`） | `crates/codev-host/src/fs/`（`FsService` + `text_codec`） | **部分复用**：桌面仅 `fs_write_file`（乐观锁写入）与 `text_codec` 复用 `codev-host`，其余读目录/搜索/监听/迁移/Parquet 仍走 `src-tauri` 独立实现 |
| **工作区授权** | `src-tauri/src/modules/workspace.rs`（`WorkspaceRegistry`） | `crates/codev-host/src/workspace/`（`WorkspaceRegistry`） | **两套独立注册表实例**：桌面 `lib.rs` 托管的 `WorkspaceRegistry` 与 `Host` 内注册表分别维护 |
| **本地库（AppDb）** | `src-tauri/src/modules/app_db.rs`（`AppDb`，含结构化记事本与 Shell 历史） | `crates/codev-host/src/app_db.rs`（`HostAppDb`，读写 `ui_state_kv`） | 共用 `crates/codev-db`（`codev.sqlite3`），但访问层与记事本存储键尚未统一 |

### 核心初始化与传输平面

- **核心与网络解耦**：`src-tauri/src/modules/agent_host.rs` 将同步初始化的 `CodevCore`（`Arc<Host>`）与独立启动的 `NetworkService` 拆离。桌面本机文件、终端与工作区操作直走 Tauri State，不依赖 TCP 端口绑定成功。
- **三数据平面（远端）**：
  - 控制面 `WS /v1/ws`：JSON-RPC（Agent、VCS、Forge、工作区、文件元数据、PTY 生命周期），带单调序号 `seq`、有界发送队列与断线增量回放。
  - 终端数据面 `WS /v1/pty/{id}/ws`：原始二进制帧直通 `xterm.js`，服务端维护 256 KiB RingBuffer 断点续传与单控制端防 `resize` 互抢（仅针对 `PtyManager` 管理的远端终端）。
  - 文件流平面 `HTTP /v1/fs/blob`、`/v1/fs/text`、`/v1/fs/upload`：配合 `HttpOnly; SameSite=Strict` 会话 Cookie，支持 Range/ETag 流式读取与 `FsService` 乐观锁（`409 Conflict`）。
- **桌面连接**：桌面端通过 `agent_host_bootstrap` 取得本机回环地址与临时令牌后走 `/v1/ws` 接入 Agent/VCS/Forge；本地 `fs`/`pty`/`workspace`/`app_db` 仍走 `src/shared/ipc/` 直调 `src-tauri` Tauri 命令。

## 数据归属

- **原生代理配置与历史保持原样**：Pi JSONL、Pi Rust 托管会话目录、Codex 历史及各 CLI 的认证文件均由原运行器维护，不复制为第二份消息真相。
- **统一元数据与本地库**：`codev.sqlite3` 保存工作区、会话绑定、偏好、设备令牌哈希、记事本与 Shell 历史；内存中的消息列表为有界展示投影，实时连接仅推送增量 patch。
- **状态分层**：Agent 会话、VCS/Forge 状态与主机已注册工作区归 `codev-host` 权威持有并跨端同步；窗口尺寸、分栏比例、字号与当前焦点面板归设备本地持久化；桌面本地打开的 PTY 与记事本数据结构尚未完全收口到跨端同步层（见上表）。

## 前端模块地图（`src/`）

前端采用严格分层与桶出口（`index.ts`）门禁，由 `pnpm check-boundaries` 自动校验：

- **`src/shared/`**：薄共享内核，禁止反向依赖业务模块。
  - `ipc/`：收口全部 Tauri `invoke()` 强类型门面（域外禁止裸调 `@tauri-apps/api/core`）。
  - `host-rpc/`：WebSocket 客户端、事件总线与自动生成的 `HOST_OPS`/契约类型（`pnpm contracts:check`）。
  - `transport/`：三态传输抽象（`tauri-local` / `web-remote` / 预留 `remote-desktop`）。
  - `platform/`：宿主能力探测（Desktop vs Web）与状态分层。
  - 其余共享层：`file-icons`（懒加载图标包）、`language`、`overlay-lock`、`shortcuts`、`terminal-panes`、`text-search`、`ui-primitives`、`web-url`、`workspace-org`。
- **`src/modules/`**：按业务域拆分的独立模块。
  - `agent`：统一 Agent 工作区、多视口（最多 6 格）、输入区、代理与远程设置、版本探测与一键升级。
  - `explorer`、`editor`、`markdown`、`html`、`reader`、`tabs`、`workspace`、`spaces`：多根文件树、双阅读器、代码编辑、大文本/Parquet 预览与远程目录选择器。
  - `terminal`：普通终端、多视口分屏、Shell 集成与搜索。
  - `vcs`、`forge`：工作区 Git（状态/Diff/提交图/Worktree/Doctor）与 GitHub 收件箱。
  - `plugins`：声明式 `DOCK_PANEL_DESCRIPTORS` 与右侧工具容器（JSON 格式化、文本对照）。
  - `notepad`、`voice`、`updater`、`web`、`command-palette`、`header`、`sidebar`、`settings`、`shortcuts`、`theme`：桌面体验与辅助模块。
- **`src/mobile/`**：远端浏览器/移动端工作台独立入口（`mobile.html` → `src/mobile.tsx` → `MobileApp.tsx` / `RemoteFilesWorkspace.tsx` / `RemoteTerminalWorkspace.tsx`），复用了 Agent/VCS/Forge 的 Store 与面板组件，支持宽窄屏自适应，但尚未与 `src/app/App.tsx` 合并为单一 `CodevApp` 壳。
- **`src/app/`**：桌面主窗口协调器、声明式 `TAB_REGISTRY` 与控制器 Hooks（仅服务 Tauri 桌面入口 `index.html`）。

## 构建、契约与审核

- **构建产物**：前端统一构建到仓库根目录 `dist/`（含桌面壳、设置页、`mobile.html` 与 `pdf-assets/`）；独立服务 `codev-server` 可通过 `CODEV_WEB_DIR` 指定静态目录。
- **契约同步**：修改 `crates/codev-host/src/agent_host/contracts.rs` 后运行 `pnpm contracts:gen`，并通过 `pnpm contracts:check` 校验一致。
- **Cargo 缓存**：所有 Rust / Tauri 命令统一走 `pnpm cargo ...` / `pnpm tauri ...`（经 `scripts/with-cargo-cache.mjs`），禁止写入仓库内 `target`。
- **开发审核窗口**：统一通过 `pnpm tauri dev --config src-tauri/tauri.portable.conf.json` 或 `scripts/start-review.ps1` 启动，使用独立 identifier，不影响已安装版本。
