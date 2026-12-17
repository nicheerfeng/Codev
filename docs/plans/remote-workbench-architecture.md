# Codev 远程全能力工作台：宏观到微观架构与落地规划

- **文档状态**：M1–M4 远端能力主体已落地；架构定型已修订为 **Shared Core + Dual Shell**（见 1.2 节与第七节），后端 PTY 单核收口专项方案已独立拆分至 **[pty-unification-architecture.md](./pty-unification-architecture.md)**（待技术专家审核）
- **所属分支**：`Twork-rebuild`（基线 `600f673`）
- **前序关联**：
  - [00-重构总览与断点记录.md](../archive/twork-rebuild/00-重构总览与断点记录.md)
  - [01-远程全能力映射与无限制交互设计方案.md](../archive/twork-rebuild/01-远程全能力映射与无限制交互设计方案.md)（Phase 1 根因定位完整继承，Phase 2 架构升级收口至本文档）

---

## 一、宏观架构决策与北极星目标（Macro Architecture）

### 1.1 问题重定义与产品目标

Codev 的远程访问不是「只读手机旁观看板」，而是把主力机上的完整 Codev 开发环境，通过 **Tailscale 私人专网**（或受控局域网）无损映射到用户的另一台电脑浏览器 / 平板 / 手机 / 原生客户端：

1. **受信任设备默认全权限**：通过 Tailscale 同账号校验、桌面批准配对或设备令牌认证的终端默认即拥有完整读写权限（Agent 全引擎含 `pi-rust`、Git/Forge 全写、文件系统读写、交互终端），仅保留可选「显式降级为只读」与「一键熔断断开」。
2. **本机稳定性零妥协**：无论远端怎么波动、弱网、重连或并发大流量，**主力机桌面端的本地文件、编辑器、终端稳定性与延迟必须 100% 保持原生水准**，绝不为远程功能买单。
3. **跨端真共享**：主力机与另一台电脑共享同一个 `Arc<Host>` 运行态——工作区、Agent 会话、打开的终端 PTY 均可实时镜像接管，远端断网不杀进程、恢复后无损续传。
4. **单核心、单前端壳、零双轨漂移**：拒绝“桌面一套后端、远端另一套后端”与“桌面一套 UI、远端另拼一套残血 UI”的维护债。

### 1.2 最终架构定型：**Single Core + Direct Local / Tri-Plane Remote + Shared Core / Dual Shell（2026-12 修订）**

> **口径锁定说明**：原方案曾规划将前端合并为单一 `CodevApp` 壳并废弃 `MobileApp.tsx`。经对照实际源码耦合度（桌面 `App.tsx` 与 `explorer`/`editor`/`tabs` 深度绑定 30+ 处 Tauri 原生 API，`src/mobile/` 仅 ~1,634 行且已 100% 复用 Agent/VCS/Forge/Theme/语言高亮）权衡后，**正式定型为「后端单核收口 + 前端 Shared Core + Dual Shell（共享业务与渲染组件 + 桌面/远端双外壳）」**，避免为强拆桌面壳引入大范围功能回归。后续前端演进聚焦下沉共享阅读预览组件与补齐远端高频体验（多文件标签、接通已有 `fs.search`/`fs.grep`），不再以删除 `MobileApp.tsx` 为目标。

以下架构图保留后端单核与三数据平面北极星形态（前端由原 Unified Shell 演进为 Dual Shell 共享同一 Transport/Core 层）：

```text
┌─────────────────────────────────────────────────────────────────────────────┐
│                         Frontend: Unified CodevApp                          │
│  <HostConnectionGate> ─► Responsive Layout (>=960px 三栏 / <960px 紧凑单栏)   │
│                                                                             │
│  ┌─────────────────────────────┐    ┌────────────────────────────────────┐  │
│  │      PlatformAdapter        │    │        Unified Transport Layer     │  │
│  │  • Desktop: Tauri Shell     │    │  • TauriLocalTransport (本机直通)   │  │
│  │    (原生弹窗/托盘/更新/WebView)│   │  • WebRemoteTransport  (浏览器三平面)│  │
│  │  • Web: Browser Adapter     │    │  • RemoteDesktopTransport (预留)    │  │
│  │    (服务端目录树/iframe/PWA) │    │                                    │  │
│  └─────────────────────────────┘    └──────────┬─────────────┬───────────┘  │
└────────────────────────────────────────────────┼─────────────┼──────────────┘
                                                 │             │
                   [Desktop In-Process invoke()] │             │ [Remote over Tailscale HTTPS / LAN]
                   (Fs / Pty / Workspace / AppDb)│             │  ├─ Plane A: /v1/ws (JSON-RPC + Attach/Replay)
                                                 │             │  ├─ Plane B: /v1/pty/{id}/ws (Binary + RingBuffer)
                                                 │             │  └─ Plane C: /v1/fs/blob & /text (HTTP + Cookie)
                                                 ▼             ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                     crates/codev-host  (唯一业务核心 Arc<Host>)               │
│  ┌──────────────┐ ┌──────────────┐ ┌──────────────┐ ┌────────────────────┐  │
│  │  AgentHost   │ │  Vcs / Forge │ │  FsService   │ │     PtyManager     │  │
│  │ (Pi/PiRust/  │ │ (Git/Worktree│ │ (Tree/File/  │ │ (ConPTY/JobObject/ │  │
│  │  Codex/AGY)  │ │  /GitHub)    │ │  Search/Watch│ │  RingBuffer/WSL)   │  │
│  └──────────────┘ └──────────────┘ └──────────────┘ └────────────────────┘  │
│  ┌──────────────────────┐  ┌──────────────────────┐  ┌───────────────────┐  │
│  │  WorkspaceRegistry   │  │   Auth & Tailscale   │  │  codev-db (SQLite)│  │
│  │ (路径白名单/WSL映射)  │  │ (SSO/配对/Cookie/熔断)│  │ (会话/便签/历史)   │  │
│  └──────────────────────┘  └──────────────────────┘  └───────────────────┘  │
└─────────────────────────────────────────────────────────────────────────────┘
           ▲                                              ▲
           │ 嵌入运行 (lib.rs 薄壳)                        │ 独立运行
┌──────────┴──────────┐                        ┌──────────┴──────────┐
│ src-tauri (Desktop) │                        │  codev-server (CLI) │
│ 仅留 OS/GUI 原生能力 │                        │ 无头服务器/云主机部署 │
└─────────────────────┘                        └─────────────────────┘
```

