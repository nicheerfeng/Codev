import { useT } from "@/lib/i18n";
import { usePreferencesStore } from "@/modules/settings/preferences";
import {
  setAutoCheckUpdates,
  setUpdateCheckHours,
} from "@/modules/settings/store";
import { useCallback, useEffect, useState } from "react";
import { getIdentifier, getVersion } from "@tauri-apps/api/app";
import { HugeiconsIcon } from "@hugeicons/react";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { SettingCard, SettingRow } from "@/modules/agent/SettingPrimitives";
import {
  EMPTY_VERSION_CHANNEL,
  VersionChannelCard,
  type VersionChannelState,
} from "@/components/VersionChannelCard";
import {
  CODEV_RELEASES_URL,
  CODEV_REPO_URL,
  fetchLatestRelease,
  parseDottedVersion,
  updateReleaseStatus,
} from "@/lib/releaseChannel";

/** 主设置只负责 Codev 本机版本和 GitHub 发行检测。 */
export function VersionSection() {
  const t = useT();
  const enabled = usePreferencesStore((state) => state.autoCheckUpdates);
  const hours = usePreferencesStore((state) => state.updateCheckHours);
  const [channel, setChannel] = useState<VersionChannelState>({
    ...EMPTY_VERSION_CHANNEL,
    releaseUrl: CODEV_RELEASES_URL,
  });
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    setBusy(true);
    setChannel((current) => ({ ...current, error: "", status: "" }));
    try {
      const [version, identifier] = await Promise.all([
        getVersion(),
        getIdentifier().catch(() => null),
      ]);
      setChannel((current) => ({
        ...current,
        installed: parseDottedVersion(version) ?? version,
        detail: identifier,
        error: "",
      }));
    } catch (value) {
      setChannel((current) => ({ ...current, error: String(value) }));
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const check = async () => {
    setChannel((current) => ({
      ...current,
      checking: true,
      error: "",
      status: "",
    }));
    try {
      const result = await fetchLatestRelease("codev");
      setChannel((current) => ({
        ...current,
        latest: result.latest,
        name: result.name,
        publishedAt: result.publishedAt,
        notes: result.notes,
        releaseUrl: result.releaseUrl ?? current.releaseUrl,
        status: updateReleaseStatus(current.installed, result.latest),
      }));
    } catch (value) {
      setChannel((current) => ({ ...current, error: String(value) }));
    } finally {
      setChannel((current) => ({ ...current, checking: false }));
    }
  };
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
          disabled={busy}
          onClick={() => void load()}
        >
          <HugeiconsIcon
            icon={Refresh01Icon}
            className={busy ? "animate-spin" : ""}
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
        onCheck={() => void check()}
      />
    </section>
  );
}
