import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  EMPTY_VERSION_CHANNEL,
  VersionChannelCard,
  type VersionChannelState,
} from "@/components/VersionChannelCard";
import { useT } from "@/lib/i18n";
import {
  CODEV_RELEASES_URL,
  CODEV_REPO_URL,
  parseDottedVersion,
  updateReleaseStatus,
} from "@/lib/releaseChannel";
import {
  setAutoCheckUpdates,
  setAutoDownloadUpdates,
  setUpdateCheckHours,
  usePreferencesStore,
} from "@/modules/settings";
import {
  downloadProgressPercent,
  formatUpdateBytes,
  useUpdaterStore,
} from "@/modules/updater";
import { SettingCard, SettingRow } from "@/shared/ui-primitives";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { getIdentifier, getVersion } from "@tauri-apps/api/app";
import { useCallback, useEffect, useState } from "react";

/** 主设置负责 Codev 本机版本、更新策略以及后台预下载和原地重启更新控制。 */
export function VersionSection() {
  const t = useT();
  const enabled = usePreferencesStore((state) => state.autoCheckUpdates);
  const autoDownload = usePreferencesStore((state) => state.autoDownloadUpdates);
  const hours = usePreferencesStore((state) => state.updateCheckHours);

  const snapshot = useUpdaterStore((state) => state.snapshot);
  const updaterBusy = useUpdaterStore((state) => state.busy);
  const initUpdater = useUpdaterStore((state) => state.init);
  const checkForUpdates = useUpdaterStore((state) => state.checkForUpdates);
  const downloadUpdate = useUpdaterStore((state) => state.downloadUpdate);
  const cancelDownload = useUpdaterStore((state) => state.cancelDownload);
  const installAndRestart = useUpdaterStore((state) => state.installAndRestart);

  const [installed, setInstalled] = useState<string | null>(null);
  const [identifier, setIdentifier] = useState<string | null>(null);
  const [metaBusy, setMetaBusy] = useState(false);
  const [metaError, setMetaError] = useState("");

  const loadLocalMeta = useCallback(async () => {
    setMetaBusy(true);
    setMetaError("");
    try {
      const [version, id] = await Promise.all([
        getVersion(),
        getIdentifier().catch(() => null),
      ]);
      setInstalled(parseDottedVersion(version) ?? version);
      setIdentifier(id);
      await initUpdater().catch(() => undefined);
    } catch (value) {
      setMetaError(String(value));
    } finally {
      setMetaBusy(false);
    }
  }, [initUpdater]);

  useEffect(() => {
    void loadLocalMeta();
  }, [loadLocalMeta]);

  const progress = downloadProgressPercent(snapshot);
  const localVersion = snapshot.currentVersion || installed;

  const statusText = (() => {
    if (snapshot.phase === "ready" && snapshot.latestVersion) {
      return `${t("Update ready")}：v${snapshot.latestVersion}`;
    }
    if (snapshot.phase === "downloading") {
      return progress !== null
        ? `${t("Downloading update")} (${progress}%)`
        : t("Downloading update");
    }
    if (snapshot.phase === "installing") {
      return `${t("Restart to update")}…`;
    }
    if (snapshot.latestVersion || snapshot.phase === "upToDate") {
      return updateReleaseStatus(localVersion, snapshot.latestVersion);
    }
    return "";
  })();

  const channel: VersionChannelState = {
    ...EMPTY_VERSION_CHANNEL,
    installed: localVersion,
    detail: identifier,
    latest: snapshot.latestVersion,
    name: snapshot.releaseName,
    publishedAt: snapshot.publishedAt,
    notes: snapshot.notes,
    releaseUrl: snapshot.releaseUrl ?? CODEV_RELEASES_URL,
    checking: updaterBusy,
    status: statusText,
    error: snapshot.error ?? metaError,
  };

  const extraActions = (() => {
    if (snapshot.phase === "ready") {
      return (
        <Button size="sm" onClick={() => void installAndRestart()}>
          {t("Restart and apply")}
        </Button>
      );
    }
    if (snapshot.phase === "available" && snapshot.canInPlaceUpdate) {
      return (
        <Button
          size="sm"
          variant="secondary"
          onClick={() => void downloadUpdate()}
        >
          {t("Download update in background")}
        </Button>
      );
    }
    if (snapshot.phase === "downloading") {
      return (
        <Button
          size="sm"
          variant="secondary"
          onClick={() => void cancelDownload()}
        >
          {t("Cancel download")}
        </Button>
      );
    }
    return null;
  })();

  const progressSection =
    snapshot.phase === "downloading" ? (
      <div className="mt-2.5 max-w-sm space-y-1">
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <div
            className="h-full bg-primary transition-all duration-150"
            style={{ width: `${progress ?? 20}%` }}
          />
        </div>
        <p className="text-[10px] text-muted-foreground">
          {formatUpdateBytes(snapshot.downloadedBytes)}
          {snapshot.totalBytes ? ` / ${formatUpdateBytes(snapshot.totalBytes)}` : ""}
          {progress !== null ? ` (${progress}%)` : ""}
        </p>
      </div>
    ) : snapshot.phase === "ready" ? (
      <p className="mt-2 text-[11px] text-[#425e4f] dark:text-[#a2bdaa]">
        {snapshot.sha256Verified
          ? t("Update downloaded and ready to install on restart")
          : t("In-place update is ready")}
      </p>
    ) : null;

  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <h2 className="flex-1 text-[12px] font-semibold tracking-tight">
          {t("Version")}
        </h2>
        <Button
          variant="ghost"
          size="icon-sm"
          title={t("Refresh local version")}
          aria-label={t("Refresh local version")}
          disabled={metaBusy}
          onClick={() => void loadLocalMeta()}
        >
          <HugeiconsIcon
            icon={Refresh01Icon}
            className={metaBusy ? "animate-spin" : ""}
            size={14}
          />
        </Button>
      </div>
      <SettingCard>
        <SettingRow
          htmlFor="settings-auto-check-updates"
          title={t("Auto-check updates")}
          description={t("Periodically check GitHub for the latest release.")}
          control={
            <Switch
              id="settings-auto-check-updates"
              checked={enabled}
              onCheckedChange={(checked) => void setAutoCheckUpdates(checked)}
            />
          }
        />
        <SettingRow
          htmlFor="settings-auto-download-updates"
          title={t("Auto pre-download updates")}
          description={t(
            "Download verified installers silently in the background so you can update with one click.",
          )}
          control={
            <Switch
              id="settings-auto-download-updates"
              checked={autoDownload}
              disabled={!enabled}
              onCheckedChange={(checked) =>
                void setAutoDownloadUpdates(checked)
              }
            />
          }
        />
        <SettingRow
          title={t("Check interval")}
          description={t("Time between automatic update checks.")}
          control={
            <Select
              value={String(hours)}
              disabled={!enabled}
              onValueChange={(value) => void setUpdateCheckHours(Number(value))}
            >
              <SelectTrigger
                size="sm"
                className="w-24"
                aria-label={t("Update check interval")}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[1, 2, 4, 8, 12, 24, 48, 168].map((value) => (
                  <SelectItem key={value} value={String(value)}>
                    {value} {t("hours")}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
      </SettingCard>
      <VersionChannelCard
        title={t("Local Codev")}
        fallback={t("Not detected")}
        repoUrl={CODEV_REPO_URL}
        channel={channel}
        extraActions={extraActions}
        progressSection={progressSection}
        onCheck={() =>
          void checkForUpdates({ manual: true, autoDownload }).catch(() => undefined)
        }
      />
    </section>
  );
}
