# Contributing to Codev

Codev 坚持小核心、低干扰、高专注的工程方向。贡献应围绕多项目工作区、文件树、代码与文档阅读器、集成终端、工作区 Git、统一 Agent 工作区与远程工作台展开。

## Quick start

```bash
pnpm install
pnpm tauri dev --config src-tauri/tauri.portable.conf.json
```

前置依赖：Rust stable、Node.js 22+、pnpm，以及当前平台的 [Tauri prerequisites](https://tauri.app/start/prerequisites/)。

> 日常界面核验请始终使用便携 identifier（`tauri.portable.conf.json`），避免与本机已安装的 Codev 抢占单实例锁；不要为小修复打便携包。

## Before opening a change

请先阅读 [AGENTS.md](../AGENTS.md)、[CODEV.md](../CODEV.md)、[ROADMAP.md](../docs/ROADMAP.md) 和 [docs/README.md](../docs/README.md)。大型改动、架构调整和新依赖建议先在 issue 中确认范围；小型 bug 修复、测试与文档修正可直接提交。

每个改动只解决一个问题。请遵守 [AGENTS.md](../AGENTS.md) 中的架构防退化红线（模块桶出口、单文件体积、声明式扩展点、主机唯一真相、单源契约、异步与安全底线）。

## Quality bar

所有 Rust 命令均通过外置 Cargo 缓存脚本（`pnpm cargo ...`）执行，禁止写入仓库内 `target/`。提交前请按改动范围运行对应检查：

```bash
# 前端检查
pnpm lint
pnpm check-types
pnpm check-boundaries
pnpm test

# 契约一致性（改动 crates/codev-host 协议契约时）
pnpm contracts:check

# Rust 检查
pnpm cargo fmt --check
pnpm cargo clippy --workspace --all-targets --locked -- -D warnings
pnpm cargo test --workspace --locked
```

触及 PTY、Shell 集成、工作区路径授权、文件写入/乐观锁、远程认证与权限、Git ref 校验、标签/分屏等核心链路时，必须补充或更新对应测试。纯 UI 样式、主题和语法高亮表通常不需要额外测试。

## Project layout

```text
crates/
  codev-db/               统一 SQLite 连接与版本化迁移底座
  codev-host/             共享宿主核心（统一的 agent_host / vcs / forge，以及 Host/远端侧 fs / pty / workspace / app_db）
    src/bin/              codev-server 独立服务与 export-contracts 契约导出器

src-tauri/
  src/lib.rs              桌面壳入口、窗口/托盘与 Tauri 命令注册
  src/modules/            桌面原生能力（updater / voice / web）、agent_host 薄桥，以及当前独立维护的桌面端 fs / pty / workspace / app_db

src/
  app/                    桌面主窗口协调器、TAB_REGISTRY 与控制器 Hooks
  shared/                 薄共享内核（ipc / host-rpc / transport / platform / overlay-lock / file-icons 等）
  modules/                独立业务模块（agent / explorer / editor / terminal / vcs / forge / plugins / notepad 等）
  mobile/                 远端浏览器与移动端工作台入口
```

## Scope rules

项目不接受第三方界面插件市场、LSP、代码诊断、自动格式化、独立重型 Git 客户端、常驻全盘索引或账号遥测。新增依赖必须说明它直接降低核心复杂度或解决当前平台问题。

## Style

遵循现有 TypeScript、Rust 和 Biome 格式。注释说明设计原因，不重复代码行为。提交信息使用 Conventional Commits，例如 `fix(terminal): keep cwd after cd`。
