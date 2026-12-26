import { GlobalTitleTooltip } from "@/components/GlobalTitleTooltip";
import { WindowControls } from "@/components/WindowControls";
import { Button } from "@/components/ui/button";
import { Toaster } from "@/components/ui/sonner";
import { useT } from "@/lib/i18n";
import { IS_MAC, USE_CUSTOM_WINDOW_CONTROLS } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { usePreferencesStore } from "@/modules/settings";
import { isTauri } from "@/shared/ipc";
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
  useRef,
  useState,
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
    const target = sectionRefs.current[id];
    if (!container || !target) return;

    scrollLockUntilRef.current = Date.now() + 450;
    const containerTop = container.getBoundingClientRect().top;
    const targetTop = target.getBoundingClientRect().top;
    const nextScrollTop = container.scrollTop + (targetTop - containerTop) - 8;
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
      event.target.closest('button, a, input, textarea, select, [role="tab"], [data-no-drag]')
    ) {
      return;
    }
    void getCurrentWindow().startDragging().catch(() => {});
  };

  const navItemProps = (id: SettingsPanelId) => ({
    variant: panel === id ? ("secondary" as const) : ("ghost" as const),
    className: cn(
      "w-full justify-start gap-2 px-2.5 text-xs",
      panel === id ? "font-medium text-foreground" : "text-muted-foreground",
    ),
    onClick: () => scrollToPanel(id),
  });

  return (
    <div className="codev-settings-surface flex h-screen flex-col overflow-hidden bg-background text-foreground select-none">
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <nav
          aria-label={t("Settings")}
          className="flex w-[176px] shrink-0 flex-col gap-3.5 overflow-y-auto border-r border-border/50 bg-muted/20 px-2.5 pt-3 pb-3.5"
        >
          <div
            data-tauri-drag-region
            onPointerDown={handleWindowDrag}
            className={cn(
              "cursor-grab border-b border-border/45 px-2 pb-2.5 active:cursor-grabbing",
              IS_MAC ? "pt-5" : "pt-0.5",
            )}
          >
            <h2
              data-tauri-drag-region
              className="text-[13px] font-semibold tracking-tight text-foreground"
            >
              {t("Settings")}
            </h2>
          </div>

          <div className="flex flex-col gap-0.5">
            <span className="px-2 pt-0.5 pb-1 text-[10px] font-medium tracking-wide text-muted-foreground">
              偏好
            </span>
            {PREFERENCE_PANELS.map(({ id, labelKey, icon }) => (
              <Button key={id} size="sm" {...navItemProps(id)}>
                <HugeiconsIcon icon={icon} size={15} />
                <span className="flex-1 truncate text-left">
                  {labelKey === "Git" ? "Git" : t(labelKey)}
                </span>
              </Button>
            ))}
          </div>

          <div className="flex flex-col gap-0.5">
            <span className="px-2 pt-0.5 pb-1 text-[10px] font-medium tracking-wide text-muted-foreground">
              扩展与系统
            </span>
            {SYSTEM_PANELS.map(({ id, labelKey, icon }) => (
              <Button key={id} size="sm" {...navItemProps(id)}>
                <HugeiconsIcon icon={icon} size={15} />
                <span className="flex-1 truncate text-left">{t(labelKey)}</span>
              </Button>
            ))}
          </div>
        </nav>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
          <header
            data-tauri-drag-region
            onPointerDown={handleWindowDrag}
            className="flex h-9 shrink-0 cursor-grab items-center justify-end px-3 active:cursor-grabbing"
          >
            <div className="h-full flex-1" data-tauri-drag-region />
            {USE_CUSTOM_WINDOW_CONTROLS && <WindowControls closeOnly />}
          </header>

          <main
            ref={mainRef}
            onScroll={handleMainScroll}
            className="min-h-0 flex-1 overflow-y-auto px-5 pt-1 pb-12 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            <div className="mx-auto flex w-full max-w-2xl flex-col gap-7">
              <section
                ref={(el) => {
                  sectionRefs.current.general = el;
                }}
                className="space-y-2"
              >
                <h3 className="px-0.5 text-[13px] font-medium text-foreground/85">
                  {t("General")}
                </h3>
                <GeneralSection />
              </section>

              <section
                ref={(el) => {
                  sectionRefs.current.editor = el;
                }}
                className="space-y-2"
              >
                <h3 className="px-0.5 text-[13px] font-medium text-foreground/85">
                  {t("Editor")}
                </h3>
                <EditorSection />
              </section>

              <section
                ref={(el) => {
                  sectionRefs.current.git = el;
                }}
                className="space-y-2"
              >
                <h3 className="px-0.5 text-[13px] font-medium text-foreground/85">
                  Git
                </h3>
                <GitSection />
              </section>

              <section
                ref={(el) => {
                  sectionRefs.current.plugins = el;
                }}
                className="space-y-2"
              >
                <h3 className="px-0.5 text-[13px] font-medium text-foreground/85">
                  {t("Plugins")}
                </h3>
                <PluginsSection />
              </section>

              <section
                ref={(el) => {
                  sectionRefs.current.database = el;
                }}
              >
                <DatabaseSection title={t("Database")} />
              </section>

              <section
                ref={(el) => {
                  sectionRefs.current.version = el;
                }}
                className="space-y-2"
              >
                <h3 className="px-0.5 text-[13px] font-medium text-foreground/85">
                  {t("Version")}
                </h3>
                <VersionSection />
              </section>
            </div>
          </main>
        </div>
      </div>

      <Toaster position="bottom-right" />
      <GlobalTitleTooltip />
    </div>
  );
}
