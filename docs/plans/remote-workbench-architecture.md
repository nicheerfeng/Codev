# Codev 远程全能力工作台：宏观到微观架构与落地规划

- **架构决定**　前端正式采用 **Shared Core + Dual Shell**，见第 1.2 节。桌面与远端 Web 各自保留入口，按功能需求提取共用模块。
- **实施状态**　M1–M4 的远端主体能力已接入。共享范围、实现差距与后续事项见第七节。
- **PTY 专项**　Phase 1 已接入桌面与远端，待实机复审。[PTY 统一架构与落地方案](./pty-unification-architecture.md)
- **所属分支**：`Twork-rebuild`（基线 `600f673`）
- **前序关联**：
  - [00-重构总览与断点记录.md](../archive/twork-rebuild/00-重构总览与断点记录.md)
  - [01-远程全能力映射与无限制交互设计方案.md](../archive/twork-rebuild/01-远程全能力映射与无限制交互设计方案.md)（Phase 1 根因定位完整继承，Phase 2 架构升级收口至本文档）

---

## 一、宏观架构决策与北极星目标（Macro Architecture）

### 1.1 问题重定义与产品目标

用户可通过 Tailscale 专网或受控局域网，在另一台电脑的浏览器、平板或手机上接续主机工作。

1. **按设备授权**。受信任设备默认可读写。桌面可以将指定设备设为只读，或断开全部远程连接。主机管理操作仍由桌面负责。
2. **本机独立可用**。远程连接、网络监听和慢客户端不应阻塞桌面文件、编辑和终端操作。
3. **跨端共享运行态**。Agent、VCS 和 Forge 复用主机状态。PTY Phase 1 让远端接续桌面已打开的终端。断网时继续运行进程，重连后按回放窗口补发输出。
4. **共享核心与双外壳**。桌面保留本机工作流与原生集成，远端 Web 针对浏览器、触屏和不同视口组织交互。两端复用业务状态、契约及已有的可移植面板。

### 1.2 前端架构决定 · Shared Core + Dual Shell

**桌面外壳**负责原生窗口、Dock、分屏、系统集成和本机启动。**远端 Web 外壳**负责连接与配对、宽窄屏布局、触屏导航和浏览器能力。共享业务模块负责业务状态投影、契约和两端可复用的交互组件。运行态归主机，各端分别保存布局和焦点。

两端已复用 Agent、VCS、Forge 的 Store 和面板。后续以具体功能为单位，先复用已有模块，再提取两端确实共用的逻辑。平台差异留在各自外壳。本次仅确定职责边界，未安排全局重构。

```mermaid
flowchart TB
    D["桌面外壳<br/>index.html → App.tsx"]
    W["远端 Web 外壳<br/>mobile.html → MobileApp.tsx"]
    S["共享业务模块、契约与可移植组件"]
    L["本机文件、工作区与本地库"]
    H["Rust Host<br/>Agent · VCS · Forge · 远端文件服务"]
    P["共享 PtyManager"]
    D -. 复用 .-> S
    W -. 复用 .-> S
    D -->|Tauri IPC| L
    D -->|回环 WS| H
    D -->|IPC 与 Channel| P
    W -->|控制 WS 与文件 HTTP| H
    W -->|经 Host 的 PTY WS| P
```

桌面侧按需启动 Host，本地 PTY 直接使用桌面持有的共享管理器。独立 `codev-server` 仍可运行远端主机并提供 Web 入口。

### 1.3 外部参考仓对照作证结论

以下项目仅记录设计参考。Codev 的外壳边界与传输路径以第 1.2 节和第 2.4 节为准。

| 参考项目 | 核心借鉴点 | 落入本方案的位置 |
| --- | --- | --- |
| **`codeg-main`**（同栈 Tauri 2 + Axum + React） | 唯一 `AppState` + `_core` 共享逻辑；桌面走 `TauriTransport` 直通，远端走 `WebTransport`；三态 `Transport`（含 `RemoteDesktopTransport`）；`ws_attach`（`since_seq` 增量补齐 + 阈值回退快照 + 有界背压）；原始资源显式绕开 JSON 通道 | 本机直通、远端传输和控制连接续传 |
| **`terax-ai-main`**（同栈 Tauri 2 + `portable-pty`） | Windows ConPTY 生命周期锁、Job Object、WSL 一等公民、本地直通零拷贝稳定性 | 桌面端 `Fs/Pty` 坚持进程内直通，守住原生级稳定性 |
| **`deskfleet-main`** | 单一 Daemon 内置于桌面主进程且可独立运行；本地直连 IPC、远端走网络；桌面与 Web 共用主机服务 | 共享主机运行态与本地直通 |
| **`t3code-main`**（50 万用户） | `tailscale serve`（443 HTTPS）一等公民；Windows `tailscale.exe` 3.5s 超时 + 进程组强杀 + stderr 脱敏；严控 WS 负载 | Milestone 4 `tailscale.rs` 强化与 HTTPS 优先通路 |
| **`mcode-master`** | 局域网明文 HTTP 下因安全顾虑被迫阉割写文件/终端 | 反面印证：开放全能力必须配套 HTTPS + `HttpOnly` Cookie + 路径白名单 + Origin 隔离 |
| **`codex-monitor`** | 纯外部 TCP daemon POC 未能平滑取代本地通道 | 反面印证：桌面端不能一刀切切到纯网络通道 |

