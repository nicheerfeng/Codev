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

/** 渲染紧凑的主题选择，与外观分段控件保持一致视觉语言。 */
export function ThemesSection() {
  const t = useT();
  const { themeId, setThemeId, customThemes } = useTheme();
  const themes = useMemo(
    () => [...listBuiltinThemes(), ...customThemes],
    [customThemes],
  );

  return (
    <SettingRow variant="surface"
      title={t("Theme")}
      description={t("Choose the app and editor color palette.")}
    >
      <div className="inline-flex w-max max-w-none flex-nowrap items-center gap-0.5 rounded-md border border-border/60 bg-muted/40 p-0.5">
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
                "inline-flex h-6 items-center gap-1 rounded-[5px] border px-2 text-[11px] transition-colors",
                selected
                  ? "border-foreground/15 bg-accent text-accent-foreground shadow-xs"
                  : "border-transparent text-muted-foreground hover:bg-muted/70 hover:text-foreground",
              )}
            >
              <HugeiconsIcon icon={icon} size={12} strokeWidth={1.75} />
              <span className="max-w-24 truncate">{t(theme.name)}</span>
            </button>
          );
        })}
      </div>
    </SettingRow>
  );
}
