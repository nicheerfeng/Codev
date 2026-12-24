# Codev 开发规范

产品边界与当前架构见 [CODEV.md](CODEV.md)。本文件只记录开发、核验、发版与文档读取必须遵守的工作方式。

## 文档优先级与读取边界

进入项目或做架构决策时，按以下优先级获取上下文，避免被历史文档误导：

1. **`AGENTS.md`**：开发行为约束、Rust 缓存规则、进程边界、发版规范与架构红线。
2. **`CODEV.md`**：当前产品边界、模块地图与运行时架构真相。
3. **实际源码**：判断当前实现状态的最终依据；文档与源码不一致时以源码为准，并同步更新文档。
4. **`docs/guides/`**：当前生效的功能使用说明。
5. **`docs/plans/`**：进行中的设计方案与待办追踪；全部落地后应及时归档至 `docs/archive/`。
6. **`docs/archive/`**：历史设计与重构记录，仅在追溯演进原因时读取，**不作为当前开发约束**。
7. **`docs/references/`、`docs/mcode-master/`、`docs/terax-ai-main/`**：外部只读参考源码，仅在专项调研时查阅，**严禁作为当前项目架构依据**。

## Rust 缓存硬性规则

所有 Rust / Tauri 命令统一经过 `scripts/with-cargo-cache.mjs`：`pnpm cargo test`、`pnpm cargo check`、`pnpm tauri dev`。缓存按当前机器自动解析，优先使用 `CODEV_CARGO_TARGET_DIR` / `CARGO_TARGET_DIR` 指定的仓库外目录，默认使用当前用户的平台缓存目录下的 `codev-cargo-target`（Windows 为 `%LOCALAPPDATA%\codev-cargo-target`）。不固定用户名、盘符或项目所在路径；目录不存在时自动创建，候选路径不可用时回退到当前用户默认缓存。禁止写入仓库内 `target`。执行前确认没有并发编译，执行后核对实际输出路径。

小修复、交互回归、拖拽和窗口行为，禁止先打便携包。便携构建只用于正式发版。

开发窗口必须使用独立 identifier，避免和已安装的 Codev 抢单实例锁：

```bash
pnpm tauri dev --config src-tauri/tauri.portable.conf.json
```

启动入口自动生成本机的 `src-tauri/.cargo/config.toml`（已 gitignore），同步到另一台电脑后会重新解析，不沿用旧用户名。这个生成文件中的绝对路径仅属于当前机器，不要手写或提交它。复用解析后的缓存，避免重复冷编译；只有全部候选目录不可写或出现编译锁冲突时才停止并报告。不要克隆完整构建树或创建临时缓存绕过编译锁。

这条命令使用 `app.teague.codev.portable`，与安装版 `app.teague.codev` 并存。Vite 热更新走 `http://localhost:1420`，安装版不占用该端口。界面改完后由 agent 直接启动这个审核窗口，并写明要看的点和反馈方式；不要只把命令丢给用户自己跑。

核验入口按改动类型选择：

1. Dock、窗口、原生拖放、WebView 行为：必须用上面的 Tauri 开发窗口。
2. 可 mock 的 Pi 界面：用隔离 QA 页，不启动真实模型。
3. 纯逻辑：跑对应 Vitest / Rust 测试。
4. 便携包和安装包：只在用户明确要求发版时构建。

## 进程边界

- 禁止结束用户正在使用的安装版、便携版或其他 Codev 窗口。
- Windows 安装版通常位于 `%LOCALAPPDATA%\Codev\codev.exe`，以进程实际路径为准。
- 开发版位于启动入口打印的 `CARGO_TARGET_DIR` 下的 `debug/codev.exe`，禁止回落到仓库缓存。
- 发现单实例冲突时，改用便携 identifier 启动开发窗口，不要杀安装版。
- 关闭开发窗口时，只结束 debug 进程和对应 `tauri dev` / Vite，不动安装版。

## 拖拽与排序

窗口开启了 Tauri 原生文件拖放。HTML5 `draggable` 会在 WebView2 里变成系统禁止光标。文件标签、终端树、工作区根目录和右侧 Dock 标签一律用 pointer 捕获排序，不要再接 `dataTransfer` / `onDragOver` / `onDrop`。

## 发版规范

- 未得到用户明确指令，不升版本、不打 tag、不推 GitHub Release。
- 所有版本声明写入 [docs/Codev-版本发布说明](docs/Codev-版本发布说明)，写完后请人类审核，未审核不得作为对外更新提示。
- 用户可见的更新说明只写功能变化，禁止写入文件大小、SHA-256 或其他校验编码。
- GitHub Release 正文、发布说明和对外更新提示都遵守上一条。
- 校验文件可以留在本地 `artifacts/`，不要贴进更新文案。

错误示例：

```text
Codev-0.9.2-Windows-x64-Portable.exe（7,809,536 bytes，SHA-256 F0B4...）
```

正确示例：

```text
修复 Pi Agent 运行状态显示，改为类似 Codex 的运行时简约感知态，支持队列消息等。
支持终端和标签的任意顺序拖拽。
```

## 架构防退化红线

1. **模块出口门禁**：`src/modules/<A>` 禁止直接导入 `src/modules/<B>` 的内部子文件，跨模块依赖只能走 `@/modules/<B>`（`index.ts`）或 `@/shared/*`；禁止新增双向循环依赖。
2. **单文件体积线**：聚焦职责内聚，避免出现混合多套状态机/子域的超级神文件；业务文件硬上限 1500 行（由 `scripts/check-boundaries.mjs` 守卫，纯静态数据表除外），超线必须按职责拆分子模块。
3. **声明式扩展点**：新增主视口 Tab 或右侧 Dock 面板必须通过 Registry 描述符接入，禁止在 `App.tsx` 新增 `.kind` 分支；新增代理后端必须收口到 `HarnessDriver` 抽象，禁止在业务层新增 `harness_id == "..."` 硬编码特判。
4. **主机唯一真相**：凡涉及会话连接、能力判定、临时会话生命周期、错误状态迁移，一律由 Rust `agent_host` 权威产出并通过事件投影，前端禁止维护本地影子状态机。
5. **契约单一来源**：禁止散落裸写 `invoke("...")` 与 `command("...")` 字符串；跨语言边界操作名、事件与数据结构统一走单源强类型契约与结构化错误码。
6. **异步与安全底线**：Rust `async fn` 中禁止直接执行 `std::fs`、`std::thread::sleep`、`child.wait()` 与跨 I/O 持有 `std::sync::Mutex`；所有来自远端或 UI 的文件系统路径与 Git ref 必须在边界层完成白名单与参数安全校验。