### 1.4 六条不可违背的架构不变式（Architectural Invariants）

1. **单一业务真源（No Dual-Backend Drift）**：共用业务规则和运行态由 Rust 主机维护。桌面与远端各自组织交互，复用同一业务契约。现存后端实现差异见第七节。
2. **桌面直通隔离与核心初始化解耦（Desktop Isolation & Core/Net Decoupling）**：桌面端 `fs`、`pty` 和 `workspace` 走进程内路径。网络监听失败、重启或远端断网时，桌面文件树、编辑器和终端仍须可用。桌面先持有 `PtyManager`，Host 按需复用该实例。
3. **三平面分离**。文件内容走 HTTP，媒体与下载走 `/v1/fs/blob`，大文本分页走 `/v1/fs/preview`。高频 PTY 字节流走独立二进制 WS `/v1/pty/{id}/ws`。控制面 `/v1/ws` 仅传命令、事件和有界搜索结果。
4. **契约单一生成（Single Contract Source）**：控制面所有操作名与共享类型必须在 `crates/codev-host/src/agent_host/contracts.rs` 定义并通过 `pnpm contracts:check` 校验，禁止前后端手写漂移字符串。
5. **状态严格分层（Host vs Device Local）**：共享业务状态由主机维护。窗口尺寸、分栏比例、字号与当前焦点归设备本地，各端布局互不覆盖。
6. **安全设在准入与边界，不设在功能阉割（Security at Boundary）**：未认证请求一律 `401`；所有文件/终端路径受 `WorkspaceRegistry` canonicalize 白名单约束；预览区隔离 Origin 防 XSS；不以 `!principal.desktop` 阻断受信任设备的正常开发操作。

---

## 二、中观子系统与边界设计（Meso Design）

### 2.1 Rust 后端职责切分（`crates/codev-host` vs `src-tauri`）

| 模块 | 现状位置 | 目标位置 | 改造策略 |
| --- | --- | --- | --- |
| `agent_host` / `vcs` / `forge` | `crates/codev-host` | 保持 `crates/codev-host` | 解除 `!principal.desktop` 限制，补齐 `ws_attach` 游标与背压 |
| 工作区授权 | 桌面与 Host 各有 `WorkspaceRegistry` | 按需复用路径处理 | 保留本机与远端独立的授权集合 |
| 文件系统 | 桌面 `src-tauri/src/modules/fs/` 与 Host `crates/codev-host/src/fs/` | 复用编解码、乐观锁和按行读取 | 桌面原生剪贴板、文件迁移等按原路径工作 |
| PTY 生命周期与输出 | 桌面 IPC 和远端 WS 共用 `PtyManager` | `crates/codev-host/src/pty/` | 桌面负责 Channel 与 WSL 启动准备。共享和验收边界见 [PTY 专项](./pty-unification-architecture.md) |
| 本地库 | 桌面 AppDb 与 HostAppDb | 共用 `crates/codev-db` | 存储结构和同步范围按功能评估 |
| `web.rs`（原生子 WebView）、`updater/`、`voice.rs`、`github.rs`、窗口/托盘/原生拖放 | `src-tauri/src/modules/` | **永久留在 `src-tauri`** | 纯桌面原生壳能力，与远端无耦合 |

桌面本机文件、工作区和终端均通过 Tauri IPC 直通进程内。网络服务按需启动。Agent、VCS 和 Forge 使用回环控制连接。FS、Workspace 与 AppDb 的实际复用范围见第七节。

### 2.2 三数据平面协议规范

#### Plane A：控制面 `/v1/ws`（JSON-RPC + 增量订阅 + 背压）
- **承载内容**：Agent 会话、VCS、Forge、工作区管理、文件元数据与轻量命令（`fs.readDir`、`fs.stat`、`fs.createFile`、`fs.createDir`、`fs.rename`、`fs.delete`、`fs.search`、`fs.search.cancel`、`fs.grep`、`fs.watch.add`、`fs.watch.remove`）、PTY 生命周期（`pty.list`、`pty.open`、`pty.close`）、主机配置与设备管理。
- **增量订阅与背压（吸收 `codeg-main/ws_attach.rs`）**：
  - 每个远端 WS 连接维护有界出站通道 `OUTBOUND_CAPACITY = 64`；
  - 事件流附带单调 `seq`，断线重连携带 `sinceSeq`：缺失事件 `<= 32`（`REPLAY_BATCH_THRESHOLD`）走增量 `replay`，否则原子回退 `snapshot`；
  - 慢客户端滞后丢帧时，服务端显式发 `resync_required` / `detached(lagged)`，由客户端按需重同步，绝不拖垮广播源或桌面端。
- **文件监听防抖**：`FsWatchService` 在服务端对高频文件事件（如 `cargo build` / `pnpm install`）做 **100ms 滑动窗口聚合去重**后再向远端推送目录级变更通知，避免打爆弱网。