### 1.3 外部参考仓对照作证结论

对照 `docs/references/`、`docs/terax-ai-main` 与 `docs/mcode-master` 源码，本架构每一项关键取舍均有线上工程作证：

| 参考项目 | 核心借鉴点 | 落入本方案的位置 |
| --- | --- | --- |
| **`codeg-main`**（同栈 Tauri 2 + Axum + React） | 唯一 `AppState` + `_core` 共享逻辑；桌面走 `TauriTransport` 直通，远端走 `WebTransport`；三态 `Transport`（含 `RemoteDesktopTransport`）；`ws_attach`（`since_seq` 增量补齐 + 阈值回退快照 + 有界背压）；原始资源显式绕开 JSON 通道 | 后端唯一核心、Plane A/C、三态 `Transport` |
| **`terax-ai-main`**（同栈 Tauri 2 + `portable-pty`） | Windows ConPTY 生命周期锁、Job Object、WSL 一等公民、本地直通零拷贝稳定性 | 桌面端 `Fs/Pty` 坚持进程内直通，守住原生级稳定性 |
| **`deskfleet-main`** | 单一 Daemon 内置于桌面主进程且可独立运行；本地直连 IPC、远端走网络；桌面与 Web 共享同一前端 UI | 唯一 `Arc<Host>` 共享运行态 + 统一 `CodevApp` |
| **`t3code-main`**（50 万用户） | `tailscale serve`（443 HTTPS）一等公民；Windows `tailscale.exe` 3.5s 超时 + 进程组强杀 + stderr 脱敏；严控 WS 负载 | Milestone 4 `tailscale.rs` 强化与 HTTPS 优先通路 |
| **`mcode-master`** | 局域网明文 HTTP 下因安全顾虑被迫阉割写文件/终端 | 反面印证：开放全能力必须配套 HTTPS + `HttpOnly` Cookie + 路径白名单 + Origin 隔离 |
| **`codex-monitor`** | 纯外部 TCP daemon POC 未能平滑取代本地通道 | 反面印证：桌面端不能一刀切切到纯网络通道 |

### 1.4 六条不可违背的架构不变式（Architectural Invariants）

1. **单一业务真源（No Dual-Backend Drift）**：任何 `fs` / `pty` / `workspace` / `agent` / `vcs` / `app_db` 业务逻辑只能在 `crates/codev-host` 实现一次；`src-tauri` 仅允许做薄包装透传，严禁两侧各维护一套逻辑。
2. **桌面直通隔离与核心初始化解耦（Desktop Isolation & Core/Net Decoupling）**：桌面端 `fs` / `pty` / `workspace` 必须直通进程内 `CodevCore`，且 **`CodevCore` 的初始化严禁依赖 `server::start_local()` 或任何网络监听器启动成功**；本机网络监听失败、重启或远端慢客户端/断网/文件变更洪峰均不得影响桌面端文件树、编辑器与终端的正常使用。
3. **三平面严禁混跑（Plane Separation）**：大文件/图片/PDF/Parquet 禁止走 JSON-RPC Base64（必须走 HTTP Streaming `/v1/fs/blob`）；高频 PTY 字节流禁止混入控制面 `/v1/ws`（必须走独立二进制 WS `/v1/pty/{id}/ws`）。
4. **契约单一生成（Single Contract Source）**：控制面所有操作名与共享类型必须在 `crates/codev-host/src/agent_host/contracts.rs` 定义并通过 `pnpm contracts:check` 校验，禁止前后端手写漂移字符串。
5. **状态严格分层（Host vs Device Local）**：业务与工作区数据归 `codev-host` 权威持有并跨端同步；窗口尺寸、分栏比例、字号、当前聚焦面板归设备本地，严禁多端互覆布局。
6. **安全设在准入与边界，不设在功能阉割（Security at Boundary）**：未认证请求一律 `401`；所有文件/终端路径受 `WorkspaceRegistry` canonicalize 白名单约束；预览区隔离 Origin 防 XSS；不以 `!principal.desktop` 阻断受信任设备的正常开发操作。

---

## 二、中观子系统与边界设计（Meso Design）

### 2.1 Rust 后端职责切分（`crates/codev-host` vs `src-tauri`）

