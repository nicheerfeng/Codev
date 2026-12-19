# 桌面更新清单

`pnpm update:manifest <产物目录>` 在已有的 Windows x64 安装包旁生成 `latest.json` 和 `SHA256SUMS.txt`。在专用空目录中放入本次发布的 `Codev-<版本>-Windows-x64-Setup.exe` 及可选的同版便携包等。不要包含其他版本。版本以 `src-tauri/tauri.conf.json` 为准。没有有效签名时停止发布。

- 发布端用 Ed25519 对 UTF-8 `payload` 原文签名，客户端先验证签名，再通过清单里的文件名、长度与 SHA-256 核验安装包。它不是 Windows Authenticode。旧版客户端继续使用 GitHub 附件摘要或 SHA256SUMS。
- 本机签名密钥由当前 Windows 用户的 DPAPI 保护，位于 `%LOCALAPPDATA%\CodevReleaseKeys\update-ed25519.dpapi`，不在仓库或 Codev 安装目录。此文件单独复制到其他机器不能直接使用。更换机器前须安全备份签名身份；不要重新生成，否则在用客户端不会信任新密钥。CI 只通过受保护的 `CODEV_UPDATE_KEY_BASE64` 注入同一 PKCS#8 DER 私钥。不要把私钥、环境变量值或未审核的对外文案写入日志或仓库。
- 本地与 CI 都应在正式发布前执行生成脚本、验证文件，并将所有安装产物、清单、兼容校验文件一起上传。核实 Release 中各文件与本地产物一致后，把同一份 `latest.json` 同步到独立的 `update-channel` 分支根目录，保持字节一致。不要使用自动转换换行的上传方式。主地址与备用地址都由 GitHub 托管，安装包仍从固定仓库的版本路径下载。
- Windows 以 `NO_PROXY` 域名排除规则、显式 HTTPS/ALL/HTTP 代理、WinHTTP 自动代理顺序选择网络路径。每次重定向都重新判定，并限制为受信任的 HTTPS 主机。代理鉴权错误不会改走直连。
- 不要依赖同版本替换向已经安装的用户推送更新。旧版程序如果检查更新受限，需从 Release 下载新版安装包，直接覆盖安装。
