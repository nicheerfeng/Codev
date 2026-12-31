import { useEffect, useMemo, useRef } from "react";
import {
  closeBotFloatWindow,
  emitTauriEventTo,
  hideBotFloatWindow,
  isTauri,
  openBotFloatWindow,
  setBotFloatAlwaysOnTop,
  setBotFloatOrbSize,
  syncBotOrbStatus, listenTauriEvent, TAURI_EVENTS } from "@/shared/ipc";
import { useAgentStore } from "../store";
import { effectiveEntrySize } from "@/shared/bot-orb";
import {
  CHIEF_BOT_ID,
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

  const chiefName = bots[CHIEF_BOT_ID]?.displayName?.trim() || "总管家";
  const needsYouCount = useMemo(() => countNeedsYou(inbox), [inbox]);
  const mood = useMemo(
    () => computeBotMood(Object.values(bots), sessions, views, inbox),
    [bots, sessions, views, inbox],
  );

  // Track the latest Bot message / open Freedom Inbox item for real-time orb toast push.
  const latestPreview = useMemo(() => {
    let best: { id: string; title: string; text: string; at: number } | null = null;
    for (const item of inbox) {
      if (item.status !== "open") continue;
      if (!best || item.createdAt > best.at) {
        best = {
          id: `inbox:${item.id}`,
          title: item.botName || chiefName,
          text: item.title || item.summary,
          at: item.createdAt,
        };
      }
    }
    for (const bot of Object.values(bots)) {
      const view = views[bot.sessionId];
      if (!view?.messages?.length) continue;
      for (let i = view.messages.length - 1; i >= 0; i--) {
        const msg = view.messages[i];
        if (msg.role !== "assistant" || msg.streaming) continue;
        const text = msg.text.trim();
        if (!text) continue;
        const at = msg.createdAt || 0;
        if (!best || at > best.at) {
          best = {
            id: `msg:${bot.id}:${msg.id}`,
            title: bot.displayName,
            text: text.slice(0, 140),
            at,
          };
        }
        break;
      }
    }
    return best;
  }, [bots, inbox, views, chiefName]);

  const initialPreviewBaselineRef = useRef<string | null | undefined>(undefined);
  const unreadPreviewIdsRef = useRef<Set<string>>(new Set());
  const activePreview = useMemo(() => {
    if (!hydrated) return null;
    if (initialPreviewBaselineRef.current === undefined) {
      // Seed baseline on hydration so historical messages do not fire a stale toast on startup.
      initialPreviewBaselineRef.current = latestPreview?.id ?? null;
      return null;
    }
    if (!latestPreview || latestPreview.id === initialPreviewBaselineRef.current) {
      return null;
    }
    unreadPreviewIdsRef.current.add(latestPreview.id);
    return latestPreview;
  }, [hydrated, latestPreview]);
  const unreadCount = Math.max(needsYouCount, unreadPreviewIdsRef.current.size);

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
  const chiefNameRef = useRef(chiefName);
  chiefNameRef.current = chiefName;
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
        .then(() => {
          const cur = useBotStore.getState().botConfig;
          return Promise.all([
            syncBotOrbStatus(moodRef.current, needsYouRef.current, {
              chiefName: chiefNameRef.current,
            }),
            emitTauriEventTo("bot-float", TAURI_EVENTS.botUiSync, {
              orbVisible: cur.orbVisible,
              alwaysOnTop: cur.alwaysOnTop,
              appearanceId: cur.appearanceId,
              spritePalette: cur.spritePalette,
              orbSize: cur.orbSize,
              petSize: cur.petSize,
              idleOpacity: cur.idleOpacity,
              includeCodexPets: cur.includeCodexPets,
            }),
          ]);
        })
        .catch(() => {});
    } else if (!botConfig.enabled) {
      void closeBotFloatWindow().catch(() => {});
    } else {
      void hideBotFloatWindow().catch(() => {});
    }
  }, [hydrated, botConfig.enabled, botConfig.orbVisible]);

  useEffect(() => {
    if (!isTauri() || !hydrated || !botConfig.enabled || !botConfig.orbVisible) return;
    void emitTauriEventTo("bot-float", TAURI_EVENTS.botUiSync, {
      orbVisible: botConfig.orbVisible,
      alwaysOnTop: botConfig.alwaysOnTop,
      appearanceId: botConfig.appearanceId,
      spritePalette: botConfig.spritePalette,
      orbSize: botConfig.orbSize,
      petSize: botConfig.petSize,
      idleOpacity: botConfig.idleOpacity,
      includeCodexPets: botConfig.includeCodexPets,
    }).catch(() => {});
  }, [
    hydrated,
    botConfig.enabled,
    botConfig.orbVisible,
    botConfig.alwaysOnTop,
    botConfig.appearanceId,
    botConfig.spritePalette,
    botConfig.orbSize,
    botConfig.petSize,
    botConfig.idleOpacity,
    botConfig.includeCodexPets,
  ]);

  useEffect(() => {
    if (!isTauri() || !hydrated || !botConfig.enabled || !botConfig.orbVisible) return;
    void syncBotOrbStatus(mood, needsYouCount, {
      unreadCount,
      chiefName,
      previewId: activePreview?.id ?? null,
      previewTitle: activePreview?.title ?? null,
      previewText: activePreview?.text ?? null,
    }).catch(() => {});
  }, [
    hydrated,
    botConfig.enabled,
    botConfig.orbVisible,
    mood,
    needsYouCount,
    unreadCount,
    chiefName,
    activePreview,
  ]);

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
      } else if (event.payload === "hide_orb") {
        if (useBotStore.getState().botConfig.orbVisible) {
          useBotStore.getState().updateBotConfig({ orbVisible: false });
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
