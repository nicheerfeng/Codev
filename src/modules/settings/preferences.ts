import {
  readNullableString,
  removeKey,
  STORAGE_KEYS,
  writeString,
} from "@/lib/clientStorage";
import { setI18nLocale } from "@/lib/i18n";
import { create } from "zustand";
import {
  clampGlassBlur,
  clampGlassDim,
  coerceGlassBackdropMode,
  coerceGlassPresetId,
  DEFAULT_PREFERENCES,
  loadPreferences,
  onPreferencesChange,
  type GlassBackdropMode,
  type Preferences,
} from "./store";

type State = Preferences & {
  hydrated: boolean;
  /** Subscribe & hydrate. Idempotent — safe to call from multiple windows. */
  init: () => Promise<void>;
};

let initPromise: Promise<void> | null = null;
let unlistenPrefsChange: (() => void) | null = null;

function mirrorBgFastPath(
  kind: Preferences["backgroundKind"],
  imageId: Preferences["backgroundImageId"],
): void {
  if (typeof window === "undefined") return;
  writeString(STORAGE_KEYS.settingsFastBgKind, kind);
  if (imageId) writeString(STORAGE_KEYS.settingsFastBgImageId, imageId);
  else removeKey(STORAGE_KEYS.settingsFastBgImageId);
}

export function readBgFastPath(): {
  active: boolean;
  imageId: string | null;
} {
  if (typeof window === "undefined") return { active: false, imageId: null };
  const kind = readNullableString(STORAGE_KEYS.settingsFastBgKind);
  const imageId = readNullableString(STORAGE_KEYS.settingsFastBgImageId);
  return { active: kind === "image" && !!imageId, imageId };
}

function mirrorGlassFastPath(s: {
  glassBackdropMode: GlassBackdropMode;
  glassPresetId: string;
  glassImageId: string | null;
  glassBlurPx: number;
  glassDimOpacity: number;
}): void {
  if (typeof window === "undefined") return;
  writeString(STORAGE_KEYS.glassFastBackdropMode, s.glassBackdropMode);
  writeString(STORAGE_KEYS.glassFastPresetId, s.glassPresetId);
  if (s.glassImageId) writeString(STORAGE_KEYS.glassFastImageId, s.glassImageId);
  else removeKey(STORAGE_KEYS.glassFastImageId);
  writeString(STORAGE_KEYS.glassFastBlurPx, String(s.glassBlurPx));
  writeString(STORAGE_KEYS.glassFastDimOpacity, String(s.glassDimOpacity));
}

export function readGlassBackdropFastPath(): {
  mode: GlassBackdropMode;
  presetId: string;
  imageId: string | null;
  blurPx: number;
  dimOpacity: number;
} {
  if (typeof window === "undefined") {
    return {
      mode: DEFAULT_PREFERENCES.glassBackdropMode,
      presetId: DEFAULT_PREFERENCES.glassPresetId,
      imageId: null,
      blurPx: DEFAULT_PREFERENCES.glassBlurPx,
      dimOpacity: DEFAULT_PREFERENCES.glassDimOpacity,
    };
  }
  return {
    mode: coerceGlassBackdropMode(
      readNullableString(STORAGE_KEYS.glassFastBackdropMode),
    ),
    presetId: coerceGlassPresetId(
      readNullableString(STORAGE_KEYS.glassFastPresetId),
    ),
    imageId: readNullableString(STORAGE_KEYS.glassFastImageId),
    blurPx: clampGlassBlur(
      readNullableString(STORAGE_KEYS.glassFastBlurPx) ??
        DEFAULT_PREFERENCES.glassBlurPx,
    ),
    dimOpacity: clampGlassDim(
      readNullableString(STORAGE_KEYS.glassFastDimOpacity) ??
        DEFAULT_PREFERENCES.glassDimOpacity,
    ),
  };
}

export const usePreferencesStore = create<State>((set) => ({
  ...DEFAULT_PREFERENCES,
  hydrated: false,
  init: () => {
    if (initPromise) return initPromise;
    initPromise = (async () => {
      try {
        setI18nLocale(DEFAULT_PREFERENCES.locale);
        const prefs = await loadPreferences();
        setI18nLocale(prefs.locale);
        set({ ...prefs, hydrated: true });
        mirrorBgFastPath(prefs.backgroundKind, prefs.backgroundImageId);
        mirrorGlassFastPath(prefs);
        const unlisten = await onPreferencesChange((key, value) => {
          if (key === "locale" && (value === "zh" || value === "en")) {
            setI18nLocale(value);
          }
          set({ [key]: value } as Partial<State>);
          if (key === "backgroundKind" || key === "backgroundImageId") {
            const s = usePreferencesStore.getState();
            mirrorBgFastPath(s.backgroundKind, s.backgroundImageId);
          }
          if (
            key === "glassBackdropMode" ||
            key === "glassPresetId" ||
            key === "glassImageId" ||
            key === "glassBlurPx" ||
            key === "glassDimOpacity"
          ) {
            mirrorGlassFastPath(usePreferencesStore.getState());
          }
        });
        unlistenPrefsChange?.();
        unlistenPrefsChange = unlisten;
      } catch (e) {
        initPromise = null;
        throw e;
      }
    })();
    return initPromise;
  },
}));

// If Vite HMR recreates this module (e.g. after editing clientStorage.ts) while
// the app is already mounted, `useSpacesBoot` won't re-run its one-shot init.
// Clean up the previous listener and immediately re-hydrate from Tauri store.
if (import.meta.hot) {
  import.meta.hot.dispose((data) => {
    data.wasInitialized = Boolean(initPromise);
    unlistenPrefsChange?.();
    unlistenPrefsChange = null;
  });
  if (
    typeof document !== "undefined" &&
    (import.meta.hot.data?.wasInitialized ||
      (document.getElementById("root")?.childElementCount ?? 0) > 0 ||
      (document.getElementById("settings-root")?.childElementCount ?? 0) > 0)
  ) {
    void usePreferencesStore
      .getState()
      .init()
      .catch(() => {});
  }
}
