import { useT } from "@/lib/i18n";
import { listBuiltinThemes, useTheme } from "@/modules/theme";
import { SettingRow, SettingSegmentedControl } from "@/shared/ui-primitives";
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

/** 渲染紧凑的主题选择行，嵌入通用分组卡内 */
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
        <SettingSegmentedControl
          value={themeId}
          onChange={setThemeId}
          className="w-max max-w-none flex-nowrap"
          options={themes.map((theme) => {
            const icon = THEME_ICONS[theme.id] ?? ColorsIcon;
            return {
              value: theme.id,
              title: theme.name,
              icon: <HugeiconsIcon icon={icon} size={12} strokeWidth={1.75} />,
              label: <span className="max-w-24 truncate">{t(theme.name)}</span>,
            };
          })}
        />
      }
    />
  );
}
