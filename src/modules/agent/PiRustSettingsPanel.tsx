import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/lib/i18n";
import { HOST_OPS } from "@/shared/host-rpc";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { useCallback, useEffect, useState } from "react";
import {
  SettingCard,
  SettingNote,
  SettingRow,
} from "@/shared/ui-primitives";
import { toast } from "sonner";
import { useAgentStore } from "./store";
import type { Harness, HarnessRuntimeStatus, PiRustStatus } from "./types";

const statusLabels: Record<PiRustStatus["state"], string> = {
  unsupported: "Pi Rust is unavailable on this platform",
  notInstalled: "Pi Rust is not installed",
  installing: "Installing Pi Rust…",
  ready: "Pi Rust is installed",
  broken: "Pi Rust installation is damaged",
};

const installStageLabels: Record<
  NonNullable<PiRustStatus["progress"]>["stage"],
  string
> = {
  starting: "Preparing installation…",
  connecting: "Connecting to download source…",
  downloading: "Downloading installer…",
  verifying: "Verifying installer…",
  extracting: "Extracting files…",
  probing: "Probing Pi Rust version…",
  publishing: "Installing Pi Rust binary…",
  cleaning: "Cleaning up staging files…",
};

function formatBytes(value: number): string {
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

export function PiRustSettingsPanel() {
  const t = useT();
  const command = useAgentStore((s) => s.command);
  const installed = useAgentStore((s) =>
    s.harnesses.some(
      (harness) => harness.capabilities.installableInApp && harness.installed,
    ),
  );
  const quick = useAgentStore((s) => s.quickHarnesses);
  const [status, setStatus] = useState<PiRustStatus>();
  const [runtimeStatus, setRuntimeStatus] = useState<HarnessRuntimeStatus>();
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [uninstallConfirm, setUninstallConfirm] = useState(false);
  const [error, setError] = useState("");

  const checkRuntimeUpdate = useCallback(async () => {
    setCheckingUpdate(true);
    try {
      const next = await command<HarnessRuntimeStatus>(
        HOST_OPS.harnessRuntimeStatus,
        { harnessId: "pi-rust", checkRemote: true },
      );
      setRuntimeStatus(next);
    } catch {
      // Non-fatal; status error surface stays optional
    } finally {
      setCheckingUpdate(false);
    }
  }, [command]);

  useEffect(() => {
    let active = true;
    void command<PiRustStatus>(HOST_OPS.piRustStatus)
      .then((result) => {
        if (active) setStatus(result);
        if (active && result.state === "ready") {
          void checkRuntimeUpdate();
        }
      })
      .catch((reason) => {
        if (active) setError(String(reason));
      });
    return () => {
      active = false;
    };
  }, [command, checkRuntimeUpdate]);

  useEffect(() => {
    if (status?.state !== "installing") return;
    let active = true;
    const refreshProgress = () => {
      void command<PiRustStatus>(HOST_OPS.piRustStatus)
        .then((result) => {
          if (active && result.state === "installing") setStatus(result);
        })
        .catch(() => {});
    };
    refreshProgress();
    const timer = window.setInterval(refreshProgress, 650);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [command, status?.state]);

  const run = async (task: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const changeInstallation = (
    operation: typeof HOST_OPS.piRustInstall | typeof HOST_OPS.piRustUninstall,
  ) =>
    run(async () => {
      try {
        const next = await command<PiRustStatus>(operation);
        setStatus(next);
        if (next.state === "ready") {
          void command<Harness[]>(HOST_OPS.harnessList)
            .then((harnesses) => {
              useAgentStore.setState({ harnesses });
            })
            .catch(() => {});
          await checkRuntimeUpdate();
          toast.success(
            t("Pi Rust {version} is ready").replace(
              "{version}",
              next.version ?? "",
            ),
          );
        } else {
          setRuntimeStatus(undefined);
        }
      } catch (reason) {
        const latest = await command<PiRustStatus>(
          HOST_OPS.piRustStatus,
        ).catch(() => undefined);
        if (latest) setStatus(latest);
        throw reason;
      }
    });

  const ready = status?.state === "ready";
  const unavailable = busy || status?.state === "installing";
  const needsInstall =
    status?.state === "notInstalled" || status?.state === "broken";
  const latestVersion = runtimeStatus?.components[0]?.latestVersion;
  const updateAvailable = ready && runtimeStatus?.updateAvailable === true;
  const label =
    status?.state === "installing" && status.progress
      ? `${t(installStageLabels[status.progress.stage])}${
          status.progress.stage === "downloading"
            ? status.progress.totalBytes > 0
              ? ` ${formatBytes(status.progress.receivedBytes)} / ${formatBytes(status.progress.totalBytes)}`
              : ` ${formatBytes(status.progress.receivedBytes)}`
            : ""
        }`
      : t(
          status
            ? statusLabels[status.state]
            : installed
              ? statusLabels.ready
              : "Loading Pi Rust installation status…",
        );
  const description = ready ? undefined : label;

  return (
    <section className="space-y-4">
      <SettingCard>
        {ready && (
          <SettingRow
            title={t("Integrate into Agent projects")}
            htmlFor="pi-rust-quick-create"
            control={
              <Switch
                id="pi-rust-quick-create"
                checked={quick.includes("pi-rust")}
                disabled={unavailable}
                onCheckedChange={(enabled) => {
                  const next = enabled
                    ? [...quick, "pi-rust"]
                    : quick.filter((id) => id !== "pi-rust");
                  void run(() =>
                    useAgentStore.getState().setQuickHarnesses(next),
                  );
                }}
              />
            }
          />
        )}
        <SettingRow
          title={
            <span className="inline-flex items-baseline gap-2">
              <span>Pi Rust</span>
              {ready && status.version && (
                <span className="font-mono text-[11px] font-normal text-muted-foreground/70">
                  {t("Current {version}").replace("{version}", status.version)}
                </span>
              )}
            </span>
          }
          description={description}
          control={
            <>
              {ready &&
                !updateAvailable &&
                runtimeStatus?.checkedRemote &&
                !runtimeStatus.checkError && (
                  <span className="text-[11px] text-muted-foreground/55">
                    {t("Already up to date")}
                  </span>
                )}
              {ready && (
                <Button
                  size="icon-sm"
                  variant="ghost"
                  disabled={unavailable || checkingUpdate}
                  title={t("Check for updates")}
                  aria-label={t("Check for updates")}
                  onClick={() => void checkRuntimeUpdate()}
                >
                  <HugeiconsIcon
                    icon={Refresh01Icon}
                    size={13}
                    className={checkingUpdate ? "animate-spin" : undefined}
                  />
                </Button>
              )}
              {ready && updateAvailable && status.installEnabled && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={unavailable}
                  onClick={() => {
                    setStatus({
                      ...status,
                      state: "installing",
                      progress: {
                        stage: "starting",
                        receivedBytes: 0,
                        totalBytes: 0,
                      },
                    });
                    void changeInstallation(HOST_OPS.piRustInstall);
                  }}
                >
                  {latestVersion
                    ? t("Update to {version}").replace(
                        "{version}",
                        latestVersion,
                      )
                    : t("Update now")}
                </Button>
              )}
              {needsInstall && status.installEnabled && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={unavailable}
                  onClick={() => {
                    setStatus({
                      ...status,
                      state: "installing",
                      progress: {
                        stage: "starting",
                        receivedBytes: 0,
                        totalBytes: 0,
                      },
                    });
                    void changeInstallation(HOST_OPS.piRustInstall);
                  }}
                >
                  {t(
                    status.state === "broken"
                      ? "Reinstall Pi Rust"
                      : "Install Pi Rust",
                  )}
                </Button>
              )}
              {status?.uninstallEnabled &&
                (ready || status.state === "broken") && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={unavailable}
                    onClick={() => setUninstallConfirm(true)}
                  >
                    {t("Uninstall")}
                  </Button>
                )}
            </>
          }
        />
      </SettingCard>
      {(error || status?.error) && (
        <SettingNote tone="destructive" role="alert">
          {error || status?.error}
        </SettingNote>
      )}
      {needsInstall && !status.installEnabled && (
        <SettingNote>
          {t("Installation is available in the standalone review window")}
        </SettingNote>
      )}
      <Dialog open={uninstallConfirm} onOpenChange={setUninstallConfirm}>
        <DialogContent draggable className="codev-settings-surface">
          <DialogTitle data-dialog-drag-handle="" className="cursor-grab select-none active:cursor-grabbing">
            {t("Uninstall Pi Rust")}
          </DialogTitle>
          <DialogDescription>
            {t(
              "Move the binary to Trash while keeping synced model config and session history. Original Pi is unaffected.",
            )}
          </DialogDescription>
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setUninstallConfirm(false)}
            >
              {t("Cancel")}
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => {
                setUninstallConfirm(false);
                void changeInstallation(HOST_OPS.piRustUninstall);
              }}
            >
              {t("Uninstall")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
