import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  HOST_OPS,
  type HostOperation,
  type PairedDevices,
} from "@/shared/host-rpc";
import {
  copyToClipboard,
  SettingCard,
  SettingNote,
  SettingRow,
  SettingSectionHeader,
} from "@/shared/ui-primitives";
import Copy01Icon from "@hugeicons/core-free-icons/Copy01Icon";
import HelpCircleIcon from "@hugeicons/core-free-icons/HelpCircleIcon";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import Tick02Icon from "@hugeicons/core-free-icons/Tick02Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { useState } from "react";
import { toast } from "sonner";

export type RemoteBindMode = "tailscale" | "all";

export type RemoteStatus = {
  enabled: boolean;
  port?: number;
  configuredPort?: number;
  bindMode?: RemoteBindMode;
  autoStart?: boolean;
  tailscaleSso?: boolean;
  addresses?: string[];
  httpsAddresses?: string[];
  encrypted?: boolean;
  tailscaleIp?: string | null;
  serveCommand?: string;
};

export type PairingInfo = {
  nonce: string;
  code: string;
  expiresAt: number;
  addresses: string[];
  port: number;
};

export type CreatedDeviceToken = {
  deviceId: string;
  name: string;
  token: string;
};

export type RemoteConfigPatch = {
  autoStart?: boolean;
  port?: number;
  bindMode?: RemoteBindMode;
  tailscaleSso?: boolean;
};

export type { PairedDevices };