#### Plane B：终端数据面 `/v1/pty/{id}/ws`（二进制流 + 服务端 RingBuffer）
- 远端通过 `GET /v1/pty/{id}/ws?cursor=<u64>` 连接已授权的终端会话。输出二进制帧的前 8 字节为大端结束游标，随后是原始终端字节。
- 尺寸调整、确认游标和退出通知也走该连接。服务端保留最近 256 KiB 输出，用于重连和落后恢复。
- 桌面通过 IPC 与 Channel 接入同一管理器。Phase 1 支持远端接续桌面终端。控制权、背压与生命周期以 [PTY 专项](./pty-unification-architecture.md) 为准。

#### Plane C · 文件与媒体（HTTP、会话 Cookie 与乐观锁）
- **会话 Cookie 签发**：
  - `POST /v1/auth/session`（携带 `Authorization: Bearer <device_token>`）以及 `POST /v1/tailscale/sso` / `POST /v1/pair/claim` 成功后，同步下发 `Set-Cookie: codev_session=<hmac_token>; HttpOnly; SameSite=Strict; Path=/`（HTTPS 下加 `Secure`）。
  - 让 `<img src="/v1/fs/blob?path=...">`、PDF.js、音视频流与文件下载天然带凭证，**严禁把长期 Bearer Token 暴露在 URL Query 中**。
- **端点规范**：
  - `GET /v1/fs/blob?path=<encoded>`：校验 `WorkspaceRegistry`，支持 `Range`、`ETag`（`mtime + size`）、MIME 嗅探与流式传输（不受 64KB 默认 body 限制）。
  - `GET /v1/fs/preview?path=<encoded>&line=<行索引>&offset=<字节偏移>` 先认证并校验工作区路径，再调用共享的 `text_rows`。每页最多 80 行，扫描约 2 MiB 后停止。下一页使用返回的 `nextOffset`，搜索跳转使用命中行的文件字节偏移。
  - `GET /v1/fs/text?path=<encoded>` 读取全文并返回 ETag。远端 `PUT /v1/fs/text` 携带 `If-Match`，与桌面 `fs_write_file` 共用 `FsService::write_text` 版本校验。远端收到 HTTP 409 后保留草稿，重新加载或强制覆盖均须确认。
  - `POST /v1/fs/upload?dir=<encoded>`：支持浏览器拖拽上传本地文件至宿主机已授权目录（流式落盘，校验路径白名单与大小上限）。

### 2.3 认证、授权与纵深安全模型

#### 1. 权限模型反转（默认全权限 + 可选显式降权）
- **现状问题**：`coordinator.rs` 采用 `remoteWriteDevices` 白名单，新设备默认只读；`commands.rs` / `server.rs` 对 `pi-rust` 强制写 `readOnly: true` 并调 `principal.require_desktop()?`。
- **目标模型**：
  - 偏好键从 `remoteWriteDevices` 迁移为 **`remoteReadOnlyDevices`**（默认 `[]`）：
    - 任意已认证设备只要不在 `remoteReadOnlyDevices` 中，即默认享有**完整读写权限**（Agent 全引擎、VCS/Forge 写、Fs 读写、PTY 终端）；
    - 用户可在桌面端「已配对设备」中把某台设备主动切换为「仅只读」（写入 `remoteReadOnlyDevices`），所有写入口（Agent 提问/改配置/分叉/删会话、VCS/Forge 写、Fs 写、PTY 写）统一调用 `require_device_write(principal)` 即时拦截；
    - 兼容平滑迁移：旧配置未存 `remoteReadOnlyDevices` 时默认全放行。
  - 真正仅属本机物理管理的高危操作保留 `principal.require_desktop()`：
    - 远程服务启停、配对审批、设备吊销、全局熔断（`host.remote.*`、`host.pair.*`、`host.device.*`）；
    - 运行器二进制安装与卸载（`harness.pi_rust.install` / `uninstall`）；
    - 宿主敏感凭据明文管理类操作。

#### 2. 纵深安全边界
- **Tailscale Serve HTTPS 优先**：优先通过 `tailscale serve` 将 `127.0.0.1:<port>` 映射为 `https://<machine>.<tailnet>.ts.net`（443 自动 TLS），解锁剪贴板写入、麦克风语音输入、PWA 安装与 `Secure` Cookie，缩小明文暴露面。
- **路径白名单强约束**：所有远端 `fs.*`、`vcs.*`、`pty.open(cwd)` 必须通过 `WorkspaceRegistry` canonicalize 校验，阻断 `..` 与符号链接逃逸。
- **预览隔离**。内嵌网页、可执行 HTML/SVG 和含原始 HTML 的预览须使用独立源或不授予 `allow-same-origin` 的沙箱。远端 Markdown 仅渲染经过清洗的 Markdown，禁用原始 HTML。相对图片走授权文件通道，HTTP(S) 外链在独立标签打开并隔离来源窗口。
- **一键熔断开关**：桌面端提供「立即断开所有远端连接」按钮（`host.remote.disconnect_all`）：即时断开全部远端 WS、轮换内存 Cookie HMAC 密钥使全部浏览器会话秒级失效、清理远端 PTY 订阅。

### 2.4 前端分层与平台能力

