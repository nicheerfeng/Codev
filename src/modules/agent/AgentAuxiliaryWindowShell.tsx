import { GlobalTitleTooltip } from "@/components/GlobalTitleTooltip";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { usePreferencesStore } from "@/modules/settings";
import { isTauri } from "@/shared/ipc";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, type ReactNode } from "react";
import { subscribeBotStorageSync, useBotStore } from "./bot/store";
import { disconnectDesktop, useAgentStore } from "./store";

/**
 * Shared runtime shell for independent Agent auxiliary OS windows
 * (`agent-settings`, `agent-usage`, `bot-workspace`): hydrates preferences,
 * connects the desktop host WS, syncs Bot storage, and provides consistent
 * window-close + tooltip/toast chrome.
 */
export function AgentAuxiliaryWindowShell({
  children,
}: {
  children: (controls: { onClose: () => void }) => ReactNode;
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
        {children({ onClose: handleClose })}
      </div>
      <GlobalTitleTooltip />
      <Toaster position="bottom-right" />
    </TooltipProvider>
  );
}
