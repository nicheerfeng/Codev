import { GlobalTitleTooltip } from "@/components/GlobalTitleTooltip";
import { WindowControls } from "@/components/WindowControls";
import { Toaster } from "@/components/ui/sonner";
import { useT } from "@/lib/i18n";
import { IS_MAC, USE_CUSTOM_WINDOW_CONTROLS } from "@/lib/platform";
import { usePreferencesStore } from "@/modules/settings";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { isTauri } from "@/shared/ipc";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useState, type PointerEvent as ReactPointerEvent } from "react";
import { DatabaseSection } from "./sections/DatabaseSection";
import { EditorSection } from "./sections/EditorSection";
import { GeneralSection } from "./sections/GeneralSection";
import { GitSection } from "./sections/GitSection";
import { PluginsSection } from "./sections/PluginsSection";
import { VersionSection } from "./sections/VersionSection";

type SettingsTab = "general" | "plugins" | "database" | "version";

/** 渲染单页面紧凑设置窗口，数据库检查器启用时扩展为全宽。 */
export function SettingsApp() {
  const t = useT();
  const init = usePreferencesStore((state) => state.init);
  const [tab, setTab] = useState<SettingsTab>("general");

  useEffect(() => {
    void init();
  }, [init]);

  const isWide = tab === "database";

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

  return (
    <div className="codev-settings-surface flex h-screen flex-col overflow-hidden bg-background text-foreground select-none">
      <header
        data-tauri-drag-region
        onPointerDown={handleWindowDrag}
        className={`flex h-10 shrink-0 cursor-grab items-center border-b border-border/60 bg-card/60 active:cursor-grabbing ${
          IS_MAC ? "pr-3 pl-22" : "px-3"
        }`}
      >
        <span data-tauri-drag-region className="text-[12px] font-semibold tracking-tight">
          {t("Settings")}
        </span>
        <div className="h-full flex-1" data-tauri-drag-region />
        {USE_CUSTOM_WINDOW_CONTROLS && <WindowControls closeOnly />}
      </header>

      <main className="min-h-0 flex-1 overflow-hidden px-4 py-3 sm:px-5">
        <Tabs
          value={tab}
          onValueChange={(value) => setTab(value as SettingsTab)}
          className={`mx-auto flex h-full w-full flex-col ${
            isWide ? "max-w-none" : "max-w-[560px]"
          }`}
        >
          <TabsList
            variant="line"
            className="h-8 w-full shrink-0 justify-start border-b border-border/60"
          >
            <TabsTrigger value="general" className="flex-none px-3 text-[11px]">
              {t("General")}
            </TabsTrigger>
            <TabsTrigger value="plugins" className="flex-none px-3 text-[11px]">
              {t("Plugins")}
            </TabsTrigger>
            <TabsTrigger value="database" className="flex-none px-3 text-[11px]">
              {t("Database")}
            </TabsTrigger>
            <TabsTrigger value="version" className="flex-none px-3 text-[11px]">
              {t("Version")}
            </TabsTrigger>
            <div
              className="h-full flex-1 cursor-grab active:cursor-grabbing"
              data-tauri-drag-region
              onPointerDown={handleWindowDrag}
            />
          </TabsList>
          <TabsContent
            value="general"
            className="min-h-0 flex-1 overflow-y-auto py-4 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            <div className="flex flex-col gap-4">
              <GeneralSection />
              <GitSection />
              <EditorSection />
            </div>
          </TabsContent>
          <TabsContent
            value="plugins"
            className="min-h-0 flex-1 overflow-y-auto py-4 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            <PluginsSection />
          </TabsContent>
          <TabsContent
            value="database"
            className="min-h-0 flex-1 overflow-hidden pt-3"
          >
            {tab === "database" && <DatabaseSection />}
          </TabsContent>
          <TabsContent
            value="version"
            className="min-h-0 flex-1 overflow-y-auto py-4 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            <VersionSection />
          </TabsContent>
        </Tabs>
      </main>
      <Toaster position="bottom-right" />
      <GlobalTitleTooltip />
    </div>
  );
}
