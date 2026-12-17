# Codev PTY 统一架构与落地方案

- **文档状态**：初稿完成，待技术专家审核（审核通过后进入实现与二次复审）
- **所属分支**：`Twork-rebuild`
- **关联文档**：
  - [CODEV.md](../../CODEV.md)（当前架构真相与双轨现状）
  - [AGENTS.md](../../AGENTS.md)（架构防退化红线与 Rust 缓存规范）
  - [remote-workbench-architecture.md](./remote-workbench-architecture.md)（远端工作台总规划，前端已定型为 Shared Core + Dual Shell）

---

## 一、背景、目标与阶段边界

### 1.1 现状痛点

当前 Codev 存在两套完全独立的 PTY 会话管理实现：

| 维度 | 桌面端（`src-tauri/src/modules/pty/`） | Host / 远端（`crates/codev-host/src/pty/`） |
| --- | --- | --- |
| 代码体量 | 2,200 行 Rust + 388 行 Shell 脚本（共 ~2,588 行） | 526 行 Rust |
| 会话表 | `PtyState`（`src-tauri/src/lib.rs` 独立托管） | `PtyManager`（`Host.pty` 独立托管） |
| 核心能力 | `da_filter`、`shell_init`（OSC 7/133、UTF-8、白名单）、WSL、前台进程/作业检测、4ms 合并、4 MiB 背压 + `ESC c` 复位 | 256 KiB `PtyRingBuffer`、二进制 WS `/v1/pty/{id}/ws`、`broadcast` 扇出、单控制端 `resize` 防互抢 |
| 已知缺口 | 无法被远端发现或接管；含大量 WSL 远端脚本探测写入复杂度 | `resolve_shell` **无白名单校验（安全漏洞）**；无 `da_filter`；无 Windows UTF-8 初始化；退出未等读线程排空且未自动清理会话表 |

### 1.2 分阶段目标（明确一阶段收敛边界）

本方案分两阶段推进，**本轮聚焦 Phase 1**，在守住桌面稳定性与安全红线的前提下完成后端单核收口：

- **Phase 1（本轮实施目标）：后端单一 `PtyManager` + 桌面到远端单向无缝接管 + 安全补洞**
  1. **单一真源**：将 `crates/codev-host/src/pty/` 升级为桌面与远端唯一的 PTY 会话核心；`src-tauri/src/modules/pty/mod.rs` 瘦身为 ~120 行薄转发层，移除 `src-tauri` 内重复的 `PtyState` / `session.rs` / `da_filter.rs` / `shell_init.rs` / `scripts/`。
  2. **单向实时接管**：桌面打开的终端自动纳入 `Host.pty` 并广播 `pty.changed`；远端 `RemoteTerminalWorkspace` 实时感知列表变化，可一键查看、输入、接管屏宽（`force resize`）并支持断网 256 KiB 续传。
  3. **堵住已知安全漏洞与权限边界冲突**：补齐 `sanitize_shell_override` 白名单校验，严格隔离桌面本地目录授权与远端工作区白名单（严禁把 `home_dir()` 混入远端白名单）。
  4. **桌面零回归**：保留桌面进程内 `tauri::ipc::Channel<Response>` 零拷贝推流、不依赖网络监听器与 Agent 插件开关、保留 Windows UTF-8 / OSC 7 / OSC 133 休眠池判定 / `da_filter` / 前台进程保护 / ANSI 安全背压复位。
- **Phase 2（后续按需扩展，不在本轮实施）**：**双向同步**——远端新开的终端自动在桌面终端栏出现并支持 `pty_attach(id)` 回放附着。Phase 1 在协议与数据结构上预留 `origin`、`label` 与 `pty.changed` 推送，确保 Phase 2 零破坏性扩展。
- **明确不做（Non-Goals）**：
  - 不更换 OS PTY 底层库（继续使用 `portable-pty 0.9`）；
  - 不跟进上游 Terax 的 Ghostty WASM + WebGL 渲染层改造；
  - 不在本轮合并前端 `App.tsx` 与 `MobileApp.tsx` 外壳（前端已正式定型为 `Shared Core + Dual Shell`）。

---

## 二、前期方案复审暴露的 7 处关键风险与约束

在进入代码设计前，以下 7 处经源码核验的真实风险必须在架构层逐一闭环：