| 模块 | 现状位置 | 目标位置 | 改造策略 |
| --- | --- | --- | --- |
| `agent_host` / `vcs` / `forge` | `crates/codev-host` | 保持 `crates/codev-host` | 解除 `!principal.desktop` 限制，补齐 `ws_attach` 游标与背压 |
| `workspace`（`WorkspaceRegistry` / canonicalize 缓存 / WSL 映射） | `src-tauri/src/modules/workspace.rs` | 下沉 `crates/codev-host/src/workspace/` | 剥离 Tauri 依赖，成为全宿主统一路径授权边界；`src-tauri` 仅留启动参数/CLI 入口 |
| `fs`（`file`/`tree`/`mutate`/`search`/`grep`/`watch`/`transfer`/`parquet`/`properties`） | `src-tauri/src/modules/fs/` | 下沉 `crates/codev-host/src/fs/` | 剥离 `tauri::AppHandle`（`watch` 改发 `Host` 内部广播事件）；`clipboard.rs` 留在 `src-tauri`（OS 剪贴板） |
| `pty`（`session`/`da_filter`/`shell_init` + `RingBuffer`） | `src-tauri/src/modules/pty/` | 下沉 `crates/codev-host/src/pty/` | 用通用输出扇出器替代 `tauri::ipc::Channel`，支持桌面 Channel + 多远端 WS 同时订阅同一 PTY |
| `app_db`（`notepad` / `shell_history` / 主机同步状态） | `src-tauri/src/modules/app_db.rs` | 下沉 `crates/codev-host/src/app_db.rs` | 复用 `crates/codev-db`，拆清主机同步项与本机缓存项 |
| `web.rs`（原生子 WebView）、`updater/`、`voice.rs`、`github.rs`、窗口/托盘/原生拖放 | `src-tauri/src/modules/` | **永久留在 `src-tauri`** | 纯桌面原生壳能力，与远端无耦合 |

> **桌面集成与初始化解耦方式**：将原 `src-tauri/src/modules/agent_host.rs` 中耦合的 `Host::open() + server::start_local().await?` 拆分为两层：
> 1. **`CodevCore`（进程内唯一共享核心，同步就绪）**：持有 `WorkspaceRegistry`、`FsService`、`PtyManager`、`AppDb`、`AgentHost`、`Vcs`、`Forge`，在桌面启动阶段直接挂载为 Tauri State；桌面端 `fs_*`、`pty_*`、`workspace_*`、`app_db_*` 命令收敛为 5–10 行薄转发直调内存实例，**完全不依赖网络服务是否启动**。
> 2. **`NetworkService`（独立网络适配层，可失败可重启）**：挂载桌面 Loopback WS（`start_local`）与远端 Listener（Tailscale/LAN），持有 `Arc<CodevCore>` 提供对外接入；即便端口冲突或网络异常，桌面本地文件、编辑与终端仍 100% 可用。

### 2.2 三数据平面协议规范

#### Plane A：控制面 `/v1/ws`（JSON-RPC + 增量订阅 + 背压）
- **承载内容**：Agent 会话、VCS、Forge、工作区管理、文件元数据与轻量命令（`fs.readDir`、`fs.stat`、`fs.createFile`、`fs.createDir`、`fs.rename`、`fs.delete`、`fs.search`、`fs.search.cancel`、`fs.grep`、`fs.transfer`、`fs.properties`、`fs.parquet.*`、`fs.watch.subscribe`）、PTY 生命周期（`pty.list`、`pty.open`、`pty.resize`、`pty.close`、`pty.foreground`）、主机配置与设备管理。
- **增量订阅与背压（吸收 `codeg-main/ws_attach.rs`）**：
  - 每个远端 WS 连接维护有界出站通道 `OUTBOUND_CAPACITY = 64`；
  - 事件流附带单调 `seq`，断线重连携带 `sinceSeq`：缺失事件 `<= 32`（`REPLAY_BATCH_THRESHOLD`）走增量 `replay`，否则原子回退 `snapshot`；
  - 慢客户端滞后丢帧时，服务端显式发 `resync_required` / `detached(lagged)`，由客户端按需重同步，绝不拖垮广播源或桌面端。
- **文件监听防抖**：`FsWatchService` 在服务端对高频文件事件（如 `cargo build` / `pnpm install`）做 **100ms 滑动窗口聚合去重**后再向远端推送目录级变更通知，避免打爆弱网。

#### Plane B：终端数据面 `/v1/pty/{id}/ws`（二进制流 + 服务端 RingBuffer）
- **端点**：`GET /v1/pty/{id}/ws?cursor=<u64>`（WebSocket Upgrade，认证方式同 `/v1/ws`，支持 `Sec-WebSocket-Protocol: codev-token.<token>` 或会话 Cookie）。
- **帧格式**：
  - **Binary 帧（Server → Client）**：前 8 字节大端 `u64` 为本次输出末尾字节序号 `seq`，后续为原始 UTF-8/VT100 字节流（零 JSON、零 Base64）。
  - **Binary 帧（Client → Server）**：原始键盘输入字节直写 PTY stdin。
  - **Text 帧（双向控制）**：`{"type":"resize","cols":120,"rows":32}`、`{"type":"ack","seq":12345}`、`{"type":"exit","code":0}`、`{"type":"lagged","resetSeq":...}`。
- **服务端 RingBuffer（有界历史回放）**：
  - 每个 `PtySession` 维护固定 **256 KiB** 环形字节缓冲与单调递增 `total_written_bytes: u64`；
  - 连接携带 `cursor`：在窗口内立即补发 `[cursor..tail]`；超出窗口或为 `0` 时下发当前缓冲内容 + 实时续流，并在发生截断时通过 `lagged` 帧明确提示「早期输出已截断」（覆盖常规 Shell/编译/日志场景，不在服务端引入重型 TUI 模拟器状态机）；
  - **多端镜像与防 `resize` 互抢**：桌面端 `Channel<Response>` 与多个远端 `/v1/pty/{id}/ws` 订阅同一 `PtySession` 广播器，实现多端同看；为避免主力机（如 180 列）与手机/笔记本（如 42/120 列）同时触发 `resize` 导致终端画面持续错乱重排，采用**「多端观看、单控制端调尺寸」**策略——默认由当前活跃输入端（或点击「适配当前屏宽」显式接管控制权）发送 `resize`，旁观端不抢改 PTY 尺寸；
  - **背压与生命周期**：单客户端未 ack 积压超过 1 MiB 时暂停向该客户端转发并标记 lagged（绝不阻塞 PTY stdout 读取线程）；远端断网**不杀 PTY 进程**，仅在用户显式 `pty.close`、桌面熔断或进程退出时回收。

