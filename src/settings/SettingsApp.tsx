import { GlobalTitleTooltip } from "@/components/GlobalTitleTooltip";
import { WindowControls } from "@/components/WindowControls";
import { Toaster } from "@/components/ui/sonner";
import { useT } from "@/lib/i18n";
import { IS_MAC, USE_CUSTOM_WINDOW_CONTROLS } from "@/lib/platform";
import { usePreferencesStore } from "@/modules/settings";
import { isTauri } from "@/shared/ipc";
import {
  SettingsNavItem,
  SettingsNavSection,
  SettingsSearch,
  SettingsShell,
  type SettingsSearchItem,
} from "@/shared/ui-primitives";
import { getCurrentWindow } from "@tauri-apps/api/window";
import CodeIcon from "@hugeicons/core-free-icons/CodeIcon";
import ColorsIcon from "@hugeicons/core-free-icons/ColorsIcon";
import Database01Icon from "@hugeicons/core-free-icons/Database01Icon";
import Folder01Icon from "@hugeicons/core-free-icons/Folder01Icon";
import PuzzleIcon from "@hugeicons/core-free-icons/PuzzleIcon";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  useEffect,
  useMemo,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { AppearanceSection } from "./sections/AppearanceSection";
import { DatabaseSection } from "./sections/DatabaseSection";
import { EditorSection } from "./sections/EditorSection";
import { PluginsSection } from "./sections/PluginsSection";
import { VersionSection } from "./sections/VersionSection";
import { WorkspaceSection } from "./sections/WorkspaceSection";

type SettingsTab =
  | "appearance"
  | "editor"
  | "workspace"
  | "plugins"
  | "database"
  | "version";

const SECTIONS: {
  group: "general" | "advanced";
  items: {
    id: SettingsTab;
    label: string;
    subtitle: string;
    icon: typeof ColorsIcon;
    wide?: boolean;
  }[];
}[] = [
  {
    group: "general",
    items: [
      {
        id: "appearance",
        label: "Appearance",
        subtitle: "Color mode, theme, language and UI scale",
        icon: ColorsIcon,
      },
      {
        id: "editor",
        label: "Editor",
        subtitle: "Text, Markdown and saving",
        icon: CodeIcon,
      },
      {
        id: "workspace",
        label: "Workspace",
        subtitle: "File tree and Git visibility",
        icon: Folder01Icon,
      },
      {
        id: "plugins",
        label: "Built-in features",
        subtitle: "Dock panels and agent workspace",
        icon: PuzzleIcon,
      },
    ],
  },
  {
    group: "advanced",
    items: [
      {
        id: "database",
        label: "Data inspector",
        subtitle: "Local codev.sqlite3 tables and read-only SQL",
        icon: Database01Icon,
        wide: true,
      },
      {
        id: "version",
        label: "Version & updates",
        subtitle: "Background download and in-place update",
        icon: Refresh01Icon,
      },
    ],
  },
];

/** 独立设置窗口：统一外壳 + 左侧分区导航 + 单项滚动内容。 */
export function SettingsApp() {
  const t = useT();
  const init = usePreferencesStore((state) => state.init);
  const [tab, setTab] = useState<SettingsTab>("appearance");

  useEffect(() => {
    void init();
  }, [init]);

  const active = useMemo(
    () =>
      SECTIONS.flatMap((section) => section.items).find(
        (item) => item.id === tab,
      ) ?? SECTIONS[0].items[0],
    [tab],
  );

  const searchItems = useMemo<SettingsSearchItem[]>(
    () =>
      SECTIONS.flatMap((section) =>
        section.items.map((item) => ({
          id: item.id,
          label: t(item.label),
          group: section.group === "general" ? t("General") : t("Advanced"),
          keywords: `${item.label} ${item.subtitle}`,
        })),
      ),
    [t],
  );

  const handleWindowDrag = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || !isTauri()) return;
    if (
      event.target instanceof Element &&
      event.target.closest(
        'button, a, input, textarea, select, [role="tab"], [data-no-drag]',
      )
    ) {
      return;
    }
    void getCurrentWindow()
      .startDragging()
      .catch(() => {});
  };

  return (
    <div className="codev-settings-surface flex h-screen flex-col overflow-hidden bg-background text-foreground select-none">
      <SettingsShell
        wide={Boolean(active.wide)}
        navigation={
          <>
            <div className="settings-nav-brand" data-tauri-drag-region>
              <h2>{t("Settings")}</h2>
            </div>
            <SettingsSearch
              items={searchItems}
              onSelect={(id) => setTab(id as SettingsTab)}
              placeholder={t("Search settings…")}
            />
            {SECTIONS.map((section) => (
              <SettingsNavSection
                key={section.group}
                label={
                  section.group === "general" ? t("General") : t("Advanced")
                }
              >
                {section.items.map((item) => (
                  <SettingsNavItem
                    key={item.id}
                    active={tab === item.id}
                    label={t(item.label)}
                    icon={
                      <HugeiconsIcon
                        icon={item.icon}
                        size={15}
                        strokeWidth={1.75}
                      />
                    }
                    onClick={() => setTab(item.id)}
                  />
                ))}
              </SettingsNavSection>
            ))}
          </>
        }
        header={
          <div
            className="flex min-w-0 flex-1 items-center gap-3"
            data-tauri-drag-region
            onPointerDown={handleWindowDrag}
            style={IS_MAC ? { paddingLeft: 76 } : undefined}
          >
            <div className="min-w-0 flex-1" data-tauri-drag-region>
              <div className="settings-header-title" data-tauri-drag-region>
                {t(active.label)}
              </div>
              <div className="settings-header-subtitle" data-tauri-drag-region>
                {t(active.subtitle)}
              </div>
            </div>
            {USE_CUSTOM_WINDOW_CONTROLS && (
              <div data-no-drag>
                <WindowControls closeOnly />
              </div>
            )}
          </div>
        }
      >
        {tab === "appearance" && <AppearanceSection />}
        {tab === "editor" && <EditorSection />}
        {tab === "workspace" && <WorkspaceSection />}
        {tab === "plugins" && <PluginsSection />}
        {tab === "database" && <DatabaseSection />}
        {tab === "version" && <VersionSection />}
      </SettingsShell>
      <Toaster position="bottom-right" />
      <GlobalTitleTooltip />
    </div>
  );
}
