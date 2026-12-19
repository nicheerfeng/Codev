# Codev 桌面网页操作执行计划与续做记录

本表是执行断点，不是发布说明。工作台仍用 Windows 原生子 WebView2、Host 许可和现有本机 CLI；[协作边界](agent-browser-collaboration.md)不变。不引入第二浏览器、另一套输入通道、远端控制、模型专用分支或生产环境测试面板。示例、测试、文档只用自造页面与虚构数据。

## 中断恢复规则

1. 先读 `AGENTS.md`、`CODEV.md`、本页末尾，查 `git status` 与实际源码。基线为 `Twork-rebuild` 的 `b44d75a` 加既有未提交改动；不要重置工作区。阶段完成或阻塞时回写本页，不按行数/文件名判断能力。
2. 沿 `crates/codev-host/src/agent_host/browser/{dispatch,collaboration}.rs` → `src-tauri/src/modules/browser/` → CLI 真实回执逐项对照。只增加固定操作，不暴露任意脚本或原始 CDP。复用 workingTab、gate、Permit、审批、动作编号；用户查看和授权分开。
3. 每项分别记 **实现、自动验证、Windows 实机**。编译、进程存在、隐藏页 mock 都不证明画出了指针。没有实测写“待验”，失败写清复现与下个动作。优先完成首个可验收场景，再推进依赖项。

## 顺序与验收

| 编号 | 需要落地的能力 | 判定标准 |
| --- | --- | --- |
| P0.1 | 独立虚拟指针 | 原生透明、穿透、不抢焦点，局限在可见工作页；连续移动、悬停、按压、滚动反馈可见。隐藏/切页/交还/撤销及时消失；降级有诊断。 |
| P0.2 | 真实输入 | CDP 移动先于按下；悬停引起重排后复核；真实滚轮、双击、按下拖动释放。取消/异常不遗留按下状态，不动系统鼠标。 |
| P1.1 | 无障碍树、非标准控件 | 主文档 AX 名称/角色和 DOM 补充候选按节点去重；不输出私密字段值；同名、纯图标、自定义控件有区分。 |
| P1.2 | 文字、角色、选择器 | 同一套引用可查找/检查/滚入/操作；隐藏、失效、跨页、遮挡不能误点；同名不自动选首项。 |
| P2.1 | 动态等待、悬停 | 真实悬停展开菜单，延迟出现的目标可等待；页面条件与人工交还分开，有界且可撤销。 |
| P2.2 | 失败恢复 | 区分未派发、可能已派发和已观察到变化；可安全复核，不对不确定写入重放，审批不能跨目标生效。 |
| P3.1 | 视口、标注截图 | 可调与恢复；图片、编号、引用对应同一观察；CSS 像素和实际显示缩放对齐；手动接管恢复。 |
| P3.2 | 受控坐标输入 | 移动、点击、滚轮可用；过期画面或越界拒绝；敏感、未知目标不能用坐标绕过保护。 |

## 最小核验路径

- 确定性：用本地通用页面覆盖悬停 → 延迟菜单 → 点击、嵌套滚动、同名、遮挡、重绘、拖动、缩放、未确认提交与中途接管。先验证输入与回执，再判断模型选择；不使用客户日志或账号。
- 专项测试按变更选取，Rust 串行走 `pnpm cargo ...` 仓库外缓存。审核只用 `pnpm tauri dev --config src-tauri/tauri.portable.conf.json`，复用已有开发窗口，不碰安装版。
- 真实可见页看指针与命中位置，切回编辑器查焦点、窗口恢复和隐藏页；模型端另核对无需截图的操作与失败时停止。未验证不得标为通过。收尾同步 `SKILL.md`、架构说明、用户指南。不开发布流程。

## 断点

- **2026-12-18 接续完成全部 P0–P3 底层实现与自动化测试，进入 Windows 实机审核阶段**：
  - **P0.1（独立虚拟指针）**：`src-tauri/src/modules/browser/pointer.rs` 改为 Owned Transparent Popup Overlay（`WS_POPUP | WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW` + `ClientToScreen`），避免侵入 Wry `WRY_WEBVIEW` 的 `GW_CHILD` 焦点链并确保稳压 WebView2 DirectComposition 画面之上；支持 Move/Hover/Pressed/Scroll 四种视觉态、降级诊断而非硬阻断，并在窗口移动/最小化/切页/隐藏/关闭/接管时立即隐藏。
  - **P0.2（真实输入）**：`src-tauri/src/modules/browser/input.rs` 统一走 `present_point` + CDP `mouseMoved` → 悬停后几何复核 → `mousePressed`/`mouseReleased`/`mouseWheel`、`dblclick`、`drag` 及 `HeldButton` 取消保护。
  - **P1.1 & P1.2（无障碍树 + DOM 补充 + 统一引用 + 选择器）**：新增 `src-tauri/src/modules/browser/snapshot.rs`，通过 `Accessibility.getFullAXTree` + DOM fallback 按 `backendDOMNodeId` 去重生成统一 `@eN` 引用，同名自动标序，支持节点脱落后的唯一 AX 恢复，支持 `web find "文字" [--role R] [--selector CSS]`。
  - **P2.1 & P2.2（条件等待 + 悬停 + 失败恢复）**：新增 `src-tauri/src/modules/browser/actions.rs`，支持 `web wait-for --text/--selector/--role/--url [--gone] [--timeout ms]`（与等待人工的 `web wait` 分离）；`observation.js` 返回具体遮挡元素（`OCCLUDED`）、`NAVIGATED`、`STALE_REF`、`OUT_OF_VIEW`、`WAIT_TIMEOUT`、`OUT_OF_BOUNDS`、`STALE_POINT`。
  - **P3.1 & P3.2（视口 + 编号截图 + 受控坐标）**：`web viewport W H` / `--reset`（切页/暂停/结束自动恢复）、`web screenshot --annotate`（基于同一套 `@eN` 索引绘制防重叠编号角标并返回 `annotations`）、`web mouse move/click/wheel`（绑定当前视口与页面上下文，点击仍走策略审批与私密字段保护）。
  - **自动化验证**：`pnpm cargo check --workspace --tests`（0 warning）、`pnpm cargo test -p codev-host agent_host::browser::tests`（3/3 通过）、`pnpm vitest run src/shared/host-rpc/browser.test.ts`（8/8 通过）、`pnpm contracts:check`、`pnpm check-boundaries`、`tsc --noEmit` 全部通过。
  - **待验（Windows 实机）**：正在启动 `pnpm tauri dev --config src-tauri/tauri.portable.conf.json` 进行实机肉眼验收。