#### Plane C：文件与媒体流平面 `/v1/fs/blob` & `/v1/fs/text`（HTTP Streaming + Cookie + 统一乐观锁）
- **会话 Cookie 签发**：
  - `POST /v1/auth/session`（携带 `Authorization: Bearer <device_token>`）以及 `POST /v1/tailscale/sso` / `POST /v1/pair/claim` 成功后，同步下发 `Set-Cookie: codev_session=<hmac_token>; HttpOnly; SameSite=Strict; Path=/`（HTTPS 下加 `Secure`）。
  - 让 `<img src="/v1/fs/blob?path=...">`、PDF.js、音视频流与文件下载天然带凭证，**严禁把长期 Bearer Token 暴露在 URL Query 中**。
- **端点规范**：
  - `GET /v1/fs/blob?path=<encoded>`：校验 `WorkspaceRegistry`，支持 `Range`、`ETag`（`mtime + size`）、MIME 嗅探与流式传输（不受 64KB 默认 body 限制）。
  - `GET /v1/fs/text?path=<encoded>` & `PUT /v1/fs/text`：大文本文件流式读写；响应头返回 `ETag: "<sha256>"`，写入校验 `If-Match: "<expected_sha256>"`。**乐观并发校验统一落在共享 `FsService::write_file` 内**（同步覆盖桌面端 `fs_write_file` 与远端 `PUT /v1/fs/text` 两条写入路径），防止“远端刚改完、主力机随手 `Ctrl+S` 把新修改静默覆掉”；冲突时统一返回版本冲突（HTTP `409 Conflict` / IPC 冲突错误）+ 最新元数据，由编辑器弹出重新加载/对比/强制覆盖提示。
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
- **防 XSS 盗 Token 隔离**：远端浏览器中的内嵌网页预览、HTML/SVG 渲染与 Markdown 预览强制运行在 `sandbox` iframe（不给 `allow-same-origin`）或独立新标签，配合严格 CSP，防止恶意仓库 HTML 文件窃取主机权限。
- **一键熔断开关**：桌面端提供「立即断开所有远端连接」按钮（`host.remote.disconnect_all`）：即时断开全部远端 WS、轮换内存 Cookie HMAC 密钥使全部浏览器会话秒级失效、清理远端 PTY 订阅（并可选终止远端创建的 PTY）。

### 2.4 前端收敛架构：`Transport` + `PlatformAdapter` + `CodevApp`

#### 1. 统一三态 `Transport` 层（`src/shared/transport/`）
彻底取代各处散落的 `isTauri()` 判断：
- **`TauriLocalTransport`**（默认桌面模式）：
  - `fs` / `pty` / `workspace` / `appDb` → 直走 Tauri `invoke()` + `Channel`（进程内零开销）；
  - `agent` / `vcs` / `forge` → 沿用 `agentClient`（loopback WS）；
  - `resolveBlobUrl(path)` → `convertFileSrc(path)`。
- **`WebRemoteTransport`**（浏览器远程模式）：
  - `fs` 元数据 / `workspace` / `appDb` / `agent` / `vcs` / `forge` → 走 `agentClient` 控制面 `/v1/ws`（大文本读写走 `/v1/fs/text`）；
  - `pty` → 走二进制 `/v1/pty/{id}/ws`（自动重连 + `cursor` 断点续传）；
  - `resolveBlobUrl(path)` → `/v1/fs/blob?path=...`（自动携带 `HttpOnly` Cookie）。
- **`RemoteDesktopTransport`**（M4 预留，借鉴 `codeg-main`）：
  - 另一台电脑运行原生 Codev 桌面壳时，可切换连接到远程主机，复用 `WebRemoteTransport` 三数据平面 + 原生窗口快捷键，彻底摆脱浏览器快捷键拦截。

#### 2. `PlatformAdapter`（宿主能力注入，`src/shared/platform/`）
将「宿主形态（Tauri vs Web）」与「视口宽度（宽屏 vs 窄屏）」正交解耦：

| 能力 | `DesktopPlatformAdapter`（Tauri） | `WebPlatformAdapter`（Browser） |
| --- | --- | --- |
| 选择工作区目录 | `dialog.open({ directory: true })` 原生弹窗 | **`RemoteDirectoryPickerModal`**（基于 `fs.readDir` 浏览宿主机目录树 + 快捷路径跳转） |
| 内嵌网页视图 | 原生子 WebView（`webChildSync`） | `iframe` + 「在新标签打开」兜底 |
| 拖拽外部文件入工作区 | Tauri 原生路径拖放 | HTML5 File API → `POST /v1/fs/upload` |
| 窗口控制 / 托盘 / 自更新 / 原生通知 | 启用 | 隐藏 / 降级浏览器 Notification API |
| 剪贴板 / 语音输入 | 原生可用 | HTTPS 安全上下文下全量可用；明文 HTTP 优雅降级并引导开启 Tailscale HTTPS |

