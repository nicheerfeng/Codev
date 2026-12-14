import { Button } from "@/components/ui/button";
import { HOST_OPS } from "@/shared/host-rpc";
import { SettingRow } from "@/shared/ui-primitives";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import Tick02Icon from "@hugeicons/core-free-icons/Tick02Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useAgentStore } from "./store";
import type { HarnessRuntimeStatus } from "./types";

export function HarnessRuntimeUpdateRow({
  harnessId,
  onUpdated,
}: {
  harnessId: string;
  onUpdated?: () => void | Promise<void>;
}) {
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
      toast.success("运行时更新完成");
      await onUpdated?.();
    } catch (err) {
      if (!mountedRef.current) return;
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      toast.error(`更新失败：${message}`);
    } finally {
      if (mountedRef.current) setUpdating(false);
    }
  };

  const singleLatest =
    status?.components.length === 1
      ? status.components[0]?.latestVersion
      : null;
  const isBusy = checking || updating || status?.updating === true;
  const showDetails = (status?.components.length ?? 0) > 1;

  return (
    <SettingRow
      title="版本与更新"
      description={
        <div className="space-y-1">
          <div>{status?.summary || "正在检测运行时版本…"}</div>
          {showDetails && status && (
            <div className="space-y-0.5 text-[11px] text-muted-foreground/85">
              {status.components.map((comp) => (
                <div
                  key={comp.id}
                  className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5"
                >
                  <span className="font-medium text-foreground/80">
                    {comp.label}:
                  </span>
                  <span className="font-mono">
                    {comp.currentVersion ?? (comp.installed ? "已安装" : "未安装")}
                  </span>
                  {comp.sourceLabel && (
                    <span className="text-muted-foreground/75">
                      ({comp.sourceLabel})
                    </span>
                  )}
                  {comp.updateAvailable && comp.latestVersion && (
                    <span className="text-amber-600 dark:text-amber-400">
                      → {comp.latestVersion}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
          {(error || status?.checkError) && (
            <div className="text-[11px] text-amber-600 dark:text-amber-400">
              {error || status?.checkError}
            </div>
          )}
        </div>
      }
      control={
        <div className="flex items-center gap-1.5">
          {status?.checkedRemote && !status.updateAvailable && !error && (
            <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-700 dark:text-emerald-300">
              <HugeiconsIcon icon={Tick02Icon} size={12} />
              已是最新
            </span>
          )}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={isBusy}
            onClick={() => void fetchStatus(true)}
            title="检查最新版本"
          >
            <HugeiconsIcon
              icon={Refresh01Icon}
              size={13}
              className={checking ? "animate-spin" : undefined}
            />
            检查更新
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
                ? "正在更新…"
                : singleLatest
                  ? `更新至 ${singleLatest}`
                  : "一键更新"}
            </Button>
          )}
        </div>
      }
    />
  );
}
