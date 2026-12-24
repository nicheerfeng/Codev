# Phase 2 开发设计规划书：多级派生、能力交集与跨主会话可靠邮箱

> **状态：主体已落地。** 多级派生（`max_depth` 可配 1–5）、`yielding` 槽位让出、`WAIT_CYCLE_DETECTED` 环检测、`trace_id` 级联取消，以及跨主会话邮箱（`agent_messages` 表、`IDEMPOTENCY_CONFLICT`、`hop_count` 上限 5、崩溃恢复 `unknown`、`ask/reply` 超时 CAS）均已在 `codev-host` 与 `codev-db` 中运行。仍未落地的剩余项：FIFO 公平唤醒队列与取消优先、能力集合交集权限模型、人类必审权限请求防绕过。
> 所属总纲：[README.md](README.md) · 前置依赖：[Phase 1](Phase1-unified-subagent-mvp.md)

---

## 一、定位与核心升级

在 Phase 1 把“宿主单一控制面 + 全 Harness 适配器 + 前端实时树/卡片”跑稳后，Phase 2 解锁三项高阶协同能力：

1. **多级派生与防死锁调度**：将派生深度从 `depth = 1` 放开至可配上限（默认 `max_depth = 2`，含根会话），引入 `yielding` 槽位让出与公平唤醒队列。
2. **能力集合交集权限模型**：在沿用同 harness 普通会话权限的基础上，规划引入正交能力集合交集，精细控制文件、Shell、MCP、浏览器、跨会话引用与跨工作区权限。
3. **跨主会话可靠定向邮箱（Local A2A Mailbox）**：支持同一工作区（及显式授权后的跨工作区）主会话之间点对点 `mail send / ask / reply / inbox`。

---

## 二、多级派生与 `yielding` 公平调度

- **槽位让出防死锁**：当某运行中的代理调用阻塞 `wait` 或 `mail ask` 时，立刻临时让出全局 Worker 并发槽位（`yielding`），确保即使在 `max_workers = 1` 时父 → 子 → 孙嵌套也不会死锁。
- **FIFO 唤醒队列与取消优先**：等待解除后按 FIFO 公平重新排队取回槽位；显式取消/中止信号拥有最高优先级，避免深度嵌套导致父节点饥饿。
- **整棵树级联取消与预算**：引入 `trace_id`（单次顶层协作因果链 ID）与 `deadline_at`，支持一键中止整条协作链及其所有后代子进程。

---

## 三、能力集合交集权限模型（替代线性 `min()`）

解决“允许读写文件但禁用浏览器”与“允许浏览器但禁用写文件”无自然大小关系的问题：

```text
effective_capabilities =
    requested
    ∩ parent_effective
    ∩ workspace_policy
    ∩ device_access_mode     // 远端只读设备剔除所有写与写向编排能力
    ∩ harness_enforceable    // 目标 Harness 能在执行层真实强制的能力集合
```

最小正交能力维度：`file_read`、`file_write`、`shell`、`mcp`、`browser`、`session_ref`、`subagent_spawn`、`cross_workspace_mail`。

- 若目标 Harness 无法在执行层强制满足请求的能力边界（例如 Antigravity 若自带不经 Host 的本地执行能力，仅靠 ACP 写拦截不可宣称完整硬只读），Host 诚实降级或直接拒绝派发。

---

## 四、跨主会话可靠邮箱协议（Mailbox）

在现有单库 `crates/codev-db` 新增 `agent_messages` 表，覆盖全部并发竞态与崩溃恢复语义：

```text
queued ──▶ delivering ──▶ accepted (运行器已收，不等同业务完成) ──▶ completed / replied
                │
                ├──▶ failed    (明确未进入运行器)
                ├──▶ cancelled (投递前取消或 trace_id 中止)
                └──▶ unknown   (超时 / 进程崩溃 / Host 重启)
```

### 4.1 必须满足的 6 条可靠性纪律

1. **阻塞 `ask` 环检测**：所有阻塞 `ask` 必须带显式超时；Host 登记等待边 `A waits B` 时实时检测是否成环（如 `A ask B ask C ask A`），成环立即报错 `WAIT_CYCLE_DETECTED`（普通异步 `send` 不受等待图约束）。
2. **幂等键载荷一致性校验**：
   - 同 `from_session + request_id` + **相同请求摘要哈希** → 幂等返回原回执；
   - 同 `from_session + request_id` + **不同请求摘要哈希** → 报错 **`IDEMPOTENCY_CONFLICT`**，绝不张冠李戴返回旧结果。
3. **重启恢复**：Host 重启时将遗留 `delivering` 统一收口为 **`unknown`** 并通知发送方与 UI，永不自动盲目重放。
4. **`ask / reply` 与超时的单事务 CAS 裁决**：SQLite 单事务原子更新终态——先落 `replied` 则取消超时，先落 `timed_out` 则迟到 `reply` 收到 `ASK_ALREADY_TIMED_OUT`。
5. **防乒乓跳数上限**：跨主会话自动唤醒链携带 `hop_count`（上限默认 `5`），超限降级为 `wake = false` 并提示人工介入；主会话间发信默认 `wake = false`（只亮未读角标不打扰人类），显式 `--wake` 才排队唤醒。
6. **审批上浮红线**：UI 上浮的“人与父代理先答先赢”**仅适用于业务澄清提问（`ask`）**；涉及必须由人类批准的权限请求（如 ACP 写文件/越界授权），**严禁被父代理先回复绕过**。

---

## 五、可选增强项（按需评估，不强绑定 Phase 2 主链）

- **并行写代码的工作区隔离**：在 `agent spawn` 增加 `--isolation worktree`（复用 Codev 现有 `vcs` 模块），解决多写入子代理同时改同一仓库的冲突。
- **本地 MCP 镜像入口**：在同一个 `codev-host` 控制面之上为支持 MCP 的代理暴露等价 MCP Tool，CLI 通道继续作为 100% 通用兜底。

---

## 六、Phase 2 验收标准

- [x] `max_workers = 1` 下父 → 子 → 孙三层嵌套 `wait` 无死锁，取消顶层 `trace_id` 可干净中止整条协作链（`yielding` 槽位让出与级联取消已落地）。
- [x] 通过四项邮箱自动化测试：`delivering` 崩溃恢复 `unknown`、`ask/reply` 竞态 CAS、三节点 `ask` 成环报 `WAIT_CYCLE_DETECTED`、同幂等键不同载荷报 `IDEMPOTENCY_CONFLICT`。
- [ ] **剩余待办**：FIFO 公平唤醒队列与取消优先、能力集合交集权限模型、人类必审权限请求防绕过验证。