| 编号 | 风险点 | 源码位置与根因 | 本方案硬性对策 |
| --- | --- | --- | --- |
| **R1** | **OSC 133 与前端休眠池强耦合** | `useTerminalSession.ts:75,204-261` 与 `osc-handlers.ts:46-75` 依赖 OSC 133 C..D 维护 `commandRunning` 控制 300ms 延迟释放槽位与 Ctrl+C 校正；且 OSC 133 B..D 作为安全门禁屏蔽命令输出伪造的 OSC 7 | **不做激进“零脚本”**：Phase 1 保留本机 `profile.ps1` / `bashrc.bash` / `zsh` / `fish` 脚本以保证零回归；精准瘦身聚焦砍掉 WSL 远端脚本探测写入（见 4.1 节） |
| **R2** | **Windows UTF-8 与 `resolve_shell` 任意二进制执行漏洞** | `profile.ps1:9-13` 负责统一 PowerShell UTF-8 编码；`crates/codev-host/src/pty/mod.rs:334-356` 的 `resolve_shell` 直接放行客户端传入的任意路径，存在安全漏洞 | 迁移 `shell_init` 的 `list_shells()` + `sanitize_shell_override()` 到 `codev-host`，桌面与远端**强制共用白名单校验**；保留 PowerShell UTF-8 与 `PI_HARDWARE_CURSOR=1` |
| **R3** | **`WorkspaceRegistry` 安全语义冲突** | 桌面 `lib.rs:777-780` + `workspace.rs:135-140` 启动即把整个 `home_dir()` 加入白名单且开终端自动 `authorize`；Host `coordinator.rs:345-348` 仅放行已注册 `ws.cwd` | **严禁合并两套白名单或向 Host 注入 `home_dir()`**：采用“调用方显式权限边界”——桌面直通走本地解析后的信任 `PathBuf`，远端严格走 `Host.workspace_registry`（见 4.2 节） |
| **R4** | **高速刷屏触发 `Lagged` 导致 ANSI 序列拦腰截断** | 旧 `session.rs:24-28` 丢弃积压时会发 `ESC c`（硬复位）+ 提示避免花屏；现有 `codev-host` 仅用 `broadcast::channel(256)` | 桌面桥接消费端与远端 WS 消费端遇 `Lagged` 时统一执行 **硬复位（`ESC c` / `term.reset()`）+ 截断提示 + 游标重同步**（见 4.3 节） |
| **R5** | **多端 `active_controller` 协调与 `resize` 死锁** | 桌面若无稳定 `client_id` 或在手机敲完后不交还尺寸控制权，会导致桌面拖窗被静默忽略或后台 `ResizeObserver` 反复覆盖手机排版 | 桌面固定分配 `DESKTOP_CLIENT_ID = "desktop:local"`；输入转移控制权，后台布局事件 `force=false`，显式聚焦/用户输入/用户主动操作恢复桌面尺寸（见 4.4 节） |
| **R6** | **桌面启动/HMR `pty_close_all` 误杀远端终端** | `src/main.tsx:46` 启动即调 `ptyCloseAll()` 清理桌面孤儿 PTY；合并后若直接 `shutdown_all()` 会杀掉正在运行的远端 PTY | 为会话引入 `PtyOrigin { Desktop, Remote }`；`pty_close_all` **仅关闭 `Desktop` 来源会话**（见 4.5 节） |
| **R7** | **Agent 插件关闭时 `CodevCore` 未初始化 & 退出竞态** | 当前 `AgentHostState::ensure_core` 仅在 `agent_host_bootstrap` 懒初始化；Host 端 waiter 未等读线程排空即发 `Exit` 且未从会话表清理 | 在 `lib.rs` `.setup()` 同步调用 `ensure_core`（不启 TCP 监听）；补齐读线程排空屏障 + 自动清理退出会话 + `pty.changed` 广播；同步更新 `.github/workflows/ci.yml` 中 `init.test.fish` 路径（见 4.5 节） |

---

## 三、目标架构与模块切分

### 3.1 总体架构图

```text
┌─────────────────────────────┐         ┌──────────────────────────────────────┐
│   Desktop (src/modules/     │         │  Remote Web (src/mobile/             │
│   terminal + pty-bridge.ts) │         │  RemoteTerminalWorkspace.tsx)        │
└──────────────┬──────────────┘         └───────────┬────────────────┬─────────┘
               │ Tauri invoke()                     │ /v1/ws         │ /v1/pty/{id}/ws
               │ + Channel<Response>                │ (pty.list/open │ (Binary 8B seq
               │ (进程内零拷贝直通)                  │  /close +      │  + raw bytes)
               ▼                                    │  pty.changed)  │
┌─────────────────────────────┐                     ▼                ▼
│ src-tauri/src/modules/pty/  │         ┌──────────────────────────────────────┐
│ mod.rs (~120行薄转发壳)      │         │ codev-host/src/agent_host/           │
│ • 本地 cwd 校验 (桌面注册表) │         │ fs_pty_commands.rs + server.rs       │
│ • Channel 泵 + Lagged 复位  │         │ • 远端 cwd 严格校验 (Host 注册表)     │
└──────────────┬──────────────┘         └───────────────────┬──────────────────┘
               │ Arc<Host>.pty (同步进程内调用)              │
               └─────────────────────┬──────────────────────┘
                                     ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│                     crates/codev-host/src/pty/ (唯一核心)                      │
│                                                                              │
│  mod.rs        : PtyManager (sessions表 / open_local / open_remote /         │
│                  close / close_by_origin / shutdown_all / 变更回调)           │
│  session.rs    : HostPtySession (CONPTY_LIFECYCLE_LOCK / ProcessJob /        │
│                  DaFilter单点拦截 / 4ms合并 / 256KiB RingBuffer /             │
│                  broadcast扇出 / 退出排空与自动清理 / active_controller)       │
│  da_filter.rs  : DA1/DA2 & 启动 ESC[6n] 单点应答器                            │
│  shell_init.rs : 跨平台 Shell 枚举 / sanitize_shell_override 白名单 /         │
│                  本机 Shell 集成脚本装配 / 轻量 WSL 命令装配                   │
│  foreground.rs : has_foreground_process / has_foreground_job (Win/Unix)      │
│  scripts/      : profile.ps1 / bashrc.bash / zsh* / init.fish / init.test.fish│
└──────────────────────────────────────────────────────────────────────────────┘
```

