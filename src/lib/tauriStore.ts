/**
 * 统一封装 Tauri LazyStore 实例管理、运行时判定与跨窗口事件同步，
 * 避免各模块重复手写 `__TAURI_INTERNALS__` 检测与 `emit/listen` 样板代码。
 */
import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { LazyStore } from "@tauri-apps/plugin-store";
import { isTrustedTauriWebview } from "@/shared/ipc";

const storeRegistry = new Map<string, LazyStore>();

export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    Boolean(
      (window as unknown as { __TAURI_INTERNALS__?: unknown })
        .__TAURI_INTERNALS__,
    ) &&
    isTrustedTauriWebview()
  );
}

export function createTauriLazyStore(
  path: string,
  options?: { autoSave?: number | false },
): LazyStore {
  const existing = storeRegistry.get(path);
  if (existing) return existing;
  const store = new LazyStore(path, {
    defaults: {},
    autoSave: options?.autoSave ?? 200,
  });
  storeRegistry.set(path, store);
  return store;
}

export async function broadcastStoreEvent<T = unknown>(
  event: string,
  payload?: T,
): Promise<void> {
  await emit(event, payload);
}

export async function subscribeStoreChange<T = unknown>(
  store: LazyStore,
  event: string,
  handlers: {
    onLocal?: (key: string, value: unknown) => void;
    onRemote: (payload: T) => void;
  },
): Promise<UnlistenFn> {
  const unsubLocal = handlers.onLocal
    ? await store.onChange<unknown>((key, value) =>
        handlers.onLocal?.(key, value),
      )
    : null;
  const unsubEvent = await listen<T>(event, (e) => handlers.onRemote(e.payload));
  return () => {
    unsubLocal?.();
    unsubEvent();
  };
}