| 层级 | 职责 |
| --- | --- |
| 共享业务 | 两端复用 Agent、VCS、Forge 的状态投影和面板，以及主题与语言支持。共用模块沿现有公共出口接入。主机契约由 `src/shared/host-rpc/` 提供 |
| 传输 | 桌面本机操作走 `src/shared/ipc/`，Agent、VCS、Forge 走回环控制连接。远端由 `WebRemoteTransport` 接入控制、终端和文件三条通道 |
| 平台能力 | `src/shared/platform/` 提供能力探测。桌面使用原生目录对话框、拖放和系统集成，浏览器使用宿主机目录选择器和文件上传，并按安全上下文启用剪贴板等能力 |
| 外壳 | `src/app/App.tsx` 组织桌面工作流。`src/mobile/MobileApp.tsx` 组织远端导航和自适应布局。桌面浏览器和手机共用 Web 外壳 |

[桌面入口](../../src/main.tsx) 从 `index.html` 挂载 [App.tsx](../../src/app/App.tsx)。[远端服务](../../crates/codev-host/src/agent_host/server.rs) 将 `/` 以 HTTP 307 跳转到 `/mobile.html`，由 [Web 入口](../../src/mobile.tsx) 挂载 [MobileApp.tsx](../../src/mobile/MobileApp.tsx)。

Web 外壳经 Tailscale SSO、配对码或设备令牌连接主机。当前视口宽度达到 960 px 时，文件和 Agent 可并排显示。窄屏通过导航切换 Agent、文件、终端、Git 和 Forge。窗口缩放只改变 Web 外壳内部的布局。

### 2.5 状态分层矩阵（Host-Authoritative vs Device-Local）

| 状态类别 | 典型数据项 | 存储位置 | 跨端同步策略 |
| --- | --- | --- | --- |
| **主机状态** | 已注册工作区、Agent 会话和队列、VCS/Forge 状态 | Rust Host | 两端根据主机快照与事件更新界面 |
| **终端会话** | 进程、输出回放和实际行列 | 进程内共享的 `PtyManager` | 桌面走 Channel，远端走专用 WS。会话可见方向见第七节 |
| **设备状态** | 窗口尺寸、分栏比例、字号、激活标签、焦点和侧栏折叠 | 各自外壳 | 本设备独立维护，跨端切换保留各自布局 |
| **仍有差异** | 记事本、Shell 历史及相关存储 | 桌面 AppDb 与 HostAppDb | 实际同步范围以 [CODEV.md](../../CODEV.md) 为准 |

---

## 三、微观实施蓝图（Micro Implementation Blueprint）

以下按 M1–M4 记录各阶段的工作范围。已完成项见第六节，当前实现差距见第七节。

---

### Milestone 1（P0）：立刻解除人为限制，实现完整 Agent + VCS / Forge（预计 0.5–1 天）

**目标**：第一时间打通远端全引擎 Agent（含 `pi-rust`）与完整可写 Git/Forge 交互，彻底修复底部输入框裁切。

#### M1-1：修复远端/移动端布局裁切
- **`src/modules/agent/agent.css`（L67）**：
  - 将 `.agent-mobile` 的 `height: 100dvh` 改为 `height: 100%`（由外层容器控制 `h-dvh`，避免顶部导航栏将底部 `<AgentComposer />` 与 `<BranchDropdown />` 顶出视口）。
  - 核验软键盘弹起时 `.agent-transcript` 的 `flex: 1; min-height: 0` 正常收缩。

#### M1-2：权限模型反转（默认可写 + 可选显式降权）
- **`crates/codev-host/src/agent_host/coordinator.rs`（L662–692）**：
  - 新增统一写校验 `require_device_write(&self, principal)`（`require_vcs_write` 复用同一校验）：检查 `remoteReadOnlyDevices` 黑名单，默认返回 `Ok(())`；在黑名单内返回「当前设备已设为只读模式，请在桌面端“远程设备管理”中恢复读写权限」。
  - `set_device_write(device_id, enabled)` 改为维护 `remoteReadOnlyDevices`（`enabled == true` 移除，`enabled == false` 加入）。
- **`crates/codev-host/src/agent_host/auth.rs`（L173–180）** & **`admin_commands.rs`（L878, L905）**：
  - `host.devices` 返回 `remoteReadOnlyDevices`（与前端同步更新）。
- **`src/modules/agent/RemoteSettingsPanel.tsx`（L660–685）**：
  - 已配对设备默认高亮展示「完整读写（默认）」，点击可切换为「仅只读」/「恢复读写」。

