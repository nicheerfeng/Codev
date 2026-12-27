import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/lib/i18n";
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
  SettingStatusText,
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
  const t = useT();
  const [tokenDialogOpen, setTokenDialogOpen] = useState(false);
  const [tokenDeviceName, setTokenDeviceName] = useState(() => t("New device"));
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
    toast.success(t("Copied {label}").replace("{label}", label));
    window.setTimeout(() => {
      setCopiedKey((current) => (current === key ? null : current));
    }, 1500);
  };

  const addressLabel = (url: string) => {
    if (tsIp && url.includes(tsIp)) return "Tailscale";
    if (url.includes("127.0.0.1")) return t("Local");
    return t("LAN");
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
            setTokenDeviceName(t("New device"));
          }
        }}
      >
        <DialogContent draggable className="codev-settings-surface sm:max-w-md">
          <DialogTitle
            data-dialog-drag-handle=""
            className="cursor-grab text-sm font-semibold select-none active:cursor-grabbing"
          >
            {t("Issue device token")}
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            {t(
              "Generate a long-lived token that can be revoked anytime from the device list",
            )}
          </DialogDescription>
          {issuedToken ? (
            <div className="space-y-3 pt-1">
              <SettingNote tone="warning">
                {t(
                  'This token is shown only once. Copy it now and paste it into "Connect with access token" on the target device.',
                )}
              </SettingNote>
              <div className="space-y-1.5">
                <span className="text-[11px] text-muted-foreground">
                  {t("Device: {name}").replace("{name}", issuedToken.name)}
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
                      copyValue(
                        "issued-token",
                        issuedToken.token,
                        t("Access token"),
                      )
                    }
                  >
                    <HugeiconsIcon
                      icon={
                        copiedKey === "issued-token" ? Tick02Icon : Copy01Icon
                      }
                      size={14}
                    />
                    <span>
                      {copiedKey === "issued-token" ? t("Copied") : t("Copy")}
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
                  {t("Done")}
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-3 pt-1">
              <label
                htmlFor="remote-token-device-name"
                className="flex flex-col gap-1.5 text-xs"
              >
                <span className="text-muted-foreground">
                  {t("Device name")}
                </span>
                <Input
                  id="remote-token-device-name"
                  value={tokenDeviceName}
                  maxLength={80}
                  onChange={(e) => setTokenDeviceName(e.target.value)}
                  placeholder={t("e.g. Laptop / Tablet")}
                />
              </label>
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setTokenDialogOpen(false)}
                >
                  {t("Cancel")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={!tokenDeviceName.trim() || creatingToken}
                  onClick={() => void handleGenerateToken()}
                >
                  {creatingToken ? t("Generating…") : t("Generate token")}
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
              <span>{t("Allow remote connections")}</span>
              <SettingStatusText
                tone={tsIp ? "active" : "muted"}
                label={
                  tsIp ? `Tailscale · ${tsIp}` : t("Tailscale not connected")
                }
                className="font-normal text-muted-foreground/80"
              />
            </span>
          }
          control={
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                className="text-muted-foreground"
                title={t("Refresh Tailscale and service status")}
                aria-label={t("Refresh remote access status")}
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
            title={t("Access endpoints")}
            info={
              <div className="space-y-1">
                <div>
                  <strong className="font-medium">
                    {t("Pairing code:")}
                  </strong>
                  {t(
                    "5-minute one-time 6-digit code and QR code, requiring local approval. Best for temporary scanning.",
                  )}
                </div>
                <div>
                  <strong className="font-medium">{t("Token:")}</strong>
                  {t(
                    "Long-lived access token for direct connection without approval. Best for trusted devices; revocable anytime.",
                  )}
                </div>
              </div>
            }
            control={
              <div className="flex flex-wrap items-center gap-1.5">
                <Button variant="outline" size="xs" onClick={onStartPair}>
                  {t("Generate pairing code")}
                </Button>
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => setTokenDialogOpen(true)}
                >
                  {t("Issue token")}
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
                      title={t("Copy access URL")}
                      aria-label={`${t("Copy")} ${fullUrl}`}
                      onClick={() => copyValue(key, fullUrl, t("Access URL"))}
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
        title={t("Custom remote access")}
        summary={`${bindMode === "all" ? t("All interfaces") : t("Tailscale only")} · ${t("Port {port}").replace("{port}", String(displayPort))}${autoStart ? ` · ${t("Auto-start")}` : ""}`}
      >
        <SettingRow
          htmlFor="agent-remote-ts-sso"
          title={t("Passwordless direct connect for same Tailscale account")}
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
          title={t("Start automatically on launch")}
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
          title={t("Listen scope")}
          control={
            <SettingSelect
              value={bindMode}
              width="wide"
              ariaLabel={t("Remote service listen scope")}
              onValueChange={(value) => {
                if (value === "tailscale" || value === "all") {
                  void onSaveConfig({ bindMode: value });
                }
              }}
              options={[
                {
                  value: "tailscale",
                  label: t("Tailscale & localhost only (recommended)"),
                },
                {
                  value: "all",
                  label: t("All network interfaces (0.0.0.0)"),
                },
              ]}
            />
          }
        />
        <SettingRow
          htmlFor="agent-remote-port"
          title={t("Listen port")}
          info={remote.enabled ? t("Stop the service to modify") : undefined}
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
          title={t("Clear remote configuration")}
          info={t(
            "Stop the service and clear all paired devices and settings",
          )}
          control={
            <Button
              type="button"
              size="xs"
              variant="outline"
              className="text-destructive hover:text-destructive"
              onClick={onReset}
            >
              {t("Clear config")}
            </Button>
          }
        />
      </SettingDisclosure>

      {remote.enabled && bindMode === "all" && !tsIp && (
        <SettingNote tone="warning">
          {t(
            "Currently listening on all interfaces (0.0.0.0) without Tailscale detected. Do not expose this port directly to the public internet.",
          )}
        </SettingNote>
      )}

      {remote.enabled && pair && (
        <SettingCard>
          <div className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center">
            {qr && (
              <div className="shrink-0 overflow-hidden rounded-lg border border-border bg-white p-1.5">
                <img
                  src={qr}
                  alt={t("Scan with your phone to pair")}
                  width={156}
                  height={156}
                />
              </div>
            )}
            <div className="min-w-0 flex-1 space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] text-muted-foreground">
                  {t("Pairing code")}
                </span>
                <strong className="agent-pair-code text-foreground">
                  {pair.code}
                </strong>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() =>
                    copyValue("pair-code", pair.code, t("Pairing code"))
                  }
                >
                  <HugeiconsIcon
                    icon={copiedKey === "pair-code" ? Tick02Icon : Copy01Icon}
                    size={12}
                  />
                  <span>
                    {copiedKey === "pair-code" ? t("Copied") : t("Copy")}
                  </span>
                </Button>
                {pairLink && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() =>
                      copyValue("pair-link", pairLink, t("Pairing link"))
                    }
                  >
                    <HugeiconsIcon
                      icon={copiedKey === "pair-link" ? Tick02Icon : Copy01Icon}
                      size={12}
                    />
                    <span>
                      {copiedKey === "pair-link" ? t("Copied") : t("Copy link")}
                    </span>
                  </Button>
                )}
              </div>
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                {t(
                  "Enter the 6-digit code or scan the QR code on the target device. Valid until {time}",
                ).replace(
                  "{time}",
                  new Date(pair.expiresAt * 1000).toLocaleTimeString(),
                )}
              </p>
              <label
                htmlFor="agent-pair-address"
                className="flex flex-col gap-1 text-[11px] text-muted-foreground"
              >
                <span>{t("Connection URL")}</span>
                <Input
                  id="agent-pair-address"
                  value={address}
                  onChange={(e) => onAddressChange(e.target.value)}
                  placeholder="http://100.x.x.x:7331"
                  aria-label={t("Connection URL")}
                />
              </label>
            </div>
          </div>
        </SettingCard>
      )}

      {devices.pending.length > 0 && (
        <div className="space-y-2.5">
          <SettingSectionHeader
            title={t("Pending approvals")}
            count={devices.pending.length}
          />
          <SettingCard>
            {devices.pending.map((device) => (
              <SettingRow
                key={device.id}
                title={t("{name} requests connection").replace(
                  "{name}",
                  device.name,
                )}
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
                      {t("Allow")}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        void onAct(HOST_OPS.hostDeviceDeny, { id: device.id })
                      }
                    >
                      {t("Deny")}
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
          <SettingSectionHeader
            title={t("Paired devices")}
            count={activeDevices.length}
          />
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
                          ariaLabel={t("{name} permission").replace(
                            "{name}",
                            device.name,
                          )}
                          value={isReadOnly ? "ro" : "rw"}
                          onValueChange={(next) =>
                            void onAct(HOST_OPS.hostDeviceWrite, {
                              id: device.id,
                              enabled: next === "rw",
                            })
                          }
                          options={[
                            { value: "rw", label: t("Full read/write") },
                            { value: "ro", label: t("Read-only") },
                          ]}
                        />
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          title={t("Revoke device")}
                          aria-label={t("Revoke {name}").replace(
                            "{name}",
                            device.name,
                          )}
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
            <SettingNote>{t("No paired devices yet")}</SettingNote>
          )}
        </div>
      )}
    </section>
  );
}
