import { getCurrentWindow } from "@tauri-apps/api/window";

type SurfaceState = {
  windowFocused: boolean;
  agentPanelVisible: boolean;
};

function initialWindowFocused(): boolean {
  if (typeof document === "undefined") return false;
  const focused =
    typeof document.hasFocus === "function" ? document.hasFocus() : true;
  return !document.hidden && focused;
}

let surface: SurfaceState = {
  windowFocused: initialWindowFocused(),
  agentPanelVisible: false,
};

const foregroundListeners = new Set<() => void>();

function isForegroundState(state: SurfaceState): boolean {
  return state.windowFocused && state.agentPanelVisible;
}

function updateSurface(patch: Partial<SurfaceState>) {
  const prevForeground = isForegroundState(surface);
  const next: SurfaceState = { ...surface, ...patch };
  if (
    next.windowFocused === surface.windowFocused &&
    next.agentPanelVisible === surface.agentPanelVisible
  ) {
    return;
  }
  surface = next;
  const nextForeground = isForegroundState(surface);
  if (!prevForeground && nextForeground) {
    for (const listener of foregroundListeners) {
      listener();
    }
  }
}

export function isDesktopWindowFocused(): boolean {
  return surface.windowFocused;
}

export function isDesktopAgentForeground(): boolean {
  return isForegroundState(surface);
}

/**
 * 判断某个会话此刻是否真正在桌面端主窗口中被用户看着：
 * 要求窗口可见且处于聚焦态、Dock 未折叠且停留在 Agent 视图，并且该会话在当前展示视口内。
 */
export function isSessionVisibleOnDesktop(
  sessionId: string,
  selected: string | null,
  slots: Array<string | null>,
): boolean {
  if (!isForegroundState(surface)) return false;
  return selected === sessionId || slots.includes(sessionId);
}

export function setAgentPanelVisible(agentPanelVisible: boolean): void {
  updateSurface({ agentPanelVisible });
}

export function onAgentForegroundGained(listener: () => void): () => void {
  foregroundListeners.add(listener);
  return () => {
    foregroundListeners.delete(listener);
  };
}

/** 供桌面端主窗口订阅聚焦与显隐变化，修复仅依赖 `document.hidden` 的桌面切窗盲区。 */
export function subscribeDesktopWindowFocus(): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return () => {};
  }
  let disposed = false;
  let stopTauriFocus: (() => void) | undefined;

  const syncFromDom = () => {
    const focused =
      typeof document.hasFocus === "function" ? document.hasFocus() : true;
    updateSurface({ windowFocused: !document.hidden && focused });
  };

  syncFromDom();
  window.addEventListener("focus", syncFromDom);
  window.addEventListener("blur", syncFromDom);
  document.addEventListener("visibilitychange", syncFromDom);

  try {
    const win = getCurrentWindow();
    void Promise.all([win.isVisible(), win.isFocused(), win.isMinimized()])
      .then(([visible, focused, minimized]) => {
        if (!disposed) {
          updateSurface({
            windowFocused: visible && focused && !minimized && !document.hidden,
          });
        }
      })
      .catch(() => undefined);

    void win
      .onFocusChanged(({ payload: focused }) => {
        if (!disposed) {
          updateSurface({ windowFocused: focused && !document.hidden });
        }
      })
      .then((unlisten) => {
        if (disposed) {
          unlisten();
        } else {
          stopTauriFocus = unlisten;
        }
      })
      .catch(() => undefined);
  } catch {
    /* non-Tauri browser/preview environment */
  }

  return () => {
    disposed = true;
    window.removeEventListener("focus", syncFromDom);
    window.removeEventListener("blur", syncFromDom);
    document.removeEventListener("visibilitychange", syncFromDom);
    stopTauriFocus?.();
  };
}

export function setAgentSurfaceForTest(next: Partial<SurfaceState>): void {
  updateSurface(next);
}

export function resetAgentSurfaceForTest(): void {
  surface = {
    windowFocused: false,
    agentPanelVisible: false,
  };
}
