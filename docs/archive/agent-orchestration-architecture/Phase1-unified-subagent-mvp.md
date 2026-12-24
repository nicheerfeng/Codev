# Phase 1：统一子代理与线程库（已落地）

架构总纲见 [README](README.md)，实现入口见 [代码级设计](Phase1-code-level-design.md)。后续多级与邮箱能力见 [Phase 2](Phase2-multihop-and-mailbox.md)。

## 使用边界

- Codev 宿主统一管理会话，编排默认关闭。启用后通过 `codev agent` 操作；不需要安装子代理插件。项目角色预设位于 `.agents/subagents/*.yaml`，不写入密钥。
- `models` 查看脱敏模型和预算支持情况；`spawn` 按名称创建；`list` 列出直属代理；`send` 向空闲代理发起下一轮；`read` 分页查看；`wait` 可选短时等待；`rename` 重命名；`stop` 取消；`archive` 归档或恢复。
- 推荐异步派发后结束当前回合。父会话忙时回执尝试排队，未入队时等待重连或周期重试；以 `sessionId + runSeq` 识别重复。成功入队不是模型已读。收编和提升的会话不自动唤醒父会话。
- `read --run-seq` 仅返回带轮次标记的记录。旧会话不猜测轮次，请省略过滤条件。实时 `steer` 属于当前回合。
- `max_depth` 默认 2，范围 1–5，包含根。`max_per_parent` 默认 30，仅统计未归档、未收编、未提升的直属派发子代理。全局并发默认 4；空闲回收默认 180 秒，仅回收进程，不删除记录。

## 权限与生命周期

- 子代理使用目标 harness 普通会话的工具权限。无派发期权限开关；远端设备只读守卫独立生效。浏览器独占资源受 `allowSubagentBrowser` 控制，默认关闭。
- Pi Rust 在 Codev 中使用 API Key，独立二进制、配置和会话目录，单向同步模型。`--max-cost` 只用于声明支持预算的驱动。
- `codev session` 同工作区读取和整理分别授权。归档不改变谱系；收编线程解除归属时还原为普通线程，原生派发线程提升时保留来源。分叉使用独立会话与新轮次计数。永久删除保留给用户。

## 验收关注点

检查并发限额、同名冲突、失败和取消回执、父会话重连接收、跨轮次读取、浏览器开关和远端只读限制。命令参数以 `crates/codev-host/src/agent_host/orchestration/SKILL.md` 为准。
