import { useEffect, useMemo, useState } from "react";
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
  setBotFloatExpanded,
} from "@/shared/ipc";

export function BotFloatApp() {
  const [expanded, setExpanded] = useState(false);
  const botMap = useBotPrototypeStore((s) => s.bots);
  const inbox = useBotPrototypeStore((s) => s.inbox);
  const sessions = useAgentStore((s) => s.sessions);
  const views = useAgentStore((s) => s.views);
  const initDesktop = useAgentStore((s) => s.initDesktop);

  useEffect(() => subscribeBotStorageSync(), []);
  useEffect(() => {
    if (!isTauri()) return;
    void initDesktop().catch(() => {});
  }, [initDesktop]);

  const needsYou = useMemo(() => countNeedsYou(inbox), [inbox]);
  const mood = useMemo(
    () => computeBotMood(Object.values(botMap), sessions, views, inbox),
    [botMap, sessions, views, inbox],
  );

  const toggleExpanded = (next: boolean) => {
    setExpanded(next);
    if (isTauri()) {
      void setBotFloatExpanded(next).catch(() => {});
    }
  };

  if (!expanded) {
    return (
      <BotOrb
        mode="float-window"
        mood={mood}
        needsYouCount={needsYou}
        onOpen={() => toggleExpanded(true)}
      />
    );
  }

  return (
    <div className="h-screen w-screen overflow-hidden bg-transparent p-1">
      <BotWorkspaceView
        mode="float-window"
        onClose={() => toggleExpanded(false)}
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