#### 3. 响应式统一壳（`CodevApp` + `<HostConnectionGate>`）
- 入口收敛：`/` 直接挂载 `<HostConnectionGate><CodevApp /></HostConnectionGate>`（`/mobile.html` 保留 307 重定向兼容既有链接）。
- **宽屏（`viewport >= 960px`）**：另一台电脑浏览器 / 平板横屏呈现完整桌面三栏工作台（Explorer + Editor/Diff/Terminal/Reader + Agent Dock + VCS/Forge）。
- **窄屏（`viewport < 960px`）**：手机端复用同一套 Store 与组件，通过轻量导航栏在「Agent」「文件/代码」「终端」「Git/Forge」间切换，零功能阉割。

### 2.5 状态分层矩阵（Host-Authoritative vs Device-Local）

| 状态类别 | 典型数据项 | 存储位置 | 跨端同步策略 |
| --- | --- | --- | --- |
| **Host-Authoritative（主机权威状态）** | 已注册工作区列表、文件树分类（`WorkspaceOrganization`）、Agent 会话/队列/草稿、活跃 PTY 列表、VCS/Forge 状态、便签（Notepad）、Shell 历史 | `crates/codev-host`（SQLite `codev.sqlite3` + `agent-host` store） | 主机为唯一真源，经 `/v1/ws` 实时同步到各在线端 |
| **Device-Local（设备本地视口状态）** | 窗口尺寸、三栏宽度/分屏比例、编辑器/终端字号、当前激活 Tab/面板焦点、侧栏折叠态 | 各端本地（桌面 `tauriStore` / Web `localStorage`） | 仅本设备持久化，绝不覆盖其他设备布局 |

---

## 三、微观实施蓝图（Micro Implementation Blueprint）

全流程拆分为 **4 个独立可交付 Milestone**，每步均可独立编译、测试、验收与回滚。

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
  - 顶部导航提供「Agent」「Git」「Forge」标签切换（为 M3 统一壳平稳过渡）。

#### M1-5：M1 回归测试
- **`crates/codev-host/src/agent_host/tests.rs`**：
  - 新增单测：新配对远端设备默认拥有 VCS 写权限与 `pi-rust` 创建/提问/分叉权限；加入 `remoteReadOnlyDevices` 后准确拒绝全部写操作并标记只读视图。

---

### Milestone 2（P1）：后端业务核心下沉 `codev-host` + 三数据平面

拆分为 4 个有序子阶段，确保每次提交体量可控、测试全绿：

#### M2-A：`CodevCore` 初始化解耦 + `WorkspaceRegistry` / `FsService` 下沉与 HTTP Blob 平面
1. **核心与网络初始化解耦 + 纯 Rust 核心迁移**：
   - 将 `src-tauri/src/modules/agent_host.rs` 拆分为同步初始化的 `CodevCore` 与独立启动的 `NetworkService`，确保本地文件/终端不依赖 `server::start_local().await`；
   - 新建 `crates/codev-host/src/workspace/`：迁入 `src-tauri/src/modules/workspace.rs` 的 `WorkspaceRegistry`、canonicalize 缓存、WSL 路径解析与授权校验；
   - 新建 `crates/codev-host/src/fs/`：迁入 `src-tauri/src/modules/fs/{mod,file,tree,mutate,search,grep,watch,transfer,parquet,properties}.rs`，将 `watch.rs` 的事件输出改为 `tokio::sync::broadcast::Sender<FsWatchBatch>`（内置 **100ms 滑动窗口批合并防抖**），并在共享 `FsService::write_file` 内统一支持可选 `expectedHash` / `expectedMtime` 乐观锁校验（同时覆盖桌面端 `fs_write_file` 与远端 `PUT /v1/fs/text`）；
   - `src-tauri/src/modules/fs/` 与 `workspace.rs` 收敛为薄壳命令，直调 `CodevCore` 内共享实例。
2. **控制面 `fs.*` / `workspace.*` 契约扩展**：
   - 在 `crates/codev-host/src/agent_host/contracts.rs` 注册 `fs.readDir`、`fs.stat`、`fs.createFile`、`fs.createDir`、`fs.rename`、`fs.delete`、`fs.search`、`fs.search.cancel`、`fs.grep`、`fs.transfer`、`fs.properties`、`fs.parquet.meta`、`fs.parquet.window`、`fs.watch.add`、`fs.watch.remove`、`workspace.dirs.list`；
   - 执行 `pnpm contracts:gen && pnpm contracts:check`。
3. **Plane C（HTTP Blob & 文本乐观锁）**：
   - 在 `crates/codev-host/src/agent_host/server.rs` 新增：
     - `POST /v1/auth/session`：签发 `HttpOnly; SameSite=Strict` 会话 Cookie（内存随机 HMAC 密钥，熔断时轮换即刻失效）；
     - `GET /v1/fs/blob`：流式传输二进制/图片/PDF，支持 `Range`、`ETag`、MIME 嗅探；
     - `GET /v1/fs/text` & `PUT /v1/fs/text`：带 `ETag`（SHA-256）与 `If-Match`，复用共享 `FsService::write_file` 乐观锁，冲突返回 `409 Conflict`；
     - `POST /v1/fs/upload`：流式上传至已授权工作区目录。

#### M2-B：`PtyManager` 下沉 + 二进制终端平面 `/v1/pty/{id}/ws`
1. **纯 Rust 核心迁移**：
   - 新建 `crates/codev-host/src/pty/`：迁入 `src-tauri/src/modules/pty/{mod,session,da_filter,shell_init,scripts}`；
   - `crates/codev-host/Cargo.toml` 引入 `portable-pty`（与 `src-tauri` 统一版本）；
   - 每个 `PtySession` 内置 **256 KiB 环形缓冲**（记录 `start_seq` / `end_seq`）+ `tokio::sync::broadcast` 扇出 + **单活跃控制端（防多端 `resize` 互抢）**；桌面端 `pty_open` 保持零拷贝桥接 `tauri::ipc::Channel<Response>`，远端随时可附着同一 `pty_id`。
