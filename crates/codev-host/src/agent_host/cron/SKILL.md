# Codev 定时任务（`codev cron`）

用于在对话中按需创建、查询、暂停、恢复、立即触发或删除定时任务与提醒。底层与未来心跳共享 `schedules` 表，但 Cron 策略独立（最小间隔 1 分钟，默认 `misfire=skip`、`overlap=skip`）。

## 命令一览

- 查看全部任务（默认只看运行中）：
  `codev cron list [--all] [--workspace <workspaceId>]`
- 创建一次性提醒 / 周期任务 / Cron 任务：
  `codev cron add --title "<标题>" --payload "<执行指令或提醒内容>" (--at <时间> | --every <间隔> | --cron "<分 时 日 月 周>") [--target inbox|session|bot] [--target-id <id>] [--tz local|UTC|+08:00] [--misfire skip|fire_once] [--overlap skip|queue] [--max-runs <N>]`
- 暂停 / 恢复 / 立即执行 / 删除：
  `codev cron pause <id>`
  `codev cron resume <id>`
  `codev cron run <id>`
  `codev cron delete <id>`

## 时间格式

- `--at`：相对时间（`+30m`、`+2h`、`+1d`）、本地时间（`"2026-12-25 09:30"`）、RFC3339（`"2026-12-25T09:30:00+08:00"` / `Z`），或 Unix 毫秒时间戳。
- `--every`：周期间隔（如 `1m`、`15m`、`2h`、`1d`），Cron 最小支持 `1m`。
- `--cron`：标准 5 段表达式（`分 时 日 月 周`），支持 `*`、`*/n`、`a`、`a-b`、逗号列表，周日支持 `0` 或 `7`。默认时区 `local`。

## 目标与权限边界

- `--target inbox`：到期直接投递提醒卡到人类 Freedom 信息箱（适合纯提醒，不消耗模型回合）。
- `--target session`：到期向指定线程发送消息（带 `<codev-cron .../>` 标记）；默认仅可指向当前调用线程。
- `--target bot`：按 `actor_id` 绑定 Bot（轮换对话不会失效）；普通 Bot 仅可指向自身，总管家可指向任意已绑定 Bot。
