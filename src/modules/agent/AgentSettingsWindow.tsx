import { GlobalTitleTooltip } from "@/components/GlobalTitleTooltip";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { usePreferencesStore } from "@/modules/settings";
import { isTauri } from "@/shared/ipc";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect } from "react";
import { AgentSettings } from "./AgentSettings";
import {
  EVOLUTION_PANELS,
  HARNESS_PANELS,
  type AgentSettingsPanelId,
} from "./AgentSettingsNavigation";
import { subscribeBotStorageSync, useBotStore } from "./bot/store";
import { disconnectDesktop, useAgentStore } from "./store";

const VALID_PANELS = new Set<string>([
  ...HARNESS_PANELS.map((p) => p.id),
  ...EVOLUTION_PANELS.map((p) => p.id),
]);

function normalizePanel(raw: string | null | undefined): AgentSettingsPanelId {
  if (raw && VALID_PANELS.has(raw)) {
    return raw as AgentSettingsPanelId;
  }
  return "pi";
}

export function AgentSettingsWindow({
  initialPanel,
}: {
  initialPanel?: string | null;
}) {
  const initPrefs = usePreferencesStore((state) => state.init);

  useEffect(() => {
    void initPrefs();
  }, [initPrefs]);

  useEffect(() => {
    const unsub = subscribeBotStorageSync();
    useBotStore.getState().hydrateUiFromStorage();
    if (isTauri()) {
      void useAgentStore.getState().initDesktop().catch(() => {});
    }
    return () => {
      unsub();
      disconnectDesktop();
    };
  }, []);

  const handleClose = useCallback(() => {
    if (!isTauri()) return;
    void getCurrentWindow()
      .close()
      .catch(() => {});
  }, []);

  return (
    <TooltipProvider>
      <div className="flex h-screen w-screen flex-col overflow-hidden">
        <AgentSettings
          open
          mode="window"
          initialPanel={normalizePanel(initialPanel)}
          onClose={handleClose}
        />
      </div>
      <GlobalTitleTooltip />
      <Toaster position="bottom-right" />
    </TooltipProvider>
  );
}