2. **控制面与数据面端点**：
   - 控制面（`/v1/ws`）：`pty.list`、`pty.open`、`pty.resize`、`pty.close`、`pty.foreground`；
   - 数据面（`server.rs`）：`GET /v1/pty/{id}/ws?cursor=<u64>`，二进制帧（8B `seq` + raw bytes）直通 `xterm.js`，带 1 MiB 单连接背压保护。

#### M2-C：`AppDb` 下沉 + 控制面 `ws_attach` 增量补齐与背压
1. **`AppDb` 下沉 `crates/codev-host/src/app_db.rs`**：
   - 托管 `notepad`、`shell_history` 与主机权威工作区分类（`WorkspaceOrganization`），暴露控制面 RPC `host.notepad.load/save`、`host.history.list`、`host.org.get/set`。
2. **`server.rs` 控制面 WS 背压与游标升级**：
   - 每个远端 WS 加有界发送队列（`OUTBOUND_CAPACITY = 64`）；
   - `session.patch` 附带单调 `seq`，重连支持 `sinceSeq` 增量回放（`<= 32` 条）或原子快照回退；滞后发 `resync_required` 绝不阻塞宿主广播。

#### M2-D：M2 专项回归测试
- `crates/codev-host` 补齐测试：
  - `fs` 路径穿越与符号链接逃逸拦截；
  - `PUT /v1/fs/text` 乐观锁 `409 Conflict`；
  - `PtyRingBuffer` 回绕、`cursor` 断点续传与多订阅者镜像；
  - `FsWatch` 100ms 批合并防抖；
  - Cookie 签发与熔断轮换失效。

---

### Milestone 3（P1）：前端统一壳（`Transport` + `PlatformAdapter` + `CodevApp`）

#### M3-A：建立 `src/shared/transport/` 并收敛 `src/shared/ipc/`
- 新建 `src/shared/transport/`：
  - `types.ts`：`Transport` 接口（`invokeFs`、`openPtyStream`、`resolveBlobUrl`、`uploadFile`、`hostCommand`、`subscribeEvent`）；
  - `tauri-local.ts`：`TauriLocalTransport`（桌面直通）；
  - `web-remote.ts`：`WebRemoteTransport`（三平面 + 断线重连状态机 + PTY `cursor` 续传）；
  - `index.ts`：`getTransport()`、`isDesktopShell()`、`isRemoteSession()`。
- `src/shared/ipc/{fs,pty,workspace,app}.ts` 内部收口到 `getTransport()`，业务模块对传输层零感知。
- 校验 `pnpm check-boundaries` 保持 0 违规。

#### M3-B：建立 `src/shared/platform/` 与状态分层
- 新建 `src/shared/platform/`：`DesktopPlatformAdapter` 与 `WebPlatformAdapter`。
- 新增 `src/modules/explorer/RemoteDirectoryPickerModal.tsx`：Web 端点击「添加工作区文件夹」弹出宿主机目录树选择器（支持盘符/家目录快捷跳转）。
- 改造 `src/lib/tauriStore.ts` 与相关持久化：严格分离 `HostSyncedStore`（工作区列表、文件树分类、便签）与 `DeviceLocalStore`（三栏宽度、字号、当前激活 Tab）。
- 编辑器接入乐观锁冲突处理：保存遇 `409 Conflict` 弹出冲突操作条（重新加载最新 / 对比差异 / 强制覆盖）。

#### M3-C：统一 `CodevApp` 入口与响应式工作台
- 新建 `src/app/HostConnectionGate.tsx`：
  - 桌面模式直接走 `agentHostBootstrap` 放行；
  - Web 模式承接 Tailscale SSO、6 位配对码、令牌登录与「离线重连中」浮条（重连期间不卸载编辑器与终端实例）。
- 将 `src/app/App.tsx` 改造为响应式 `CodevApp`：
  - `>= 960px`：完整桌面三栏工作台；
  - `< 960px`：紧凑单栏工作台，废弃独立拼装的只读 `MobileApp.tsx`。
- `server.rs` 路由 `/` 直接返回主工作台 `index.html`，`/mobile.html` 保留 307 重定向兼容旧书签与配对链接。

---

### Milestone 4（P2）：Tailscale Serve HTTPS + 纵深安全 + 原生远端壳

#### M4-1：强化 `crates/codev-host/src/agent_host/tailscale.rs` 与 `server.rs` Serve 代理身份适配（吸收 `t3code-main` 实战经验）
- Windows `tailscale.exe` 超时调优为 `3.5s`，超时后终止整个进程组防止僵尸进程；
- 增加 `stderr` 关键词分类脱敏（`not-running` / `not-logged-in` / `permission-denied` / `no-existing-handler`），严禁将含 `tskey-...` 或敏感节点信息的原始 stderr 打进日志或返给前端；
- 新增 `tailscale serve status --json` 探测与一键配置引导，自动识别 `https://<host>.<tailnet>.ts.net`；
- **解决 `tailscale serve` 与现有 `tailscale_sso` 的冲突（`server.rs:158`）**：现状 `tailscale_sso` 拒绝 `ListenerSource::Loopback` 并以 TCP `peer.ip()` 调 `tailscale whois`；接入 `tailscale serve` 反代到 `127.0.0.1` 后 `peer.ip()` 会变为本机回环。需新增「可信 Tailscale Serve 本地代理模式」：在确认 `tailscale serve` 已映射当前本机端口的前提下，读取并校验 Tailscale 代理注入的身份头（如 `Tailscale-User-Login` 与本机 `Self` 账号比对），同时保留原有直连 Tailscale IP 的 `whois` 校验路径。

