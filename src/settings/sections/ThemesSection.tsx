import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useTheme } from "@/modules/theme";
import { listBuiltinThemes } from "@/modules/theme";
import BlurIcon from "@hugeicons/core-free-icons/BlurIcon";
import CodeIcon from "@hugeicons/core-free-icons/CodeIcon";
import ColorsIcon from "@hugeicons/core-free-icons/ColorsIcon";
import ContrastIcon from "@hugeicons/core-free-icons/ContrastIcon";
import { HugeiconsIcon } from "@hugeicons/react";
import { useMemo } from "react";
import { SettingRow } from "@/shared/ui-primitives";

const THEME_ICONS: Record<string, typeof BlurIcon> = {
  "frosted-glass": BlurIcon,
  "codium-dark": CodeIcon,
  "codev-default": ContrastIcon,
};

/** 主题配色选择，与外观分段控件共用同一种分段外观。 */
export function ThemesSection() {
  const t = useT();
  const { themeId, setThemeId, customThemes } = useTheme();
  const themes = useMemo(
    () => [...listBuiltinThemes(), ...customThemes],
    [customThemes],
  );

  return (
    <SettingRow
      title={t("Theme")}
      control={
        <div className="settings-subnav" role="group" aria-label={t("Theme")}>
          {themes.map((theme) => {
            const selected = themeId === theme.id;
            const icon = THEME_ICONS[theme.id] ?? ColorsIcon;
            return (
              <button
                key={theme.id}
                type="button"
                title={theme.name}
                aria-pressed={selected}
                onClick={() => setThemeId(theme.id)}
                className={cn(
                  "settings-subnav-item",
                  selected && "is-selected",
                )}
              >
                <HugeiconsIcon icon={icon} size={12} strokeWidth={1.75} />
                <span className="max-w-24 truncate">{t(theme.name)}</span>
              </button>
            );
          })}
        </div>
      }
    />
  );
}