### 3.2 目录与单文件体积规划（严格遵守 `AGENTS.md` 红线）

所有新增/重构文件严格控制在软上限 500 行、硬上限 800 行以内：

| 目标路径 | 预计行数 | 职责 |
| --- | --- | --- |
| `crates/codev-host/src/pty/mod.rs` | ~260 行 | `PtyManager`、`PtyOrigin`、`PtySessionInfo`、`PtyOutputEvent`、`PtyRingBuffer`、会话表增删与变更通知钩子 |
| `crates/codev-host/src/pty/session.rs` | ~320 行 | `HostPtySession`、`CONPTY_LIFECYCLE_LOCK`、读线程（`DaFilter` + 4ms 合并 + RingBuffer + broadcast）、等待线程（读排空屏障 + 自动清理）、`write_input`、`resize` |
| `crates/codev-host/src/pty/da_filter.rs` | ~330 行 | 直接从 `src-tauri/src/modules/pty/da_filter.rs` 迁入（含全量单测） |
| `crates/codev-host/src/pty/shell_init.rs` | ~480 行 | 从 `src-tauri` 迁入并精准瘦身：`ShellInfo`、`list_shells`、`detect_shell_name`、`sanitize_shell_override`、本机 Unix/Windows 脚本注入、精简版 WSL 启动（移除 4 套 `prepare_wsl_*` 远端探测写入） |
| `crates/codev-host/src/pty/foreground.rs` | ~110 行 | 跨平台 `has_foreground_process`（子进程树）与 `has_foreground_job`（Unix `tcgetpgrp` / Windows 子进程树） |
| `crates/codev-host/src/pty/scripts/*` | ~388 行 | 迁移现有 8 个脚本文件（含 `init.test.fish`），同步更新 `.github/workflows/ci.yml` 路径 |
| `src-tauri/src/modules/pty/mod.rs` | ~150 行 | 纯 Tauri 命令薄壳：`pty_open` / `pty_write` / `pty_resize` / `pty_close` / `pty_close_all` / `pty_has_foreground_*` / `pty_shell_name` / `pty_list_shells` + `Channel<Response>` 转发泵 |

---

## 四、核心技术设计细则

### 4.1 `shell_init` 精准瘦身与 `resolve_shell` 安全修复

#### 1. 堵住远端 `resolve_shell` 任意程序执行漏洞

当前 `crates/codev-host/src/pty/mod.rs` 的 `resolve_shell(override_shell)` 未经任何校验直接将客户端传入的字符串交给 `CommandBuilder::new(...)`，恶意或被篡改的远端请求可绕过 Shell 直接启动任意可执行文件。

迁移后，**桌面与远端统一走 `shell_init::build_command(cwd, workspace_env, shell)`**：
- `shell` 参数必须通过 `sanitize_shell_override(shell)`：仅允许匹配 `list_shells()` 枚举结果（按原文或 `canonicalize` 后路径比对）；
- 非白名单值记录 `warn` 日志并直接回退到系统默认 Shell（对远端请求亦可选择直接返回 `Err("不支持的 Shell 路径")`，**建议对远端显式报错拒绝，对桌面过期配置平滑回退默认 Shell**）。

#### 2. 本机脚本保留 vs WSL 精准减法

- **保留本机集成脚本**：`profile.ps1`、`bashrc.bash`、`zshenv/zprofile/zlogin/zshrc.zsh`、`init.fish`（合计 349 行静态资源）随 `shell_init.rs` 一并迁入 `crates/codev-host/src/pty/scripts/`。
  - 收益：PowerShell UTF-8 编码、Windows `PI_HARDWARE_CURSOR=1`、OSC 7 当前目录追踪、OSC 133 `commandRunning` 与前端 `useTerminalSession.ts` 休眠槽位判定 **100% 零回归**，且远端打开的终端也自动获得干净的 UTF-8 编码初始化。
