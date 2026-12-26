import { Slider } from "@/components/ui/slider";
import { useT } from "@/lib/i18n";
import type { Locale } from "@/lib/i18n/types";
import type { ThemePref } from "@/modules/settings";
import {
  setLocale,
  setZoomLevel,
  usePreferencesStore,
} from "@/modules/settings";
import { useTheme } from "@/modules/theme";
import {
  SettingCard,
  SettingRow,
  SettingSegmentedControl,
  SettingSelect,
} from "@/shared/ui-primitives";
import ComputerIcon from "@hugeicons/core-free-icons/ComputerIcon";
import Moon02Icon from "@hugeicons/core-free-icons/Moon02Icon";
import Sun03Icon from "@hugeicons/core-free-icons/Sun03Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { ThemesSection } from "./ThemesSection";

const APPEARANCE: {
  id: ThemePref;
  label: string;
  icon: typeof ComputerIcon;
}[] = [
  { id: "system", label: "System", icon: ComputerIcon },
  { id: "light", label: "Light", icon: Sun03Icon },
  { id: "dark", label: "Dark", icon: Moon02Icon },
];

const LOCALE_OPTIONS = [
  { value: "zh", label: "中文" },
  { value: "en", label: "English" },
] as const;

const ZOOM_MIN = 0.5;
const ZOOM_MAX = 2.0;
const ZOOM_STEP = 0.05;

/** 渲染紧凑的外观、主题、语言和缩放设置 */
export function GeneralSection() {
  const { mode, setMode } = useTheme();
  const t = useT();
  const locale = usePreferencesStore((s) => s.locale);
  const zoomLevel = usePreferencesStore((s) => s.zoomLevel);

  return (
    <SettingCard>
      <SettingRow
        title={t("Appearance")}
        control={
          <SettingSegmentedControl
            value={mode}
            onChange={setMode}
            options={APPEARANCE.map((option) => ({
              value: option.id,
              label: t(option.label),
              icon: (
                <HugeiconsIcon
                  icon={option.icon}
                  size={12}
                  strokeWidth={1.75}
                />
              ),
            }))}
          />
        }
      />

      <ThemesSection />

      <SettingRow
        title={t("Language")}
        control={
          <SettingSelect<Locale>
            value={locale}
            onValueChange={(value) => void setLocale(value)}
            ariaLabel={t("Language")}
            options={LOCALE_OPTIONS}
          />
        }
      />

      <SettingRow
        title={t("UI zoom level")}
        info="Ctrl + / - / 0"
        control={
          <div className="flex w-36 shrink-0 items-center gap-2">
            <Slider
              value={[zoomLevel]}
              min={ZOOM_MIN}
              max={ZOOM_MAX}
              step={ZOOM_STEP}
              onValueChange={(value) => void setZoomLevel(value[0] ?? 1)}
            />
            <span className="w-8 text-right text-[10px] tabular-nums text-muted-foreground">
              {Math.round(zoomLevel * 100)}%
            </span>
          </div>
        }
      />
    </SettingCard>
  );
}
