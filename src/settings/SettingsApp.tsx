import { GlobalTitleTooltip } from "@/components/GlobalTitleTooltip";
import { WindowControls } from "@/components/WindowControls";
import { Toaster } from "@/components/ui/sonner";
import { useT } from "@/lib/i18n";
import { IS_MAC, USE_CUSTOM_WINDOW_CONTROLS } from "@/lib/platform";
import { usePreferencesStore } from "@/modules/settings";
import { isTauri } from "@/shared/ipc";
import {
  SettingSection,
  SettingsSidebarNav,
  type SettingsSidebarNavSection,
} from "@/shared/ui-primitives";
import CodeIcon from "@hugeicons/core-free-icons/CodeIcon";
import Database01Icon from "@hugeicons/core-free-icons/Database01Icon";
import GitBranchIcon from "@hugeicons/core-free-icons/GitBranchIcon";
import GridViewIcon from "@hugeicons/core-free-icons/GridViewIcon";
import InformationCircleIcon from "@hugeicons/core-free-icons/InformationCircleIcon";
import Settings01Icon from "@hugeicons/core-free-icons/Settings01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type HTMLAttributes,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { DatabaseSection } from "./sections/DatabaseSection";
import { EditorSection } from "./sections/EditorSection";
import { GeneralSection } from "./sections/GeneralSection";
import { GitSection } from "./sections/GitSection";
import { PluginsSection } from "./sections/PluginsSection";
import { VersionSection } from "./sections/VersionSection";

type SettingsPanelId =
  | "general"
  | "editor"
  | "git"
  | "plugins"
  | "database"
  | "version";

const PREFERENCE_PANELS = [
  { id: "general", labelKey: "General", icon: Settings01Icon },
  { id: "editor", labelKey: "Editor", icon: CodeIcon },
  { id: "git", labelKey: "Git", icon: GitBranchIcon },
] as const;

const SYSTEM_PANELS = [
  { id: "plugins", labelKey: "Plugins", icon: GridViewIcon },
  { id: "database", labelKey: "Database", icon: Database01Icon },
  { id: "version", labelKey: "Version", icon: InformationCircleIcon },
] as const;

const ORDERED_PANELS: readonly SettingsPanelId[] = [
  "general",
  "editor",
  "git",
  "plugins",
  "database",
  "version",
];

