# P2 开发设计规划书：Codev 跨 Agent 编排与可靠邮箱体系（A2A / A2Subagent）

> **优先级：P2（第二优先级，在 P1 跑通父子模型与前端层级树可视化后启动）。**
> 所属总纲：[README.md](README.md) · 前置依赖：[P1](P1-pi-rust-subagent-plugin.md)

---

## 一、定位与核心目标

在 P1 验证完单 Harness（`pi-rust`）的子代理模型与前端层级树体验后，P2 在 `crates/codev-host` 建立**宿主权威的跨 Agent 编排与通信控制面**，实现：

1. **跨 Harness 派发（A2Subagent）**：任意主会话（`pi-rust` / `pi` / `Codex` / `Antigravity` / 自定义 ACP）可以向**任意已启用的目标 Harness** 派发子代理（例如 `pi-rust` 派 `Codex` 写核心补丁、`Codex` 派 `pi-rust` 做低成本代码巡检）。
2. **跨主会话定向通信（Local A2A Mailbox）**：支持同一工作区内（以及显式授权后的跨工作区）主会话之间的定向 `send / ask / reply / inbox` 协同。
3. **全交互可视化升级**：**直接复用 P1 的前端 `SubagentNodeView` 与层级树组件**，升级为完整实时流观战、并排视口人工接管、子代理审批上浮与手机远端工作台同步。

---

## 二、宿主权威控制面架构

沿用 Codev 已验证的本地能力总线（与 `codev-session` / `codev-web` 同构），所有 Agent 统一通过回环鉴权通道接入 `Arc<Host>`：

```text
任意 Harness (Pi Rust / Pi / Codex / Antigravity / Custom ACP)
   │  "<codev.exe>" agent <op>   (附带 CODEV_SESSION_PORT + CODEV_SESSION_ACCESS)
   ▼
crates/codev-host: POST 127.0.0.1:<port>/v1/agent-orchestration
   ├── HarnessCapabilityMatrix  (校验目标 Harness 真实能力与执行层权限)
   ├── OrchestrationScheduler   (全局配额、yielding FIFO 唤醒、深度与因果链熔断)
   ├── ReliableMailbox          (SQLite 单事务投递状态机、CAS 裁决、重启恢复)
   └── Live Projection (/v1/ws) (同步推送桌面端与远端手机工作台)
```

- **单源契约与技能收口**：抽出公共 `builtin_skill.rs`，将 `codev-session`、`codev-web` 与 `codev-agent` 三把内置能力的 `SKILL.md` 物化与 `current_exe()` 调用统一收口。
- **可选本地 MCP 镜像（按需追加）**：在同一个后端控制面之上，后续可为开启 MCP 的代理提供等价 MCP Tool 映射；CLI 通道始终保留作为 100% 通用兜底。

---

## 三、`HarnessDriver` 诚实能力矩阵与执行层权限边界

吸取架构评审意见：**绝不假设所有 Harness 具备相同生命周期能力，绝不靠提示词或字段假装强制只读。**

在 [driver.rs](../../../crates/codev-host/src/agent_host/driver.rs) 的 `HarnessDriver` trait 上显式声明编排能力：

| 能力维度 | `pi-rust` | `pi` (Node) | `acp:codex` | `acp:antigravity` | 自定义 ACP |
| --- | --- | --- | --- | --- | --- |
| **执行层硬只读 (`hard_readonly`)** | 支持（`--tools read,grep,find,ls`） | 支持（受限工具集） | 走 Host ACP 写拦截 + 只读沙箱模式 | 走 Host ACP 写拦截 | 按声明决定，不支持则拒绝 `--read-only` |
| **实时流式投影 (`live_stream`)** | 支持 | 支持 | 支持 | 支持 | 支持 |
| **可靠取消 (`cancel`)** | 支持 | 支持 | 支持（带 watchdog） | 支持 | 按协议支持 |
| **空闲回收后按需续聊 (`resume`)** | 支持（`--session`） | 支持 | 按原生会话恢复能力 | 按原生会话恢复能力 | 按能力声明 |

### 权限取交集判定链（Host 强制执行）

任意派发或写向编排操作，均在 Host 边界层执行**最小权限交集**：

```text
effective_permission = min(
  request_permission,          // 调用方请求（如 read_only / workspace_write）
  parent_effective_permission, // 父会话当前实际权限（权限天花板，绝不提权）
  workspace_write_policy,      // 工作区配置策略
  device_access_mode           // 桌面端 vs 远端只读设备（远端只读一律禁写向编排）
)
```

若目标 Harness 无法在执行层强制满足 `effective_permission`（例如要求 `read_only` 但目标自定义 ACP 既不支持只读模式又自带未受控本地 Shell），Host **直接返回结构化错误拒绝派发**。

---

