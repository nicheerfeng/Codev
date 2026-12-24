import {
  Component,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { listen } from "@tauri-apps/api/event";
import {
  botAppearancesList,
  closeBotFloatWindow,
  getBotOrbStatus,
  isTauri,
  setBotFloatAlwaysOnTop,
  setBotFloatExpanded,
  setBotFloatOrbSize,
  type BotAppearancePack,
  type BotOrbStatusPayload,
} from "@/shared/ipc";
import { FloatOrb } from "./FloatOrb";

const BOT_UI_STORAGE_KEY = "codev.bot.ui.v1";
const THEME_STORAGE_KEY = "codev-ui-theme-shadow";

interface FloatUiConfig {
  orbVisible: boolean;
  alwaysOnTop: boolean;
  appearanceId: string;
  orbSize: number;
  petSize: number;
  idleOpacity: number;
  includeCodexPets: boolean;
}

const DEFAULT_UI: FloatUiConfig = {
  orbVisible: true,
  alwaysOnTop: true,
  appearanceId: "builtin:stellar-core",
  orbSize: 30,
  petSize: 44,
  idleOpacity: 0.88,
  includeCodexPets: true,
};

function clamp(n: unknown, min: number, max: number, fallback: number): number {
  return typeof n === "number" && Number.isFinite(n)
    ? Math.max(min, Math.min(max, n))
    : fallback;
}

function readFloatUiConfig(): FloatUiConfig {
  try {
    const raw = window.localStorage.getItem(BOT_UI_STORAGE_KEY);
    if (!raw) return DEFAULT_UI;
    const parsed = JSON.parse(raw) as { ui?: Partial<FloatUiConfig> };
    const ui = parsed.ui ?? {};
    return {
      orbVisible: typeof ui.orbVisible === "boolean" ? ui.orbVisible : DEFAULT_UI.orbVisible,
      alwaysOnTop: typeof ui.alwaysOnTop === "boolean" ? ui.alwaysOnTop : DEFAULT_UI.alwaysOnTop,
      appearanceId:
        typeof ui.appearanceId === "string" && ui.appearanceId.trim()
          ? ui.appearanceId.trim()
          : DEFAULT_UI.appearanceId,
      orbSize: Math.round(clamp(ui.orbSize, 26, 44, DEFAULT_UI.orbSize)),
      petSize: Math.round(clamp(ui.petSize, 36, 64, DEFAULT_UI.petSize)),
      idleOpacity: Math.round(clamp(ui.idleOpacity, 0.35, 1, DEFAULT_UI.idleOpacity) * 100) / 100,
      includeCodexPets:
        typeof ui.includeCodexPets === "boolean"
          ? ui.includeCodexPets
          : DEFAULT_UI.includeCodexPets,
    };
  } catch {
    return DEFAULT_UI;
  }
}

function writeFloatUiPatch(patch: Partial<FloatUiConfig>) {
  try {
    const raw = window.localStorage.getItem(BOT_UI_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as { ui?: Record<string, unknown> }) : {};
    const next = { ...parsed, ui: { ...(parsed.ui ?? {}), ...patch } };
    window.localStorage.setItem(BOT_UI_STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
}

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
  const [ui, setUi] = useState<FloatUiConfig>(readFloatUiConfig);
  const [status, setStatus] = useState<BotOrbStatusPayload>({ mood: "idle", needsYouCount: 0 });
  const [packs, setPacks] = useState<BotAppearancePack[]>([]);

  const updateUi = useCallback((patch: Partial<FloatUiConfig>) => {
    setUi((cur) => ({ ...cur, ...patch }));
    writeFloatUiPatch(patch);
  }, []);

  useEffect(() => {
    syncThemeClass();
    const onStorage = (event: StorageEvent) => {
      if (event.key === BOT_UI_STORAGE_KEY) {
        setUi(readFloatUiConfig());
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
    const unlisten = listen<BotOrbStatusPayload>("codev:bot-orb-status", (event) => {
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

  const entrySize = useMemo(() => {
    if (!activePack) return ui.orbSize;
    return activePack.kind === "image" ? Math.max(32, ui.orbSize) : ui.petSize;
  }, [activePack, ui.orbSize, ui.petSize]);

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
      setExpanded(next);
      if (isTauri()) {
        void setBotFloatExpanded(next, entrySize).catch((err) => {
          console.error("[bot-float] set_bot_float_expanded failed:", err);
          setExpanded(!next);
        });
      }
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

  const handleHideOrb = useCallback(() => {
    updateUi({ orbVisible: false });
    if (isTauri()) {
      void closeBotFloatWindow().catch(() => {});
    }
  }, [updateUi]);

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
          updateUi({ alwaysOnTop: true });
          break;
        case "top_off":
          updateUi({ alwaysOnTop: false });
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
  }, [toggleExpanded, updateUi, handleHideOrb]);

  if (!expanded) {
    return (
      <FloatOrb
        mood={status.mood}
        needsYouCount={status.needsYouCount}
        alwaysOnTop={ui.alwaysOnTop}
        orbSize={ui.orbSize}
        petSize={ui.petSize}
        idleOpacity={ui.idleOpacity}
        appearanceId={ui.appearanceId}
        activePack={activePack}
        onOpen={() => toggleExpanded(true)}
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
          onHideOrb={handleHideOrb}
        />
      </Suspense>
    </BotFloatErrorBoundary>
  );
}
