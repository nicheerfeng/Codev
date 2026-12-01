import { useEffect, useRef, useState } from "react";
import { useT } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { openPiRustLogin } from "@/modules/terminal/lib/pty-bridge";
import {
  SettingCard,
  SettingNote,
  SettingRow,
  SettingSectionHeader,
} from "./SettingPrimitives";
import { useAgentStore } from "./store";
import type { PiRustStatus } from "./types";

const statusLabels: Record<PiRustStatus["state"], string> = {
  unsupported: "Pi Rust is unavailable on this platform",
  notInstalled: "Pi Rust is not installed",
  installing: "Installing Pi Rust…",
  ready: "Pi Rust is installed",
  broken: "Pi Rust installation is damaged",
};

function LoginTerminal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const area = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open || !area.current) return;
    const node = area.current;
    let disposed = false;
    let cleanup = () => {};
    setError("");
    void (async () => {
      const [{ Terminal }, { FitAddon }] = await Promise.all([
        import("@xterm/xterm"),
        import("@xterm/addon-fit"),
      ]);
      if (disposed) return;
      const terminal = new Terminal({ fontSize: 13, scrollback: 1000 });
      const fit = new FitAddon();
      terminal.loadAddon(fit);
      terminal.open(node);
      fit.fit();
      terminal.focus();
      const observer = new ResizeObserver(() => fit.fit());
      observer.observe(node);
      cleanup = () => {
        observer.disconnect();
        terminal.dispose();
      };
      const session = await openPiRustLogin(terminal.cols, terminal.rows, {
        onData: (bytes) => {
          if (!disposed) terminal.write(bytes);
        },
        onExit: () => {
          if (!disposed) terminal.write("\r\n[Pi Rust 登录终端已退出]\r\n");
        },
      });
      if (disposed) {
        await session.close();
        return;
      }
      const input = terminal.onData((value) => {
        void session.write(value).catch(() => {});
      });
      const resize = terminal.onResize(({ cols, rows }) => {
        void session.resize(cols, rows).catch(() => {});
      });
      const disposeTerminal = cleanup;
      cleanup = () => {
        input.dispose();
        resize.dispose();
        void session.close().catch(() => {});
        disposeTerminal();
      };
    })().catch((reason) => {
      if (!disposed)
        setError(reason instanceof Error ? reason.message : String(reason));
    });
    return () => {
      disposed = true;
      cleanup();
    };
  }, [open]);
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!value) onClose();
      }}
    >
      <DialogContent className="sm:max-w-3xl">
        <DialogTitle>Pi 登录</DialogTitle>
        <DialogDescription>
          输入 <code>/login</code>。登录凭据由 Pi 和 Pi Rust 共用。
        </DialogDescription>
        {!!error && (
          <SettingNote tone="destructive" role="alert">
            {error}
          </SettingNote>
        )}
        <div
          ref={area}
          className="h-[min(55vh,440px)] min-h-56 min-w-0 overflow-hidden rounded-md bg-black p-2"
        />
      </DialogContent>
    </Dialog>
  );
}

export function PiRustSettingsPanel() {
  const t = useT();
  const command = useAgentStore((s) => s.command);
  const installed = useAgentStore((s) =>
    s.harnesses.some(
      (harness) => harness.id === "pi-rust" && harness.installed,
    ),
  );
  const quick = useAgentStore((s) => s.quickHarnesses);
  const [status, setStatus] = useState<PiRustStatus>();
  const [busy, setBusy] = useState(false);
  const [loginOpen, setLoginOpen] = useState(false);
  const [uninstallConfirm, setUninstallConfirm] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void command<PiRustStatus>("harness.pi_rust.status")
      .then((result) => {
        if (active) setStatus(result);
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
    operation: "harness.pi_rust.install" | "harness.pi_rust.uninstall",
  ) =>
    run(async () => {
      try {
        setStatus(await command<PiRustStatus>(operation));
      } catch (reason) {
        const latest = await command<PiRustStatus>(
          "harness.pi_rust.status",
        ).catch(() => undefined);
        if (latest) setStatus(latest);
        throw reason;
      }
    });

  const ready = status?.state === "ready";
  const unavailable = busy || loginOpen || status?.state === "installing";
  const needsInstall =
    status?.state === "notInstalled" || status?.state === "broken";
  const label = t(
    status
      ? statusLabels[status.state]
      : installed
        ? statusLabels.ready
        : "Loading Pi Rust installation status…",
  );

  return (
    <section className="space-y-3">
      <SettingSectionHeader title="运行器" />
      <SettingCard>
        <SettingRow
          title="Pi Rust"
          description={ready ? `${label} · ${status.version}` : label}
          control={
            <>
              {needsInstall && status.installEnabled && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={unavailable}
                  onClick={() => {
                    setStatus({ ...status, state: "installing" });
                    void changeInstallation("harness.pi_rust.install");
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
        <SettingRow
          title="Pi 共享配置"
          description="模型、默认设置与登录凭据由 Pi 和 Pi Rust 共用。服务商和模型在「模型」页管理。"
          control={
            ready &&
            status.installEnabled && (
              <Button
                size="sm"
                variant="outline"
                disabled={unavailable}
                onClick={() => setLoginOpen(true)}
              >
                {t("Open Pi Rust sign-in terminal")}
              </Button>
            )
          }
        />
        {ready && (
          <SettingRow
            title="加入项目快捷新建"
            description="在项目名称旁显示 Pi Rust 新建会话按钮。"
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
      {(error || status?.error) && (
        <SettingNote tone="destructive" role="alert">
          {error || status?.error}
        </SettingNote>
      )}
      {needsInstall && !status.installEnabled && (
        <SettingNote>安装入口在独立审核窗口开放。</SettingNote>
      )}
      <Dialog open={uninstallConfirm} onOpenChange={setUninstallConfirm}>
        <DialogContent>
          <DialogTitle>卸载 Pi Rust</DialogTitle>
          <DialogDescription>
            程序移入回收站，Pi 共享配置和会话记录保留。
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
                void changeInstallation("harness.pi_rust.uninstall");
              }}
            >
              卸载
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <LoginTerminal open={loginOpen} onClose={() => setLoginOpen(false)} />
    </section>
  );
}
