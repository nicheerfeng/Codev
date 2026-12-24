# Phase 1：代码级设计（已落地）

[产品边界](Phase1-unified-subagent-mvp.md) · [架构总纲](README.md)

## 宿主入口

下列文件位于 `crates/codev-host/src/agent_host/`。只使用宿主状态、`codev-db` 与现有 WebSocket 投影，不另起代理服务。

| 文件 | 职责 |
| --- | --- |
| `protocol.rs`、`contracts.rs` | `SessionBinding.subagent` 与 `OrchestrationSettings`，生成 TypeScript 契约 |
| `driver.rs`、`pi_rust.rs` | 目标能力、预算支持及独立运行目录；权限沿用普通会话 |
| `orchestration/cli.rs`、`SKILL.md` | `codev agent` 命令、`--stdin-json`、异步派发说明 |
| `orchestration/dispatch.rs` | 回环 `POST /v1/agent-orchestration`，校验凭据、活跃实例、编排开关、设备写权限；检查层级、配额和归属 |
| `orchestration/profiles.rs` | 加载项目级角色预设 |
| `orchestration/mod.rs` | 等待关系、让出槽位、内存幂等缓存、空闲回收和周期补投 |
| `orchestration/receipts.rs` | 派发、轮次过滤、摘要截断、完成与回执确认 |
| `coordinator.rs`、`commands.rs`、`native_pi.rs` | 启动恢复、运行时重连、提示入队、失败与结束通知 |
| `session_ops.rs` | 收编、解除、提升、分叉及轮次元数据 |
| `browser/dispatch.rs` | 子代理浏览器访问另受 `allowSubagentBrowser` 限制 |

## 轮次与恢复

`runSeq` 表示已分配轮次，`completedSeq` 表示已结束轮次，`deliveredSeq` 表示父会话成功接收入队或通过 `wait` 取得结果。完成时保存待投摘要；确认前不覆盖未投递的轮次。启动时将遗留运行标为中断，不自动拉起休眠父进程。入队到落库之间发生崩溃可能重复投递。普通会话队列不是持久化已读凭据。

运行时历史用 `<codev-run>` 标记区分派发，`read` 在分页前过滤；摘要和单条文本上限 20,000 字符。旧记录未标记时仅支持不指定轮次读取。

## 前端

`src/modules/agent/` 下 `SubagentTree.tsx`、`SubagentInvocationCard.tsx`、`subagentParser.ts` 展示归属与调用结果。`OrchestrationSettingsPanel.tsx`、`OrchestrationGuide.tsx` 和 `BuiltinSkillsPanel.tsx` 提供入口。界面以宿主事件为准，不另建状态机。
