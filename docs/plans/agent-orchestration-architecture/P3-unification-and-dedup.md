# P3 开发设计规划书：P1 与 P2 适配收敛与去冗余合并

> **优先级：P3（第三优先级，仅在 P1 与 P2 均完成实战验证后执行，杜绝过早抽象）。**
> 所属总纲：[README.md](README.md) · 前置依赖：[P1](P1-pi-rust-subagent-plugin.md)、[P2](P2-codev-cross-agent-orchestration.md)

---

## 一、定位与核心目标

P1（独立 `pi-rust` Subagent 插件）与 P2（Codev 宿主跨 Agent 编排）各自验证跑稳后，系统中会自然存在两处受控冗余：
1. P1 独立插件与 P2 `codev-host` 各自维护了一套血缘校验、并发配额/yielding 调度与命令协议代码；
2. `pi-rust` 运行在 Codev 内时，同时面临“P1 独立插件路径”与“P2 Codev 宿主路径”并存的问题。

P3 的核心任务是做一次干净的**架构收口（Consolidation）**：消除代码重复、确立严格的 **Fail-Closed 宿主接管**、统一单源契约并移除过渡期旁路。

---

## 二、核心收敛动作

### 2.1 抽取共享最小 Rust 核心 crate（`crates/codev-subagent-core`）

只抽 P1 与 P2 **已被实战证明完全一致且稳定** 的纯逻辑，绝不把宿主 I/O 或 UI 逻辑塞进来：

- **统一协议 Schema**：`spawn / list / read / wait / followup / stop` 请求/响应结构与结构化错误码；
- **血缘与不变量校验**：`depth` 上限、同父 `agent_name` 唯一性、无环校验与权限最小交集计算；
- **核心调度算法**：全局 `max_workers` 配额、`yielding` 让出与 FIFO 唤醒公平队列、`waitTargets` 去重逻辑；
- **JSONL 元数据编解码**：`codev-agent-meta` 第 2 行条目与工具返回结构化信封的统一序列化/反序列化。

> 收益：P1 独立插件的 Rust Helper 与 P2 的 `crates/codev-host` 共用同一份 `crates/codev-subagent-core`，协议与调度行为 100% 一致。

### 2.2 Fail-Closed 宿主自动接管（杜绝双头 Broker 脑裂）

彻底规范 `pi-rust` 插件在“脱离 Codev”与“处于 Codev 内”两种环境下的行为边界（回应架构评审第 4 点）：

1. **宿主接管认证契约**：
   - Codev 启动托管的 `pi-rust` 时，同时注入 4 个环境变量：
     - `CODEV_HOST_MANAGED=1`（显式声明当前受 Codev 宿主管控）
     - `CODEV_SESSION_PORT=<loopback_port>`
     - `CODEV_SESSION_ACCESS=<per_runtime_bearer_secret>`
     - `CODEV_HOST_INSTANCE_ID=<host_boot_id>`
2. **严格的路由与 Fail-Closed 铁律**：
   - **情况 A：`CODEV_HOST_MANAGED=1` 存在（Codev 环境内）**：
     - 插件**必须**将全部编排请求路由至 `http://127.0.0.1:<port>/v1/agent-orchestration`（携带 `Bearer` 凭据并校验响应的 `host_instance_id`）；
     - **若端口不可达、凭据失效或 Host 返回错误 → 严格 Fail-Closed 直接向 Agent 返回明确错误，严禁静默回退去启动独立本地 Broker！**（彻底杜绝同一会话出现两套调度状态和孤儿进程）。
   - **情况 B：`CODEV_HOST_MANAGED` 未设置（脱离 Codev 的纯终端环境）**：
     - 插件正常走 P1 独立模式，使用独立本地 Broker 与 `<PI_CODING_AGENT_DIR>/subagents/state.sqlite`。

### 2.3 移除 P1 过渡期旁路与单源契约收口

1. **后端旁路降级为纯离线导入**：
   - Codev 内运行的 `pi-rust` 子代理全部由 `Arc<Host>` 与 `codev.sqlite3` 权威产出；
   - P1 阶段新增的 `SQLITE_OPEN_READ_ONLY` 读取 `state.sqlite` 旁路，仅在扫描**外部脱离 Codev 跑出的历史会话**时作为只读导入元数据使用，不再承担运行时状态同步。
2. **统一契约导出**：
   - 所有编排操作名、错误码、`SubagentSummary` 与事件载荷全部收口至 `crates/codev-host/src/agent_host/contracts.rs`（`ts-rs` 单源生成），并通过 `pnpm contracts:check` 与 `pnpm check-boundaries` 门禁。
3. **第三方原生子代理工具按适配器显式接入**：
   - 若 Codex / Antigravity / Claude 自身内置了原生子代理工具（如 `spawn_agent`），仅在对应 `HarnessDriver` 确认其**可观察、可恢复**后，在适配器层显式映射为统一 `SubagentNodeView`，不靠前端字符串猜测。

---

## 三、P3 验收标准

- [ ] `crates/codev-subagent-core` 被 P1 独立 Helper 与 `crates/codev-host` 同时依赖，重复调度/校验代码清理完毕。
- [ ] 故障注入测试：在 `CODEV_HOST_MANAGED=1` 环境下故意断开/破坏 `CODEV_SESSION_ACCESS`，验证插件立刻报错退出，**绝不**派生独立 Broker 或孤立 `pi` 子进程。
- [ ] 外部终端独立跑完的 `pi-rust` 多级子代理会话，回到 Codev 中可完整只读还原层级树与历史内容；Codev 内运行则全程走 Host 权威流式投影，无双份状态冲突。
- [ ] `pnpm check-boundaries`、`pnpm contracts:check`、`pnpm check-types`、`pnpm cargo check --workspace --tests` 全绿。
