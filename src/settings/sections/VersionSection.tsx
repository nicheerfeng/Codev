import { Button } from "@/components/ui/button";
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
  fetchLatestRelease,
  parseDottedVersion,
  updateReleaseStatus,
  type LatestRelease,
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
import { SettingCard, SettingRow, SettingSelect } from "@/shared/ui-primitives";
import { getVersion } from "@tauri-apps/api/app";
import { useCallback, useEffect, useState } from "react";

const RELEASE_CACHE_KEY = "codev:settings:latest-release-cache";

function readCachedRelease(): LatestRelease | null {
  try {
    const raw = window.localStorage.getItem(RELEASE_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LatestRelease>;
    if (typeof parsed !== "object" || parsed === null) return null;
    return {
      latest: typeof parsed.latest === "string" ? parsed.latest : null,
      name: typeof parsed.name === "string" ? parsed.name : null,
      publishedAt:
        typeof parsed.publishedAt === "string" ? parsed.publishedAt : null,
      notes: typeof parsed.notes === "string" ? parsed.notes : null,
      releaseUrl:
        typeof parsed.releaseUrl === "string" ? parsed.releaseUrl : null,
    };
  } catch {
    return null;
  }
}

function writeCachedRelease(release: LatestRelease): void {
  try {
    window.localStorage.setItem(RELEASE_CACHE_KEY, JSON.stringify(release));
  } catch {
    // 忽略本地存储配额或隐私模式异常
  }
}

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
  const [metaError, setMetaError] = useState("");
  const [cachedRelease, setCachedRelease] = useState<LatestRelease | null>(() =>
    readCachedRelease(),
  );

  const loadLocalMeta = useCallback(async () => {
    setMetaError("");
    try {
      const version = await getVersion();
      setInstalled(parseDottedVersion(version) ?? version);
      await initUpdater().catch(() => undefined);
    } catch (value) {
      setMetaError(String(value));
    }
  }, [initUpdater]);

  useEffect(() => {
    void loadLocalMeta();
  }, [loadLocalMeta]);

  const snapshotNotes = snapshot.notes?.trim() || null;

  const syncLatestReleaseNotes = useCallback(async () => {
    try {
      const release = await fetchLatestRelease("codev");
      const fetchedNotes = release.notes?.trim() || null;
      if (!fetchedNotes && !release.latest) return;
      setCachedRelease((prev) => {
        const next: LatestRelease = {
          latest: release.latest || prev?.latest || null,
          name: release.name || prev?.name || null,
          publishedAt: release.publishedAt || prev?.publishedAt || null,
          notes: fetchedNotes || prev?.notes?.trim() || null,
          releaseUrl: release.releaseUrl || prev?.releaseUrl || null,
        };
        writeCachedRelease(next);
        return next;
      });
    } catch {
      // 离线或限流时静默保留现有缓存
    }
  }, []);

  useEffect(() => {
    if (!snapshotNotes && !snapshot.latestVersion) return;
    setCachedRelease((prev) => {
      const next: LatestRelease = {
        latest: snapshot.latestVersion || prev?.latest || null,
        name: snapshot.releaseName || prev?.name || null,
        publishedAt: snapshot.publishedAt || prev?.publishedAt || null,
        notes: snapshotNotes || prev?.notes?.trim() || null,
        releaseUrl: snapshot.releaseUrl || prev?.releaseUrl || null,
      };
      writeCachedRelease(next);
      return next;
    });
  }, [
    snapshot.latestVersion,
    snapshot.releaseName,
    snapshot.publishedAt,
    snapshotNotes,
    snapshot.releaseUrl,
  ]);

  useEffect(() => {
    if (snapshotNotes) return;
    void syncLatestReleaseNotes();
  }, [snapshotNotes, syncLatestReleaseNotes]);

  const handleCheckUpdates = useCallback(() => {
    void checkForUpdates({ manual: true }).then((next) => {
      if (!next.notes?.trim()) {
        void syncLatestReleaseNotes();
      }
    });
  }, [checkForUpdates, syncLatestReleaseNotes]);

  const progress = downloadProgressPercent(snapshot);
  const localVersion = snapshot.currentVersion || installed;
  const effectiveLatest = snapshot.latestVersion || cachedRelease?.latest || null;
  const effectiveName = snapshot.releaseName || cachedRelease?.name || null;
  const effectivePublishedAt =
    snapshot.publishedAt || cachedRelease?.publishedAt || null;
  const effectiveNotes = snapshotNotes || cachedRelease?.notes?.trim() || null;
  const effectiveReleaseUrl =
    snapshot.releaseUrl || cachedRelease?.releaseUrl || CODEV_RELEASES_URL;

  const statusText = (() => {
    if (snapshot.phase === "ready" && effectiveLatest) {
      return `${t("Update ready")} v${effectiveLatest}`;
    }
    if (snapshot.phase === "downloading") {
      return progress !== null
        ? `${t("Downloading update")} (${progress}%)`
        : t("Downloading update");
    }
    if (snapshot.phase === "installing") {
      return `${t("Restart to update")}…`;
    }
    if (effectiveLatest || snapshot.phase === "upToDate") {
      return updateReleaseStatus(localVersion, effectiveLatest);
    }
    return "";
  })();

  const channel: VersionChannelState = {
    ...EMPTY_VERSION_CHANNEL,
    installed: localVersion,
    latest: effectiveLatest,
    name: effectiveName,
    publishedAt: effectivePublishedAt,
    notes: effectiveNotes,
    releaseUrl: effectiveReleaseUrl,
    checking: updaterBusy,
    status: statusText,
    error: snapshot.error ?? metaError,
  };

  const extraActions = (() => {
    if (snapshot.phase === "ready") {
      return (
        <Button
          size="xs"
          className="h-7 rounded-md px-2.5 text-[11px]"
          onClick={() => void installAndRestart()}
        >
          {t("Restart and apply")}
        </Button>
      );
    }
    if (snapshot.phase === "available" && snapshot.canInPlaceUpdate) {
      return (
        <Button
          size="xs"
          variant="secondary"
          className="h-7 rounded-md px-2.5 text-[11px]"
          onClick={() => void downloadUpdate()}
        >
          {t("Download update in background")}
        </Button>
      );
    }
    if (snapshot.phase === "downloading") {
      return (
        <Button
          size="xs"
          variant="secondary"
          className="h-7 rounded-md px-2.5 text-[11px]"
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
      <div className="flex items-center gap-2.5">
        <div className="h-1 flex-1 overflow-hidden rounded-full bg-foreground/15">
          <div
            className="h-full bg-foreground/60 transition-all duration-150"
            style={{ width: `${progress ?? 20}%` }}
          />
        </div>
        <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">
          {formatUpdateBytes(snapshot.downloadedBytes)}
          {snapshot.totalBytes ? ` / ${formatUpdateBytes(snapshot.totalBytes)}` : ""}
          {progress !== null ? ` (${progress}%)` : ""}
        </span>
      </div>
    ) : snapshot.phase === "ready" ? (
      <p className="text-[11px] text-muted-foreground">
        {snapshot.sha256Verified
          ? t("Update downloaded and ready to install on restart")
          : t("In-place update is ready")}
      </p>
    ) : null;

  return (
    <section className="flex flex-col gap-3">
      <VersionChannelCard
        title="Codev"
        fallback={t("Not detected")}
        repoUrl={CODEV_REPO_URL}
        channel={channel}
        extraActions={extraActions}
        progressSection={progressSection}
        onCheck={handleCheckUpdates}
      />

      <SettingCard>
        <SettingRow
          htmlFor="settings-auto-check-updates"
          title={t("Auto-check updates")}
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
          info={t("Download verified installers silently in the background")}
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
          control={
            <SettingSelect
              value={String(hours)}
              disabled={!enabled}
              ariaLabel={t("Update check interval")}
              onValueChange={(value) => void setUpdateCheckHours(Number(value))}
              options={[1, 2, 4, 8, 12, 24, 48, 168].map((value) => ({
                value: String(value),
                label: `${value} ${t("hours")}`,
              }))}
            />
          }
        />
      </SettingCard>
    </section>
  );
}