#### M4-2：远程控制面板升级与一键熔断（`src/modules/agent/RemoteSettingsPanel.tsx`）
- 优先展示 `https://<host>.<tailnet>.ts.net` 访问地址与二维码，明文 `http://<100.x.y.z>:7331` 作为零配置回退；
- 新增「一键断开所有远端会话」熔断按钮（`host.remote.disconnect_all`：踢掉所有远端 WS、轮换 Cookie 密钥、释放远端 PTY 订阅）；
- 明文 HTTP 访问时在 Web 端给出轻量提示（剪贴板/语音/PWA 受浏览器安全上下文限制，建议开启 Tailscale HTTPS）。

#### M4-3（可选进阶）：原生桌面壳连远端主机（`RemoteDesktopTransport`）
- 在桌面端预留「切换主机（本机 / 远程 Tailscale 主机）」入口，复用 M3 的三数据平面 + 原生桌面快捷键，实现 Zed Remote / Codeg 级原生远端开发体验。

#### M4-4：合入主干前合规清洗
- 正式合入 `main` 或公开仓库前，复核 `be08fb8` 历史提交中的测试样本路径并按需执行 `git rebase -i` / squash 历史清洗。

---

## 四、风险矩阵、降级与回滚策略（Risk & Resilience）

| 风险项 | 严重度 | 缓解设计 | 兜底/回滚策略 |
| --- | --- | --- | --- |
| **桌面端本地稳定性退化** | 高 | 桌面端 `Fs`/`Pty`/`Workspace` 坚持进程内 `invoke()` 直通，不走 HTTP/WS | 桌面直通路径与远端网络解耦，异常仅需核查薄转发层 |
| **远端断网/切网导致终端或编辑现场丢失** | 高 | PTY 服务端 256KB RingBuffer + `cursor` 断点续传；重连不卸载编辑器与终端实例；断网绝不杀主机 PTY | 客户端展示「连接中断，正在重连…」浮条，恢复后自动补齐输出 |
| **多端同时编辑同一文件静默覆盖** | 高 | `PUT /v1/fs/text` 强制 `If-Match` SHA-256 乐观锁 | 服务端返回 `409 Conflict`，前端弹出冲突处理框 |
| **远端全权限带来 RCE / XSS 盗 Token 风险** | 高 | Tailscale 专网 + `HttpOnly` Cookie + `WorkspaceRegistry` 白名单 + 预览区沙箱隔绝 Origin + 一键熔断 | 桌面端可随时一键断开全部远端连接或将单设备降级为只读 |
| **大仓库编译/装包触发文件监听风暴** | 中 | `FsWatchService` 服务端 100ms 批合并防抖 + WS 有界背压（64 帧） | 慢客户端收到 `resync_required` 后按需刷新展开目录，不阻塞宿主 |
| **浏览器明文 HTTP 禁用剪贴板/麦克风/PWA** | 中 | M4 优先支持 `tailscale serve` HTTPS（443 自动证书） | 明文 HTTP 下优雅降级并提示开启 HTTPS |
| **一次性迁移体量过大导致不可控回归** | 中 | 严格按 `M1 → M2-A → M2-B → M2-C → M3-A → M3-B → M3-C → M4` 分步合入 | 每个子阶段独立通过全量门禁后再推进，单阶段可独立回滚 |

---

## 五、全局验收标准与门禁命令（Verification Gates）

### 5.1 自动化工程门禁（每个子阶段完成必跑）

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
  3. 远端通过 `/v1/pty/{id}/ws` 运行交互终端，主力机与远端同看同一终端时不会互相抢占 `resize`，刷新浏览器或切网后恢复最近 256 KiB 输出且进程不中断。
- **Milestone 3 验收**：
  1. 另一台电脑浏览器访问主机地址，登录后直接进入完整三栏桌面工作台（Explorer + Editor + Terminal + Agent + Git/Forge）；
  2. 手机浏览器访问同一地址，自动呈现紧凑单栏视图且具备全部核心读写能力；
  3. 手机调整界面不影响主力机 4K 屏的三栏宽度与焦点布局；
  4. Web 端可通过「宿主机目录树选择器」添加工作区目录，无需手敲路径。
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
- [x] **M2-A** 拆分 `CodevCore` 与 `NetworkService` 初始化解耦 + `crates/codev-host` 新增 `WorkspaceRegistry` / `FsService` + 控制面 `fs.*` 契约 + HTTP `/v1/fs/blob` & `/v1/fs/text` & `/v1/fs/upload` + `HttpOnly` Cookie + `FsWatch` 100ms 防抖 + 桌面 `fs_write_file` 接入 `FsService` 乐观锁（注：桌面其余 `fs`/`workspace` 尚未删除切换，见第七节）
- [x] **M2-B** `crates/codev-host` 新增 `PtyManager` + 256 KiB 有界回放 RingBuffer + 单控制端防 `resize` 互抢 + 二进制 `/v1/pty/{id}/ws`（注：仅接通远端 PTY，桌面 `PtyState` 尚未切入 `PtyManager`，见第七节）
- [x] **M2-C** `crates/codev-host` 新增 `HostAppDb` + `/v1/ws` 有界背压（64 帧）与 `sinceSeq` 增量回放 + `host.remote.disconnect_all` 熔断开关（注：桌面 `AppDb` 与 `HostAppDb` 尚未合并，见第七节）
- [x] **M2-D** M2 全量单测/集成测试与 `codev-server` 独立构建验收（Rust clippy 零警告、260 tests 全绿、`codev-server` 独立构建、`pnpm contracts:check` 一致）

