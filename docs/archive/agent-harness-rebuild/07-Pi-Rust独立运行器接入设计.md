# Codev 接入 Pi Rust：产品与开发设计

> 状态：Windows x64 已接入，安装入口在独立审核窗口开放。原版 Pi 仍为默认运行器。
>
> 能力补齐：Pi Rust 的桌面会话支持整线程分叉、按消息分叉、重编辑、图片、排队和插话、手动压缩、技能、提示词模板、原生命令、网页导出及用量统计。扩展和外部工具由「信任当前项目的 Pi 扩展与外部工具」控制。图片能力以当前模型声明为准。分叉用原生运行器在隔离副本上执行，新存档只写入目标会话目录。用量统计只读已登记会话，分叉继承的请求去重。正文保留首版范围供追溯。

## 1. 为什么做，做成什么样

Codev 已经能用同一个聊天界面驱动多个代理。现有「Pi」运行器会启动原版 Pi 的 Node.js 进程；长会话、多会话和扩展子进程可能放大内存占用，但目前没有同机器的数据可以把这几项分开。用户要的是一个**能独立选用的低内存运行器**，不是给原版 Pi 打补丁，也不是把第三方 Rust 源码合进 Codev。

选择 [`yannelli/pi-rust`](https://github.com/yannelli/pi-rust) 的依据：它发布 Windows 原生可执行文件，并实现了原版 Pi 的 `--mode rpc` 接口。Codev 可以继续按行向标准输入写命令、从标准输出读响应及事件。**共用协议、界面和原版 Pi 的模型、默认设置与登录凭据。运行器和存档分别管理。** 上游明确写有中止等行为差异，不能把协议兼容当成无需核验；也不能把去掉 Node.js 当作已经证明内存下降。

产品形态：桌面版在现有「代理与手机设置」中新增「Pi Rust」。下载安装一次后，通过现有 Pi 配置选择模型，新建会话时选择 Pi Rust。实际编程仍在同一个 Codev 聊天界面内完成，用户无需在系统终端安装程序或填写可执行文件路径。「Pi」仍是既有默认项，旧会话照常使用原版 Pi。

## 2. 用户从安装到续聊的完整路径

| 用户操作 | 界面反馈 | Codev 实际动作 |
| --- | --- | --- |
| 打开「代理与手机设置 → Pi Rust」 | 显示未安装、安装中、已安装及版本，或可重试的安装错误 | 读本地运行器状态；不启动代理、不查模型、不自动联网下载 |
| 点「安装」 | 安装按钮进入忙碌态；安装成功后模型和登录入口可用 | 下载锁定版本、核验、解包、探测版本，再把它登记为可用；不修改用户的 `Path` |
| 打开「模型」 | 与原版 Pi 使用同一个模型页 | 直接读取和保存 Pi 的模型配置 |
| 使用订阅时点「登录」 | Codev 内打开 Pi 登录终端，用户在其中使用 `/login` | 从托管绝对路径启动上游交互程序，使用 Pi 的共享凭据文件 |
| 在项目会话菜单选择「Pi Rust」 | 会话行显示上游图标与名称；仍用现有聊天输入和工具卡片 | 创建带 `harnessId: "pi-rust"` 的会话；只看历史不启动进程，发送消息或主动展开模型选择时才启动 |
| 发消息、选模型、点「停止」 | 展示流式回复、思考、工具事件和最终状态 | 同一个 Pi 协议桥与对应 Rust 子进程通信；「停止」中止当前回合，不切换程序 |
| 软件重开后选中存档 | 先显示分页历史，发送时续聊 | 直接读取绑定的存档；用原运行器和确切的存档路径恢复；缺失时报错，不另开空白分支 |

首版支持项目会话、临时聊天、纯文本、工作区文件读写工具事件、模型与思考等级切换、中止、分页历史和继续。保留普通项目指令文件的读取。首版不开放发送队列、中途插话、手动压缩、会话分叉、图片、技能、第三方扩展、外部工具服务器、用量看板、跨引擎会话迁移和历史全盘扫描。引擎内部自动压缩仍可正常执行，界面能显示状态。功能边界须在主机侧落实，不能只藏按钮。

## 3. 接入层与数据归属

```text
原版 Pi 会话 (pi)      → 系统原版 pi 程序 ┐
                                       ├─ Pi 标准输入输出协议 ─ Codev 主机 ─ 现有聊天界面
Pi Rust 会话 (pi-rust) → 托管的 pi.exe   ┘
```

- `HarnessDescriptor.id = "pi-rust"` 决定进程、目录、能力和会话归属；`kind = "nativePi"` 决定通信协议；`Wire::Pi` 继续负责传输。不要新增通信协议类型，也不要新增第二套聊天记录投影。
- [protocol.rs](../../src-tauri/src/modules/agent_host/protocol.rs) 的 `SessionBinding` 已有 `harness_id`、`native_session_id` 和 `native_session_path`。继续用现有 SQLite 会话绑定及偏好，不新增会话表、不复制原生消息。安装状态单独持久化，不能写进通用 `harnesses` 偏好作为事实来源。
- 以下路径以实际 `Host.directory` 为根，不硬编码用户名、盘符或 Windows 安装版路径。开发审核窗口与安装版分别使用各自的主机目录。

```text
<主机数据目录>/agent-runtimes/pi-rust/
  install.json                          # 已核验版本及目标架构；无密钥、无任意路径
  versions/<版本>/<目标架构>/pi.exe     # 托管程序和上游许可文件
  sessions/<Codev 会话标识>/            # 每条会话自己的目录；其中只有本会话的原生文件
  staging/                              # 下载、解包、探测完成前的临时目录
  login/                                # 登录窗口的固定工作目录；不使用项目目录
```

## 4. 托管安装与运行器注册

### 4.1 新增 `agent_host/pi_rust_install.rs`

首版锁定 [`v0.12.40`](https://github.com/yannelli/pi-rust/releases/tag/v0.12.40) 和 Windows x64 发布包 `pi-v0.12.40-x86_64-pc-windows-msvc.zip`。已核对签名来源、发布摘要、压缩包条目和二进制的版本与帮助输出。程序使用锁定地址及摘要，无需在运行时查询最新版本。

拟实现函数（命名可按项目习惯微调）：

| 函数 | 职责 |
| --- | --- |
| `supported_release()` | 返回当前平台的锁定清单；首版对其他平台返回不支持，不猜架构、不启动安装。 |
| `installation_status(host_dir)` | 读取固定位置的安装记录并检查目标文件；返回 `unsupported`、`notInstalled`、`installing`、`ready` 或 `broken`，以及版本和脱敏错误。不运行探测程序。 |
| `install_pinned_release(host)` | 以运行器级互斥门防止重复安装，使用阻塞工作线程完成下载与文件操作；完成后设置主机全局状态为待发布。 |
| `resolve_installed_binary(host_dir)` | 从安装清单派生绝对路径，校验其归属；只返回托管且受支持的可执行文件。禁止从安装记录反序列化任意绝对路径，禁止回退到系统搜索路径。 |

安装顺序：下载固定地址 → 核对压缩包摘要与已锁定值 → 校验压缩包内条目 → 发布前从临时目录以清理过的环境执行 `--version`，带超时和输出上限 → 同卷移动到版本目录 → 原子写入 `install.json`。可复用 [Cargo.toml](../../src-tauri/Cargo.toml) 的 `ureq`、`sha2`；压缩包使用经过审查的库，不调用 PowerShell 解包，不执行上游安装脚本。发布来源证明由维护者在锁版本时核验；正常启动不重复下载、不扫描大文件。安装过程应设超时、下载和解压大小上限，只提取预期目录下的程序及许可文件，拒绝路径逃逸、链接、重复条目和异常文件类型。安装失败不切换安装记录，不影响已有可用版本；待清理文件只按 Windows 回收站规范处理。卸载将托管程序及安装记录移入 Windows 回收站，保留共享配置与会话。首版不提供自动更新或回退到未验证版本。

### 4.2 改造 [registry.rs](../../src-tauri/src/modules/agent_host/registry.rs) 与 [coordinator.rs](../../src-tauri/src/modules/agent_host/coordinator.rs)

1. `registry::defaults()` 登记「Pi Rust」；`baseline_capabilities()` 在通用 `nativePi` 判断之前匹配 `pi-rust`，初始启用恢复、模型选择和思考等级，后两项再按实际查询结果收敛。不要让它继承原版 Pi 的扩展、队列和分叉能力。
2. `Host::harnesses()` 先合并旧配置，再用托管安装状态生成 Pi Rust 的 `installed` 和能力；过滤同名历史覆盖。将 Pi Rust 的启动显式引向 `resolve_installed_binary`，在通用 `registry::launch()` 对托管标识拒绝普通路径分支。
3. [admin_commands.rs](../../src-tauri/src/modules/agent_host/admin_commands.rs) 的 `harness.save`、`harness.reset`、`harness.delete` 不得覆盖、重置或删除托管程序。现有保存动作会整体写回运行器列表，持久化时排除托管条目。`harness.diagnose` 读取托管状态，不把系统原版 `pi` 当成已经安装的 Pi Rust。
4. `Host::create`、`Host::create_chat_session` 在写入绑定前检查 Pi Rust 是否安装可用；`Host::start_runtime` 再查一次，覆盖安装状态改变或程序损坏的场景。历史读取不要求程序可用。错误区分「未安装」「当前平台不支持」「安装损坏」，不自动安装、不回退原版。

## 5. 启动、协议与历史

### 5.1 启动和进程生命周期

- `Host::start_runtime` 在获取描述符和工作目录后，为 `pi-rust` 构建专用启动参数及环境，再走现有 [`Bridge::spawn_with_env`](../../src-tauri/src/modules/agent_host/bridge.rs)。项目和临时聊天都沿用现有工作目录。直接执行托管 `pi.exe`，无命令解释器，也不把 `auth.json` 内容或密钥放到参数中。
- 命令固定加 `--mode rpc`。`PI_CODING_AGENT_DIR` 指向与原版 Pi 相同的目录，`--session-dir` 和 `PI_CODING_AGENT_SESSION_DIR` 指向托管会话目录。
- 首版以**不加载第三方代码**为前提。锁定版本时查证 `--no-extensions`、`--no-skills`、`--no-prompt-templates`、`--no-approve`、外部工具服务器禁用设置的实际作用，再锁成启动规则；确认项目级与主检出目录的资源发现也不会绕过。在此之前不启用面向用户的安装入口。扩展与项目资源限制由启动参数落实。普通工作区工具仍以当前用户权限运行。
- 复用 `opening` 互斥、运行实例标识、退出监控和 Windows 进程树清理。`commands.rs` 的 `session.create` 默认 `connect` 为真，Pi Rust 入口必须明确采用延迟连接；前端 `store.ts::openSession()` 目前对非 `pi` 自动连接，要为 `pi-rust` 明确改为只在发消息和主动查询模型时连接。不得使用仅靠视觉隐藏的方式伪装延迟启动。
- 「停止」走现有 `adapter_cancel_turn` 中止回合；关闭聊天视口只改变布局，不中止正在工作的会话。复用已有的停止代理入口断开进程；首版不做定时回收。`Bridge::close()` 目前直接进入清理路径；为 Pi Rust 的正常断开和应用退出增加**限定范围**的优雅关闭：停止继续向写线程发命令，关闭标准输入，限时等待保存和退出；超时再关进程树。不要在主机互斥锁内等待，不改变其他运行器的关闭行为；崩溃、挂起时仍可快速清理。中止不等于关闭，关闭不等于删除存档。

### 5.2 协议复用与差异处理

| 路径 | 首版实现 |
| --- | --- |
| 连上代理 | `native_pi.rs::initialize_pi` 用 `get_state` 确认就绪；通过 `get_available_models`、`get_available_thinking_levels` 获取数据，切换走 `set_model`、`set_thinking_level`。对照锁定版本核实指令、响应形状及缺省字段。模型取该进程返回值，不用原版模型列表替代。 |
| 发消息 | `commands.rs` 的会话发送入口与 `adapter.rs::adapter_execute_prompt` 复用 Pi `prompt`；保留现有请求去重、错误处理与实例校验。忙碌时拒绝再次发送，不进入队列。连接超时、进程退出或响应不明，不自动重发，不回退原版。 |
| 显示与结算 | `native_pi.rs::handle_frame` 继续处理消息和工具事件；现有 `agent_end` 关闭流式展示，`agent_settled` 结算回合。验证正常、工具异常、中止及「命令被处理但未触发模型」几个顺序；若锁定版本给出明确的 `agentInvoked: false` 或 `prompt_result`，由适配层结束相应请求，不能把所有成功响应当回合结束。消息必须只入账一次。 |
| 能力边界 | `initialize_pi` 会强制把多项能力设为真，`refresh_pi_metadata` 目前还会根据 `get_commands` 重新开放技能。Pi Rust 的最终能力取首版上限和实际能力的交集，所有刷新路径都要应用；不发布未支持的命令。`apply_pi_state` 动态推得的图片与上下文能力也要检查，不能绕过发布上限。 |
| 入口约束 | `HarnessAdapter::for_harness_id` 目前不识别 `pi-rust`；无运行实例的判断应能正确归为 Pi 协议。在 `commands.rs` 里对分叉、手动压缩、排队、技能及扩展操作检查运行器能力；尤其拦住现有分叉代码把目标写死为 `pi` 的路径。不要把原版 Pi 专属设置分支整体放宽为 `nativePi`。 |

### 5.3 会话路径和恢复

1. **新建。** 先保存 Codev 绑定，不写假历史。首次启动派生 `<sessions>/<Codev 会话标识>`，限制引擎在这个目录下持久化；在锁定版本核验 `--session-dir` 与 `--session-id` 可组合使用后，以同一 Codev 会话标识指定新会话的原生标识。若所选发布版无法同时保证目录和标识可控，阻断接入，不退回引擎的默认搜索目录。
2. **首次绑定。** `get_state` 返回 `sessionId` 和 `sessionFile` 时先验证再保存：原生标识匹配预期、路径在这条会话的目录内、磁盘已存在时规范化并拒绝越界链接；实际文件尚未生成时不认定存档丢失，也不把它标为可恢复。回合结算和退出前补抓一次。若首轮落盘后主机在保存绑定前退出，只在该会话专属目录按确定的原生标识找唯一文件，不扫描用户目录。找不到已有消息会话的落盘文件时报错，不能原地变成空会话。
3. **恢复。** 继续会话只传已验证的 `--session <确切文件路径>`，不传模糊会话标识，不用 `--continue` 找最近会话。按锁定版本检查会话头的工作目录和已绑定项目相符，避免上游按文件记录切换到其他目录。程序回报的标识或路径变了，拒绝恢复；路径被移动或破坏，保留绑定并报错。
4. **看历史。** `Host::load_history` 今天只把 `harness_id == "pi"` 送给 `history::read_pi`，其余常走 Codex 解析。把受控 `pi-rust` 绑定加入 Pi 格式的分支，同时对其路径做上面的边界校验。`native_pi.rs::apply_pi_state`、`refresh_pi`、`turn_finished` 等会读取或回写路径，也走同一校验。复用分页、消息合并和展示上限，不用 `get_entries` 一次取回整个长会话。
5. **索引。** `native_history.rs::scan` 不增加 Pi Rust 目录全量扫描；`usage.rs` 不把它冒充原版 Pi。检查 `Host::apply_native_history` 对未扫描路径的失效逻辑，确保发起原版历史刷新时不会重绑或清掉 Rust 会话。仍由 `SessionBinding` 按运行器与原生标识区分，避免原版会话和 Rust 会话同名或同工作区时合并。

## 6. 模型、登录与桌面操作

### 6.1 模型和认证的写入边界

- Pi 和 Pi Rust 直接读取 Pi 配置目录中的 `models.json`、`auth.json` 和 `settings.json`。两个设置页的「模型」使用同一个组件和 `pi.models.*` 接口。模型连通性测试沿用原版 Pi。运行中的会话在发送前按现有模型指纹逻辑检查配置变化。
- 登录使用本地桌面专用终端，凭据由上游写入共享的 `auth.json`。Pi Rust 登录期间禁止启动新的 Pi Rust 会话。
- 登录由上游执行并维护认证。以本地桌面专用入口使用 `portable-pty` 启动固定程序到登录终端，不接受前端传程序路径、工作目录或环境；给用户保留上游 `/login` 交互。关闭终端即结束该登录进程，输出不推给手机或写到普通代理日志。不使用通用项目终端拼接命令，不自行实现网页登录回调。登录期间同一配置档不要新建引擎进程；开发阶段也要查清引擎是否会协调多个进程同时刷新同一份认证。未证实以前，不开放同一个订阅账号并行的 Pi Rust 进程；使用自定义接口密钥的会话不受这个订阅并发限制。

### 6.2 主机接口、前端和授权

| 代码位置 | 开发动作 |
| --- | --- |
| `admin_commands.rs::execute_harness_and_settings_command`、[protocolOps.ts](../../src/modules/agent/protocolOps.ts) | 增加 `harness.pi_rust.status`、`harness.pi_rust.install`、`harness.pi_rust.uninstall`；统一用现有主机连接，所有这些接口先做 `require_desktop()`。安装成功置全局状态为待发布，前端从同一运行器列表收到变更，避免组件各存一份「已安装」。 |
| `src-tauri/src/lib.rs`、`src-tauri/src/modules/pty/` | 为桌面登录增加固定用途的原生命令，例如 `pi_rust_open_login`；在后端通过本机主机状态解析已安装程序，使用现有终端数据流并独立追踪生命周期。无桌面窗口的独立服务不提供登录终端，不放开远端通用系统命令。 |
| [AgentSettings.tsx](../../src/modules/agent/AgentSettings.tsx)、[AgentSettingsPanels.tsx](../../src/modules/agent/AgentSettingsPanels.tsx) | 在固定侧栏条目、面板判定和标题加 `pi-rust`，Pi Rust 的「通用」展示安装状态、版本和登录；「模型」复用原版 Pi 模型页。 |
| [AgentPane.tsx](../../src/modules/agent/AgentPane.tsx)、[AgentSidebar.tsx](../../src/modules/agent/AgentSidebar.tsx)、[store.ts](../../src/modules/agent/store.ts) | 复用项目、全局和临时聊天的新建入口，作用域是所建会话。未安装不可选，桌面能定位设置；已安装后可加入现有快捷/项目运行器选择，不改用户原有快捷列表偏好。旧会话不因安装状态被隐藏。 |
| [AgentComposer.tsx](../../src/modules/agent/AgentComposer.tsx)、[AgentTranscript.tsx](../../src/modules/agent/AgentTranscript.tsx) | 审查 `harnessId === "pi"` 的硬编码：仅将通用发送、模型、思考和消息呈现接到 Pi Rust；保持原版技能提示、扩展提示和特殊指令不变。冷历史页仍能写草稿、发首条消息；主动打开模型选择时显式连接并展示等待状态。 |
| `coordinator.rs::remote_harness`、`commands.rs`、`MobileApp.tsx` | 首版手机端仅可读已存在的 Pi Rust 会话历史，不提供新建、连接、发送、变更模型或安装。主机依据会话类型和身份拒绝这些操作，界面同步禁用，远端快照不含程序路径、配置路径、版本探测原始输出或凭据。桌面会话本身不因手机连接被改成只读。 |
| `src/lib/i18n/index.ts` | 添加安装中、未安装、不支持、凭据缺失、恢复失败等界面文案。程序名统一「Pi Rust」，不把 Rust 与原版 Pi 混称。 |

### 6.3 图标：直接使用上游 README 原件

使用 [`v0.12.40/docs/assets/pi-rust-logo.svg`](https://github.com/yannelli/pi-rust/blob/v0.12.40/docs/assets/pi-rust-logo.svg)。这是上游 README 引用的橙色原始图标，已核对上游文件路径与对象标识 `1c8b5b165a53f841b649447c6e38f3d410a1432c`。实现时将原文件复制为 `src/modules/agent/assets/pi-rust-logo.svg`，作为本地资源打包，不在线请求，不重绘、不替换原版 Pi 图标、保留原始轮廓和颜色。在 [HarnessIcon.tsx](../../src/modules/agent/HarnessIcon.tsx) 的 `resolveHarnessGlyph()` 中**先判断 `harnessId === "pi-rust"`**，再走 `kind === "nativePi"` 的原版回退；即使没有传完整描述符，存档列表也能画对。图标沿用设置、选择器、会话行和存档的现有尺寸及无障碍名称。在 [THIRD-PARTY-NOTICES.md](../../THIRD-PARTY-NOTICES.md) 记录来源、检出版本与[上游许可](https://github.com/yannelli/pi-rust/blob/v0.12.40/LICENSE)。本设计稿不提前加入产品图标文件。

## 7. 开发排期与交付门槛

| 顺序 | 工作包 | 交付门槛 |
| --- | --- | --- |
| 1 | **核对上游版本**：记录 Windows 压缩包、摘要、许可、版本输出、参数、认证和协议差异；准备不含真实用户内容的协议样本。 | 确认可按固定目录启动、不加载第三方资源、能够用受控路径恢复、可正常结束输入并退出；关键能力未核对前不锁版本。 |
| 2 | **安装与主机登记**：实现 `pi_rust_install.rs`、注册条目、状态与授权，不改现有运行器行为。 | 同名 `pi.exe` 不会误选；下载中断或校验失败不留下标记为可用的安装；手机不能触发安装。工作包可由另一人在完成第一项锁定清单后独立负责。 |
| 3 | **聊天、会话与进程**：接入现有桥、缩减首版能力、补齐恢复路径和冷启动策略。 | 一条新会话从发送到流式、工具、停止、退出、重开、续聊闭环；原版 Pi 和 Rust 的会话可并存，原版历史刷新不影响 Rust 绑定。 |
| 4 | **桌面设置、登录、图标**：接共享模型设置、运行器管理、登录终端和现有新建菜单。 | 用户从空安装开始完成配置并对话，不需手填路径或系统安装；所有设置和会话入口图标一致；安装、登录、聊天各自有明确的失败状态。可与第三项并行做界面，按已定接口联调。 |
| 5 | **人工审核和内存对比**：按下面的验收表逐项走查。 | 审核通过后才对用户展示安装入口；有同机数据前不对外宣称省内存，更不切换默认运行器。 |

### 验收表（留给获准后的开发审核，本次不执行）

| 场景 | 应看到的结果 |
| --- | --- |
| 装机及失败恢复 | 干净目录可安装；断网、摘要不匹配、程序丢失、重复点击都能恢复或重试；不碰系统 Pi、用户 `Path` 或其他 Codev 进程。 |
| 普通工作链 | 用隔离项目做一次文字回复、查看工具调用和结果、中止后发下一条；不重复消息、不把界面卡在处理中。 |
| 恢复与隔离 | 重启后从准确的存档继续，中文路径可用；同项目开原版与 Rust 会话，历史不混；文件丢失或路径越界时拒绝恢复；切换阅读历史不会唤醒代理。 |
| 配置与权限 | 两个运行器使用同一份模型和登录配置；模型与思考等级来自选中的引擎；禁用功能从界面与主机两边都不可调用；远端不能用桌面安装或登录入口。 |
| 资源回收 | 停止回合不丢存档；明确断开或退出应用后本会话进程树退出；进程清理失败时，不得通过终止其他 Codev 实例处理。 |
| 内存目标 | 同一台 Windows 机器、相同模型、匹配的历史规模、不加载外部扩展，分别记录初始空闲、恢复长会话峰值和多会话并存；统计各运行器整棵进程树的专用内存，同时单列 Codev 与 WebView2。每组至少三次，记录中位数和峰值，说明是否存在 Node.js 子进程。以长会话和多会话结果判断是否值得推广，不引用上游其他平台的数字。 |

开发检查遵循仓库 [AGENTS.md](../../AGENTS.md) 的仓库外构建缓存和进程边界。人工验收覆盖真实模型、恢复、登录和同机内存对比。

## 8. 参考与实现待核实项

- 上游：[版本发布与 Windows 资产](https://github.com/yannelli/pi-rust/releases/tag/v0.12.40)、[安装与发布来源证明](https://github.com/yannelli/pi-rust/blob/v0.12.40/crates/pi-coding-agent/docs/install.md)、[输入输出协议及中止差异](https://github.com/yannelli/pi-rust/blob/v0.12.40/crates/pi-coding-agent/docs/rpc.md)、[命令与存档工作目录](https://github.com/yannelli/pi-rust/blob/v0.12.40/crates/pi-coding-agent/docs/cli.md)、[配置与项目资源发现](https://github.com/yannelli/pi-rust/blob/v0.12.40/crates/pi-coding-agent/docs/settings.md)、[模型和登录](https://github.com/yannelli/pi-rust/blob/v0.12.40/crates/pi-coding-agent/docs/providers.md)。
- Codev：[产品边界](../../CODEV.md)。本设计沿用本目录既有的主机、统一适配层与原生历史约定。
- 锁定版本的帮助输出、源代码与协议文档都列出扩展、技能、提示词模板、主题、外部工具服务器和项目本地配置的禁用参数。用户验收仍需覆盖项目资源禁用、存档首次落盘、订阅认证并发和实际内存占用。