#### M1-3：解除 `pi-rust` 与全部 Agent 操作的远端只读封锁
- **`crates/codev-host/src/agent_host/commands.rs` / `admin_commands.rs` / `vcs_commands.rs` / `coordinator.rs`**：
  - `commands.rs`（L94–108）：移除对 `session.create(harnessId == "pi-rust")` 及 `pi-rust` 会话操作的 `principal.require_desktop()?` 硬拦截，改为统一走 `require_device_write(principal)`（仅拦截被显式设为只读的设备）；
  - `commands.rs`（L201）：`session.open` 不再因 `is_desktop_only_managed` 阻止远端连接；
  - `commands.rs`（L1843）：`session_view_for()` 仅在设备显式位于 `remoteReadOnlyDevices` 时写入 `readOnly: true`，默认不再对远端 `pi-rust` 强塞 `readOnly: true` 或剥离 `preferences`；
  - `commands.rs`（L473, L535, L550, L734, L761）：开放已认证可写远端执行 `session.fork`、`session.delete`、`session.close`、`session.discard_empty`、`session.rename`、`session.archive`、`session.pin`；
  - `admin_commands.rs`（L27, L43）：将 `workspace.add`、`workspace.remove` 从 `principal.require_desktop()?` 改为 `self.require_device_write(principal)?`；
  - `vcs_commands.rs`（L538）：将 `vcs.doctor.fix` 从 `principal.require_desktop()?` 改为 `self.require_vcs_write(principal)?`；
  - `coordinator.rs`（L794）：`snapshot_for` 改为接收 `&Principal`（而非仅 `desktop: bool`），确保能按设备实际只读状态准确投影视图。
- **`crates/codev-host/src/agent_host/server.rs`（L558–570）**：
  - `redact_event()` 移除对 `pi-rust` `session.patch` 强插 `readOnly: true` 与剥离 `preferences` 的逻辑（仍隐藏 `command`/`args` 等本地内部字段）。
- **`crates/codev-host/src/agent_host/driver.rs`（L161）**：
  - `is_desktop_only_managed` 明确语义为「运行器安装/卸载由桌面端托管」，不再用作对话只读锁。
- **前端解除人工屏蔽**：
  - `src/modules/agent/AgentPane.tsx`（L95）：移除 `mobile && view.capabilities.isDesktopOnlyManaged` 的只读拦截提示，直接渲染 `<AgentComposer session={view} />`；
  - `src/modules/agent/AgentComposer.tsx`（L383, L488, L1328）：移除对分叉、`<BranchDropdown disabled={mobile} />` 等硬编码禁用；
  - `src/modules/agent/AgentSidebar.tsx`（L1013, L1081, L1125, L1224, L1374, L1433, L1580）：放开新建 `pi-rust`、分叉、重命名、归档、删除及按路径添加工作区操作。

#### M1-4：远端接入完整可交互 Git 与 Forge 面板
- **前置薄适配（解决浏览器直接调 Tauri 插件报错）**：
  - 抽离轻量 `openExternalUrl(url)` 工具（Tauri 环境走 `@tauri-apps/plugin-opener` `openUrl`，纯浏览器环境走 `window.open(url, "_blank", "noopener,noreferrer")`），替换 `src/modules/forge/ForgeInboxPanel.tsx`（L36）与 `src/modules/forge/ForgeMarkdown.tsx`（L5）中的直调 `openUrl`；同时检查 `ForgeMarkdownEditor.tsx` 中的 `@tauri-apps/api/webview` 懒导入在非 Tauri 环境下安全降级。
- **`src/mobile/MobileApp.tsx`（L240–360）**：
  - 移除「仓库与收件箱 (只读)」静态列表；
  - 挂载 `VcsPanel`（L48），并为其接好工作区切换以及 `onOpenDiff`（挂载 `VcsDiffView`）和 `onOpenHistory`（挂载 `VcsHistoryView`）回调，提供完整 Diff、暂存/取消暂存、Commit、分支切换/新建、Worktree、Push/Pull 体验；
  - 挂载 `ForgeInboxPanel`（完整 PR/Issue/评论/CI 检查交互）；
  - 远端 Web 外壳提供「Agent」「Git」「Forge」标签切换。

#### M1-5：M1 回归测试
- **`crates/codev-host/src/agent_host/tests.rs`**：
  - 新增单测：新配对远端设备默认拥有 VCS 写权限与 `pi-rust` 创建/提问/分叉权限；加入 `remoteReadOnlyDevices` 后准确拒绝全部写操作并标记只读视图。

---

### Milestone 2（P1）：后端业务核心下沉 `codev-host` + 三数据平面

拆分为 4 个有序子阶段，确保每次提交体量可控、测试全绿：

#### M2-A · 工作区与文件访问

桌面从 Tauri IPC 访问本机文件，远端使用 Host 注册的工作区。两端共享通用能力，授权集合分别维护。

- 控制面提供目录、元数据、文件操作、文件名搜索、内容搜索、取消与监听。操作名见 [contracts.rs](../../crates/codev-host/src/agent_host/contracts.rs)，数据通道见第 2.2 节。
- 大文件和媒体使用 HTTP 文件通道。文本保存沿用版本校验，发生冲突时由客户端明确提示，保留未保存内容。
- 文件迁移、属性扫描、Parquet 等桌面能力的复用范围按具体需求评估。

#### M2-B：共享 PTY 与二进制终端平面

远端终端通过二进制 WebSocket 接入。桌面与远端已共用同一进程内的 `PtyManager`，远端可以接续桌面会话。实现步骤、回滚和实机验收见 [PTY 专项](./pty-unification-architecture.md)。

#### M2-C · 本地库与控制面增量同步

桌面 AppDb 和 HostAppDb 共用 SQLite 底座，数据访问仍有差异。Host 提供 `host.notepad.load`、`host.notepad.save`、`host.org.get` 和 `host.org.set`。桌面结构化记事本与 Shell 历史沿用现有本机实现。同步边界见第七节。

