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
  setBotFloatOrbSize,
} from "@/shared/ipc";

function resolveEntrySize(
  appearanceId: string,
  orbSize: number,
  petSize: number,
  packs: Array<{ id: string; kind: "image" | "sprite" }>,
): number {
  if (appearanceId.startsWith("builtin:")) return orbSize;
  const pack = packs.find((p) => p.id === appearanceId);
  if (!pack) return orbSize;
  return pack.kind === "image" ? Math.max(32, orbSize) : petSize;
}

export function BotFloatApp() {
  const [expanded, setExpanded] = useState(false);
  const botMap = useBotPrototypeStore((s) => s.bots);
  const inbox = useBotPrototypeStore((s) => s.inbox);
  const botConfig = useBotPrototypeStore((s) => s.botConfig);
  const appearancePacks = useBotPrototypeStore((s) => s.appearancePacks);
  const refreshAppearancePacks = useBotPrototypeStore((s) => s.refreshAppearancePacks);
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
    if (!isTauri()) return;
    void refreshAppearancePacks();
  }, [botConfig.includeCodexPets, botConfig.appearanceId, refreshAppearancePacks]);

  const entrySize = useMemo(
    () =>
      resolveEntrySize(
        botConfig.appearanceId,
        botConfig.orbSize,
        botConfig.petSize,
        appearancePacks,
      ),
    [botConfig.appearanceId, botConfig.orbSize, botConfig.petSize, appearancePacks],
  );

  useEffect(() => {
    if (!isTauri() || expanded) return;
    void setBotFloatOrbSize(entrySize).catch(() => {});
  }, [entrySize, expanded]);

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

  const toggleExpanded = useCallback(
    (next: boolean) => {
      setExpanded(next);
      if (isTauri()) {
        void setBotFloatExpanded(next, entrySize).catch(() => {});
      }
    },
    [entrySize],
  );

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
        orbSize={botConfig.orbSize}
        petSize={botConfig.petSize}
        idleOpacity={botConfig.idleOpacity}
        appearanceId={botConfig.appearanceId}
        appearancePacks={appearancePacks}
        onOpen={() => toggleExpanded(true)}
      />
    );
  }

  return (
    <div className="h-screen w-screen overflow-hidden">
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
