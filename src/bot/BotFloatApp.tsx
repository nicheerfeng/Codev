import { useCallback, useEffect, useMemo, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  BotOrb,
  BotWorkspaceView,
  computeBotMood,
  countNeedsYou,
  subscribeBotStorageSync,
  useAgentStore,
  useBotPrototypeStore,
} from "@/modules/agent";
import {
  closeBotFloatWindow,
  focusMainWindowFromBot,
  isTauri,
  openBotSettingsInMain,
  setBotFloatExpanded,
} from "@/shared/ipc";

export function BotFloatApp() {
  const [expanded, setExpanded] = useState(false);
  const botMap = useBotPrototypeStore((s) => s.bots);
  const inbox = useBotPrototypeStore((s) => s.inbox);
  const botConfig = useBotPrototypeStore((s) => s.botConfig);
  const updateBotConfig = useBotPrototypeStore((s) => s.updateBotConfig);
  const sessions = useAgentStore((s) => s.sessions);
  const views = useAgentStore((s) => s.views);
  const initDesktop = useAgentStore((s) => s.initDesktop);

  useEffect(() => subscribeBotStorageSync(), []);
  useEffect(() => {
    if (!isTauri()) return;
    void initDesktop().catch(() => {});
  }, [initDesktop]);

  useEffect(() => {
    if ((!botConfig.enabled || !botConfig.orbVisible) && isTauri()) {
      void closeBotFloatWindow().catch(() => {});
    }
  }, [botConfig.enabled, botConfig.orbVisible]);

  const needsYou = useMemo(() => countNeedsYou(inbox), [inbox]);
  const mood = useMemo(
    () => computeBotMood(Object.values(botMap), sessions, views, inbox),
    [botMap, sessions, views, inbox],
  );

  const toggleExpanded = useCallback((next: boolean) => {
    setExpanded(next);
    if (isTauri()) {
      void setBotFloatExpanded(next).catch(() => {});
    }
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    const unlisten = listen<string>("codev:bot-float-action", (event) => {
      switch (event.payload) {
        case "expand":
          toggleExpanded(true);
          break;
        case "collapse":
          toggleExpanded(false);
          break;
        case "dock_main":
          void focusMainWindowFromBot()
            .then(() => closeBotFloatWindow())
            .catch(() => {});
          break;
        case "hide_orb":
          updateBotConfig({ orbVisible: false });
          void closeBotFloatWindow().catch(() => {});
          break;
        default:
          break;
      }
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, [toggleExpanded, updateBotConfig]);

  if (!expanded) {
    return (
      <BotOrb
        mode="float-window"
        mood={mood}
        needsYouCount={needsYou}
        size={botConfig.orbSize}
        idleOpacity={botConfig.idleOpacity}
        skinId={botConfig.skinId}
        customSkin={botConfig.customSkin}
        onOpen={() => toggleExpanded(true)}
      />
    );
  }

  return (
    <div className="h-screen w-screen overflow-hidden bg-transparent p-1">
      <BotWorkspaceView
        mode="float-window"
        onClose={() => toggleExpanded(false)}
        onOpenSettings={() => {
          if (isTauri()) void openBotSettingsInMain().catch(() => {});
        }}
        onDockBackToMain={() => {
          void focusMainWindowFromBot()
            .then(() => closeBotFloatWindow())
            .catch(() => {});
        }}
        onCloseFloatWindow={() => {
          void closeBotFloatWindow().catch(() => {});
        }}
        onJumpToSession={(sessionId) => {
          void useAgentStore.getState().select(sessionId).catch(() => {});
          void focusMainWindowFromBot().catch(() => {});
        }}
      />
    </div>
  );
}