- **精准砍掉 WSL 远端脚本探测写入（约删 300+ 行复杂度）**：
  - 移除 `prepare_wsl_zdotdir`、`prepare_wsl_bash_rcfile`、`prepare_wsl_fish_conf_d`、`probe_wsl_zdotdir`、`prepare_wsl_integration_dir` 及 `WslShellIntegration` 枚举；
  - 若保留 WSL 空间支持，`build_wsl` 收敛为 ~35 行纯净命令装配：`validate_wsl_distro_name(&distro)?` + `wsl.exe -d <distro> [--cd <cwd>]`（不再跨 WSL 边界写临时脚本，不再依赖 `src-tauri/src/modules/workspace.rs` 的重型探测函数；需把 `validate_wsl_distro_name` 迁至 `crates/codev-host/src/workspace/mod.rs`）。
- **清理死代码与同步 CI**：
  - 删除零调用方的 `open_fixed_terminal`；
  - 同步更新 `.github/workflows/ci.yml` 中的 `fish --no-config crates/codev-host/src/pty/scripts/init.test.fish`。

---

### 4.2 路径与权限边界隔离（杜绝 `home_dir()` 泄露给远端）

针对审查指出的 `WorkspaceRegistry` 安全语义冲突，**本轮不把桌面 `WorkspaceRegistry` 粗暴合并进 `Host.workspace_registry`**，而是采用显式分离的调用签名，从类型和入口层面阻断越权：

| 调用入口 | 权限主体 | 允许的 `cwd` 范围 | `PtyManager` 调用方法 |
| --- | --- | --- | --- |
| **桌面 `pty_open`（Tauri IPC）** | 本机物理用户 | 允许任意本机有效目录（沿用桌面 `src-tauri` 的 `user_spawn_cwd_or_home`，支持 `home_dir()`、WSL 路径与多根工作区），**绝不向 `Host.workspace_registry` 写入 `home_dir()`** | `pty.open_local(LocalPtyOpenOptions { cols, rows, cwd, workspace, shell, owner_client_id })` |
| **远端 `pty.open`（`/v1/ws`）** | 远端已认证设备（且非 `remoteReadOnlyDevices`） | **严格受限于 `Host.workspace_registry`**（仅限已注册工作区 `ws.cwd` 下经 `authorize_existing_or_parent` 校验的目录，禁止 `..` 与符号链接逃逸，禁止 WSL 跨环境注入） | `pty.open_remote(&host.workspace_registry, RemotePtyOpenOptions { cols, rows, cwd, shell, owner_client_id })` |
| **远端附着已有桌面 PTY（`/v1/pty/{id}/ws`）** | 远端已认证设备 | 允许查看已存在的活跃终端；写入与 `resize` 须通过 `host.require_device_write(&principal)` 校验 | `host.pty.get(id)` |

> **安全红线**：`Host.workspace_registry` 在任何代码路径下都**严禁**调用 `bootstrap_registry` 或自动 `authorize(home_dir())`。后续若进一步合并 `WorkspaceRegistry` 结构体（例如收口 FS 层时），也必须内置双集合 `remote_roots` / `local_roots`，远端接口只认 `remote_roots`。

---

### 4.3 单点输出管线、4ms 合并与 ANSI 安全背压

#### 1. 宿主读线程统一管线（`HostPtySession`）

为兼顾桌面低延迟、手机省流量与多端无乱码，读线程统一执行以下管线：

```text
portable-pty master reader (16 KiB read buf)
   │
   ▼
DaFilter::process() ──(DA1/DA2/启动ESC[6n])──► 直接回写 PTY writer（单点应答，不广播给任何客户端）
   │
   ▼
4ms 合并窗口（首字节到达后最多等 4ms 或累积达 64 KiB 即刷出，消除单字节帧抖动）
   │
   ▼
PtyRingBuffer::push(&chunk) → 分配单调 end_seq: u64（256 KiB 环形窗口）
   │
   ▼
broadcast::Sender::send(PtyOutputEvent::Data { end_seq, bytes: Arc<[u8]> })
```

- **性能细节**：将 `PtyOutputEvent::Data` 的 `bytes` 改为 `Arc<[u8]>`（替代 `Vec<u8>`），多订阅者（桌面 + 多个远端）广播时零字节拷贝。
- **缓冲区容量**：`broadcast::channel(512)` 配合 4ms 合并窗口，正常编译/刷屏下吞吐充足且内存有界。

#### 2. 桌面桥接消费端背压与 ANSI 截断保护

桌面 `pty_open` 订阅 `session.subscribe()` 后，由独立轻线程（或 Tokio 阻塞消费任务）将字节写入 `tauri::ipc::Channel<Response>`：