export function RemoteSettingsPanel({
  remote,
  port,
  pair,
  qr,
  address,
  devices,
  activeDevices,
  onPortChange,
  onAddressChange,
  onStartPair,
  onRefreshStatus,
  onSaveConfig,
  onCreateToken,
  onReset,
  onAct,
}: {
  remote: RemoteStatus;
  port: string;
  pair: PairingInfo | null;
  qr: string;
  address: string;
  devices: PairedDevices;
  activeDevices: PairedDevices["devices"];
  onPortChange: (port: string) => void;
  onAddressChange: (address: string) => void;
  onStartPair: () => void;
  onRefreshStatus: () => void;
  onSaveConfig: (patch: RemoteConfigPatch) => Promise<boolean>;
  onCreateToken: (deviceName: string) => Promise<CreatedDeviceToken | null>;
  onReset: () => void;
  onAct: (
    op: HostOperation,
    payload?: Record<string, unknown>,
  ) => Promise<unknown>;
}) {
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [tokenDialogOpen, setTokenDialogOpen] = useState(false);
  const [tokenDeviceName, setTokenDeviceName] = useState("新设备");
  const [issuedToken, setIssuedToken] = useState<CreatedDeviceToken | null>(
    null,
  );
  const [creatingToken, setCreatingToken] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const tsIp = remote.tailscaleIp ?? null;
  const bindMode: RemoteBindMode =
    remote.bindMode === "all" ? "all" : "tailscale";
  const autoStart = Boolean(remote.autoStart);
  const tailscaleSso = Boolean(remote.tailscaleSso);
  const displayPort = remote.configuredPort ?? (port || "7331");

  const copyValue = (key: string, text: string, label: string) => {
    void copyToClipboard(text);
    setCopiedKey(key);
    toast.success(`已复制${label}`);
    window.setTimeout(() => {
      setCopiedKey((current) => (current === key ? null : current));
    }, 1500);
  };

  const addressLabel = (url: string) => {
    if (url.startsWith("https://")) return "Tailscale HTTPS";
    if (tsIp && url.includes(tsIp)) return "Tailscale";
    if (url.includes("127.0.0.1")) return "本机";
    return "局域网";
  };

  const handleGenerateToken = async () => {
    const trimmed = tokenDeviceName.trim();
    if (!trimmed || creatingToken) return;
    setCreatingToken(true);
    try {
      const created = await onCreateToken(trimmed);
      if (created) setIssuedToken(created);
    } finally {
      setCreatingToken(false);
    }
  };

  const pairLink =
    pair && address
      ? `${address.replace(/\/$/, "")}/mobile.html#nonce=${encodeURIComponent(pair.nonce)}`
      : "";

  return (
    <section className="space-y-4">
      <SettingSectionHeader
        title="远程连接"
        description="允许手机或其他设备通过 Tailscale 或局域网访问本机 Agent。"
        actions={
          <div className="flex items-center gap-1.5">
            {remote.enabled && (
              <Button
                size="sm"
                variant="outline"
                title="立即踢掉所有在线远端连接并使浏览器会话 Cookie 失效"
                onClick={() =>
                  void onAct(HOST_OPS.hostRemoteDisconnectAll, {}).then(() => {
                    toast.success("已断开全部在线远端会话");
                  })
                }
              >
                一键断开全部远端
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={onReset}>
            清空配置
          </Button>
          </div>
        }
      />

      <Dialog
        open={tokenDialogOpen}
        onOpenChange={(nextOpen) => {
          setTokenDialogOpen(nextOpen);
          if (!nextOpen) {
            setIssuedToken(null);
            setTokenDeviceName("新设备");
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogTitle className="text-sm font-semibold">
            颁发设备令牌
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            签发一个长期访问令牌，可在下方已配对设备列表中随时撤销或调整权限。
          </DialogDescription>
          {issuedToken ? (
            <div className="space-y-3 pt-1">
              <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 p-2.5 text-[11px] text-amber-700 dark:text-amber-300">
                令牌仅显示一次，请立即复制并在目标设备的「使用访问令牌直连」中粘贴。
              </div>
              <div className="space-y-1.5">
                <span className="text-[11px] text-muted-foreground">
                  设备：{issuedToken.name}
                </span>
                <div className="flex items-center gap-2">
                  <Input
                    readOnly
                    value={issuedToken.token}
                    className="font-mono text-xs"
                  />
                  <Button
                    type="button"
                    size="sm"
                    onClick={() =>
                      copyValue("issued-token", issuedToken.token, "访问令牌")
                    }
                  >
                    <HugeiconsIcon
                      icon={
                        copiedKey === "issued-token" ? Tick02Icon : Copy01Icon
                      }
                      size={14}
                    />
                    <span>
                      {copiedKey === "issued-token" ? "已复制" : "复制"}
                    </span>
                  </Button>
                </div>
              </div>
              <div className="flex justify-end">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setTokenDialogOpen(false)}
                >
                  完成
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-3 pt-1">
              <label
                htmlFor="remote-token-device-name"
                className="flex flex-col gap-1.5 text-xs"
              >
                <span className="text-muted-foreground">设备名称</span>
                <Input
                  id="remote-token-device-name"
                  value={tokenDeviceName}
                  maxLength={80}
                  onChange={(e) => setTokenDeviceName(e.target.value)}
                  placeholder="例如：笔记本 / 平板"
                />
              </label>
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setTokenDialogOpen(false)}
                >
                  取消
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={!tokenDeviceName.trim() || creatingToken}
                  onClick={() => void handleGenerateToken()}
                >
                  {creatingToken ? "生成中…" : "生成令牌"}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <SettingCard>
        <SettingRow
          htmlFor="agent-remote-switch"
          title={
            <span className="inline-flex flex-wrap items-center gap-2">
              <span>允许远程连接</span>
              <span className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-background/80 px-2 py-0.5 text-[10px] font-normal text-muted-foreground">
                <span
                  className={
                    tsIp
                      ? "size-1.5 rounded-full bg-emerald-500"
                      : "size-1.5 rounded-full bg-muted-foreground/50"
                  }
                />
                {tsIp ? `Tailscale · ${tsIp}` : "Tailscale 未连接"}
              </span>
            </span>
          }
          description="开启后开放远端访问入口，退出应用时自动停止。"
          control={
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-xs text-muted-foreground"
                title="刷新 Tailscale 与服务状态"
                aria-label="刷新远程连接状态"
                onClick={onRefreshStatus}
              >
                <HugeiconsIcon icon={Refresh01Icon} size={13} />
              </Button>
              <Switch
                id="agent-remote-switch"
                checked={remote.enabled}
                onCheckedChange={(enabled) =>
                  void onAct(
                    enabled
                      ? HOST_OPS.hostRemoteEnable
                      : HOST_OPS.hostRemoteDisable,
                    enabled
                      ? {
                          port: Number(port) || 7331,
                          bindMode,
                        }
                      : {},
                  )
                }
              />
            </div>
          }
        />

        {remote.enabled && (
          <SettingRow
            title="访问入口"
            description={
              <span className="inline-flex items-center gap-1">
                <span>
                  在目标设备打开下方地址，可通过配对码或独立令牌接入。
                </span>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      className="inline-flex size-4 shrink-0 items-center justify-center rounded-full text-muted-foreground/80 transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                      aria-label="查看配对码与令牌的区别"
                    >
                      <HugeiconsIcon icon={HelpCircleIcon} size={13} />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent
                    side="top"
                    sideOffset={6}
                    className="max-w-72 flex-col items-start gap-1.5 whitespace-pre-wrap break-words py-2 text-[11px] leading-relaxed"
                  >
                    <div>
                      <strong className="font-medium">生成配对码：</strong>
                      生成 5 分钟有效的一次性 6 位码与二维码；目标设备提交后需在本机点「允许」二次确认，适合手机扫码或临时连接。
                    </div>
                    <div>
                      <strong className="font-medium">颁发令牌：</strong>
                      直接生成长期访问令牌，粘贴即可免确认直连，适合固定设备或无法扫码的浏览器；两者均可随时撤销。
                    </div>
                  </TooltipContent>
                </Tooltip>
              </span>
            }
            control={
              <div className="flex flex-wrap items-center gap-1.5">
                <Button variant="outline" size="sm" onClick={onStartPair}>
                  生成配对码
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setTokenDialogOpen(true)}
                >
                  颁发令牌
                </Button>
              </div>
            }
          >
            <div className="flex flex-wrap gap-2">
              {remote.addresses?.map((url) => {
                const fullUrl = `${url}/mobile.html`;
                const key = `addr:${fullUrl}`;
                const copied = copiedKey === key;
                return (
                  <div
                    key={url}
                    className="inline-flex items-center gap-1.5 rounded-md border border-border/70 bg-background/80 px-2 py-1 text-[11px]"
                  >
                    <span className="text-[10px] text-muted-foreground">
                      {addressLabel(url)}
                    </span>
                    <code className="font-mono text-foreground">{fullUrl}</code>
                    <button
                      type="button"
                      className="inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
                      title="复制访问地址"
                      aria-label={`复制 ${fullUrl}`}
                      onClick={() => copyValue(key, fullUrl, "访问地址")}
                    >
                      <HugeiconsIcon
                        icon={copied ? Tick02Icon : Copy01Icon}
                        size={12}
                      />
                    </button>
                  </div>
                );
              })}
            </div>
            {remote.serveCommand && (!remote.httpsAddresses || remote.httpsAddresses.length === 0) && (
              <div className="mt-2 flex flex-wrap items-center gap-2 rounded-md border border-border/60 bg-muted/40 px-2.5 py-1.5 text-[11px] text-muted-foreground">
                <span>启用 HTTPS（解锁剪贴板/语音/PWA）：</span>
                <code className="font-mono text-foreground">{remote.serveCommand}</code>
                <button
                  type="button"
                  className="inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
                  title="复制 Tailscale Serve 命令"
                  onClick={() =>
                    copyValue("serve-cmd", remote.serveCommand ?? "", "HTTPS 配置命令")
                  }
                >
                  <HugeiconsIcon
                    icon={copiedKey === "serve-cmd" ? Tick02Icon : Copy01Icon}
                    size={12}
                  />
                </button>
              </div>
            )}
          </SettingRow>
        )}

        <SettingRow
          htmlFor="agent-remote-ts-sso"
          title="同 Tailscale 账号免配对直连"
          description="登录同一 Tailscale 账号的其他设备可直接连接，无需扫码或输入配对码。"
          control={
            <Switch
              id="agent-remote-ts-sso"
              checked={tailscaleSso}
              onCheckedChange={(checked) =>
                void onSaveConfig({ tailscaleSso: checked })
              }
            />
          }
        />

        <SettingRow
          title="高级选项"
          description={`${bindMode === "all" ? "所有网卡" : "仅 Tailscale 与本机"} · 端口 ${displayPort}${autoStart ? " · 启动时自启" : ""}`}
          control={
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs text-muted-foreground"
              aria-expanded={advancedOpen}
              onClick={() => setAdvancedOpen((prev) => !prev)}
            >
              {advancedOpen ? "收起" : "展开"}
            </Button>
          }
        >
          {advancedOpen && (
            <div className="divide-y divide-border/50 rounded-lg border border-border/60 bg-background/50">
              <SettingRow
                htmlFor="agent-remote-autostart"
                title="启动时自动开启"
                description="应用启动后按当前端口与监听范围自动恢复远程服务。"
                control={
                  <Switch
                    id="agent-remote-autostart"
                    checked={autoStart}
                    onCheckedChange={(checked) =>
                      void onSaveConfig({ autoStart: checked })
                    }
                  />
                }
              />
              <SettingRow
                title="监听范围"
                description="默认仅绑定 Tailscale 与本机回环地址，减少局域网暴露。"
                control={
                  <Select
                    value={bindMode}
                    onValueChange={(value) => {
                      if (value === "tailscale" || value === "all") {
                        void onSaveConfig({ bindMode: value });
                      }
                    }}
                  >
                    <SelectTrigger
                      size="sm"
                      className="w-52"
                      aria-label="远程服务监听范围"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="tailscale">
                        仅 Tailscale 与本机（推荐）
                      </SelectItem>
                      <SelectItem value="all">
                        所有网络接口 (0.0.0.0)
                      </SelectItem>
                    </SelectContent>
                  </Select>
                }
              />
              <SettingRow
                htmlFor="agent-remote-port"
                title="监听端口"
                description={
                  remote.enabled
                    ? "远程服务运行中，关闭后可修改端口。"
                    : "开启远程连接后将绑定此端口。"
                }
                control={
                  <Input
                    id="agent-remote-port"
                    type="number"
                    min={1}
                    max={65535}
                    disabled={remote.enabled}
                    value={port}
                    onChange={(e) => onPortChange(e.target.value)}
                    onBlur={() => {
                      const parsed = Number(port);
                      if (
                        !remote.enabled &&
                        Number.isInteger(parsed) &&
                        parsed >= 1 &&
                        parsed <= 65535 &&
                        parsed !== remote.configuredPort
                      ) {
                        void onSaveConfig({ port: parsed });
                      }
                    }}
                    className="h-8 w-24"
                  />
                }
              />
            </div>
          )}
        </SettingRow>
      </SettingCard>

      {remote.enabled && bindMode === "all" && !tsIp && (
        <SettingNote tone="warning">
          当前监听所有网络接口 (0.0.0.0) 且未检测到
          Tailscale，请勿将本机端口直接暴露在公网。
        </SettingNote>
      )}

      {remote.enabled && pair && (
        <SettingCard>
          <div className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center">
            {qr && (
              <div className="shrink-0 overflow-hidden rounded-lg border border-border bg-white p-1.5">
                <img
                  src={qr}
                  alt="用手机扫描连接二维码"
                  width={156}
                  height={156}
                />
              </div>
            )}
            <div className="min-w-0 flex-1 space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] text-muted-foreground">
                  配对验证码
                </span>
                <strong className="agent-pair-code text-foreground">
                  {pair.code}
                </strong>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-6 px-2 text-[11px]"
                  onClick={() => copyValue("pair-code", pair.code, "配对码")}
                >
                  <HugeiconsIcon
                    icon={copiedKey === "pair-code" ? Tick02Icon : Copy01Icon}
                    size={12}
                  />
                  <span>{copiedKey === "pair-code" ? "已复制" : "复制"}</span>
                </Button>
                {pairLink && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-6 px-2 text-[11px]"
                    onClick={() =>
                      copyValue("pair-link", pairLink, "配对链接")
                    }
                  >
                    <HugeiconsIcon
                      icon={copiedKey === "pair-link" ? Tick02Icon : Copy01Icon}
                      size={12}
                    />
                    <span>
                      {copiedKey === "pair-link" ? "已复制" : "复制链接"}
                    </span>
                  </Button>
                )}
              </div>
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                在目标设备输入 6 位验证码或直接扫码连接，有效期至{" "}
                {new Date(pair.expiresAt * 1000).toLocaleTimeString()}。
              </p>
              <label
                htmlFor="agent-pair-address"
                className="flex flex-col gap-1 text-[11px] text-muted-foreground"
              >
                <span>连接地址</span>
                <Input
                  id="agent-pair-address"
                  value={address}
                  onChange={(e) => onAddressChange(e.target.value)}
                  placeholder="http://100.x.x.x:7331"
                  aria-label="连接地址"
                />
              </label>
            </div>
          </div>
        </SettingCard>
      )}

      {devices.pending.length > 0 && (
        <div className="space-y-2.5">
          <SettingSectionHeader
            title="待批准连接"
            count={devices.pending.length}
          />
          <SettingCard>
            {devices.pending.map((device) => (
              <SettingRow
                key={device.id}
                title={`${device.name} 请求连接`}
                control={
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      onClick={() =>
                        void onAct(HOST_OPS.hostDeviceApprove, {
                          id: device.id,
                        })
                      }
                    >
                      允许
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        void onAct(HOST_OPS.hostDeviceDeny, { id: device.id })
                      }
                    >
                      拒绝
                    </Button>
                  </div>
                }
              />
            ))}
          </SettingCard>
        </div>
      )}

      <div className="space-y-2.5">
        <SettingSectionHeader title="已配对设备" count={activeDevices.length} />
        {activeDevices.length > 0 ? (
          <SettingCard>
            {activeDevices.map((device) => {
              const isReadOnly =
                devices?.remoteReadOnlyDevices?.includes(device.id) ?? false;
              return (
                <SettingRow
                  key={device.id}
                  title={device.name}
                  description={`配对时间：${new Date(
                    device.pairedAt * 1000,
                  ).toLocaleString()}`}
                  control={
                    <div className="flex items-center gap-2">
                      <Button
                        variant={isReadOnly ? "outline" : "default"}
                        size="sm"
                        title={
                          isReadOnly
                            ? "点击恢复完整读写权限"
                            : "点击切换为仅只读模式"
                        }
                        onClick={() =>
                          void onAct(HOST_OPS.hostDeviceWrite, {
                            id: device.id,
                            enabled: isReadOnly,
                          })
                        }
                      >
                        {isReadOnly ? "仅只读" : "完整读写"}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          void onAct(HOST_OPS.hostDeviceRevoke, {
                            id: device.id,
                          })
                        }
                      >
                        撤销
                      </Button>
                    </div>
                  }
                />
              );
            })}
          </SettingCard>
        ) : (
          <SettingNote>暂无已配对设备。</SettingNote>
        )}
      </div>
    </section>
  );
}
