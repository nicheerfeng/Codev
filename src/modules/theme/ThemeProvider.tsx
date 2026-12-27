import {
  readNullableString,
  STORAGE_KEYS,
  writeString,
} from "@/lib/clientStorage";
import {
  DEFAULT_THEME_ID,
  loadPreferences,
  onPreferencesChange,
  setTheme as persistTheme,
  setThemeId as persistThemeId,
  type ThemePref,
} from "@/modules/settings";
import {
  isTauri,
  listenTauriEvent,
  setWindowMaterial,
  TAURI_EVENTS,
} from "@/shared/ipc";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ThemeProviderContext, type ThemeProviderState } from "./themeContext";
import { applyTheme, clearTheme } from "./applyTheme";
import { listCustomThemes, onCustomThemesChange } from "./customThemes";
import { SurfaceLayer } from "./SurfaceLayer";
import { getBuiltinTheme, getDefaultTheme } from "./themes";
import type { Theme } from "./types";

type ThemeProviderProps = {
  children: React.ReactNode;
  defaultMode?: ThemePref;
  /** False for transparent floating utility windows that must not install DWM/glass material or backdrop surfaces. */
  manageWindowMaterial?: boolean;
};

function readFastMode(fallback: ThemePref): ThemePref {
  if (typeof window === "undefined") return fallback;
  const v = readNullableString(STORAGE_KEYS.themeFastMode);
  return v === "dark" || v === "light" || v === "system" ? v : fallback;
}

function writeFastMode(t: ThemePref): void {
  writeString(STORAGE_KEYS.themeFastMode, t);
}

function readFastThemeId(): string {
  if (typeof window === "undefined") return DEFAULT_THEME_ID;
  return readNullableString(STORAGE_KEYS.themeFastId) ?? DEFAULT_THEME_ID;
}

function writeFastThemeId(id: string): void {
  writeString(STORAGE_KEYS.themeFastId, id);
}

function resolveTheme(id: string, custom: Theme[]): Theme {
  return (
    custom.find((t) => t.id === id) ?? getBuiltinTheme(id) ?? getDefaultTheme()
  );
}

function computeAdaptiveGlassVeil(
  tone: "light" | "dark",
  luminance: number | null,
): string {
  // Normalized brightness boost `t` in [0, 1]:
  // - Dark/colorful wallpaper (L <= 0.42): t = 0 -> airy & crystal clear
  // - Pure white webpage / bright doc (L >= 0.72): t = 1 -> deep graphite (zero muddy cement-gray)
  // - Maximized / no outer perimeter (null): balanced t = 0.45
  const t =
    luminance === null
      ? 0.45
      : Math.max(0, Math.min(1, (luminance - 0.42) / 0.3));

  if (tone === "light") {
    const alpha = Math.round(26 + t * 34);
    const ch = Math.round(24 - t * 10);
    return `rgb(${ch} ${ch} ${ch + 4} / ${alpha}%)`;
  }
  const alpha = Math.round(36 + t * 20);
  return `rgb(10 10 14 / ${alpha}%)`;
}

