import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/lib/i18n";
import type { Locale } from "@/lib/i18n/types";
import { cn } from "@/lib/utils";
import { usePreferencesStore } from "@/modules/settings";
import type { ThemePref } from "@/modules/settings";
import {
  setLocale,
  setShowHidden,
  setZoomLevel,
} from "@/modules/settings";
import { useTheme } from "@/modules/theme";
import ComputerIcon from "@hugeicons/core-free-icons/ComputerIcon";
import Moon02Icon from "@hugeicons/core-free-icons/Moon02Icon";
import Sun03Icon from "@hugeicons/core-free-icons/Sun03Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { SettingRow } from "@/shared/ui-primitives";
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

const ZOOM_MIN = 0.5;
const ZOOM_MAX = 2.0;
const ZOOM_STEP = 0.05;

/** 渲染紧凑的外观、语言、缩放和文件树设置。 */
export function GeneralSection() {
  const { mode, setMode } = useTheme();
  const t = useT();
  const locale = usePreferencesStore((s) => s.locale);
  const showHidden = usePreferencesStore((s) => s.showHidden);
  const zoomLevel = usePreferencesStore((s) => s.zoomLevel);

  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-[12px] font-semibold tracking-tight">
        {t("General")}
      </h2>
      <SettingRow variant="surface"
        title={t("Appearance")}
        description={t("Follow system or choose light and dark mode.")}
      >
        <div className="inline-flex items-center gap-0.5 rounded-md border border-border/60 bg-muted/40 p-0.5">
          {APPEARANCE.map((option) => (
            <button
              key={option.id}
              type="button"
              aria-pressed={mode === option.id}
              onClick={() => setMode(option.id)}
              className={cn(
                "inline-flex h-6 items-center gap-1 rounded-[5px] border px-2 text-[11px] transition-colors",
                mode === option.id
                  ? "border-foreground/15 bg-accent text-accent-foreground shadow-xs"
                  : "border-transparent text-muted-foreground hover:bg-muted/70 hover:text-foreground",
              )}
            >
              <HugeiconsIcon icon={option.icon} size={12} strokeWidth={1.75} />
              {t(option.label)}
            </button>
          ))}
        </div>
      </SettingRow>
      <ThemesSection />
      <SettingRow variant="surface" title={t("Language")} description={t("Interface language")}>
        <Select
          value={locale}
          onValueChange={(value) => void setLocale(value as Locale)}
        >
          <SelectTrigger value={locale} className="h-7 w-24 text-[11px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="zh" className="text-[11px]">
              中文
            </SelectItem>
            <SelectItem value="en" className="text-[11px]">
              English
            </SelectItem>
          </SelectContent>
        </Select>
      </SettingRow>
      <SettingRow variant="surface"
        title={t("UI zoom level")}
        description={t("Adjust global interface text and layout scale.")}
      >
        <div className="flex w-36 items-center gap-2">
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
      </SettingRow>
      <SettingRow variant="surface"
        title={t("Show hidden files")}
        description={t(
          "Include dot-prefixed files and folders (.env, .gitignore, .config) in the file explorer and search.",
        )}
      >
        <Switch
          checked={showHidden}
          onCheckedChange={(value) => void setShowHidden(value)}
        />
      </SettingRow>
    </section>
  );
}