- **正常路径**：收到 `PtyOutputEvent::Data { end_seq, bytes }`，跳过 `end_seq <= last_seq` 的重复块，直接 `on_data.send(Response::new(bytes.to_vec()))`。
- **`RecvError::Lagged(skipped)` 恢复路径（核心安全网）**：
  1. 绝不直接把可能截断在 CSI 转义序列中间的后续字节裸写进 `xterm.js`；
  2. 先向 `on_data` 注入与旧桌面一致的复位提示：`OVERFLOW_NOTICE = b"\x1bc\x1b[2m[Codev: dropped output due to backpressure]\x1b[0m\r\n"`（`ESC c` 硬复位重置 VT 解析器状态）；
  3. 调用 `session.ring.lock().replay_from(last_seq)` 取最新可用尾部窗口（截断后的最新输出）并将 `last_seq` 推进至 `end_seq`；若尾部非空则发送，否则等待下一帧实时输出。
- **窗口/标签关闭退出**：当 `on_data.send(...)` 返回错误（前端 Channel 已关闭）或收到 `PtyOutputEvent::Exit { code }`，桥接任务立即退出并释放订阅句柄，绝不泄漏线程或阻塞宿主读线程。

#### 3. 远端 WS 消费端 ANSI 截断保护（同步加固）

当前 `server.rs` `pty_connection` 收到 `Lagged` 或未 ack 超过 1 MiB 恢复时仅下发 `{"type":"lagged","resetSeq":...}` 并紧跟回放快照，但前端 `RemoteTerminalWorkspace.tsx` 收到 `onLagged` 时未重置终端解析器。本轮同步修正：
- 远端前端 `RemoteTerminalWorkspace.tsx` 在 `onLagged` 触发且发生运行中跳帧（非首次附着的早期历史截断）时，执行 `term.write("\x1bc")` 复位解析器再接收服务端下发的新快照，确保远端同样不花屏。

---

### 4.4 多端 `active_controller` 与 `resize` 协调协议

桌面与远端同时观看同一个 PTY 时，最容易出现“桌面拖大窗口被手机锁死”或“桌面后台 `ResizeObserver` 反复把手机 42 列拉回 180 列”的问题。本方案制定明确的协调状态机：

- **客户端标识**：
  - 桌面端固定使用 `pub const DESKTOP_CLIENT_ID: &str = "desktop:local";`
  - 远端设备使用 `principal.id`（如 `device:<id>` / `tailscale:<login>`）。
- **控制权与尺寸规则**：

| 触发动作 | 调用参数 | 宿主 `HostPtySession` 行为 |
| --- | --- | --- |
| 桌面新建终端 (`pty_open`) | `owner = Some("desktop:local")` | 初始 `active_controller = Some("desktop:local")` |
| 桌面键盘输入 (`pty_write`) | `client_id = Some("desktop:local")` | 将 `active_controller` 切换为 `"desktop:local"` |
| 桌面常规布局 `pty_resize` | `client_id = Some("desktop:local"), force = false` | 仅当 `active_controller` 为 `None` 或 `"desktop:local"` 时执行 `master.resize`；若当前正由手机控制，则**静默跳过**，不破坏手机排版 |
| 桌面用户聚焦/主动操作恢复尺寸 | `client_id = Some("desktop:local"), force = true` | 抢回 `active_controller = Some("desktop:local")` 并立刻按桌面列宽重排（如用户从手机切回电脑，在桌面终端点击聚焦或开始输入时触发一次 `force=true` 同步，前提是当前可见尺寸与 PTY 尺寸不一致） |
| 远端键盘输入 (`/v1/pty/{id}/ws` Binary) | `client_id = Some(principal.id)` | 将 `active_controller` 切换为该远端设备 |
| 远端容器被动 `onResize` | `force = false` | 仅当自身已是控制端时生效，旁观模式绝不抢改桌面 PTY 尺寸 |
| 远端点击「适配屏宽」 | `force = true` | 显式接管 `active_controller` 并按当前设备屏宽重排 |

- **前端最小改动**：`src/shared/ipc/pty.ts` 的 `ptyResize(id, cols, rows, force = false)` 新增可选布尔参数 `force`（后端 `#[tauri::command]` 设 `force: Option<bool>` 保持完全向后兼容）；`useTerminalSession.ts` 在桌面终端 `focus` 或用户首次键入且尺寸失配时传 `force: true`，常规 `ResizeObserver` 传 `force: false`。

---

### 4.5 会话生命周期、`CodevCore` 启动顺序与实时事件同步

#### 1. `CodevCore` 在桌面 `.setup()` 中同步初始化（解耦 Agent 插件与网络端口）

当前 `src-tauri/src/lib.rs` 在 `.setup()` 中并未初始化 `AgentHostState`，直到 Agent 插件开启后调 `agent_host_bootstrap` 才执行 `Host::open()`。这会导致**插件默认关闭时，桌面终端无法访问 `Host.pty`**。

改动方案：
- 在 `src-tauri/src/lib.rs` 的 `.setup()` 中，紧随 `app_db.init_dir(&dir)` 之后同步调用 `app.state::<agent_host::AgentHostState>().ensure_core(dir)`；
- `ensure_core` **只构建进程内 `Arc<Host>` 与后台状态，不启动任何 TCP 监听器**（网络监听仍由 `agent_host_bootstrap` 按需启动，完整遵守架构不变式 2）；
- 桌面 `pty_*` 命令通过 `state.ensure_core(...)`（已初始化时零开销 `OnceLock::get` 返回）取得 `Arc<Host>`，直接操作 `host.pty`。

