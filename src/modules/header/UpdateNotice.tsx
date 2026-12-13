import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { openExternalUrl } from "@/lib/external-link";
import { useT } from "@/lib/i18n";
import { CODEV_RELEASES_URL } from "@/lib/releaseChannel";
import { usePreferencesStore } from "@/modules/settings";
import {
  downloadProgressPercent,
  formatUpdateBytes,
  useUpdaterScheduler,
  useUpdaterStore,
} from "@/modules/updater";
import Refresh03Icon from "@hugeicons/core-free-icons/Refresh03Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { useCallback, useEffect, useState } from "react";

function formatPublishedAt(value: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

/** 顶栏后台更新感知与原地重启更新入口：定时检查、静默预下载并弹出就绪提示。 */
export function UpdateNotice() {
  const t = useT();
  const enabled = usePreferencesStore((state) => state.autoCheckUpdates);
  const autoDownload = usePreferencesStore((state) => state.autoDownloadUpdates);
  const hours = usePreferencesStore((state) => state.updateCheckHours);
  const hydrated = usePreferencesStore((state) => state.hydrated);

  useUpdaterScheduler({ hydrated, enabled, autoDownload, hours });

  const snapshot = useUpdaterStore((state) => state.snapshot);
  const busy = useUpdaterStore((state) => state.busy);
  const dismissedVersion = useUpdaterStore((state) => state.dismissedVersion);
  const checkForUpdates = useUpdaterStore((state) => state.checkForUpdates);
  const downloadUpdate = useUpdaterStore((state) => state.downloadUpdate);
  const cancelDownload = useUpdaterStore((state) => state.cancelDownload);
  const installAndRestart = useUpdaterStore((state) => state.installAndRestart);
  const dismissVersion = useUpdaterStore((state) => state.dismissVersion);

  const [feedback, setFeedback] = useState("");
  const [popoverOpen, setPopoverOpen] = useState(false);
  const checkLabel = busy ? t("Checking for updates…") : t("Check for updates");

  const handleManualCheck = useCallback(async () => {
    setFeedback("");
    try {
      const next = await checkForUpdates({ manual: true, autoDownload });
      if (next.phase === "upToDate") {
        setFeedback(t("Up to date"));
      } else if (next.phase === "error") {
        setFeedback(t("Could not check for updates"));
      }
    } catch {
      setFeedback(t("Could not check for updates"));
    }
  }, [autoDownload, checkForUpdates, t]);

  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(""), 5000);
    return () => clearTimeout(timer);
  }, [feedback]);

  const latest = snapshot.latestVersion;
  const showBanner =
    Boolean(latest) &&
    latest !== dismissedVersion &&
    (snapshot.phase === "ready" ||
      snapshot.phase === "downloading" ||
      snapshot.phase === "available" ||
      snapshot.phase === "installing");

  const progress = downloadProgressPercent(snapshot);
  const published = formatPublishedAt(snapshot.publishedAt);
  const releaseUrl = snapshot.releaseUrl ?? CODEV_RELEASES_URL;

  const pillText = (() => {
    if (!latest) return "";
    if (snapshot.phase === "ready") {
      return `${t("Restart to update")} v${latest}`;
    }
    if (snapshot.phase === "installing") {
      return `${t("Restart to update")}…`;
    }
    if (snapshot.phase === "downloading") {
      return progress !== null
        ? `${t("Downloading update")} ${progress}%`
        : `${t("Downloading update")} v${latest}`;
    }
    return `${t("Update available")}（v${snapshot.currentVersion} → v${latest}）`;
  })();

  return (
    <div data-no-drag className="mr-1 flex min-w-0 items-center gap-2">
      {feedback && (
        <span
          role="status"
          className="max-w-44 truncate text-[10px] text-muted-foreground"
        >
          {feedback}
        </span>
      )}
      {showBanner && latest && (
        <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              className={`max-w-[30vw] truncate rounded-full px-2 py-0.5 text-[10px] font-medium transition-colors ${
                snapshot.phase === "ready"
                  ? "bg-[#587765]/15 text-[#425e4f] hover:bg-[#587765]/25 dark:bg-[#a2bdaa]/15 dark:text-[#a2bdaa] dark:hover:bg-[#a2bdaa]/25"
                  : "text-[#587765] hover:underline dark:text-[#a2bdaa]"
              }`}
            >
              {pillText}
            </button>
          </PopoverTrigger>
          <PopoverContent
            side="bottom"
            align="end"
            className="w-[min(24rem,calc(100vw-2rem))] rounded-xl border border-border bg-popover p-3.5 text-popover-foreground shadow-lg"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[11px] font-semibold">
                  {snapshot.releaseName || `v${latest}`}
                </p>
                <p className="mt-0.5 text-[10px] text-muted-foreground">
                  {t("Current version")} v{snapshot.currentVersion} →{" "}
                  {t("Latest version")} v{latest}
                </p>
                {published ? (
                  <p className="mt-0.5 text-[10px] text-muted-foreground">
                    {published}
                  </p>
                ) : null}
              </div>
              {snapshot.phase === "ready" && snapshot.sha256Verified ? (
                <span className="shrink-0 rounded bg-[#587765]/15 px-1.5 py-0.5 text-[9.5px] font-medium text-[#425e4f] dark:bg-[#a2bdaa]/15 dark:text-[#a2bdaa]">
                  SHA-256
                </span>
              ) : null}
            </div>

            {snapshot.phase === "downloading" ? (
              <div className="mt-2.5 space-y-1">
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full bg-primary transition-all duration-150"
                    style={{ width: `${progress ?? 20}%` }}
                  />
                </div>
                <p className="text-[10px] text-muted-foreground">
                  {formatUpdateBytes(snapshot.downloadedBytes)}
                  {snapshot.totalBytes
                    ? ` / ${formatUpdateBytes(snapshot.totalBytes)}`
                    : ""}
                  {progress !== null ? ` (${progress}%)` : ""}
                </p>
              </div>
            ) : null}

            {snapshot.phase === "ready" ? (
              <p className="mt-2 text-[10.5px] text-[#425e4f] dark:text-[#a2bdaa]">
                {snapshot.sha256Verified
                  ? t("Update downloaded and ready to install on restart")
                  : t("In-place update is ready")}
              </p>
            ) : null}

            {snapshot.error ? (
              <p className="mt-2 text-[10.5px] text-amber-600">{snapshot.error}</p>
            ) : null}

            <pre className="reader-scrollbar mt-2 max-h-44 overflow-auto whitespace-pre-wrap break-words font-sans text-[11px] leading-5 text-muted-foreground">
              {snapshot.notes || t("No release notes")}
            </pre>

            <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-border/70 pt-2.5">
              {snapshot.phase === "ready" ? (
                <Button
                  size="sm"
                  className="h-7 px-2.5 text-[11px]"
                  onClick={() => {
                    setPopoverOpen(false);
                    void installAndRestart();
                  }}
                >
                  {t("Restart and apply")}
                </Button>
              ) : null}

              {snapshot.phase === "available" && snapshot.canInPlaceUpdate ? (
                <Button
                  size="sm"
                  className="h-7 px-2.5 text-[11px]"
                  onClick={() => void downloadUpdate()}
                >
                  {t("Download update in background")}
                </Button>
              ) : null}

              {snapshot.phase === "downloading" ? (
                <Button
                  size="sm"
                  variant="secondary"
                  className="h-7 px-2.5 text-[11px]"
                  onClick={() => void cancelDownload()}
                >
                  {t("Cancel download")}
                </Button>
              ) : null}

              <Button
                size="sm"
                variant="secondary"
                className="h-7 px-2.5 text-[11px]"
                onClick={() => void openExternalUrl(releaseUrl).catch(() => {})}
              >
                {t("Open release page")}
              </Button>

              {snapshot.phase !== "downloading" ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className="ml-auto h-7 px-2 text-[11px] text-muted-foreground"
                  onClick={() => {
                    dismissVersion(latest);
                    setPopoverOpen(false);
                  }}
                >
                  {t("Ignore this version")}
                </Button>
              ) : null}
            </div>
          </PopoverContent>
        </Popover>
      )}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        disabled={busy}
        aria-label={checkLabel}
        aria-busy={busy}
        title={checkLabel}
        className="size-7 shrink-0 rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-60"
        onClick={() => void handleManualCheck()}
      >
        <HugeiconsIcon
          icon={Refresh03Icon}
          size={15}
          strokeWidth={1.75}
          className={
            busy
              ? "animate-spin"
              : "transition-transform duration-200 group-hover/button:rotate-45"
          }
        />
      </Button>
    </div>
  );
}
