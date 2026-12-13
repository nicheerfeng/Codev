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
  encrypted?: boolean;
  tailscaleIp?: string | null;
  tailscaleAccount?: string | null;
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
  const [guideOpen, setGuideOpen] = useState(false);
  const [tokenDialogOpen, setTokenDialogOpen] = useState(false);
  const [tokenDeviceName, setTokenDeviceName] = useState("另一台电脑");
  const [issuedToken, setIssuedToken] = useState<CreatedDeviceToken | null>(
    null,
  );
  const [creatingToken, setCreatingToken] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const tsIp = remote.tailscaleIp ?? null;
  const tsAccount = remote.tailscaleAccount ?? null;
  const bindMode: RemoteBindMode =
    remote.bindMode === "all" ? "all" : "tailscale";
  const autoStart = Boolean(remote.autoStart);
  const tailscaleSso = Boolean(remote.tailscaleSso);

  const copyValue = (key: string, text: string, label: string) => {
    void copyToClipboard(text);
    setCopiedKey(key);
    toast.success(`已复制${label}`);
    window.setTimeout(() => {
      setCopiedKey((current) => (current === key ? null : current));
    }, 1500);
  };

  const addressLabel = (url: string) => {
    if (tsIp && url.includes(tsIp)) return "Tailscale 加密入口";
    if (url.includes("127.0.0.1")) return "本机预览";
    return "局域网入口";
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
        title="手机与远程连接服务"
        description="通过 Tailscale 加密通道连接手机或其他电脑上的浏览器/应用台。"
        actions={
          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              variant="outline"
              onClick={() => setGuideOpen(true)}
            >
              使用说明
            </Button>
            <Button size="sm" variant="outline" onClick={onReset}>
              清空配置
            </Button>
          </div>
        }
      />

      <Dialog open={guideOpen} onOpenChange={setGuideOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogTitle className="text-sm font-semibold">
            远程连接使用说明
          </DialogTitle>
          <DialogDescription className="sr-only">
            如何通过 Tailscale 或局域网连接手机与另一台电脑到 Codev
          </DialogDescription>
          <div className="space-y-3 text-xs leading-relaxed text-muted-foreground">
            <div className="space-y-1">
              <h4 className="font-medium text-foreground">
                1. 同 Tailscale 账号免配对直连（推荐多设备使用）
              </h4>
              <ul className="list-disc space-y-1 pl-4">
                <li>
                  在主机、手机或家里电脑上登录同一 Tailscale
                  账号，保持监听范围为「仅 Tailscale 专网 + 本机」。
                </li>
                <li>
                  开启「允许同 Tailscale 账号免配对直连」后，你的其他设备打开{" "}
                  <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px] text-foreground">
                    http://100.x.x.x:7331/mobile.html
                  </code>{" "}
                  会自动通过{" "}
                  <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px] text-foreground">
                    tailscale whois
                  </code>{" "}
                  核验身份并获发只读设备令牌。
                </li>
              </ul>
            </div>
            <div className="space-y-1">
              <h4 className="font-medium text-foreground">
                2. 6 位配对码 / 复制链接 / 独立令牌
              </h4>
              <ul className="list-disc space-y-1 pl-4">
                <li>
                  手机可直接扫描二维码；另一台电脑可直接打开入口地址并输入 6
                  位配对码（无需扫码或手填配对标识），再由主机点击「允许」。
                </li>
                <li>
                  也可以点击「颁发设备令牌」直接生成一串访问令牌，在远端登录页底部点「使用访问令牌直连」粘贴保存。
                </li>
              </ul>
            </div>
            <div className="space-y-1">
              <h4 className="font-medium text-foreground">3. 清空配置</h4>
              <p>
                点击「清空配置」会停止当前远程服务、吊销所有已配对设备并恢复默认安全配置（端口
                7331、仅 Tailscale、关闭自启与免密）。
              </p>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={tokenDialogOpen}
        onOpenChange={(nextOpen) => {
          setTokenDialogOpen(nextOpen);
          if (!nextOpen) {
            setIssuedToken(null);
            setTokenDeviceName("另一台电脑");
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogTitle className="text-sm font-semibold">
            颁发独立设备令牌
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            为无法扫码的电脑浏览器或应用台单独签发一个长期访问令牌（默认 Git
            只读，可随时在设备列表撤销）。
          </DialogDescription>
          {issuedToken ? (
            <div className="space-y-3 pt-1">
              <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 p-2.5 text-[11px] text-amber-700 dark:text-amber-300">
                令牌仅在此处显示一次。请立即复制并在目标设备的「使用访问令牌直连」中粘贴。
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
                  placeholder="例如：家里电脑 / 应用台"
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
          title="Tailscale 通道"
          description={
            tsIp
              ? `已检测到本机 Tailscale 在线（${tsIp}${tsAccount ? ` · ${tsAccount}` : ""}），通道已就绪。`
              : "未检测到活跃的 Tailscale 虚拟网络。若使用仅 Tailscale 模式，请先在本机启动并登录 Tailscale 后点击刷新。"
          }
          control={
            <div className="flex items-center gap-2">
              <span className="inline-flex h-5 items-center gap-1.5 rounded-full border border-border/70 bg-background/80 px-2 text-[10px] font-medium text-foreground">
                <span
                  className={
                    tsIp
                      ? "size-1.5 rounded-full bg-emerald-500"
                      : "size-1.5 rounded-full bg-muted-foreground/50"
                  }
                />
                {tsIp ? "已连接" : "未连接"}
              </span>
              <Button size="sm" variant="outline" onClick={onRefreshStatus}>
                刷新
              </Button>
            </div>
          }
        />
        <SettingRow
          htmlFor="agent-remote-switch"
          title="允许远程连接"
          description="开启后开放移动端与其他电脑访问入口，应用退出后自动停止。"
          control={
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
          }
        />
        <SettingRow
          htmlFor="agent-remote-autostart"
          title="启动 Codev 时自动开启远程服务"
          description="开启后，每次重启 Codev 都会按下方监听范围与端口自动恢复远程入口，避免公司电脑重启后失联。"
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
          description="默认仅绑定 Tailscale 虚拟网卡与 127.0.0.1，避免公司/公共局域网扫描本机端口。"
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
                className="w-60"
                aria-label="远程服务监听范围"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="tailscale">
                  仅 Tailscale 专网 + 本机（推荐）
                </SelectItem>
                <SelectItem value="all">
                  所有网络接口（含局域网 0.0.0.0）
                </SelectItem>
              </SelectContent>
            </Select>
          }
        />
        <SettingRow
          htmlFor="agent-remote-ts-sso"
          title="允许同 Tailscale 账号免配对直连"
          description={`开启后，经由 Tailscale 访问的同账号设备${tsAccount ? `（${tsAccount}）` : ""}经 tailscale whois 校验一致后可自动获发只读设备令牌，无需扫码或输码。`}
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
          htmlFor="agent-remote-port"
          title="监听端口"
          description={
            remote.enabled
              ? "远程服务运行中；如需改端口请先关闭再开启，或修改后重新开启生效。"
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
              className="h-8 w-28"
            />
          }
        />
        {remote.enabled && (
          <SettingRow
            title="可用访问入口"
            description="优先复制 Tailscale 地址在手机或家里电脑打开；点击右侧生成一次性配对码或直接颁发令牌。"
            control={
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setTokenDialogOpen(true)}
                >
                  颁发设备令牌
                </Button>
                <Button variant="outline" size="sm" onClick={onStartPair}>
                  生成配对码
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
          </SettingRow>
        )}
      </SettingCard>

      {remote.enabled && bindMode === "all" && !tsIp && (
        <SettingNote tone="warning">
          当前监听所有网络接口（0.0.0.0）且未检测到 Tailscale
          加密通道，请勿将本机端口直接暴露在公网。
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
                  width={168}
                  height={168}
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
                  <span>
                    {copiedKey === "pair-code" ? "已复制" : "复制验证码"}
                  </span>
                </Button>
                {pairLink && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-6 px-2 text-[11px]"
                    onClick={() =>
                      copyValue("pair-link", pairLink, "带凭证配对链接")
                    }
                  >
                    <HugeiconsIcon
                      icon={copiedKey === "pair-link" ? Tick02Icon : Copy01Icon}
                      size={12}
                    />
                    <span>
                      {copiedKey === "pair-link" ? "已复制" : "复制配对链接"}
                    </span>
                  </Button>
                )}
              </div>
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                手机可扫码或直接点开配对链接；另一台电脑也可直接打开上方访问入口，只输入
                6 位验证码即可申请连接（由本机点击允许）。有效期至{" "}
                {new Date(pair.expiresAt * 1000).toLocaleTimeString()}。
              </p>
              <label
                htmlFor="agent-pair-address"
                className="flex flex-col gap-1.5 text-[11px] font-medium text-muted-foreground"
              >
                <span>手机/远端可访问的主机地址</span>
                <Input
                  id="agent-pair-address"
                  value={address}
                  onChange={(e) => onAddressChange(e.target.value)}
                  placeholder="http://100.x.x.x:7331"
                  aria-label="手机/远端可访问的主机地址"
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
            {activeDevices.map((device) => (
              <SettingRow
                key={device.id}
                title={device.name}
                description={`配对时间：${new Date(
                  device.pairedAt * 1000,
                ).toLocaleString()}`}
                control={
                  <div className="flex items-center gap-2">
                    <Button
                      variant={
                        devices?.remoteWriteDevices?.includes(device.id)
                          ? "default"
                          : "outline"
                      }
                      size="sm"
                      onClick={() =>
                        void onAct(HOST_OPS.hostDeviceWrite, {
                          id: device.id,
                          enabled: !devices?.remoteWriteDevices?.includes(
                            device.id,
                          ),
                        })
                      }
                    >
                      {devices?.remoteWriteDevices?.includes(device.id)
                        ? "Git 可写"
                        : "Git 只读"}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        void onAct(HOST_OPS.hostDeviceRevoke, { id: device.id })
                      }
                    >
                      撤销授权
                    </Button>
                  </div>
                }
              />
            ))}
          </SettingCard>
        ) : (
          <SettingNote>暂无已配对设备。</SettingNote>
        )}
      </div>
    </section>
  );
}
