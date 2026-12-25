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
import { STORAGE_KEYS } from "@/lib/clientStorage";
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
  isTauri,
  setBotFloatAlwaysOnTop,
  setBotFloatExpanded,
  setBotFloatOrbSize,
  setBotFloatToastVisible,
  type BotAppearancePack,
  type BotOrbStatusPayload, listenTauriEvent, TAURI_EVENTS } from "@/shared/ipc";
import { FloatOrb, type FloatOrbToast } from "./FloatOrb";

const THEME_STORAGE_KEY = STORAGE_KEYS.themeFastMode;

function syncThemeClass() {
  try {
    const t = window.localStorage.getItem(THEME_STORAGE_KEY);
    const resolved =
      t === "light" || t === "dark"
        ? t
        : window.matchMedia("(prefers-color-scheme: dark)").matches
          ? "dark"
          : "light";
    document.documentElement.classList.toggle("dark", resolved === "dark");
    document.documentElement.classList.toggle("light", resolved === "light");
  } catch {
    /* ignore */
  }
}

const LazyWorkspaceShell = lazy(() => import("./BotFloatWorkspaceShell"));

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

export function BotFloatApp() {
  const [expanded, setExpanded] = useState(false);
  const [ui, setUi] = useState<BotOrbUiConfig>(() => readBotOrbUiConfig());
  const [status, setStatus] = useState<BotOrbStatusPayload>({ mood: "idle", needsYouCount: 0 });
  const [packs, setPacks] = useState<BotAppearancePack[]>([]);
  const [activeToast, setActiveToast] = useState<FloatOrbToast | null>(null);
  const lastPreviewIdRef = useRef<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const dismissToast = useCallback(() => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setActiveToast(null);
    if (isTauri()) {
      void setBotFloatToastVisible(false).catch(() => {});
    }
  }, []);

  useEffect(() => {
    if (expanded) {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      setActiveToast(null);
      return;
    }
    const pid = status.previewId?.trim();
    const ptext = status.previewText?.trim();
    if (!pid || !ptext || pid === lastPreviewIdRef.current) return;
    lastPreviewIdRef.current = pid;
    setActiveToast({
      id: pid,
      title: status.previewTitle?.trim() || "Bot 管家",
      text: ptext,
    });
    if (isTauri()) {
      void setBotFloatToastVisible(true).catch(() => {});
    }
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setActiveToast(null);
      if (isTauri()) {
        void setBotFloatToastVisible(false).catch(() => {});
      }
    }, 6000);
  }, [expanded, status.previewId, status.previewTitle, status.previewText]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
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
    return () => window.removeEventListener("storage", onStorage);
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
      .catch(() => {});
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
      .catch(() => {});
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
    void setBotFloatOrbSize(entrySize).catch(() => {});
  }, [entrySize, expanded]);

  useEffect(() => {
    if (!ui.orbVisible && isTauri()) {
      void closeBotFloatWindow().catch(() => {});
    }
  }, [ui.orbVisible]);

  const toggleExpanded = useCallback(
    (next: boolean) => {
      setExpanded((prev) => {
        if (prev === next) return prev;
        if (isTauri()) {
          void setBotFloatExpanded(next, entrySize).catch((err) => {
            console.error("[bot-float] set_bot_float_expanded failed:", err);
            setExpanded(prev);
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
        void setBotFloatAlwaysOnTop(next).catch(() => {});
      }
    },
    [updateUi],
  );

  useEffect(() => {
    if (!isTauri()) return;
    const unlisten = listenTauriEvent<string>(TAURI_EVENTS.botFloatAction, (event) => {
      switch (event.payload) {
        case "expand":
          toggleExpanded(true);
          break;
        case "collapse":
          toggleExpanded(false);
          break;
        case "top_on":
          updateUi({ alwaysOnTop: true });
          break;
        case "top_off":
          updateUi({ alwaysOnTop: false });
          break;
        default:
          break;
      }
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, [toggleExpanded, updateUi]);

  if (!expanded) {
    const badgeCount = Math.max(status.needsYouCount, status.unreadCount ?? 0);
    return (
      <FloatOrb
        mood={status.mood}
        needsYouCount={badgeCount}
        alwaysOnTop={ui.alwaysOnTop}
        orbSize={ui.orbSize}
        petSize={ui.petSize}
        idleOpacity={ui.idleOpacity}
        appearanceId={ui.appearanceId}
        spritePalette={ui.spritePalette}
        activePack={activePack}
        toast={activeToast}
        onDismissToast={dismissToast}
        onOpen={() => {
          dismissToast();
          toggleExpanded(true);
        }}
      />
    );
  }

  return (
    <BotFloatErrorBoundary onCollapse={() => toggleExpanded(false)}>
      <Suspense fallback={<div className="bot-float-loading">正在打开 Bot 工作台…</div>}>
        <LazyWorkspaceShell
          alwaysOnTop={ui.alwaysOnTop}
          onToggleAlwaysOnTop={handleToggleAlwaysOnTop}
          onCollapse={() => toggleExpanded(false)}
        />
      </Suspense>
    </BotFloatErrorBoundary>
  );
}
