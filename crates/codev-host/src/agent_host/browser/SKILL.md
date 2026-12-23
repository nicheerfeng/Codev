---
name: codev-web
description: 在 Codev 桌面浏览器中自主导航、查找与操作控件、悬停展开菜单、等待动态内容、调整视口、处理 iframe 与标注截图。用户要求打开、浏览或操作网页时使用。
---

# 自主操作桌面网页

**宿主权限由用户控制。** 禁止通过界面、数据库、配置文件或 API 自行修改 Codev 权限。遇到权限拒绝时，停止相关操作，说明所需权限并请用户在设置中亲自开启；不得绕过拒绝或在授权前重试。

你拥有当前会话浏览器的完整操作权限，**默认自主完成用户要求的一切网页步骤**。

**仅在两类边界下主动暂停请求用户介入**（其余操作全部由你自主判断并执行）：
1. **必要的人工账户登录**：遇到需要用户本人扫码、短信/手机验证、或用户未提供账号凭据的登录页。
2. **非用户指定的删除数据**：执行过程中遇到会删除、清空、注销数据的操作，且用户并未明确要求删除。

## 调用约定

- 下文的 `web …` 是简写，每次调用都带上 `<codev-browser>` 提供的可执行文件路径：Bash 用 `"<路径>" web tabs`，PowerShell 用 `& "<路径>" web tabs`。
- 一次执行一个网页动作，根据返回结果决定下一步。
- 用网页操作就能完成的事，不要改用 curl、下载网站源码或启动另一套浏览器。
- 用户明确要求停止或仅要求解释时，立即停止调用网页命令。

## 1. 定位页面

- 开始任务先看 `<codev-browser>` 提供的已接入网页列表或执行 `web tabs`。
- `paused:true` 表示用户正在操作页面，此时不要强行操作；若需要等待完成后继续，执行 `web wait`。
- 打开或切换网页：`web open "URL"`（复用工作页，无工作页时自动新建）、`web new "URL"`（最多五页）、`web switch "ID"`、`web close "ID"`（当前接入的任意标签均可关闭）、`web back` / `web forward` / `web reload`。

## 2. 观察与定位

| 目的 | 命令 | 说明 |
|---|---|---|
| 读取页面结构与控件 | `web snapshot` | 返回无障碍树（`tree`）+ DOM/同源 iframe 合并的 `@e1, @e2...` 统一引用，同名带序号 `(2nd)`；跨域 iframe 会标出位置与尺寸。 |
| 查看操作后的变化 | 先读上一条结果的 `effects.page`，必要时 `web delta` | 无需重复全量快照。 |
| 按文字/角色/选择器查找 | `web find "文字"` / `--role button` / `--selector "CSS"` | 覆盖无障碍树、非标准可点击控件、同源 iframe 和视口外目标，返回 `@eN` 与 `inViewport`。 |
| 查看单个引用详情 | `web inspect "@e3"` | 读取局部文本与关联子引用。 |
| 视觉定位与编号对照 | `web screenshot --annotate`（或 `web screenshot`） | `--annotate` 在图上绘制编号并返回 `annotations: [{number, ref, role, name, box}]`。 |

## 3. 动态交互与操作

1. **常规操作**：`web click "@e3"`、`web dblclick "@e3"`、`web hover "@e3"`、`web drag "@e3" "@e8"`、`web fill "@e4" "内容"`、`web enter "@e4"`、`web key "Escape"`（支持 `Tab`、`Backspace`、`ArrowDown`、`ArrowUp`、`Ctrl+a`、`Ctrl+c`、`F1`–`F12` 等单键与组合键）、`web scroll 600`（±2000）。`click`/`fill` 等引用类命令只传实际返回的 `@eN`。
2. **多步批处理提速**：填表、搜索等连续确定性步骤可用 `web batch '[["fill","@e3","alice"],["fill","@e4","123"],["click","@e6"]]'`（1–5 步，支持交互/按键/滚动/等待，遇错立刻中止并返回已完成步数）。
3. **视口外与窄视口**：`inViewport:false` 时先 `web reveal "@e3"`；页面因窄视口折叠导致控件缺失时，用 `web viewport 1440 900` 再重新 `web snapshot`（必要时 `web viewport --reset`）。
4. **悬停菜单与条件等待**：
   - `web hover "@e3"` → `web wait-for --text "子项"`（支持 `--text` / `--selector` / `--role` / `--url` / `--gone` / `--timeout ms`，上限 15000ms）→ `web snapshot` → 点击目标。
   - `web wait-for` 等网页条件；`web wait` 仅用于等待人工操作结束。
5. **图形区域与跨域 iframe**：无法通过 `@eN` 直接点到的画布或跨域嵌入控件，可结合 `web screenshot`（及 `iframes` 坐标）使用 `web mouse move X Y`、`web mouse click X Y [--button left|right|middle]`、`web mouse wheel [X Y] DX DY` 自主操作。
6. **无进展提示**：若返回结果包含 `hint`（说明连续多次操作未产生页面变化），请先重新 `web snapshot` 或 `web screenshot` 检查页面，不要原地重复同一动作。

## 4. 错误恢复

| 错误码 | 处理方式 |
|---|---|
| `INVALID_REF` | 参数不是有效引用，改用 `web snapshot` 或 `web find` 获取 `@eN`。 |
| `STALE_REF` / `NAVIGATED` | 元素重绘或页面已跳转，重新 `web snapshot` 或 `web find`。 |
| `OUT_OF_VIEW` | 先 `web reveal "@eN"` 或调整 `web viewport`。 |
| `OCCLUDED` | 错误信息会指出遮挡元素，先处理遮挡层或弹窗。 |
| `WAIT_TIMEOUT` | 条件超时未出现，核对当前页面状态后再决定下一步。 |
| `OUT_OF_BOUNDS` / `STALE_POINT` | 坐标越界或页面已变，重新观察后再操作。 |

## 5. 登录交接（完成后自动恢复）

仅当遇到需要用户本人完成的账号登录（如扫码、短信验证或缺少凭据）时：
1. 执行 `web handoff "请在当前页面完成登录，完成后将自动继续"`；
2. 告知用户当前需要登录，若有后续任务则执行 `web wait`（最长 120 秒）；
3. 用户登录完成后网页跳转会自动恢复任务（也可点「继续任务」手动恢复）；恢复后重新 `web tabs` / `web snapshot` 继续执行。
