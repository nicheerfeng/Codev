import {
  broadcastStoreEvent,
  createTauriLazyStore,
  subscribeStoreChange,
} from "@/lib/tauriStore";
import type { UnlistenFn } from "@tauri-apps/api/event";
import type { Theme } from "./types";

const STORE_PATH = "codev-custom-themes.json";
const KEY = "themes";
const CHANGED_EVENT = "codev://custom-themes-changed";

const store = createTauriLazyStore(STORE_PATH, { autoSave: 200 });

export async function listCustomThemes(): Promise<Theme[]> {
  const v = await store.get<Theme[]>(KEY);
  return Array.isArray(v) ? v : [];
}

export async function saveCustomTheme(theme: Theme): Promise<void> {
  const current = await listCustomThemes();
  const next = current.filter((t) => t.id !== theme.id).concat(theme);
  await store.set(KEY, next);
  await store.save();
  await broadcastStoreEvent(CHANGED_EVENT);
}

export async function deleteCustomTheme(id: string): Promise<void> {
  const current = await listCustomThemes();
  const next = current.filter((t) => t.id !== id);
  if (next.length === current.length) return;
  await store.set(KEY, next);
  await store.save();
  await broadcastStoreEvent(CHANGED_EVENT);
}

export async function onCustomThemesChange(cb: () => void): Promise<UnlistenFn> {
  return subscribeStoreChange(store, CHANGED_EVENT, {
    onLocal: (key) => {
      if (key === KEY) cb();
    },
    onRemote: () => cb(),
  });
}