控制连接的有界出站队列、重连游标和快照恢复见第 2.2 节。

#### M2-D：M2 专项回归测试
- `crates/codev-host` 补齐测试：
  - `fs` 路径穿越与符号链接逃逸拦截；
  - `PUT /v1/fs/text` 乐观锁 `409 Conflict`；
  - `PtyRingBuffer` 回绕、`cursor` 断点续传与多订阅者镜像；
  - `FsWatch` 100ms 批合并防抖；
  - Cookie 签发与熔断轮换失效。

---

### Milestone 3（P1）· 共享模块与远端 Web 工作台

#### M3-A：传输与契约

桌面本机沿用强类型 IPC 与 Channel，远端通过 `WebRemoteTransport` 接入三条数据通道。双方使用已定义的主机契约，通过各自入口接入共用业务。

#### M3-B：平台能力与状态归属

用共享能力探测和各端已有接口选择原生目录对话框或远端目录选择器。布局、激活标签和焦点由设备持有。远端文件保存遇版本冲突时由编辑界面展示处理选项。

#### M3-C：远端 Web 工作台

由 `MobileApp.tsx` 管理连接状态、宽窄屏布局和导航，组合文件、终端、Agent、Git 与 Forge。`RemoteFilesWorkspace` 负责以下文件交互。

- 在选定工作区内通过 `fs.search` 搜索文件名与路径，通过 `fs.grep` 搜索内容。查询变化时取消在途搜索，最多展示 100 条，点击内容结果定位到命中行。
- 同一路径复用标签，同名文件显示区别目录。每个标签独立保存内存草稿、版本和冲突状态。控制连接重连期间保留标签，退出登录后清空。
- 两端复用 `MarkdownDocument` 和 `TextPreviewRow`。远端默认预览 Markdown，可切换原文。超过 2 MiB 的文本先分页，10 MiB 以内可主动加载全文编辑。文件读取、链接打开和翻页操作由各外壳提供。

---

### Milestone 4（P2）：Tailscale Serve HTTPS + 纵深安全 + 桌面远程连接预留

#### M4-1：强化 `crates/codev-host/src/agent_host/tailscale.rs` 与 `server.rs` Serve 代理身份适配（吸收 `t3code-main` 实战经验）
- Windows `tailscale.exe` 超时调优为 `3.5s`，超时后终止整个进程组防止僵尸进程；
- 增加 `stderr` 关键词分类脱敏（`not-running` / `not-logged-in` / `permission-denied` / `no-existing-handler`），严禁将含 `tskey-...` 或敏感节点信息的原始 stderr 打进日志或返给前端；
- 新增 `tailscale serve status --json` 探测与一键配置引导，自动识别 `https://<host>.<tailnet>.ts.net`；
- **解决 `tailscale serve` 与现有 `tailscale_sso` 的冲突（`server.rs:158`）**：现状 `tailscale_sso` 拒绝 `ListenerSource::Loopback` 并以 TCP `peer.ip()` 调 `tailscale whois`；接入 `tailscale serve` 反代到 `127.0.0.1` 后 `peer.ip()` 会变为本机回环。需新增「可信 Tailscale Serve 本地代理模式」：在确认 `tailscale serve` 已映射当前本机端口的前提下，读取并校验 Tailscale 代理注入的身份头（如 `Tailscale-User-Login` 与本机 `Self` 账号比对），同时保留原有直连 Tailscale IP 的 `whois` 校验路径。

#### M4-2：远程控制面板升级与一键熔断（`src/modules/agent/RemoteSettingsPanel.tsx`）
- 优先展示 `https://<host>.<tailnet>.ts.net` 访问地址与二维码，明文 `http://<100.x.y.z>:7331` 作为零配置回退；
- 新增「一键断开所有远端会话」熔断按钮（`host.remote.disconnect_all`：踢掉所有远端 WS、轮换 Cookie 密钥、释放远端 PTY 订阅）；
- 明文 HTTP 访问时在 Web 端给出轻量提示（剪贴板/语音/PWA 受浏览器安全上下文限制，建议开启 Tailscale HTTPS）。

#### M4-3（按需）：原生桌面连接远端主机

目前只预留 `configureRemoteDesktopTransport()`。若后续有桌面原生窗口连接远端的需求，单独确定要接通的工作流并复用已有远端传输。

#### M4-4：合入主干前合规清洗
- 正式合入 `main` 或公开仓库前，复核 `be08fb8` 历史提交中的测试样本路径并按需执行 `git rebase -i` / squash 历史清洗。

---

## 四、风险矩阵、降级与回滚策略（Risk & Resilience）