/** 渲染单页连续滚动 + 左侧定位导航的宿主设置窗口 */
export function SettingsApp() {
  const t = useT();
  const init = usePreferencesStore((state) => state.init);
  const [panel, setPanel] = useState<SettingsPanelId>("general");
  const mainRef = useRef<HTMLElement | null>(null);
  const sectionRefs = useRef<Record<SettingsPanelId, HTMLElement | null>>({
    general: null,
    editor: null,
    git: null,
    plugins: null,
    database: null,
    version: null,
  });
  const scrollLockUntilRef = useRef<number>(0);

  useEffect(() => {
    void init();
  }, [init]);

  const scrollToPanel = useCallback((id: SettingsPanelId) => {
    setPanel(id);
    const container = mainRef.current;
    if (!container) return;
    if (id === "general") {
      scrollLockUntilRef.current = Date.now() + 450;
      container.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    const target = sectionRefs.current[id];
    if (!target) return;

    scrollLockUntilRef.current = Date.now() + 450;
    const containerTop = container.getBoundingClientRect().top;
    const targetTop = target.getBoundingClientRect().top;
    const nextScrollTop = container.scrollTop + (targetTop - containerTop) - 16;
    container.scrollTo({
      top: Math.max(0, nextScrollTop),
      behavior: "smooth",
    });
  }, []);

  const handleMainScroll = useCallback(() => {
    if (Date.now() < scrollLockUntilRef.current) return;
    const container = mainRef.current;
    if (!container) return;

    if (
      container.scrollTop + container.clientHeight >=
      container.scrollHeight - 8
    ) {
      setPanel(ORDERED_PANELS[ORDERED_PANELS.length - 1]);
      return;
    }

    const containerTop = container.getBoundingClientRect().top;
    let current: SettingsPanelId = ORDERED_PANELS[0];
    for (const id of ORDERED_PANELS) {
      const el = sectionRefs.current[id];
      if (!el) continue;
      const offsetFromTop = el.getBoundingClientRect().top - containerTop;
      if (offsetFromTop <= 56) {
        current = id;
      }
    }
    setPanel(current);
  }, []);

  const handleWindowDrag = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || !isTauri()) return;
    if (
      event.target instanceof Element &&
      event.target.closest(
        'button, a, input, textarea, select, [role="tab"], [role="slider"], [role="switch"], [data-frost="setting"], [data-no-drag]',
      )
    ) {
      return;
    }
    void getCurrentWindow().startDragging().catch(() => {});
  };

  const navSections = useMemo<SettingsSidebarNavSection[]>(
    () => [
      {
        label: t("Preferences"),
        items: PREFERENCE_PANELS.map(({ id, labelKey, icon }) => ({
          id,
          label: labelKey === "Git" ? "Git" : t(labelKey),
          icon: <HugeiconsIcon icon={icon} size={15} />,
        })),
      },
      {
        label: t("Extensions & System"),
        items: SYSTEM_PANELS.map(({ id, labelKey, icon }) => ({
          id,
          label: t(labelKey),
          icon: <HugeiconsIcon icon={icon} size={15} />,
        })),
      },
    ],
    [t],
  );

  return (
    <div className="codev-settings-surface flex h-screen flex-col overflow-hidden bg-background text-foreground select-none">
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <SettingsSidebarNav
          title={t("Settings")}
          ariaLabel={t("Settings")}
          sections={navSections}
          activeId={panel}
          onSelect={(id) => scrollToPanel(id as SettingsPanelId)}
          headerProps={
            {
              "data-tauri-drag-region": true,
              onPointerDown: handleWindowDrag,
            } as HTMLAttributes<HTMLDivElement>
          }
          headerClassName={
            IS_MAC
              ? "h-auto cursor-grab pt-5 pb-2.5 active:cursor-grabbing"
              : "cursor-grab active:cursor-grabbing"
          }
        />

        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-background">
          {USE_CUSTOM_WINDOW_CONTROLS && (
            <div className="pointer-events-none absolute top-0 right-0 z-20 flex h-[52px] items-center pr-3">
              <div className="pointer-events-auto flex h-full items-center">
                <WindowControls closeOnly />
              </div>
            </div>
          )}

          <main
            ref={mainRef}
            onScroll={handleMainScroll}
            onPointerDown={handleWindowDrag}
            className="min-h-0 flex-1 overflow-y-auto px-5 pt-4 pb-12 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            <div className="mx-auto flex w-full max-w-2xl flex-col gap-7">
              <SettingSection
                ref={(el) => {
                  sectionRefs.current.general = el;
                }}
                title={t("General")}
              >
                <GeneralSection />
              </SettingSection>

              <SettingSection
                ref={(el) => {
                  sectionRefs.current.editor = el;
                }}
                title={t("Editor")}
              >
                <EditorSection />
              </SettingSection>

              <SettingSection
                ref={(el) => {
                  sectionRefs.current.git = el;
                }}
                title="Git"
              >
                <GitSection />
              </SettingSection>

              <SettingSection
                ref={(el) => {
                  sectionRefs.current.plugins = el;
                }}
                title={t("Plugins")}
              >
                <PluginsSection />
              </SettingSection>

              <section
                ref={(el) => {
                  sectionRefs.current.database = el;
                }}
              >
                <DatabaseSection title={t("Database")} />
              </section>

              <SettingSection
                ref={(el) => {
                  sectionRefs.current.version = el;
                }}
                title={t("Version")}
              >
                <VersionSection />
              </SettingSection>
            </div>
          </main>
        </div>
      </div>

      <Toaster position="bottom-right" />
      <GlobalTitleTooltip />
    </div>
  );
}
