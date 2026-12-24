import { useEffect, useMemo, useRef } from "react";
import {
  closeBotFloatWindow,
  isTauri,
  openBotFloatWindow,
  setBotFloatAlwaysOnTop,
  setBotFloatOrbSize,
  syncBotOrbStatus, listenTauriEvent, TAURI_EVENTS } from "@/shared/ipc";
import { useAgentStore } from "../store";
import { effectiveEntrySize } from "./appearance";
import {
  computeBotMood,
  countNeedsYou,
  subscribeBotStorageSync,
  useBotStore,
} from "./store";

export interface DesktopBotFloatLifecycleOptions {
  onOpenFile: (path: string) => void;
  onFocusAgentDock: () => void;
}

/**
 * Owns the single unrestricted OS-level `bot-float` window lifecycle on desktop.
 * Keeps `bot-float` alive when main hides to tray, destroys it when disabled/hidden,
 * pushes lightweight `{ mood, needsYouCount }` scalars so the collapsed orb needs zero WS,
 * persists screen coordinates, and bridges open-file / jump-session / tray toggle events.
 */
export function useDesktopBotFloatLifecycle({
  onOpenFile,
  onFocusAgentDock,
}: DesktopBotFloatLifecycleOptions): void {
  const hydrated = useBotStore((s) => s.hydrated);
  const botConfig = useBotStore((s) => s.botConfig);
  const bots = useBotStore((s) => s.bots);
  const inbox = useBotStore((s) => s.inbox);
  const floatPos = useBotStore((s) => s.floatPos);
  const appearancePacks = useBotStore((s) => s.appearancePacks);
  const refreshAppearancePacks = useBotStore((s) => s.refreshAppearancePacks);
  const refreshFromHost = useBotStore((s) => s.refreshFromHost);
  const sessions = useAgentStore((s) => s.sessions);
  const views = useAgentStore((s) => s.views);

  const needsYouCount = useMemo(() => countNeedsYou(inbox), [inbox]);
  const mood = useMemo(
    () => computeBotMood(Object.values(bots), sessions, views, inbox),
    [bots, sessions, views, inbox],
  );

  const activeEntrySize = useMemo(
    () =>
      effectiveEntrySize(
        botConfig.appearanceId,
        botConfig.orbSize,
        botConfig.petSize,
        appearancePacks,
      ),
    [botConfig.appearanceId, botConfig.orbSize, botConfig.petSize, appearancePacks],
  );

  const floatPosRef = useRef(floatPos);
  floatPosRef.current = floatPos;
  const entrySizeRef = useRef(activeEntrySize);
  entrySizeRef.current = activeEntrySize;
  const moodRef = useRef(mood);
  moodRef.current = mood;
  const needsYouRef = useRef(needsYouCount);
  needsYouRef.current = needsYouCount;
  const onOpenFileRef = useRef(onOpenFile);
  onOpenFileRef.current = onOpenFile;
  const onFocusAgentDockRef = useRef(onFocusAgentDock);
  onFocusAgentDockRef.current = onFocusAgentDock;

  useEffect(() => {
    if (!isTauri()) return;
    const unsub = subscribeBotStorageSync();
    void refreshFromHost();
    return unsub;
  }, [refreshFromHost]);

  useEffect(() => {
    if (!isTauri()) return;
    void refreshAppearancePacks();
  }, [botConfig.includeCodexPets, botConfig.appearanceId, refreshAppearancePacks]);

  useEffect(() => {
    if (!isTauri() || !hydrated) return;
    if (botConfig.enabled && botConfig.orbVisible) {
      const state = useBotStore.getState();
      void openBotFloatWindow({
        orbPx: entrySizeRef.current,
        alwaysOnTop: state.botConfig.alwaysOnTop,
        x: floatPosRef.current?.x,
        y: floatPosRef.current?.y,
        focus: false,
      })
        .then(() => syncBotOrbStatus(moodRef.current, needsYouRef.current))
        .catch(() => {});
    } else {
      void closeBotFloatWindow().catch(() => {});
    }
  }, [hydrated, botConfig.enabled, botConfig.orbVisible]);

  useEffect(() => {
    if (!isTauri() || !hydrated || !botConfig.enabled || !botConfig.orbVisible) return;
    void syncBotOrbStatus(mood, needsYouCount).catch(() => {});
  }, [hydrated, botConfig.enabled, botConfig.orbVisible, mood, needsYouCount]);

  useEffect(() => {
    if (!isTauri() || !hydrated || !botConfig.enabled || !botConfig.orbVisible) return;
    void setBotFloatOrbSize(activeEntrySize).catch(() => {});
  }, [hydrated, botConfig.enabled, botConfig.orbVisible, activeEntrySize]);

  useEffect(() => {
    if (!isTauri() || !hydrated || !botConfig.enabled || !botConfig.orbVisible) return;
    void setBotFloatAlwaysOnTop(botConfig.alwaysOnTop).catch(() => {});
  }, [hydrated, botConfig.enabled, botConfig.orbVisible, botConfig.alwaysOnTop]);

  useEffect(() => {
    if (!isTauri()) return;
    let moveTimer: ReturnType<typeof setTimeout> | null = null;
    const clearMoveTimer = () => {
      if (moveTimer !== null) {
        clearTimeout(moveTimer);
        moveTimer = null;
      }
    };

    const unlistenMoved = listenTauriEvent<{ x: number; y: number }>(
      TAURI_EVENTS.botFloatMoved,
      (event) => {
        const { x, y } = event.payload ?? {};
        if (typeof x !== "number" || typeof y !== "number") return;
        clearMoveTimer();
        moveTimer = setTimeout(() => {
          moveTimer = null;
          useBotStore.getState().setFloatPos({ x: Math.round(x), y: Math.round(y) });
        }, 250);
      },
    );

    const unlistenAction = listenTauriEvent<string>(TAURI_EVENTS.botFloatAction, (event) => {
      if (event.payload === "reset_pos") {
        clearMoveTimer();
        useBotStore.getState().setFloatPos(null);
      } else if (event.payload === "top_on") {
        if (!useBotStore.getState().botConfig.alwaysOnTop) {
          useBotStore.getState().updateBotConfig({ alwaysOnTop: true });
        }
      } else if (event.payload === "top_off") {
        if (useBotStore.getState().botConfig.alwaysOnTop) {
          useBotStore.getState().updateBotConfig({ alwaysOnTop: false });
        }
      }
    });

    const unlistenTrayToggle = listenTauriEvent(TAURI_EVENTS.botTrayToggle, () => {
      const store = useBotStore.getState();
      if (!store.botConfig.enabled) {
        store.updateBotConfig({ enabled: true, orbVisible: true });
      } else {
        store.updateBotConfig({ orbVisible: !store.botConfig.orbVisible });
      }
    });

    const unlistenOpenSettings = listenTauriEvent(TAURI_EVENTS.openBotSettings, () => {
      onFocusAgentDockRef.current();
      useBotStore.getState().requestOpenSettings();
    });

    const unlistenOpenFile = listenTauriEvent<string>(TAURI_EVENTS.botOpenFile, (event) => {
      if (typeof event.payload === "string" && event.payload.trim()) {
        onOpenFileRef.current(event.payload);
      }
    });

    const unlistenJumpSession = listenTauriEvent<string>(TAURI_EVENTS.botJumpSession, (event) => {
      if (typeof event.payload === "string" && event.payload.trim()) {
        onFocusAgentDockRef.current();
        void useAgentStore.getState().select(event.payload).catch(() => {});
      }
    });

    return () => {
      clearMoveTimer();
      void unlistenMoved.then((fn) => fn());
      void unlistenAction.then((fn) => fn());
      void unlistenTrayToggle.then((fn) => fn());
      void unlistenOpenSettings.then((fn) => fn());
      void unlistenOpenFile.then((fn) => fn());
      void unlistenJumpSession.then((fn) => fn());
    };
  }, []);
}
