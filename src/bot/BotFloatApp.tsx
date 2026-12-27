import {
  Component,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { readNullableString, STORAGE_KEYS } from "@/lib/clientStorage";
import {
  BOT_UI_STORAGE_KEY,
  effectiveEntrySize,
  readBotOrbUiConfig,
  writeBotOrbUiPatch,
  type BotOrbUiConfig,
} from "@/shared/bot-orb";
import {
  botAppearancesList,
  closeBotFloatWindow,
  getBotOrbStatus,
  hideBotOverlay,
  isTauri,
  setBotFloatAlwaysOnTop,
  setBotFloatExpanded,
  setBotFloatOrbSize,
  showBotOverlay,
  type BotAppearancePack,
  type BotOrbStatusPayload,
  listenTauriEvent,
  TAURI_EVENTS,
} from "@/shared/ipc";
import { FloatOrb } from "./FloatOrb";

const THEME_STORAGE_KEY = STORAGE_KEYS.themeFastMode;

function warnFloatIpc(action: string) {
  return (err: unknown) => {
    console.warn(`[bot-float] ${action} failed:`, err);
  };
}

function syncThemeClass() {
  const t = readNullableString(THEME_STORAGE_KEY);
  const resolved =
    t === "light" || t === "dark"
      ? t
      : typeof window !== "undefined" &&
          window.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light";
  document.documentElement.classList.toggle("dark", resolved === "dark");
  document.documentElement.classList.toggle("light", resolved === "light");
}

const LazyWorkspaceShell = lazy(() => import("./BotFloatWorkspaceShell"));
const LazyApprovalIsland = lazy(() => import("./BotApprovalIsland"));

type BotFloatViewMode = "orb" | "island" | "workspace";
const ISLAND_SIZE = { width: 360, height: 440 } as const;

interface ErrorBoundaryProps {
  onCollapse: () => void;
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

class BotFloatErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error("[bot-float] workspace render failed:", error);
  }

  render() {
    if (this.state.error) {
      return (
        <div
          className="bot-float-loading"
          style={{ flexDirection: "column", gap: 10, padding: 16, textAlign: "center" }}
        >
          <div style={{ fontWeight: 600 }}>Bot 工作台加载失败</div>
          <div style={{ fontSize: 11, opacity: 0.78, maxWidth: 420, wordBreak: "break-word" }}>
            {this.state.error.message}
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              onClick={() => this.setState({ error: null })}
              style={{ padding: "4px 10px", fontSize: 12, cursor: "pointer" }}
            >
              重试
            </button>
            <button
              type="button"
              onClick={() => {
                this.setState({ error: null });
                this.props.onCollapse();
              }}
              style={{ padding: "4px 10px", fontSize: 12, cursor: "pointer" }}
            >
              收起悬浮球
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const HOVER_TOOLTIP_DELAY_MS = 280;

export function BotFloatApp() {
  const [viewMode, setViewMode] = useState<BotFloatViewMode>("orb");
  const expanded = viewMode !== "orb";
  const [ui, setUi] = useState<BotOrbUiConfig>(() => readBotOrbUiConfig());
  const [status, setStatus] = useState<BotOrbStatusPayload>({ mood: "idle", needsYouCount: 0 });
  const [packs, setPacks] = useState<BotAppearancePack[]>([]);
  const lastPreviewIdRef = useRef<string | null>(null);
  const toastActiveRef = useRef(false);
  const toastTimerRef = useRef<number | null>(null);
  const hoverTimerRef = useRef<number | null>(null);

  const chiefName = status.chiefName?.trim() || "总管家";
  const badgeCount = Math.max(status.needsYouCount, status.unreadCount ?? 0);

  const clearTimersAndOverlay = useCallback(() => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    toastActiveRef.current = false;
    if (isTauri()) {
      void hideBotOverlay().catch(warnFloatIpc("hideBotOverlay"));
    }
  }, []);

  const handleOrbHoverChange = useCallback(
    (hovered: boolean) => {
      if (!hovered) {
        if (hoverTimerRef.current !== null) {
          window.clearTimeout(hoverTimerRef.current);
          hoverTimerRef.current = null;
        }
        if (!toastActiveRef.current && isTauri()) {
          void hideBotOverlay().catch(warnFloatIpc("hideBotOverlay"));
        }
        return;
      }
      if (expanded || toastActiveRef.current || hoverTimerRef.current !== null) return;
      hoverTimerRef.current = window.setTimeout(() => {
        hoverTimerRef.current = null;
        if (toastActiveRef.current || !isTauri()) return;
        const statusText =
          badgeCount > 0
            ? ` · ${badgeCount} 项待拍板`
            : status.mood === "working"
              ? " · 运行中"
              : null;
        void showBotOverlay({
          kind: "hover",
          title: chiefName,
          text: "双击打开 · 按住拖动 · 右键菜单",
          mood: status.mood,
          statusText,
        }).catch(warnFloatIpc("showBotOverlay(hover)"));
      }, HOVER_TOOLTIP_DELAY_MS);
    },
    [expanded, badgeCount, chiefName, status.mood],
  );

  useEffect(() => {
    if (expanded) {
      clearTimersAndOverlay();
      return;
    }
    const pid = status.previewId?.trim();
    const ptext = status.previewText?.trim();
    if (!pid || !ptext || pid === lastPreviewIdRef.current) return;
    lastPreviewIdRef.current = pid;
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    toastActiveRef.current = true;
    if (isTauri()) {
      void showBotOverlay({
        kind: "toast",
        title: status.previewTitle?.trim() || chiefName,
        text: ptext,
        mood: status.mood,
      }).catch(warnFloatIpc("showBotOverlay(toast)"));
    }
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      toastActiveRef.current = false;
      if (isTauri()) {
        void hideBotOverlay().catch(warnFloatIpc("hideBotOverlay(toast-timeout)"));
      }
    }, 6000);
  }, [
    expanded,
    clearTimersAndOverlay,
    status.previewId,
    status.previewTitle,
    status.previewText,
    status.mood,
    chiefName,
  ]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      if (hoverTimerRef.current !== null) {
        window.clearTimeout(hoverTimerRef.current);
      }
    };
  }, []);

  const updateUi = useCallback((patch: Partial<BotOrbUiConfig>) => {
    setUi((cur) => ({ ...cur, ...patch }));
    writeBotOrbUiPatch(patch);
  }, []);

  useEffect(() => {
    syncThemeClass();
    const onStorage = (event: StorageEvent) => {
      if (event.key === BOT_UI_STORAGE_KEY) {
        setUi(readBotOrbUiConfig());
      } else if (event.key === THEME_STORAGE_KEY) {
        syncThemeClass();
      }
    };
    window.addEventListener("storage", onStorage);
    const unlistenUiSync = isTauri()
      ? listenTauriEvent<Partial<BotOrbUiConfig>>(TAURI_EVENTS.botUiSync, (event) => {
          if (event.payload && typeof event.payload === "object") {
            setUi((cur) => ({ ...cur, ...event.payload }));
          }
        })
      : null;
    return () => {
      window.removeEventListener("storage", onStorage);
      if (unlistenUiSync) void unlistenUiSync.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    if (!isTauri() || ui.appearanceId.startsWith("builtin:")) {
      setPacks([]);
      return;
    }
    let alive = true;
    void botAppearancesList(ui.includeCodexPets)
      .then((list) => {
        if (alive) setPacks(list);
      })
      .catch(warnFloatIpc("botAppearancesList"));
    return () => {
      alive = false;
    };
  }, [ui.appearanceId, ui.includeCodexPets]);

  useEffect(() => {
    if (!isTauri()) return;
    let alive = true;
    void getBotOrbStatus()
      .then((initial) => {
        if (alive && initial) setStatus(initial);
      })
      .catch(warnFloatIpc("getBotOrbStatus"));
    const unlisten = listenTauriEvent<BotOrbStatusPayload>(TAURI_EVENTS.botOrbStatus, (event) => {
      if (event.payload) setStatus(event.payload);
    });
    return () => {
      alive = false;
      void unlisten.then((fn) => fn());
    };
  }, []);

  const activePack = useMemo(
    () =>
      ui.appearanceId.startsWith("builtin:")
        ? undefined
        : packs.find((p) => p.id === ui.appearanceId),
    [ui.appearanceId, packs],
  );

  const entrySize = useMemo(
    () => effectiveEntrySize(ui.appearanceId, ui.orbSize, ui.petSize, packs),
    [ui.appearanceId, ui.orbSize, ui.petSize, packs],
  );

  useEffect(() => {
    if (!isTauri() || expanded) return;
    void setBotFloatOrbSize(entrySize).catch(warnFloatIpc("setBotFloatOrbSize"));
  }, [entrySize, expanded]);

  useEffect(() => {
    if (!ui.orbVisible && isTauri()) {
      void closeBotFloatWindow().catch(warnFloatIpc("closeBotFloatWindow"));
    }
  }, [ui.orbVisible]);

  const switchViewMode = useCallback(
    (next: BotFloatViewMode) => {
      setViewMode((prev) => {
        if (prev === next) return prev;
        if (isTauri()) {
          const isExp = next !== "orb";
          const size = next === "island" ? ISLAND_SIZE : undefined;
          void setBotFloatExpanded(isExp, entrySize, size).catch((err) => {
            console.error("[bot-float] set_bot_float_expanded failed:", err);
            setViewMode(prev);
          });
        }
        return next;
      });
    },
    [entrySize],
  );

  const handleToggleAlwaysOnTop = useCallback(
    (next: boolean) => {
      updateUi({ alwaysOnTop: next });
      if (isTauri()) {
        void setBotFloatAlwaysOnTop(next).catch(warnFloatIpc("setBotFloatAlwaysOnTop"));
      }
    },
    [updateUi],
  );

  useEffect(() => {
    if (!isTauri()) return;
    const unlisten = listenTauriEvent<string>(TAURI_EVENTS.botFloatAction, (event) => {
      switch (event.payload) {
        case "island":
          clearTimersAndOverlay();
          switchViewMode("island");
          break;
        case "expand":
          clearTimersAndOverlay();
          switchViewMode("workspace");
          break;
        case "collapse":
          switchViewMode("orb");
          break;
        case "top_on":
          updateUi({ alwaysOnTop: true });
          break;
        case "top_off":
          updateUi({ alwaysOnTop: false });
          break;
        case "hide_orb":
          updateUi({ orbVisible: false });
          break;
        default:
          break;
      }
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, [clearTimersAndOverlay, switchViewMode, updateUi]);

  if (viewMode === "orb") {
    return (
      <FloatOrb
        mood={status.mood}
        needsYouCount={badgeCount}
        botName={chiefName}
        alwaysOnTop={ui.alwaysOnTop}
        orbSize={ui.orbSize}
        petSize={ui.petSize}
        idleOpacity={ui.idleOpacity}
        appearanceId={ui.appearanceId}
        spritePalette={ui.spritePalette}
        activePack={activePack}
        onOrbHoverChange={handleOrbHoverChange}
        onOpen={() => {
          clearTimersAndOverlay();
          switchViewMode("workspace");
        }}
        onOpenIsland={() => {
          clearTimersAndOverlay();
          switchViewMode("island");
        }}
      />
    );
  }

  if (viewMode === "island") {
    return (
      <BotFloatErrorBoundary onCollapse={() => switchViewMode("orb")}>
        <Suspense fallback={<div className="bot-float-loading">正在打开审批岛…</div>}>
          <LazyApprovalIsland
            chiefName={chiefName}
            onExpandWorkspace={() => switchViewMode("workspace")}
            onCollapse={() => switchViewMode("orb")}
          />
        </Suspense>
      </BotFloatErrorBoundary>
    );
  }

  return (
    <BotFloatErrorBoundary onCollapse={() => switchViewMode("orb")}>
      <Suspense fallback={<div className="bot-float-loading">正在打开 Bot 工作台…</div>}>
        <LazyWorkspaceShell
          alwaysOnTop={ui.alwaysOnTop}
          onToggleAlwaysOnTop={handleToggleAlwaysOnTop}
          onCollapse={() => switchViewMode("orb")}
        />
      </Suspense>
    </BotFloatErrorBoundary>
  );
}
