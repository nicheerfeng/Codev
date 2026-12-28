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
  SettingSlider,
} from "@/shared/ui-primitives";
import ComputerIcon from "@hugeicons/core-free-icons/ComputerIcon";
import Moon02Icon from "@hugeicons/core-free-icons/Moon02Icon";
import Sun03Icon from "@hugeicons/core-free-icons/Sun03Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { GlassBackgroundSection } from "./GlassBackgroundSection";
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

      <GlassBackgroundSection />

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
          <SettingSlider
            value={zoomLevel}
            min={ZOOM_MIN}
            max={ZOOM_MAX}
            step={ZOOM_STEP}
            formatValue={(value) => `${Math.round(value * 100)}%`}
            onChange={(next) => void setZoomLevel(next)}
          />
        }
      />
    </SettingCard>
  );
}