#### 2. `PtyOrigin` 与 `pty_close_all` 孤儿清理隔离

```rust
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum PtyOrigin {
    Desktop,
    Remote,
}
```

- `HostPtySession` 与 `PtySessionInfo` 新增 `origin: PtyOrigin` 字段（同步通过 `ts-rs` 导出到 `contracts.ts`）；
- 桌面 `src/main.tsx:46` 启动/HMR 时调用的 `pty_close_all` 改为执行 `host.pty.close_by_origin(PtyOrigin::Desktop)`，**只清理桌面端孤儿终端，绝不误杀远端活跃终端**；
- 整个桌面应用真正退出（`shutdown_app_states`）时，调用 `host.close_all()`（内部调用 `self.pty.shutdown_all()`）统一回收全部 PTY 进程树；删除 `lib.rs` 中已废弃的 `.manage(pty::PtyState::default())`。

#### 3. 退出排空屏障、自动清理与 `pty.changed` 实时广播

补齐 `crates/codev-host/src/pty/session.rs` 中 waiter 线程的两项缺失语义：
1. **排空再退出**：`child.wait()` 返回后，Windows 侧轮询等待 `reader_thread` 结束（上限 50ms），Unix 侧 `reader_thread.join()`，确保最后一行输出永远先于 `PtyOutputEvent::Exit` 推送给所有订阅者；
2. **自动移表 + 广播变更**：进程退出后自动将该 `id` 从 `PtyManager.sessions` 移除并异步在 `CONPTY_LIFECYCLE_LOCK` 保护下 drop，同时触发 `PtyManager` 注册的 `on_changed` 回调（由 `Host` 绑定为 `emit_event("pty.changed", json!({ "sessions": self.pty.list() }))`）；
3. **桌面操作同样广播与前端强类型事件接通**：桌面 `pty_open` 与 `pty_close` 完成后同样调用 `host.emit_pty_changed()`。前端侧补齐当前缺失的事件路由链路：
   - 将 `PtyOrigin` 与 `PtySessionInfo` 纳入 `contracts.rs` 通过 `ts-rs` 导出至 `src/shared/host-rpc/generated/contracts.ts`（`src/shared/transport/types.ts` 复用别名 `HostPtySessionInfo = PtySessionInfo`，避免 `shared/host-rpc` 反向依赖 `shared/transport` 触发 `check-boundaries` 循环依赖）；
   - 在 `src/shared/host-rpc/hostEvents.ts` 的 `HostEventMap` 新增 `"pty.changed": { sessions: PtySessionInfo[] }`；
   - 在 `src/modules/agent/store/hostProjection.ts` 的 `applyHostFrame` 中新增 `if (event.kind === "pty.changed")` 分支并调用 `emitHostEvent("pty.changed", ...)`；
   - `RemoteTerminalWorkspace.tsx` 订阅 `onHostEvent("pty.changed", ...)` 实时更新会话列表，并在 `agentClient.onReady`（断线重连后）补拉一次 `listPtys()`，标签上区分显示「桌面 / 远端」来源标记。

---

### 4.6 前台进程与作业检测下沉（`foreground.rs`）

将原 `src-tauri/src/modules/pty/mod.rs` 中的进程检测逻辑完整迁入 `crates/codev-host/src/pty/foreground.rs`：
- `HostPtySession::has_foreground_process(&self) -> bool`：检查 `shell_pid` 是否存在子进程（Unix `pgrep -P`，Windows `CreateToolhelp32Snapshot` 遍历进程树），用于关闭终端标签前的防误杀确认；
- `HostPtySession::has_foreground_job(&self) -> bool`：Unix 使用 `master.process_group_leader()`（`tcgetpgrp != shell_pid`），Windows 复用子进程树检查，供桌面休眠渲染池 `useTerminalSession.ts` 调用；
- 在 `crates/codev-host/src/agent_host/contracts.rs` 预留 `("ptyForeground", "pty.foreground")` 控制面操作，使远端后续关闭终端前也能做同样的前台任务保护。

---

## 五、分步实施计划（可独立提交与回滚）

### Step 1：核心底座与安全边界准备（Rust `codev-host`）
1. 将 `validate_wsl_distro_name` 迁入 `crates/codev-host/src/workspace/mod.rs`。
2. 新增 `crates/codev-host/src/pty/{da_filter,shell_init,foreground,session}.rs` 与 `scripts/*`：
   - 完整迁入 `da_filter.rs`（含单测）；
   - 迁入并瘦身 `shell_init.rs`（保留本机脚本 + `sanitize_shell_override` 白名单 + 精简版 WSL 命令装配，删除 4 套 `prepare_wsl_*` 探测写入）；
   - 迁入 `foreground.rs`。