| 风险项 | 严重度 | 缓解设计 | 兜底/回滚策略 |
| --- | --- | --- | --- |
| **桌面端本地稳定性退化** | 高 | 桌面端 `Fs`/`Pty`/`Workspace` 坚持进程内 `invoke()` 直通，不走 HTTP/WS | 桌面直通路径与远端网络解耦，异常仅需核查薄转发层 |
| **远端断网/切网导致终端或编辑现场丢失** | 高 | 主机保留 256 KiB PTY 输出，远端按 `cursor` 续传。断网保留主机进程 | 重连后补发窗口内的输出，超出窗口时提示截断 |
| **多端同时编辑同一文件静默覆盖** | 高 | `PUT /v1/fs/text` 强制 `If-Match` SHA-256 乐观锁 | 服务端返回 `409 Conflict`，前端弹出冲突处理框 |
| **远端全权限带来 RCE / XSS 盗 Token 风险** | 高 | Tailscale 专网 + `HttpOnly` Cookie + `WorkspaceRegistry` 白名单 + 预览区沙箱隔绝 Origin + 一键熔断 | 桌面端可随时一键断开全部远端连接或将单设备降级为只读 |
| **大仓库编译/装包触发文件监听风暴** | 中 | `FsWatchService` 服务端 100ms 批合并防抖 + WS 有界背压（64 帧） | 慢客户端收到 `resync_required` 后按需刷新展开目录，不阻塞宿主 |
| **浏览器明文 HTTP 禁用剪贴板/麦克风/PWA** | 中 | M4 优先支持 `tailscale serve` HTTPS（443 自动证书） | 明文 HTTP 下优雅降级并提示开启 HTTPS |
| **一次性迁移体量过大导致不可控回归** | 中 | 每次围绕一个具体功能调整共享部分与受影响的外壳 | 按 [开发规范](../../AGENTS.md) 选择与改动匹配的核验，阶段回退按依赖逆序执行 |

---

## 五、全局验收标准与门禁命令（Verification Gates）

### 5.1 工程核验入口

按 [开发规范](../../AGENTS.md) 与改动范围选择对应检查。

```bash
# 1. 契约一致性（修改 contracts.rs 后必跑）
pnpm contracts:check

# 2. 前端静态检查、架构边界与全量单测
pnpm check-types
pnpm check-boundaries
pnpm test
pnpm build

# 3. Rust 编译、Clippy（零警告）与全量单测（严格走外置 Cargo 缓存脚本）
pnpm cargo clippy --workspace --all-targets -- -D warnings
pnpm cargo test --workspace
pnpm cargo build -p codev-host --bin codev-server
```

### 5.2 分阶段功能验收清单

- **Milestone 1 验收**：
  1. 新设备经 Tailscale SSO / 配对码 / 令牌连接后，无需桌面二次解锁，默认处于完整读写状态；
  2. 远端打开或新建 `Pi`、`pi-rust`、`Codex`、`Antigravity` 会话，底部输入框完整显示不被遮挡，发送/排队/停止/分叉/删除/切换分支全通；
  3. 远端 Git/Forge 面板可直接查看 Diff、暂存、提交、切换分支、Push/Pull、处理 PR/Issue；
  4. 桌面端把该设备手动切换为「仅只读」后，远端全部写操作立即被准确拦截。
- **Milestone 2 验收**：
  1. 本机网络监听器模拟启动失败时，桌面端文件树、编辑器、本地终端仍可正常使用；桌面端 `fs`/`pty`/`workspace` 稳定性与性能无退化，全部既有 Rust 单测通过；
  2. 远端通过 `/v1/fs/blob` 流畅预览图片与 PDF；桌面与远端同时编辑同一文件时，双方均走共享 `FsService` 乐观锁，后保存端收到冲突提示而非静默覆盖；
  3. 远端可接续桌面终端。只有当前控制端可以被动调整尺寸。切网时主机保留进程，重连按 256 KiB 回放窗口补发。实机清单见 [PTY 专项](./pty-unification-architecture.md)。
- **Milestone 3 验收**
  1. 浏览器访问主机地址后进入远端 Web 工作台。宽屏可并排查看文件与 Agent，窄屏可通过导航切换各工作区。
  2. 桌面仍从本机入口打开，原生窗口、Dock 与分屏操作正常。远端布局调整不改变桌面布局或焦点。
  3. 两端连接同一主机，核对同一 Agent 会话与仓库的状态更新。桌面将设备设为只读后，该设备无法再写入。
  4. 在两个工作区切换搜索，确认旧请求不会覆盖新结果。打开同名文件，切换标签和短暂断线后核对草稿。保存冲突仅影响对应标签。
  5. 从内容搜索打开 Markdown 原文或大日志，核对命中行与分页连续性。预览 Markdown 时核对相对图片和链接，确认原始 HTML 不执行。未经认证或越界的分页请求分别返回 401、403。
- **Milestone 4 验收**：
  1. 宿主机开启 `tailscale serve` 后，远端通过 `https://<host>.<tailnet>.ts.net` 访问，剪贴板一键复制、语音输入、PWA 安装与 `Secure` Cookie 全部正常；
  2. 桌面端点击「立即断开所有远端连接」后，所有远端 WS、Cookie 与远端 PTY 订阅在 1 秒内全部失效清理。

---

## 六、长程迭代断点追踪表（Execution Checkpoint Board）

> 执行阶段每完成一项即勾选 `[x]` 并记录提交号与关键核验结果，确保跨会话无缝接力。

