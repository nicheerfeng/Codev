import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import {
  HOST_OPS,
  type HostOperation,
  type PairedDevices,
} from "@/shared/host-rpc";
import {
  copyToClipboard,
  SettingCard,
  SettingDisclosure,
  SettingNote,
  SettingNumberInput,
  SettingRow,
  SettingSectionHeader,
  SettingSelect,
} from "@/shared/ui-primitives";
import Copy01Icon from "@hugeicons/core-free-icons/Copy01Icon";
import Delete02Icon from "@hugeicons/core-free-icons/Delete02Icon";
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
  tailscaleIp?: string | null;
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
  const tailscaleSso = remote.tailscaleSso ?? true;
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
    <section className="space-y-3">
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
        <DialogContent draggable className="sm:max-w-md">
          <DialogTitle
            data-dialog-drag-handle=""
            className="cursor-grab text-sm font-semibold select-none active:cursor-grabbing"
          >
            颁发设备令牌
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            生成长期令牌，可随时在设备列表撤销
          </DialogDescription>
          {issuedToken ? (
            <div className="space-y-3 pt-1">
              <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 p-2.5 text-[11px] text-amber-700 dark:text-amber-300">
                令牌仅显示一次，请立即复制并在目标设备的「使用访问令牌直连」中粘贴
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
            <span className="inline-flex flex-wrap items-center gap-2.5">
              <span>允许远程连接</span>
              <span className="inline-flex items-center gap-1.5 text-[11px] font-normal text-muted-foreground/80">
                <span
                  aria-hidden="true"
                  className={cn(
                    "size-1.5 shrink-0 rounded-full",
                    tsIp ? "bg-emerald-500/80" : "bg-muted-foreground/40",
                  )}
                />
                {tsIp ? `Tailscale · ${tsIp}` : "Tailscale 未连接"}
              </span>
            </span>
          }
          control={
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                className="text-muted-foreground"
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
            info={
              <div className="space-y-1">
                <div>
                  <strong className="font-medium">配对码：</strong>
                  5 分钟一次性 6 位码与二维码，需本机点「允许」确认，适合临时扫码
                </div>
                <div>
                  <strong className="font-medium">令牌：</strong>
                  长期访问令牌，免确认直连，适合固定设备；两者均可随时撤销
                </div>
              </div>
            }
            control={
              <div className="flex flex-wrap items-center gap-1.5">
                <Button variant="outline" size="xs" onClick={onStartPair}>
                  生成配对码
                </Button>
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => setTokenDialogOpen(true)}
                >
                  颁发令牌
                </Button>
              </div>
            }
          >
            <div
              className={cn(
                "grid gap-2",
                (remote.addresses?.length ?? 0) > 1
                  ? "grid-cols-1 sm:grid-cols-2"
                  : "grid-cols-1",
              )}
            >
              {remote.addresses?.map((url) => {
                const fullUrl = `${url}/mobile.html`;
                const key = `addr:${fullUrl}`;
                const copied = copiedKey === key;
                return (
                  <div
                    key={url}
                    className="flex min-w-0 items-center gap-1.5 rounded-md border border-border/55 bg-background/70 px-2 py-1 text-[11px]"
                  >
                    <span className="shrink-0 text-[11px] text-muted-foreground">
                      {addressLabel(url)}
                    </span>
                    <code
                      title={fullUrl}
                      className="min-w-0 flex-1 truncate font-mono text-foreground"
                    >
                      {fullUrl}
                    </code>
                    <button
                      type="button"
                      className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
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

          </SettingRow>
        )}
      </SettingCard>

      <SettingDisclosure
        title="自定义远程连接"
        summary={`${bindMode === "all" ? "所有网卡" : "仅 Tailscale"} · 端口 ${displayPort}${autoStart ? " · 自启" : ""}`}
      >
        <SettingRow
          htmlFor="agent-remote-ts-sso"
          title="同 Tailscale 账号免配对直连"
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
          htmlFor="agent-remote-autostart"
          title="启动时自动开启"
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
          control={
            <SettingSelect
              value={bindMode}
              width="wide"
              ariaLabel="远程服务监听范围"
              onValueChange={(value) => {
                if (value === "tailscale" || value === "all") {
                  void onSaveConfig({ bindMode: value });
                }
              }}
              options={[
                { value: "tailscale", label: "仅 Tailscale 与本机（推荐）" },
                { value: "all", label: "所有网络接口 (0.0.0.0)" },
              ]}
            />
          }
        />
        <SettingRow
          htmlFor="agent-remote-port"
          title="监听端口"
          info={remote.enabled ? "关闭服务后可修改" : undefined}
          control={
            <SettingNumberInput
              id="agent-remote-port"
              width="default"
              integer
              min={1}
              max={65535}
              disabled={remote.enabled}
              value={Number(port) || 7331}
              onChange={(parsed) => {
                onPortChange(String(parsed));
                if (!remote.enabled && parsed !== remote.configuredPort) {
                  void onSaveConfig({ port: parsed });
                }
              }}
            />
          }
        />
        <SettingRow
          title="清空远程配置"
          info="停止服务并清空所有已配对设备与配置"
          control={
            <Button
              type="button"
              size="xs"
              variant="outline"
              className="text-destructive hover:text-destructive"
              onClick={onReset}
            >
              清空配置
            </Button>
          }
        />
      </SettingDisclosure>

      {remote.enabled && bindMode === "all" && !tsIp && (
        <SettingNote tone="warning">
          当前监听所有网络接口 (0.0.0.0) 且未检测到
          Tailscale，请勿将本机端口直接暴露在公网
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
                  size="xs"
                  variant="outline"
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
                    size="xs"
                    variant="outline"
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
                {new Date(pair.expiresAt * 1000).toLocaleTimeString()}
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

      {(activeDevices.length > 0 || remote.enabled) && (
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
                    description={new Date(device.pairedAt * 1000).toLocaleString()}
                    control={
                      <div className="flex items-center gap-1.5">
                        <SettingSelect<"rw" | "ro">
                          width="default"
                          ariaLabel={`${device.name} 权限`}
                          value={isReadOnly ? "ro" : "rw"}
                          onValueChange={(next) =>
                            void onAct(HOST_OPS.hostDeviceWrite, {
                              id: device.id,
                              enabled: next === "rw",
                            })
                          }
                          options={[
                            { value: "rw", label: "完整读写" },
                            { value: "ro", label: "仅只读" },
                          ]}
                        />
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          title="撤销设备"
                          aria-label={`撤销 ${device.name}`}
                          className="text-muted-foreground hover:text-destructive"
                          onClick={() =>
                            void onAct(HOST_OPS.hostDeviceRevoke, {
                              id: device.id,
                            })
                          }
                        >
                          <HugeiconsIcon icon={Delete02Icon} size={12} />
                        </Button>
                      </div>
                    }
                  />
                );
              })}
            </SettingCard>
          ) : (
            <SettingNote>暂无已配对设备</SettingNote>
          )}
        </div>
      )}
    </section>
  );
}
