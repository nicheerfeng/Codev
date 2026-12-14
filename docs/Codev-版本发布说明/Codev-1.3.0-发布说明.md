# Codev 1.3.0

审核状态：已审核。

## 系统性架构重构与工程底座升级

- **Rust Workspace 拆包与宿主独立化**：将后端拆分为 `codev-db`、`codev-host` 与 `codev` 桌面壳三个独立 crate，`codev-server` 与核心宿主彻底脱耦 Tauri、WebView2、Parquet 与 PTY 依赖；统一三套 SQLite 存储访问为单连接与版本化迁移底座（`crates/codev-db`）。
- **主机权威与契约单源化**：梳理并抽离 `HarnessDriver` 代理驱动抽象、宿主侧会话生命周期与能力判定；引入 `HostError` 结构化错误码与自动生成的 Rust → TypeScript 单源契约（`HOST_OPS` 与类型导出），并将前端跨语言 `invoke()` 调用统一收口至 `src/shared/ipc/*`。
- **前端边界治理与模块化瘦身**：抽离 `src/shared/*` 共享内核层、引入跨模块深层导入与循环依赖自动门禁（`check-boundaries`）；落地 `TabTypeRegistry` 与 `DockPanelRegistry` 声明式扩展点，使用引用计数 `OverlayLockContext` 取代全局 DOM 轮询；拆解大型组件与 Store，接入图标包按需懒加载并清理无效或冗余测试用例。
- **安全与并发加固**：补齐 Git ref 参数注入校验、远端工作区与文件访问边界检查、异步文件 I/O 与进程桥接卸载、锁作用域缩窄、WebSocket 发送超时保护以及 Agent 输入草稿防抖与图片数据隔离。

## 原地热更新与预下载

- **后台静默检测与预下载**：支持在应用运行时自动检查新版并后台预下载对应安装包或便携包，完成本地校验与状态缓存，并在顶栏弹出更新提示及在 **设置 → 版本** 中查看实时进度。
- **一键原地重启升级**：支持 Windows 便携版原子替换、Windows NSIS 安装版静默覆盖安装以及 Linux AppImage 原地替换并自动重启（macOS 与开发模式安全回落至发布页）。

## 全能力跨设备远程工作台与 Tailscale 集成

- **远程工作台全面对齐**：移动端与远端浏览器工作台完整接入 Agent 会话控制（含 Pi Rust 管理、模型与设置）、远程文件浏览/编辑/目录选择器、远程终端（PTY）以及 Git 与 Forge 操作。
- **Tailscale Serve HTTPS 与安全控制**：新增独立 **Agent 设置 → 远程访问** 面板，支持自动探测 Tailscale Serve HTTPS 与反向代理单点登录（SSO），并提供精细化设备写权限管理与一键断开全部远端连接开关。

## Agent 运行时解耦与统一版本管理

- **Codex ACP 解耦与模型发现修复**：将默认 `@agentclientprotocol/codex-acp` 基线升级至 `2.14.1` 并移除旧版写死逻辑；自动扫描本机 Codex Desktop 守护进程、独立安装包与全局 CLI，按最高语义化版本优选 `codex` 二进制并注入 `CODEX_PATH`，解决旧版适配器在三方中转环境下隐藏最新模型的问题。
- **四端代理统一检查与一键升级**：在 Agent 设置中为 **Pi**、**Pi Rust**、**Codex (ACP)** 与 **Antigravity (ACP)** 统一提供远程最新版本探测、当前生效来源与路径展示及一键锚定升级；Pi Rust 升级接入 GitHub Releases 最新版本重定向解析，并在升级或卸载时自动清理旧版本目录。

## 记事本长文保护与视图精简

- **修复单条长文/多行自动拆分 bug**：编辑单条记事或向底部速记框粘贴长篇含换行内容（如多段落提示词、包含 `#` 标题与缩进列表的混排文档）时，不再被强制逐行拆分为多条独立记事；Markdown 视图往返解析同步修复缩进子行优先级，完整保留单条多行内容，仅在速记框粘贴明确的纯 `- [ ]` / `- ` 清单列表时批量导入。
- **合并「清单 / MD」为单一阅读切换视图**：精简记事本顶栏，将原本并排的「清单」与「MD」文字标签合并为纯「阅读 / MD」图标互切按钮，减少重复表述对注意力的干扰。

## 本地构建产物

- Codev-1.3.0-Windows-x64-Setup.exe
- Codev-1.3.0-Windows-x64-Portable.exe

便携版与安装版保持独立应用标识，可同时运行。
