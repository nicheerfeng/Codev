import {
  readNullableString,
  STORAGE_KEYS,
  writeString,
} from "@/lib/clientStorage";
import {
  clampGlassBlur,
  clampGlassDim,
  coerceGlassBackdropMode,
  coerceGlassPresetId,
  DEFAULT_THEME_ID,
  loadPreferences,
  onPreferencesChange,
  readGlassBackdropFastPath,
  setTheme as persistTheme,
  setThemeId as persistThemeId,
  type GlassBackdropMode,
  type ThemePref,
} from "@/modules/settings";
import { isTauri, setWindowMaterial } from "@/shared/ipc";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ThemeProviderContext, type ThemeProviderState } from "./themeContext";
import { applyTheme, clearTheme } from "./applyTheme";
import { listCustomThemes, onCustomThemesChange } from "./customThemes";
import { GlassBackdrop } from "./GlassBackdrop";
import { SurfaceLayer } from "./SurfaceLayer";
import { getBuiltinTheme, getDefaultTheme } from "./themes";
import type { Theme } from "./types";

type ThemeProviderProps = {
  children: React.ReactNode;
  defaultMode?: ThemePref;
  /** False for transparent floating utility windows that must not install DWM/glass material or backdrop surfaces. */
  manageWindowMaterial?: boolean;
  /** Called once after the initial window material & theme sync completes so hidden windows can reveal without flashing. */
  onMaterialReady?: () => void;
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

type GlassBackdropPrefs = {
  mode: GlassBackdropMode;
  presetId: string;
  imageId: string | null;
  blurPx: number;
  dimOpacity: number;
};

function normalizeGlassBackdrop(prefs: GlassBackdropPrefs): GlassBackdropPrefs {
  return {
    mode: coerceGlassBackdropMode(prefs.mode),
    presetId: coerceGlassPresetId(prefs.presetId),
    imageId: prefs.imageId && prefs.imageId.trim() ? prefs.imageId : null,
    blurPx: clampGlassBlur(prefs.blurPx),
    dimOpacity: clampGlassDim(prefs.dimOpacity),
  };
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
  onMaterialReady,
}: ThemeProviderProps) {
  const [mode, setModeState] = useState<ThemePref>(() =>
    readFastMode(defaultMode),
  );
  const [themeId, setThemeIdState] = useState<string>(() => readFastThemeId());
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [glassBackdrop, setGlassBackdrop] = useState<GlassBackdropPrefs>(() =>
    normalizeGlassBackdrop(readGlassBackdropFastPath()),
  );
  const [customThemes, setCustomThemes] = useState<Theme[]>([]);
  const [systemDark, setSystemDark] = useState<boolean>(() =>
    typeof window === "undefined"
      ? true
      : window.matchMedia("(prefers-color-scheme: dark)").matches,
  );
  const readyFiredRef = useRef(false);
  const onMaterialReadyRef = useRef(onMaterialReady);
  onMaterialReadyRef.current = onMaterialReady;

  useEffect(() => {
    if (!isTauri()) return;
    let alive = true;
    void loadPreferences().then((p) => {
      if (!alive) return;
      setModeState(p.theme);
      setThemeIdState(p.themeId);
      writeFastMode(p.theme);
      writeFastThemeId(p.themeId);
      setGlassBackdrop(
        normalizeGlassBackdrop({
          mode: p.glassBackdropMode,
          presetId: p.glassPresetId,
          imageId: p.glassImageId,
          blurPx: p.glassBlurPx,
          dimOpacity: p.glassDimOpacity,
        }),
      );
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
      } else if (
        key === "glassBackdropMode" ||
        key === "glassPresetId" ||
        key === "glassImageId" ||
        key === "glassBlurPx" ||
        key === "glassDimOpacity"
      ) {
        setGlassBackdrop((prev) =>
          normalizeGlassBackdrop({
            mode:
              key === "glassBackdropMode"
                ? (value as GlassBackdropMode)
                : prev.mode,
            presetId:
              key === "glassPresetId" ? String(value ?? "") : prev.presetId,
            imageId:
              key === "glassImageId"
                ? typeof value === "string"
                  ? value
                  : null
                : prev.imageId,
            blurPx: key === "glassBlurPx" ? Number(value) : prev.blurPx,
            dimOpacity:
              key === "glassDimOpacity" ? Number(value) : prev.dimOpacity,
          }),
        );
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
  const glassUsesDesktop = glassBackdrop.mode === "desktop";
  const glassWallpaper = isFrosted && !glassUsesDesktop;

  useEffect(() => {
    const root = document.documentElement;
    root.classList.remove("light", "dark");
    root.classList.add(effectiveMode);
    if (isFrosted) {
      root.dataset.glassTone = glassTone;
      root.dataset.glassBackdrop = glassUsesDesktop ? "desktop" : "wallpaper";
      root.style.setProperty(
        "--glass-dim-alpha",
        `${glassBackdrop.dimOpacity}%`,
      );
    } else {
      delete root.dataset.glassTone;
      delete root.dataset.glassBackdrop;
      root.style.removeProperty("--glass-dim-alpha");
    }
  }, [
    effectiveMode,
    isFrosted,
    glassTone,
    glassUsesDesktop,
    glassBackdrop.dimOpacity,
  ]);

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
    const notifyReady = () => {
      if (readyFiredRef.current) return;
      readyFiredRef.current = true;
      onMaterialReadyRef.current?.();
    };
    if (!manageWindowMaterial) {
      delete root.dataset.nativeGlass;
      notifyReady();
      return;
    }
    // Clear the boot-splash inline backgroundColor on <html> so WebView2 alpha channel exposes DWM backdrop.
    if (isFrosted) {
      root.style.removeProperty("background-color");
    }
    let active = true;
    const nativeGlass = isFrosted && glassUsesDesktop;
    const materialDark = isFrosted ? glassTone === "dark" : effectiveMode === "dark";
    if (!isFrosted) delete root.dataset.nativeGlass;
    if (isTauri()) {
      const followSystem = !isFrosted && mode === "system";
      void setWindowMaterial({
        glass: nativeGlass,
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
        })
        .finally(() => {
          if (active) notifyReady();
        });
    } else {
      notifyReady();
    }
    return () => {
      active = false;
    };
  }, [
    effectiveMode,
    glassTone,
    glassUsesDesktop,
    isFrosted,
    manageWindowMaterial,
    mode,
  ]);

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
      {manageWindowMaterial &&
        (glassWallpaper ? (
          <GlassBackdrop
            mode={glassBackdrop.mode}
            presetId={glassBackdrop.presetId}
            imageId={glassBackdrop.imageId}
            blurPx={glassBackdrop.blurPx}
          />
        ) : (
          <SurfaceLayer />
        ))}
      {children}
    </ThemeProviderContext.Provider>
  );
}
