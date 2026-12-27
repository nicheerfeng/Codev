import { Button } from "@/components/ui/button";
import { useT } from "@/lib/i18n";
import { HOST_OPS } from "@/shared/host-rpc";
import { SettingRow } from "@/shared/ui-primitives";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useAgentStore } from "./store";
import type { HarnessRuntimeStatus } from "./types";

export function HarnessRuntimeUpdateRow({
  harnessId,
  info,
  onUpdated,
}: {
  harnessId: string;
  info?: string;
  onUpdated?: () => void | Promise<void>;
}) {
  const t = useT();
  const [status, setStatus] = useState<HarnessRuntimeStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState("");
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const fetchStatus = useCallback(
    async (checkRemote: boolean) => {
      if (checkRemote) setChecking(true);
      try {
        const next = await useAgentStore
          .getState()
          .command<HarnessRuntimeStatus>(HOST_OPS.harnessRuntimeStatus, {
            harnessId,
            checkRemote,
          });
        if (!mountedRef.current) return;
        setStatus(next);
        setError("");
      } catch (err) {
        if (!mountedRef.current) return;
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (mountedRef.current && checkRemote) setChecking(false);
      }
    },
    [harnessId],
  );

  useEffect(() => {
    setStatus(null);
    setError("");
    void fetchStatus(false).then(() => fetchStatus(true));
  }, [fetchStatus]);

  const handleUpdate = async () => {
    setUpdating(true);
    setError("");
    try {
      const next = await useAgentStore
        .getState()
        .command<HarnessRuntimeStatus>(HOST_OPS.harnessRuntimeUpdate, {
          harnessId,
        });
      if (!mountedRef.current) return;
      setStatus(next);
      toast.success(t("Runtime update complete"));
      await onUpdated?.();
    } catch (err) {
      if (!mountedRef.current) return;
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      toast.error(t("Update failed: {error}").replace("{error}", message));
    } finally {
      if (mountedRef.current) setUpdating(false);
    }
  };

  const singleComponent =
    status?.components.length === 1 ? status.components[0] : null;
  const singleLatest = singleComponent?.latestVersion ?? null;
  const primaryVersion =
    singleComponent?.currentVersion ??
    status?.components.find((c) => c.currentVersion)?.currentVersion ??
    null;
  const currentVersionLabel = primaryVersion
    ? t("Current {version}").replace("{version}", primaryVersion)
    : status
      ? t("Not installed")
      : t("Detecting…");
  const isBusy = checking || updating || status?.updating === true;
  const checkError = error || status?.checkError;

  const infoParts: string[] = [];
  if (info) infoParts.push(info);
  if ((status?.components.length ?? 0) > 1 && status) {
    for (const comp of status.components) {
      const ver =
        comp.currentVersion ??
        (comp.installed ? t("Installed") : t("Not installed"));
      const src = comp.sourceLabel ? ` (${comp.sourceLabel})` : "";
      infoParts.push(`${comp.label}: ${ver}${src}`);
    }
  }
  const combinedInfo = infoParts.length ? infoParts.join("\n") : undefined;

  return (
    <SettingRow
      title={
        <span className="inline-flex items-baseline gap-2">
          <span>{t("Version & updates")}</span>
          <span className="font-mono text-[11px] font-normal text-muted-foreground/70">
            {currentVersionLabel}
          </span>
        </span>
      }
      info={combinedInfo}
      description={
        checkError ? (
          <div className="text-[11px] text-amber-600 dark:text-amber-400">
            {checkError}
          </div>
        ) : undefined
      }
      control={
        <div className="flex items-center gap-2">
          {status?.checkedRemote && !status.updateAvailable && !error && (
            <span className="text-[11px] text-muted-foreground/55">
              {t("Already up to date")}
            </span>
          )}
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            disabled={isBusy}
            onClick={() => void fetchStatus(true)}
            title={t("Check for updates")}
            aria-label={t("Check for updates")}
          >
            <HugeiconsIcon
              icon={Refresh01Icon}
              size={13}
              className={checking ? "animate-spin" : undefined}
            />
          </Button>
          {status?.canUpdate && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={isBusy}
              onClick={() => void handleUpdate()}
            >
              {updating
                ? t("Updating…")
                : singleLatest
                  ? t("Update to {version}").replace("{version}", singleLatest)
                  : t("Update now")}
            </Button>
          )}
        </div>
      }
    />
  );
}