export function ThemeProvider({
  children,
  defaultMode = "system",
  manageWindowMaterial = true,
}: ThemeProviderProps) {
  const [mode, setModeState] = useState<ThemePref>(() =>
    readFastMode(defaultMode),
  );
  const [themeId, setThemeIdState] = useState<string>(() => readFastThemeId());
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [customThemes, setCustomThemes] = useState<Theme[]>([]);
  const [backdropLuminance, setBackdropLuminance] = useState<number | null>(
    null,
  );
  const [systemDark, setSystemDark] = useState<boolean>(() =>
    typeof window === "undefined"
      ? true
      : window.matchMedia("(prefers-color-scheme: dark)").matches,
  );

  useEffect(() => {
    if (!isTauri()) return;
    let alive = true;
    void loadPreferences().then((p) => {
      if (!alive) return;
      setModeState(p.theme);
      setThemeIdState(p.themeId);
      writeFastMode(p.theme);
      writeFastThemeId(p.themeId);
    });
    const unlistenP = onPreferencesChange((key, value) => {
      if (
        key === "theme" &&
        (value === "system" || value === "light" || value === "dark")
      ) {
        setModeState(value);
        writeFastMode(value);
      } else if (key === "themeId" && typeof value === "string") {
        setThemeIdState(value);
        writeFastThemeId(value);
      }
    });
    return () => {
      alive = false;
      void unlistenP.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    let alive = true;
    void listCustomThemes().then((list) => {
      if (alive) setCustomThemes(list);
    });
    const unlisten = onCustomThemesChange(() => {
      void listCustomThemes().then((list) => setCustomThemes(list));
    });
    return () => {
      alive = false;
      void unlisten.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const resolvedMode: "dark" | "light" =
    mode === "system" ? (systemDark ? "dark" : "light") : mode;

  const effectiveId = previewId ?? themeId;
  const activeTheme = useMemo(
    () => resolveTheme(effectiveId, customThemes),
    [effectiveId, customThemes],
  );
  const isFrosted = activeTheme.material === "frosted-glass";
  // Both Light Crystal-Fog and Dark Obsidian-Blur glass use the white-ink optical palette
  // (never black-on-gray over live wallpapers), while `data-glass-tone` + native material
  // distinguish the user's chosen light vs dark glass mode.
  const effectiveMode: "dark" | "light" = isFrosted ? "dark" : resolvedMode;
  const glassTone: "dark" | "light" = resolvedMode;

  useEffect(() => {
    const root = document.documentElement;
    root.classList.remove("light", "dark");
    root.classList.add(effectiveMode);
    if (isFrosted) {
      root.dataset.glassTone = glassTone;
    } else {
      delete root.dataset.glassTone;
    }
  }, [effectiveMode, isFrosted, glassTone]);

  useEffect(() => {
    const root = document.documentElement;
    if (effectiveId === DEFAULT_THEME_ID) {
      clearTheme();
      if (!manageWindowMaterial) {
        delete root.dataset.themeMaterial;
      }
      return;
    }
    applyTheme(activeTheme, effectiveMode);
    if (!manageWindowMaterial) {
      delete root.dataset.themeMaterial;
    }
  }, [effectiveId, activeTheme, effectiveMode, manageWindowMaterial]);

  useEffect(() => {
    const root = document.documentElement;
    if (!manageWindowMaterial || !isFrosted) {
      root.style.removeProperty("--glass-veil");
      return;
    }
    root.style.setProperty(
      "--glass-veil",
      computeAdaptiveGlassVeil(glassTone, backdropLuminance),
    );
  }, [backdropLuminance, glassTone, isFrosted, manageWindowMaterial]);

  useEffect(() => {
    if (!manageWindowMaterial || !isFrosted || !isTauri()) return;
    let alive = true;
    const unlisten = listenTauriEvent<{ luminance: number | null }>(
      TAURI_EVENTS.glassLuminance,
      ({ payload }) => {
        if (!alive) return;
        const val = payload?.luminance;
        setBackdropLuminance(
          typeof val === "number" && Number.isFinite(val) ? val : null,
        );
      },
    );
    return () => {
      alive = false;
      void unlisten.then((fn) => fn());
    };
  }, [isFrosted, manageWindowMaterial]);

  useEffect(() => {
    const root = document.documentElement;
    if (!manageWindowMaterial) {
      delete root.dataset.nativeGlass;
      return;
    }
    // Clear the boot-splash inline backgroundColor on <html> so WebView2 alpha channel exposes DWM backdrop.
    if (isFrosted) {
      root.style.removeProperty("background-color");
    }
    let active = true;
    const materialDark = isFrosted ? glassTone === "dark" : effectiveMode === "dark";
    if (!isFrosted) delete root.dataset.nativeGlass;
    if (isTauri()) {
      const followSystem = !isFrosted && mode === "system";
      void setWindowMaterial({
        glass: isFrosted,
        dark: materialDark,
        followSystem,
      })
        .then((enabled) => {
          if (!active) return;
          root.dataset.nativeGlass = enabled ? "true" : "false";
          if (followSystem) {
            setSystemDark(
              window.matchMedia("(prefers-color-scheme: dark)").matches,
            );
          }
        })
        .catch((error) => {
          if (active) root.dataset.nativeGlass = "false";
          console.warn("Window material unavailable", error);
        });
    }
    return () => {
      active = false;
    };
  }, [effectiveMode, glassTone, isFrosted, manageWindowMaterial, mode]);

  const setMode = useCallback((next: ThemePref) => {
    setModeState(next);
    writeFastMode(next);
    if (isTauri()) void persistTheme(next);
  }, []);

  const setThemeId = useCallback((id: string) => {
    setPreviewId(null);
    setThemeIdState(id);
    writeFastThemeId(id);
    if (isTauri()) void persistThemeId(id);
  }, []);

  const previewThemeId = useCallback((id: string | null) => {
    setPreviewId(id);
  }, []);

  const value = useMemo<ThemeProviderState>(
    () => ({
      mode,
      resolvedMode: effectiveMode,
      themeId,
      activeTheme,
      customThemes,
      setMode,
      setThemeId,
      previewThemeId,
    }),
    [
      mode,
      effectiveMode,
      themeId,
      activeTheme,
      customThemes,
      setMode,
      setThemeId,
      previewThemeId,
    ],
  );

  return (
    <ThemeProviderContext.Provider value={value}>
      {manageWindowMaterial && <SurfaceLayer />}
      {children}
    </ThemeProviderContext.Provider>
  );
}
