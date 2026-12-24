# Codev 文档导航

本目录集中维护 Codev 的使用说明、进行中的设计方案、历史重构归档与版本发布记录。

## 核心文档（仓库根目录）

- [README.md](../README.md) — 产品介绍、核心能力与源码运行
- [CODEV.md](../CODEV.md) — 当前产品边界、Rust Workspace 与前端模块架构
- [AGENTS.md](../AGENTS.md) — AI 与开发者必须遵守的开发、缓存、核验、发版与架构红线
- [ROADMAP.md](ROADMAP.md) — 当前阶段能力总结与未来演进方向
- [CONTRIBUTING.md](../.github/CONTRIBUTING.md) — 贡献流程、目录结构与提交前检查
- [SECURITY.md](../.github/SECURITY.md) — 本地桌面与远程服务安全边界

## 使用指南（`docs/guides/`）

- [Agent 工作区使用与交互说明书](guides/agent-usage.md) — Pi / Pi Rust / Codex / Antigravity 接入、多视口、队列、设置与远程连接使用说明
- [应用更新清单与 Ed25519 签名指南](guides/update-manifest.md) — `scripts/update-manifest.mjs`、`latest.json` 与 `update-channel` 发布规范
- [Windows 资料目录迁移指南](guides/windows-profile-migration.md) — 本机资料与数据库迁移说明

## 进行中的方案（`docs/plans/`）

- [Codev 通用 Agent 编排控制面架构方案（Phase 1–3）](plans/agent-orchestration-architecture/README.md) — 单一宿主控制面主线（Phase 1 与旧版 Phase 3 概要已归档）：[Phase 2 多级派生与可靠邮箱（剩余 3 项待办）](plans/agent-orchestration-architecture/Phase2-multihop-and-mailbox.md) · [Phase 3 Bot 管家体系（Stage 0–3 主体已落地）](plans/agent-orchestration-architecture/Phase3-bot-steward-architecture-roadmap.md)
- [桌面浏览器协作方案](plans/agent-browser-collaboration.md) 与 [桌面网页操作执行计划与续做记录](plans/web-execution-checklist.md) — 虚拟指针、目标定位、操作恢复与实机验收
- [PTY 统一架构与落地方案](plans/pty-unification-architecture.md) — 桌面与远端单一 `PtyManager` 收口、安全边界隔离与 Phase 1 单向接管（代码已接入，待实机复审）

## 版本发布说明

- [Codev 版本发布说明](Codev-版本发布说明/) — 历次正式版本发布记录（最新正式版：[Codev 1.3.2](Codev-版本发布说明/Codev-1.3.2-发布说明.md)）

## 历史归档（`docs/archive/`）

> 以下文档仅用于追溯历史架构演进与重构断点，**不作为当前开发约束**，当前实现请以 [CODEV.md](../CODEV.md) 和实际源码为准。

- [Agent 编排架构已落地文档归档](archive/agent-orchestration-architecture/) — Phase 1 MVP / 代码级设计 / 旧版 Phase 3 概要
- [远程全能力工作台架构规划（M1–M4 已落地）](archive/remote-workbench-architecture.md)
- [早期独立 Pi Manager 说明（已废弃）](archive/pi-manager-README.md)
- [Agent Harness 重构归档](archive/agent-harness-rebuild/README.md) — 早期三段底座重构、优化方案与 Pi Rust 初版接入设计
- [Twork-rebuild 重构总览与断点记录](archive/twork-rebuild/00-重构总览与断点记录.md) — P0–P2 系统性架构重构与原地热更新实施断点
- [远程全能力映射初版方案](archive/twork-rebuild/01-远程全能力映射与无限制交互设计方案.md)

## 外部只读参考（不作为项目规范）

- `docs/references/`、`docs/mcode-master/`、`docs/terax-ai-main/` 为外部只读参考源码，仅在专项调研时查阅。