### Milestone 3：远端传输层与全能力前端工作台（P1）
- [x] **M3-A** `src/shared/transport/` 抽象（`WebRemoteTransport` 三数据平面 + `configureRemoteDesktopTransport`；注：`TauriLocalTransport` 与 `src/shared/ipc/*` 收口尚未落地，见第七节）
- [x] **M3-B** `src/shared/platform/`（能力探测与 Host/Device 状态分层）+ `RemoteDirectoryPickerModal` + 编辑器 `409 Conflict` 冲突处理条
- [x] **M3-C** 响应式远端全能力工作台（`MobileApp.tsx` + `RemoteFilesWorkspace.tsx` + `RemoteTerminalWorkspace.tsx`：保活切换 Agent/文件/终端/Git/Forge、宽窄屏自适应、Cookie 自动签发、明文 HTTP 安全提示；注：未合并入 `App.tsx` 为统一 `CodevApp`，见第七节）

### Milestone 4：Tailscale Serve HTTPS + 纵深安全 + 远端桌面壳（P2）
- [x] **M4-1** `tailscale.rs` 强化（Windows 3.5s 超时/进程组清理/stderr 脱敏/`tailscale serve` 探测）+ `server.rs` 可信 Serve 本地代理 SSO 身份校验适配
- [x] **M4-2** `RemoteSettingsPanel.tsx` HTTPS 优先入口、一键复制 `tailscale serve` 命令与一键熔断断开（`host.remote.disconnect_all`）
- [x] **M4-3**（可选）预留 `configureRemoteDesktopTransport` 原生桌面壳连远端主机传输入口（UI 切换入口尚未接入）
- [ ] **M4-4** 合入主干前 `be08fb8` 历史清洗复核（保留至正式合并 `main` 前由用户确认）

---

## 七、原设计与实际落地差异（真实技术债）

> **校准说明**：Milestone 1–4 实施时优先保证了“远端功能可用 + 桌面零回归”，因此在 `crates/codev-host` 与 `src/mobile/` 中**并行实现了新能力**，而未对 `src-tauri` 原有桌面底座与 `src/app/App.tsx` 做破坏性替换。以下技术债需如实保留，防止后续误以为已完成“单核心 + 单壳”收口：

| 目标维度 | 原方案设计 | 实际落地现状（1.3.0） | 遗留差距与后续收口条件 |
| --- | --- | --- | --- |
| **后端单一实现（FS / Workspace / AppDb）** | `fs`、`workspace`、`app_db` 全部下沉 `crates/codev-host`，`src-tauri` 仅保留薄转发 | `crates/codev-host` 新建了一套 `fs`/`workspace`/`app_db`，但 `src-tauri/src/modules/{fs,workspace.rs,app_db.rs}` 仍完整保留并服务桌面端；桌面仅 `fs_write_file` 与 `text_codec` 复用 `codev-host` | 需先补齐 `codev-host` 对桌面独有能力（WSL 路径/环境变量、文件传输队列、属性增量扫描、Parquet、结构化记事本表）的支持，再逐步替换 `src-tauri` 实现并合并单一 `WorkspaceRegistry` |
| **桌面与远端 PTY 跨端复用** | 桌面 `pty_open` 复用 `codev-host::pty::PtyManager`，实现主力机与远端实时镜像同一终端 | 桌面仍由 `src-tauri/src/modules/pty/`（`PtyState` + `Session` + `da_filter` + `shell_init`）独立管理；远端由 `crates/codev-host/src/pty/`（`PtyManager`）独立管理；两者仅共用 `codev_host::proc::job::ProcessJob` | **已产出专项落地方案**：详见 [pty-unification-architecture.md](./pty-unification-architecture.md)（含 Phase 1 单向实时接管、`resolve_shell` 安全白名单、`WorkspaceRegistry` 权限隔离、OSC 133/UTF-8 保护与 ANSI 安全背压），待技术专家审核后执行 |
| **前端形态（已修订为 Shared Core + Dual Shell）** | 原方案计划废弃 `MobileApp.tsx`，将 `src/app/App.tsx` 改造为响应式统一 `CodevApp`，`/` 直接返回 `index.html` | 桌面走 `index.html` → `src/app/App.tsx` → `src/shared/ipc/*`；远端走 `server.rs` `/` 307 重定向至 `mobile.html` → `src/mobile/MobileApp.tsx` + `RemoteFilesWorkspace` + `RemoteTerminalWorkspace` → `WebRemoteTransport`，且 Agent/VCS/Forge/Theme 已 100% 复用 | **架构口径已正式修订为 Shared Core + Dual Shell**（不再强删 `MobileApp.tsx`）：后续只需下沉共享 Markdown/大文本/HTML 预览组件，并为 `RemoteFilesWorkspace` 补齐多文件标签与已有 `fs.search`/`fs.grep` 接入 |
| **原生桌面壳连远端（`RemoteDesktopTransport`）** | 桌面壳提供切换远程主机入口 | 仅在 `src/shared/transport/index.ts` 预留 `configureRemoteDesktopTransport()` 函数，无桌面 UI 切换入口，也未接通桌面主工作区组件 | 依赖上述前端统一 `Transport` 收口完成后再接通 |
