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
  focusSessionInMainFromBot,
  isTauri,
  openBotSettingsInMain,
  openFileInMainFromBot,
  setBotFloatAlwaysOnTop,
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

  const handleToggleAlwaysOnTop = useCallback(
    (next: boolean) => {
      updateBotConfig({ alwaysOnTop: next });
      if (isTauri()) {
        void setBotFloatAlwaysOnTop(next).catch(() => {});
      }
    },
    [updateBotConfig],
  );

  const handleHideOrb = useCallback(() => {
    updateBotConfig({ orbVisible: false });
    if (isTauri()) {
      void closeBotFloatWindow().catch(() => {});
    }
  }, [updateBotConfig]);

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
        case "top_on":
          updateBotConfig({ alwaysOnTop: true });
          break;
        case "top_off":
          updateBotConfig({ alwaysOnTop: false });
          break;
        case "hide_orb":
          handleHideOrb();
          break;
        default:
          break;
      }
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, [toggleExpanded, updateBotConfig, handleHideOrb]);

  if (!expanded) {
    return (
      <BotOrb
        mode="float-window"
        mood={mood}
        needsYouCount={needsYou}
        alwaysOnTop={botConfig.alwaysOnTop}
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
        alwaysOnTop={botConfig.alwaysOnTop}
        onToggleAlwaysOnTop={handleToggleAlwaysOnTop}
        onClose={() => toggleExpanded(false)}
        onHideOrb={handleHideOrb}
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
  );
}