## 四、可靠跨会话投递协议（Mailbox）

面向专家评审提出的并发、崩溃恢复与因果传播问题，P2 完整规范跨会话邮箱协议（落盘在 `crates/codev-db` 新增的 `agent_messages` 表）：

### 4.1 因果链与防失控字段

每条协作链路携带以下元数据：
- `trace_id`：单次顶层协作的因果链 ID，贯穿所有派生与跨会话 `ask / send`，用于整链监控、日志关联与**级联取消传播**；
- `deadline_at`：可选截止时间戳，超时后自动阻止后续无效派生与唤醒；
- `hop_count`：跨会话自动唤醒跳数（硬上限默认 `5`），超限后强制降级为 `wake = false` 并向 UI 抛出人工提示，杜绝主会话间乒乓死循环；
- `idempotency_key`：发送方幂等键（同发送方 + 同键重复提交返回原消息回执，防止网络/工具重试产生双份消息）。

### 4.2 投递状态机与崩溃恢复

```text
queued ──▶ delivering ──▶ accepted ──▶ (optional) acked / replied
                │
                ├──▶ failed    (明确未进入目标运行时，如目标不存在/权限拒绝)
                ├──▶ cancelled (投递前被取消或因果链已中止)
                └──▶ unknown   (投递中途超时、进程崩溃或 Host 重启)
```

**关键裁决规则**：
1. **重启恢复**：Host 启动恢复时，自动将数据库中所有遗留的 `delivering` 记录统一转换为 **`unknown`**，并推送事件通知发送方与 UI，**绝不自动盲目重放**，由发送方或人类决定是否补发。
2. **`ask / reply` 与超时的竞态裁决**：在 SQLite 单事务内通过条件更新（CAS）裁决终态——先落盘 `replied` 则超时取消，先落盘 `timed_out` 则迟到的 `reply` 收到明确错误码 `ASK_ALREADY_TIMED_OUT`，确保状态唯一。
3. **`waitTargets` 防重复唤醒**：子代理 `agent_settled` 时，若父会话正在 `wait` 该目标，结果直接由 `wait` 返回，邮箱仅落一条 `wake = false` 的审计记录；仅当父会话未在 `wait` 时，宿主才以 `wake = true` 自动唤醒父会话（若父正忙则 `followUp` 排队）。
4. **槽位调度公平性**：`wait / ask` 让出的执行槽位，在恢复时进入 **FIFO 唤醒队列**，并给予“显式取消/中止”最高优先级，防止深度嵌套时父节点饥饿。

### 4.3 跨工作区通信边界

- **同 Workspace 内**：已开启编排的主会话间可按 `session_id` 互相发送消息（默认 `wake = false`，避免打扰人类正在操作的另一个会话；需显式 `--wake` 才唤醒）。
- **跨 Workspace**：默认关闭；仅允许在设置中显式开启且目标 Workspace 已注册，首次跨项目唤醒需经桌面端用户确认。

---

## 五、全交互可视化升级（复用 P1 组件）

直接基于 P1 建好的 `SubagentNodeView` 与侧边栏折叠树，叠加宿主实时能力：

1. **跨 Harness 视觉识别**：树节点与对话卡片新增目标 Harness 徽标（如 `Pi Rust → Codex`）与只读盾牌图标。
2. **并排视口观战与人工接管**：点击任意子代理卡片或树节点，直接在 Codev 多视口中打开其**实时流式对话**，支持随时发送人工消息介入、切换模型或一键停止整条 `trace_id` 协作链。
3. **审批与 `ask` 上浮**：当后台子代理触发 ACP 写文件审批、发起阻塞 `ask` 或遇到 `unknown` 投递状态时，在父会话顶栏弹出轻提示条（人与父代理先答先赢，一键跳转或直接批准）。
4. **收件箱轻入口**：有未读 `wake = false` 跨会话邮件时，在 Agent 顶栏亮起克制角标，支持展开查看与手动触发处理。
5. **远端同步**：通过现有 `/v1/ws` 投影到 `mobile.html`，并严格遵循 `remoteReadOnlyDevices` 权限拦截。

---

## 六、P2 验收标准

- [ ] `pi-rust` 主会话成功派发 `acp:codex` 子代理执行任务并响应式回传结果（无轮询）。
- [ ] 对支持硬只读的 Harness 强制拦截写操作；对不支持的自定义 ACP 显式报错拒绝 `--read-only`；远端只读设备无法触发写向编排。
- [ ] 模拟 Host 在 `delivering` 期间崩溃重启，恢复后状态准确落为 `unknown` 且不重复执行；`ask` 超时与 `reply` 并发竞态下数据库终态唯一。
- [ ] 桌面端与手机端均可实时观察跨 Harness 子代理流式输出、触发级联取消与处理上浮审批。