3. 重构 `crates/codev-host/src/pty/mod.rs`：
   - 引入 `PtyOrigin`、`open_local` / `open_remote`、`close_by_origin`、`on_changed` 回调、`Arc<[u8]>` 零拷贝事件；
   - `session.rs` 接入 `DaFilter` + 4ms 合并窗口 + 256 KiB `PtyRingBuffer` + 退出读排空屏障 + 自动清理。
4. 更新 `crates/codev-host/src/agent_host/{coordinator,fs_pty_commands,server,contracts}.rs`：
   - 远端 `pty.open` 强制走 `open_remote`（白名单 Shell + 严格 `Host.workspace_registry`）；
   - 绑定 `PtyManager` 变更回调发出 `pty.changed`；
   - 导出 `PtyOrigin`、`PtySessionInfo` 与 `pty.foreground` 契约，运行 `pnpm contracts:gen`（同时让 `src/shared/transport/types.ts` 的 `HostPtySessionInfo` 直接复用 `shared/host-rpc` 生成类型，消除手写双份定义）。
5. 同步更新 `.github/workflows/ci.yml` 中 `init.test.fish` 路径。

### Step 2：桌面端瘦身为薄壳（`src-tauri` + 前端极小配合）
1. `src-tauri/src/lib.rs`：
   - `.setup()` 中同步调用 `AgentHostState::ensure_core(app_data_dir)`；
   - 移除 `.manage(pty::PtyState::default())` 与 `shutdown_app_states` 中重复的 `PtyState::shutdown()`。
2. 重写 `src-tauri/src/modules/pty/mod.rs`（~150 行）：
   - `pty_open` 先经桌面 `WorkspaceRegistry` 解析 `cwd`，再调 `host.pty.open_local(...)` 并启动 `Channel<Response>` 转发泵（含 `Lagged` 时注入 `OVERFLOW_NOTICE` + 重同步）；
   - `pty_write` / `pty_resize`（支持可选 `force`）/ `pty_close` / `pty_close_all`（`close_by_origin(Desktop)`）/ `pty_has_foreground_*` / `pty_shell_name` / `pty_list_shells` 全部薄转发至 `codev_host::pty`。
3. 删除 `src-tauri/src/modules/pty/{session.rs,da_filter.rs,shell_init.rs}` 与 `src-tauri/src/modules/pty/scripts/`；检查并移除 `src-tauri/Cargo.toml` 中不再直接使用的 `portable-pty` 依赖（若无其他模块引用）。
4. 前端极小配合：`src/shared/ipc/pty.ts` 与 `src/modules/terminal/lib/{pty-bridge,useTerminalSession}.ts` 接入 `ptyResize(..., force)` 协调逻辑（聚焦/用户输入失配时传 `force=true`，普通 `ResizeObserver` 传 `force=false`）。

### Step 3：远端实时同步与 ANSI 截断加固（`src/shared/host-rpc/` + `src/modules/agent/` + `src/mobile/`）
1. `src/shared/host-rpc/hostEvents.ts` 与 `src/modules/agent/store/hostProjection.ts`：
   - 在 `HostEventMap` 注册 `"pty.changed": { sessions: PtySessionInfo[] }`；
   - 在 `applyHostFrame` 中转发 `event.kind === "pty.changed"` 到 `emitHostEvent("pty.changed", ...)`。
2. `src/mobile/RemoteTerminalWorkspace.tsx`：
   - 订阅 `onHostEvent("pty.changed", ...)` 实时更新本地 `sessions` 列表（桌面新建/关闭/退出秒级同步，无需刷新页面），并在 `agentClient.onReady` 重连回调中补拉一次 `listPtys()` 防止断网期间漏事件；
   - 标签展示来源标识（如桌面图标/徽标区分 `desktop` vs `remote`）与当前控制端提示；
   - 运行中收到 `onLagged` 时执行 `term.write("\x1bc")` 防止 ANSI 解析器半截花屏。

### Step 4：文档同步与门禁验收
1. 同步更新 `CODEV.md` 中双轨对照表（将「终端（PTY）」状态更新为**已统一单一实现**）与 `docs/plans/remote-workbench-architecture.md` 差异表。
2. 跑齐全部自动化门禁与人工核验清单（见第六节）。

---

## 六、验证门禁与验收用例矩阵

### 6.1 自动化工程门禁

```bash
pnpm contracts:check
pnpm lint
pnpm check-types
pnpm check-boundaries
pnpm test
pnpm build
pnpm cargo clippy --workspace --all-targets --locked -- -D warnings
pnpm cargo test --workspace --locked
pnpm cargo build -p codev-host --bin codev-server
```

### 6.2 新增核心单测清单

