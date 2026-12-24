import "../styles/globals.css";

import { useEffect } from "react";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  BotWorkspaceView,
  disconnectDesktop,
  subscribeBotStorageSync,
  useAgentStore,
} from "@/modules/agent";
import { ThemeProvider } from "@/modules/theme";
import {
  focusSessionInMainFromBot,
  isTauri,
  openBotSettingsInMain,
  openFileInMainFromBot,
} from "@/shared/ipc";

export interface BotFloatWorkspaceShellProps {
  alwaysOnTop: boolean;
  onToggleAlwaysOnTop: (next: boolean) => void;
  onCollapse: () => void;
  onHideOrb: () => void;
}

export default function BotFloatWorkspaceShell({
  alwaysOnTop,
  onToggleAlwaysOnTop,
  onCollapse,
  onHideOrb,
}: BotFloatWorkspaceShellProps) {
  useEffect(() => {
    const unsub = subscribeBotStorageSync();
    if (isTauri()) {
      void useAgentStore.getState().initDesktop().catch(() => {});
    }
    return () => {
      unsub();
      disconnectDesktop();
    };
  }, []);

  return (
    <ThemeProvider manageWindowMaterial={false}>
      <TooltipProvider>
        <div className="h-screen w-screen overflow-hidden">
          <BotWorkspaceView
            mode="float-window"
            alwaysOnTop={alwaysOnTop}
            onToggleAlwaysOnTop={onToggleAlwaysOnTop}
            onClose={onCollapse}
            onHideOrb={onHideOrb}
            onOpenSettings={() => {
              if (isTauri()) void openBotSettingsInMain().catch(() => {});
            }}
            onOpenFile={(path) => {
              if (isTauri()) void openFileInMainFromBot(path).catch(() => {});
            }}
            onJumpToSession={(sessionId) => {
              if (isTauri()) void focusSessionInMainFromBot(sessionId).catch(() => {});
            }}
          />
        </div>
      </TooltipProvider>
    </ThemeProvider>
  );
}