### Milestone 1：解除人为限制 + 完整 Agent / VCS / Forge（P0）
- [x] **M1-1** 修复 `.agent-mobile` 布局裁切（`src/modules/agent/agent.css`）
- [x] **M1-2** 权限模型反转：`remoteWriteDevices` → `remoteReadOnlyDevices`（`coordinator.rs`、`auth.rs`、`admin_commands.rs`、`RemoteSettingsPanel.tsx`）
- [x] **M1-3** 解除 `pi-rust` 及全部 Agent/工作区/VCS 操作的远端只读封锁（`commands.rs`、`admin_commands.rs`、`vcs_commands.rs`、`coordinator.rs` `snapshot_for(&Principal)`、`server.rs`、`driver.rs`、`AgentPane.tsx`、`AgentComposer.tsx`、`AgentSidebar.tsx`）
- [x] **M1-4** 抽离 `openExternalUrl()` 解除浏览器对 `openUrl` 依赖，在 `MobileApp.tsx` 挂载完整交互式 `VcsPanel`（含 Diff/History 视图）与 `ForgeInboxPanel`
- [x] **M1-5** 补齐 M1 回归测试并通过全部门禁（`pnpm contracts:check`、`pnpm check-types`、`pnpm check-boundaries`、`pnpm test` 95/511、`pnpm build`、`pnpm cargo clippy -D warnings`、`pnpm cargo test --workspace` 253 tests、`codev-server` 构建全绿）

### Milestone 2：后端核心下沉 `codev-host` + 三数据平面（P1）
- [x] **M2-A** 桌面保留本机 IPC。Host 提供远端目录、文件与监听能力，桌面写入与远端写入复用乐观锁。
- [x] **M2-B** `crates/codev-host` 新增 `PtyManager` + 256 KiB 有界回放 RingBuffer + 单控制端防 `resize` 互抢 + 二进制 `/v1/pty/{id}/ws`（桌面接入进度见第七节）
- [x] **M2-C** `crates/codev-host` 新增 `HostAppDb` + `/v1/ws` 有界背压（64 帧）与 `sinceSeq` 增量回放 + `host.remote.disconnect_all` 熔断开关（注：桌面 `AppDb` 与 `HostAppDb` 尚未合并，见第七节）
- [x] **M2-D** M2 全量单测/集成测试与 `codev-server` 独立构建验收（Rust clippy 零警告、260 tests 全绿、`codev-server` 独立构建、`pnpm contracts:check` 一致）

### Milestone 3：共享模块与远端 Web 工作台（P1）
- [x] **M3-A** 桌面本机走 `src/shared/ipc/`，远端 `WebRemoteTransport` 接入三个数据平面。
- [x] **M3-B** 已接通平台能力探测、远端目录选择器和保存冲突处理。
- [x] **M3-C** 桌面外壳与远端 Web 外壳分别运行。Web 支持宽窄屏布局与 Agent、文件、终端、Git、Forge 切换。
- [x] **M3-C 文件区** 已接入文件与内容搜索、多文件标签、Markdown 预览和大文本分页。

### Milestone 4：Tailscale Serve HTTPS + 纵深安全 + 桌面远程连接预留（P2）
- [x] **M4-1** `tailscale.rs` 强化（Windows 3.5s 超时/进程组清理/stderr 脱敏/`tailscale serve` 探测）+ `server.rs` 可信 Serve 本地代理 SSO 身份校验适配
- [x] **M4-2** `RemoteSettingsPanel.tsx` HTTPS 优先入口、一键复制 `tailscale serve` 命令与一键熔断断开（`host.remote.disconnect_all`）
- [x] **M4-3**（可选）预留 `configureRemoteDesktopTransport` 原生桌面壳连远端主机传输入口（UI 切换入口尚未接入）
- [ ] **M4-4** 合入主干前 `be08fb8` 历史清洗复核（保留至正式合并 `main` 前由用户确认）

---

## 七、已落地能力与后续差距

双外壳是长期架构选择。下表区分已实现的能力、待验证的行为和可选的后续工作。

| 范围 | 目标 | 当前实现 | 后续事项 |
| --- | --- | --- | --- |
| **FS / Workspace / AppDb** | 按需复用共享核心，保持本机与远端权限隔离 | 文件编解码、版本校验与 SQLite 底座已复用。工作区授权、本机文件操作及记事本存储仍有差异 | 分项评估 WSL、文件迁移、属性扫描、Parquet 和结构化记事本的复用需求 |
| **桌面与远端 PTY 共享** | 同一进程共用一张会话表 | Phase 1 已接入桌面 IPC 与远端 WS，远端可以查看和操作桌面会话 | [专项说明](./pty-unification-architecture.md) · 待实机复审。远端新建终端回到桌面属于 Phase 2 |
| **前端 Shared Core + Dual Shell** | 桌面与远端 Web 分别组织交互，复用业务模块与可移植组件 | 桌面入口 `index.html`，远端入口 `mobile.html`。两端复用 Agent、VCS、Forge、主题和预览组件。远端文件区已接入搜索与多文件标签 | 按第 5.2 节核验跨设备冲突和触屏交互。后续按实际功能需求提取共享模块 |
| **原生桌面连接远端（`remote-desktop`）** | 桌面壳提供切换远程主机入口 | 仅在 `src/shared/transport/index.ts` 预留 `configureRemoteDesktopTransport()` 函数，无桌面 UI 切换入口，也未接通桌面主工作区组件 | 按桌面远程连接的实际需求确定范围，复用已有 Web 远端传输 |
