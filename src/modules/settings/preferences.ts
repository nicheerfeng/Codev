import {
  readNullableString,
  removeKey,
  STORAGE_KEYS,
  writeString,
} from "@/lib/clientStorage";
import { setI18nLocale } from "@/lib/i18n";
import { create } from "zustand";
import {
  DEFAULT_PREFERENCES,
  loadPreferences,
  onPreferencesChange,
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
        const unlisten = await onPreferencesChange((key, value) => {
          if (key === "locale" && (value === "zh" || value === "en")) {
            setI18nLocale(value);
          }
          set({ [key]: value } as Partial<State>);
          if (key === "backgroundKind" || key === "backgroundImageId") {
            const s = usePreferencesStore.getState();
            mirrorBgFastPath(s.backgroundKind, s.backgroundImageId);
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
