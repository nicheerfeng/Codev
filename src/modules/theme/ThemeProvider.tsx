import {
  readNullableString,
  STORAGE_KEYS,
  writeString,
} from "@/lib/clientStorage";
import {
  clampGlassOpacity,
  DEFAULT_THEME_ID,
  GLASS_OPACITY_DEFAULT,
  loadPreferences,
  onPreferencesChange,
  setGlassOpacity as persistGlassOpacity,
  setTheme as persistTheme,
  setThemeId as persistThemeId,
  type ThemePref,
} from "@/modules/settings";
import { isTauri, setWindowMaterial } from "@/shared/ipc";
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

function readFastGlassOpacity(): number {
  if (typeof window === "undefined") return GLASS_OPACITY_DEFAULT;
  const raw = readNullableString(STORAGE_KEYS.themeFastGlassOpacity);
  if (raw === null) return GLASS_OPACITY_DEFAULT;
  return clampGlassOpacity(Number(raw));
}

function writeFastGlassOpacity(opacity: number): void {
  writeString(STORAGE_KEYS.themeFastGlassOpacity, String(clampGlassOpacity(opacity)));
}

function resolveTheme(id: string, custom: Theme[]): Theme {
  return (
    custom.find((t) => t.id === id) ?? getBuiltinTheme(id) ?? getDefaultTheme()
  );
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
  const [glassOpacity, setGlassOpacityState] = useState<number>(() =>
    readFastGlassOpacity(),
  );
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [customThemes, setCustomThemes] = useState<Theme[]>([]);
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
      setGlassOpacityState(p.glassOpacity);
      writeFastMode(p.theme);
      writeFastThemeId(p.themeId);
      writeFastGlassOpacity(p.glassOpacity);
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
      } else if (key === "glassOpacity" && typeof value === "number") {
        const clamped = clampGlassOpacity(value);
        setGlassOpacityState(clamped);
        writeFastGlassOpacity(clamped);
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

  useEffect(() => {
    const root = document.documentElement;
    root.classList.remove("light", "dark");
    root.classList.add(resolvedMode);
  }, [resolvedMode]);

  const effectiveId = previewId ?? themeId;
  const activeTheme = useMemo(
    () => resolveTheme(effectiveId, customThemes),
    [effectiveId, customThemes],
  );
  useEffect(() => {
    if (effectiveId === DEFAULT_THEME_ID) {
      clearTheme();
      if (!manageWindowMaterial) {
        delete document.documentElement.dataset.themeMaterial;
      }
      return;
    }
    applyTheme(activeTheme, resolvedMode);
    if (!manageWindowMaterial) {
      delete document.documentElement.dataset.themeMaterial;
    }
  }, [effectiveId, activeTheme, resolvedMode, manageWindowMaterial]);

  useEffect(() => {
    const root = document.documentElement;
    if (!manageWindowMaterial) {
      delete root.dataset.nativeGlass;
      delete root.dataset.glassSolid;
      root.style.removeProperty("--glass-alpha");
      return;
    }
    let active = true;
    const isFrosted = activeTheme.material === "frosted-glass";
    const isDark = resolvedMode === "dark";
    const effectiveAlpha = isDark ? clampGlassOpacity(glassOpacity) : 0.92;
    const isSolidDark = isFrosted && isDark && effectiveAlpha >= 0.995;
    const glass = isFrosted && !isSolidDark;

    if (isFrosted) {
      root.style.setProperty("--glass-alpha", String(effectiveAlpha));
      root.dataset.glassSolid = isSolidDark ? "true" : "false";
    } else {
      root.style.removeProperty("--glass-alpha");
      delete root.dataset.glassSolid;
    }

    if (!glass) delete root.dataset.nativeGlass;
    if (isTauri()) {
      const followSystem = mode === "system";
      void setWindowMaterial({
        glass,
        dark: isDark,
        followSystem,
        opacity: effectiveAlpha,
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
  }, [activeTheme.material, glassOpacity, manageWindowMaterial, mode, resolvedMode]);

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

  const setGlassOpacity = useCallback((next: number) => {
    const clamped = clampGlassOpacity(next);
    setGlassOpacityState(clamped);
    writeFastGlassOpacity(clamped);
    if (isTauri()) void persistGlassOpacity(clamped);
  }, []);

  const previewThemeId = useCallback((id: string | null) => {
    setPreviewId(id);
  }, []);

  const value = useMemo<ThemeProviderState>(
    () => ({
      mode,
      resolvedMode,
      themeId,
      glassOpacity,
      activeTheme,
      customThemes,
      setMode,
      setThemeId,
      setGlassOpacity,
      previewThemeId,
    }),
    [
      mode,
      resolvedMode,
      themeId,
      glassOpacity,
      activeTheme,
      customThemes,
      setMode,
      setThemeId,
      setGlassOpacity,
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
