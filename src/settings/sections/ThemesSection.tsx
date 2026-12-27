import { useT } from "@/lib/i18n";
import { GLASS_OPACITY_MAX, GLASS_OPACITY_MIN } from "@/modules/settings";
import { listBuiltinThemes, useTheme } from "@/modules/theme";
import {
  SettingRow,
  SettingSegmentedControl,
  SettingSlider,
} from "@/shared/ui-primitives";
import BlurIcon from "@hugeicons/core-free-icons/BlurIcon";
import CodeIcon from "@hugeicons/core-free-icons/CodeIcon";
import ColorsIcon from "@hugeicons/core-free-icons/ColorsIcon";
import ContrastIcon from "@hugeicons/core-free-icons/ContrastIcon";
import { HugeiconsIcon } from "@hugeicons/react";
import { useMemo } from "react";

const THEME_ICONS: Record<string, typeof BlurIcon> = {
  "frosted-glass": BlurIcon,
  "codium-dark": CodeIcon,
  "codev-default": ContrastIcon,
};

/** 渲染紧凑的主题选择行与暗色玻璃透明度滑块，嵌入通用分组卡内 */
export function ThemesSection() {
  const t = useT();
  const {
    themeId,
    setThemeId,
    customThemes,
    activeTheme,
    resolvedMode,
    glassOpacity,
    setGlassOpacity,
  } = useTheme();
  const themes = useMemo(
    () => [...listBuiltinThemes(), ...customThemes],
    [customThemes],
  );
  const isFrosted = activeTheme.material === "frosted-glass";

  return (
    <>
      <SettingRow
        title={t("Theme")}
        control={
          <SettingSegmentedControl
            value={themeId}
            onChange={setThemeId}
            className="w-max max-w-none flex-nowrap"
            options={themes.map((theme) => {
              const icon = THEME_ICONS[theme.id] ?? ColorsIcon;
              return {
                value: theme.id,
                title: theme.name,
                icon: (
                  <HugeiconsIcon icon={icon} size={12} strokeWidth={1.75} />
                ),
                label: (
                  <span className="max-w-24 truncate">{t(theme.name)}</span>
                ),
              };
            })}
          />
        }
      />

      {isFrosted && (
        <SettingRow
          title={t("Dark glass opacity")}
          description={
            resolvedMode === "light"
              ? t("Light mode stays near-opaque to keep text legible over bright wallpapers.")
              : undefined
          }
          control={
            <SettingSlider
              value={glassOpacity}
              min={GLASS_OPACITY_MIN}
              max={GLASS_OPACITY_MAX}
              step={0.05}
              disabled={resolvedMode === "light"}
              formatValue={(value) =>
                value >= 0.995 ? t("Solid") : `${Math.round(value * 100)}%`
              }
              onChange={setGlassOpacity}
            />
          }
        />
      )}
    </>
  );
}