1. **`shell_init` 白名单安全测试**：远端传入 `calc.exe` / `/bin/rm` / 任意不在 `list_shells()` 中的路径时被准确拒绝，合法枚举 Shell 通过。
2. **工作区权限隔离测试**：桌面通过 `open_local` 可在 `home_dir()` 下打开终端，同时验证 `Host.workspace_registry.is_authorized(home_dir)` 依然为 `false`，远端 `fs.readDir(home_dir)` 与 `pty.open(home_dir)` 均被拒绝。
3. **`PtyOrigin` 隔离清理测试**：同时存在 `Desktop` 与 `Remote` 两个会话，调用 `close_by_origin(PtyOrigin::Desktop)` 后仅桌面会话被回收，远端会话继续存活且输出正常。
4. **`DaFilter` 单点应答测试**：验证 `ESC[c` / `ESC[>c` / 首次 `ESC[6n` 被宿主读线程拦截并回写 PTY，不透传给订阅者。
5. **背压与 `Lagged` 复位测试**：模拟慢消费者触发 `RecvError::Lagged`，验证消费端收到 `OVERFLOW_NOTICE`（以 `\x1bc` 开头）且后续正常恢复不阻塞读线程。
6. **退出排空与自动清理测试**：执行输出后立即退出的短命令（如 `echo final-line && exit 0`），验证订阅者先收到 `final-line` 再收到 `Exit(0)`，且 `PtyManager::list()` 自动移除该会话并触发 `pty.changed`。
7. **`active_controller` 协调测试**：桌面控制时远端 `force=false` resize 返回 `false`；远端输入后成为控制端，桌面 `force=false` 不抢改尺寸，桌面 `force=true` 恢复桌面尺寸。

### 6.3 人工冒烟验收（使用独立便携开发窗口）

通过 `pnpm tauri dev --config src-tauri/tauri.portable.conf.json` 启动审核窗口，逐项核验：

- [ ] **插件关闭基线**：关闭所有插件（含 Agent 工作区），重启桌面，正常打开 PowerShell / Git Bash 终端，中文输入输出无乱码、`cd` 切换目录更新标题、隐藏标签页 300ms 休眠与前台任务保护正常。
- [ ] **桌面 → 远端单向实时接管**：桌面开一个终端运行 `ping` 或 dev server，打开远端浏览器「终端」页，无需刷新即看到该终端；点进去能看到最近 256 KiB 历史输出，实时滚动同步，输入命令生效，点「适配屏宽」重排正常，切回桌面点击输入后恢复桌面列宽。
- [ ] **桌面热重载不杀远端终端**：远端新建一个终端跑长任务，桌面端触发前端重载（或调用 `ptyCloseAll`），确认远端终端进程不中断。
- [ ] **高速刷屏压力测试**：在终端内执行高速大输出（如 PowerShell `1..50000 | % { "line $_ 0123456789abcdef" }`），桌面端与远端均不卡死、不花屏，触发背压时可见复位提示并恢复正常交互。
- [ ] **安全越权负向测试**：远端尝试以 `cwd = <home_dir>` 或 `shell = notepad.exe` 调 `pty.open`，均被明确拒绝。

---

## 七、待技术专家审核确认的 3 项决策点

执行前请审核专家就以下 3 项细节给出最终拍板意见（每项均已给出推荐默认选项）：

1. **WSL 瘦身尺度**：
   - **推荐选项 A（保留轻量 WSL）**：删掉 4 套 `prepare_wsl_*` 远端脚本探测写入（砍 ~300 行），保留 ~35 行干净的 `wsl.exe -d <distro> --cd <cwd>` 启动能力，桌面 WSL 空间功能仍可用（仅不含 WSL 内 OSC 7/133 注入）。
   - 备选选项 B（保留完整 WSL）：把 `prepare_wsl_*` 连同 `workspace::wsl_login_shell` 一并迁入 `codev-host`（功能最全但多 ~300 行跨 WSL 探测代码）。
2. **远端非法 `shell` 参数处理策略**：
   - **推荐选项 A（严格报错）**：远端 `pty.open` 传入非白名单 `shell` 时直接返回 `400/Err` 错误（不静默回退），桌面端从用户本地旧配置读到失效 `terminalShell` 时静默回退默认 Shell。
   - 备选选项 B（统一静默回退）：桌面与远端均按原 `sanitize_shell_override` 记日志并回退默认 Shell。
3. **桌面切回时恢复列宽的触发时机**：
   - **推荐选项 A（聚焦或键入时按需 `force=true`）**：当手机把共享终端改成了窄屏，用户回到电脑上点击终端聚焦或按下任意键时，前端检测本地容器尺寸与最近同步尺寸不一致则发一次 `pty_resize(..., force=true)` 自动拉回桌面列宽；后台未聚焦的窗口 `ResizeObserver` 始终发 `force=false` 不抢手机排版。
   - 备选选项 B（仅显式按钮）：桌面端也只在用户手动触发或新开时接管尺寸，键盘输入不自动改回桌面列宽。
