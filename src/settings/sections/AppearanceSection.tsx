import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { useT } from "@/lib/i18n";
import type { Locale } from "@/lib/i18n/types";
import { cn } from "@/lib/utils";
import {
  setLocale,
  setZoomLevel,
  usePreferencesStore,
} from "@/modules/settings";
import { useTheme } from "@/modules/theme";
import { SettingGroup, SettingRow } from "@/shared/ui-primitives";
import ComputerIcon from "@hugeicons/core-free-icons/ComputerIcon";
import Moon02Icon from "@hugeicons/core-free-icons/Moon02Icon";
import Sun03Icon from "@hugeicons/core-free-icons/Sun03Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { ThemesSection } from "./ThemesSection";

const APPEARANCE: {
  id: "system" | "light" | "dark";
  label: string;
  icon: typeof ComputerIcon;
}[] = [
  { id: "system", label: "System", icon: ComputerIcon },
  { id: "light", label: "Light", icon: Sun03Icon },
  { id: "dark", label: "Dark", icon: Moon02Icon },
];

const ZOOM_MIN = 0.5;
const ZOOM_MAX = 2.0;
const ZOOM_STEP = 0.05;

/** 外观：明暗模式、主题配色、语言与全局缩放。 */
export function AppearanceSection() {
  const { mode, setMode } = useTheme();
  const t = useT();
  const locale = usePreferencesStore((s) => s.locale);
  const zoomLevel = usePreferencesStore((s) => s.zoomLevel);

  return (
    <SettingGroup title={t("Appearance")}>
      <SettingRow
        title={t("Color mode")}
        control={
          <div
            className="settings-subnav"
            role="group"
            aria-label={t("Color mode")}
          >
            {APPEARANCE.map((option) => (
              <button
                key={option.id}
                type="button"
                aria-pressed={mode === option.id}
                onClick={() => setMode(option.id)}
                className={cn(
                  "settings-subnav-item",
                  mode === option.id && "is-selected",
                )}
              >
                <HugeiconsIcon
                  icon={option.icon}
                  size={12}
                  strokeWidth={1.75}
                />
                {t(option.label)}
              </button>
            ))}
          </div>
        }
      />
      <ThemesSection />
      <SettingRow
        title={t("Language")}
        control={
          <Select
            value={locale}
            onValueChange={(value) => void setLocale(value as Locale)}
          >
            <SelectTrigger
              size="sm"
              className="w-28"
              aria-label={t("Language")}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="zh">中文</SelectItem>
              <SelectItem value="en">English</SelectItem>
            </SelectContent>
          </Select>
        }
      />
      <SettingRow
        title={t("UI zoom level")}
        hint={t("Adjust global interface text and layout scale.")}
        control={
          <div className="flex w-44 items-center gap-2.5">
            <Slider
              value={[zoomLevel]}
              min={ZOOM_MIN}
              max={ZOOM_MAX}
              step={ZOOM_STEP}
              onValueChange={(value) => void setZoomLevel(value[0] ?? 1)}
            />
            <button
              type="button"
              title={t("Reset")}
              onClick={() => void setZoomLevel(1)}
              className="w-9 text-right text-[11px] tabular-nums text-muted-foreground transition-colors hover:text-foreground"
            >
              {Math.round(zoomLevel * 100)}%
            </button>
          </div>
        }
      />
    </SettingGroup>
  );
}
