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
  SettingSectionHeader,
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
  starting: "准备安装…",
  connecting: "正在连接下载源…",
  downloading: "正在下载安装包…",
  verifying: "正在校验安装包…",
  extracting: "正在解压文件…",
  probing: "正在启动 Pi Rust 临时版本检查进程…",
  publishing: "正在安装 Pi Rust…",
  cleaning: "正在清理安装暂存文件…",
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
  const project = useAgentStore((s) =>
    s.workspaces.find(
      (workspace) =>
        workspace.id === s.workspaceId && workspace.kind !== "chat",
    ),
  );
  const [trustedProjects, setTrustedProjects] =
    useState<Record<string, boolean>>();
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

  useEffect(() => {
    let active = true;
    void command<{ trustedPiRustExtensions: Record<string, boolean> }>(
      HOST_OPS.hostPolicyGet,
    )
      .then(({ trustedPiRustExtensions }) => {
        if (active) setTrustedProjects(trustedPiRustExtensions ?? {});
      })
      .catch((reason) => {
        if (active) setError(String(reason));
      });
    return () => {
      active = false;
    };
  }, [command]);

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
          toast.success(`Pi Rust ${next.version} 已就绪`);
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
  const label = t(
    status?.state === "installing" && status.progress
      ? `${installStageLabels[status.progress.stage]}${
          status.progress.stage === "downloading"
            ? status.progress.totalBytes > 0
              ? ` ${formatBytes(status.progress.receivedBytes)} / ${formatBytes(status.progress.totalBytes)}`
              : ` ${formatBytes(status.progress.receivedBytes)}`
            : ""
        }`
      : status
        ? statusLabels[status.state]
        : installed
          ? statusLabels.ready
          : "Loading Pi Rust installation status…",
  );
  const description = ready
    ? updateAvailable && latestVersion
      ? `${label} · 当前 ${status.version} · 可更新至 ${latestVersion}`
      : runtimeStatus?.checkedRemote && !runtimeStatus.checkError
        ? `${label} · ${status.version} · 已是最新`
        : `${label} · ${status.version}`
    : label;

  return (
    <section className="space-y-3">
      <SettingSectionHeader title="运行器" />
      <SettingCard>
        <SettingRow
          title="Pi Rust"
          description={description}
          control={
            <>
              {ready && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={unavailable || checkingUpdate}
                  onClick={() => void checkRuntimeUpdate()}
                >
                  <HugeiconsIcon
                    icon={Refresh01Icon}
                    size={13}
                    className={checkingUpdate ? "animate-spin" : undefined}
                  />
                  检查更新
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
                  {latestVersion ? `更新至 ${latestVersion}` : "更新"}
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
                    卸载
                  </Button>
                )}
            </>
          }
        />
        {ready && (
          <SettingRow
            title="快捷新建按钮"
            description="悬停项目或聊天栏时显示"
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
      </SettingCard>
      {ready && project && (
        <SettingCard>
          <SettingRow
            title="信任当前项目"
            description={`${project.title} · 允许加载项目内 .agents/skills、.pi/skills、.pi/mcp.json 与扩展（下次会话生效）`}
            htmlFor="pi-rust-trust-project"
            control={
              <Switch
                id="pi-rust-trust-project"
                checked={trustedProjects?.[project.cwd] === true}
                disabled={unavailable || trustedProjects === undefined}
                onCheckedChange={(trusted) =>
                  void run(async () => {
                    await command(HOST_OPS.hostPolicySet, {
                      trustWorkspaceCwd: project.cwd,
                      trustHarnessId: "pi-rust",
                      trusted,
                    });
                    setTrustedProjects((previous) => ({
                      ...previous,
                      [project.cwd]: trusted,
                    }));
                  })
                }
              />
            }
          />
        </SettingCard>
      )}
      {(error || status?.error) && (
        <SettingNote tone="destructive" role="alert">
          {error || status?.error}
        </SettingNote>
      )}
      {needsInstall && !status.installEnabled && (
        <SettingNote>安装入口在独立审核窗口开放。</SettingNote>
      )}
      <Dialog open={uninstallConfirm} onOpenChange={setUninstallConfirm}>
        <DialogContent draggable>
          <DialogTitle data-dialog-drag-handle="" className="cursor-grab select-none active:cursor-grabbing">
            卸载 Pi Rust
          </DialogTitle>
          <DialogDescription>
            程序移入回收站，独立模型同步配置与会话记录保留，不影响原版 Pi。
          </DialogDescription>
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setUninstallConfirm(false)}
            >
              取消
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => {
                setUninstallConfirm(false);
                void changeInstallation(HOST_OPS.piRustUninstall);
              }}
            >
              卸载
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
