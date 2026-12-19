# Windows：Codev 应用标识切换时迁移本机数据

安装版使用 `app.teague.codev`，便携版与开发审核窗口使用 `app.teague.codev.portable`。**从 1.3.0 升级时直接沿用原数据目录，不要运行迁移工具。** 使用过 `app.codev.desktop` 系列标识的版本，其独立数据不会自动合并。以下工具仅用于其他旧 `app.<名称>.codev` 目录的离线迁移。

1. 在仓库根目录使用 Python 3.10+ 运行 `python scripts/migrate-codev-profile.py`，核对列出的 `%APPDATA%` 与 `%LOCALAPPDATA%` 来源、目标。没有 `--apply` 时只预览。
2. 保存工作，等待运行中的任务结束，从托盘退出新旧安装版、便携版和开发窗口。停止任何使用这些目录的独立服务。按预览中的来源目录大小预留复制空间。
3. 新目录不存在时运行 `python scripts/migrate-codev-profile.py --apply`。若已启动过新环境，先确认其中有无新工作。确需以旧数据为准时，用 `python scripts/migrate-codev-profile.py --apply --backup-current`，工具会把已有目标移到同级 `.backup-日期时间` 目录，**不会合并两套数据**。
4. 启动新版，核对项目、记事本、设置及历史线程，特别是跨版本的 Pi Rust 会话。确认前保留旧目录及备份。若需回退，先退出新版，再使用旧程序和未修改的旧目录。

工具只在副本中修正 Codev 数据库的工作区路径、会话路径和用量游标，以及托管 Pi Rust 和审核用 Pi 存档头的 `cwd`。不替换对话正文、笔记或外部项目中的字符串。不跟随符号链接和目录联接；日志不迁移。系统文件关联、快捷方式和旧安装包不在此工具的修改范围内。
