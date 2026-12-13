import { flushPendingDraftSave } from "@/modules/agent";
import {
  readNullableString,
  removeKey,
  STORAGE_KEYS,
  writeString,
} from "@/lib/clientStorage";
import { flushUiState } from "@/lib/uiState";
import {
  isTauri,
  updaterCancelDownload,
  updaterCheck,
  updaterDownload,
  updaterGetState,
  updaterInstallAndRestart,
  type UpdaterSnapshot,
} from "@/shared/ipc";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { useEffect } from "react";
import { toast } from "sonner";
import { create } from "zustand";

const UPDATER_EVENT = "codev://updater-state";

export const EMPTY_UPDATER_SNAPSHOT: UpdaterSnapshot = {
  phase: "idle",
  currentVersion: "",
  latestVersion: null,
  releaseName: null,
  publishedAt: null,
  notes: null,
  releaseUrl: null,
  installMode: "externalManual",
  canInPlaceUpdate: false,
  assetName: null,
  downloadedBytes: 0,
  totalBytes: null,
  sha256Verified: false,
  stagedPath: null,
  error: null,
};

export function downloadProgressPercent(snapshot: UpdaterSnapshot): number | null {
  if (!snapshot.totalBytes || snapshot.totalBytes <= 0) return null;
  const pct = Math.round((snapshot.downloadedBytes / snapshot.totalBytes) * 100);
  return Math.max(0, Math.min(100, pct));
}

export function formatUpdateBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return idx === 0 ? `${Math.round(value)} ${units[idx]}` : `${value.toFixed(1)} ${units[idx]}`;
}

type UpdaterStoreState = {
  snapshot: UpdaterSnapshot;
  hydrated: boolean;
  busy: boolean;
  dismissedVersion: string | null;
  toastedVersion: string | null;
  readyToastEnabled: boolean;
  setReadyToastEnabled: (enabled: boolean) => void;
  applySnapshot: (snapshot: UpdaterSnapshot) => void;
  init: () => Promise<void>;
  checkForUpdates: (options?: {
    manual?: boolean;
    autoDownload?: boolean;
  }) => Promise<UpdaterSnapshot>;
  downloadUpdate: () => Promise<UpdaterSnapshot>;
  cancelDownload: () => Promise<void>;
  installAndRestart: () => Promise<void>;
  dismissVersion: (version: string) => void;
  clearDismissedVersion: () => void;
};

let initPromise: Promise<void> | null = null;
let unlistenState: UnlistenFn | null = null;
let downloadInFlight: Promise<UpdaterSnapshot> | null = null;
let installInFlight: Promise<void> | null = null;

function maybeNotifyReady(
  snapshot: UpdaterSnapshot,
  dismissedVersion: string | null,
  toastedVersion: string | null,
  readyToastEnabled: boolean,
  onRestart: () => void,
): string | null {
  if (!readyToastEnabled) return toastedVersion;
  if (snapshot.phase !== "ready" || !snapshot.latestVersion) {
    return toastedVersion;
  }
  if (
    snapshot.latestVersion === dismissedVersion ||
    snapshot.latestVersion === toastedVersion
  ) {
    return toastedVersion;
  }
  toast.info(`Codev v${snapshot.latestVersion} 已下载就绪`, {
    id: `codev-update-ready-${snapshot.latestVersion}`,
    duration: 15_000,
    description: snapshot.sha256Verified
      ? "已完成 SHA-256 校验，可点击立即原地更新并重启。"
      : "后台安装包已缓存就绪，可点击立即重启并更新。",
    action: {
      label: "立即重启更新",
      onClick: onRestart,
    },
    cancel: {
      label: "稍后",
      onClick: () => {},
    },
  });
  return snapshot.latestVersion;
}

export const useUpdaterStore = create<UpdaterStoreState>((set, get) => ({
  snapshot: EMPTY_UPDATER_SNAPSHOT,
  hydrated: false,
  busy: false,
  dismissedVersion: readNullableString(STORAGE_KEYS.updaterDismissedVersion),
  toastedVersion: null,
  readyToastEnabled: false,

  setReadyToastEnabled: (enabled) => set({ readyToastEnabled: enabled }),

  applySnapshot: (snapshot) => {
    const state = get();
    const nextToasted = maybeNotifyReady(
      snapshot,
      state.dismissedVersion,
      state.toastedVersion,
      state.readyToastEnabled,
      () => void get().installAndRestart(),
    );
    set({
      snapshot,
      hydrated: true,
      busy:
        snapshot.phase === "checking" ||
        snapshot.phase === "downloading" ||
        snapshot.phase === "installing",
      toastedVersion: nextToasted,
    });
  },

  init: async () => {
    if (!isTauri()) {
      set({ hydrated: true });
      return;
    }
    if (initPromise) return initPromise;
    initPromise = (async () => {
      try {
        unlistenState?.();
        unlistenState = await listen<UpdaterSnapshot>(
          UPDATER_EVENT,
          (event) => {
            get().applySnapshot(event.payload);
          },
        );
        const initial = await updaterGetState();
        get().applySnapshot(initial);
      } catch (error) {
        initPromise = null;
        throw error;
      }
    })();
    return initPromise;
  },

  checkForUpdates: async (options = {}) => {
    const manual = options.manual ?? false;
    const autoDownload = options.autoDownload ?? true;
    const current = get().snapshot;
    if (!isTauri()) return current;
    if (current.phase === "checking" || current.phase === "downloading") {
      return current;
    }
    if (manual && get().dismissedVersion) {
      get().clearDismissedVersion();
    }
    set({ busy: true });
    try {
      const next = await updaterCheck(autoDownload);
      if (manual && next.latestVersion && next.latestVersion === get().dismissedVersion) {
        get().clearDismissedVersion();
      }
      get().applySnapshot(next);
      return next;
    } finally {
      const latestPhase = get().snapshot.phase;
      set({
        busy:
          latestPhase === "checking" ||
          latestPhase === "downloading" ||
          latestPhase === "installing",
      });
    }
  },

  downloadUpdate: async () => {
    const current = get().snapshot;
    if (!isTauri() || !current.canInPlaceUpdate) return current;
    if (downloadInFlight) return downloadInFlight;
    if (current.phase === "downloading" || current.phase === "installing") {
      return current;
    }
    set({ busy: true });
    const run = (async () => {
      try {
        const next = await updaterDownload();
        get().applySnapshot(next);
        return next;
      } finally {
        downloadInFlight = null;
        const latestPhase = get().snapshot.phase;
        set({
          busy:
            latestPhase === "checking" ||
            latestPhase === "downloading" ||
            latestPhase === "installing",
        });
      }
    })();
    downloadInFlight = run;
    return run;
  },

  cancelDownload: async () => {
    if (!isTauri()) return;
    await updaterCancelDownload();
  },

  installAndRestart: async () => {
    if (!isTauri()) return;
    if (installInFlight) return installInFlight;
    if (get().snapshot.phase === "installing") return;
    const run = (async () => {
      flushPendingDraftSave();
      await flushUiState().catch(() => undefined);
      try {
        await updaterInstallAndRestart();
      } catch (error) {
        toast.error("原地重启更新失败", {
          description: error instanceof Error ? error.message : String(error),
        });
        throw error;
      } finally {
        installInFlight = null;
      }
    })();
    installInFlight = run;
    return run;
  },

  dismissVersion: (version) => {
    writeString(STORAGE_KEYS.updaterDismissedVersion, version);
    set({ dismissedVersion: version });
  },

  clearDismissedVersion: () => {
    removeKey(STORAGE_KEYS.updaterDismissedVersion);
    set({ dismissedVersion: null });
  },
}));

/** 主窗口挂载的后台更新检查与预下载调度器，确保全局仅单实例运行。 */
export function useUpdaterScheduler(options: {
  hydrated: boolean;
  enabled: boolean;
  autoDownload: boolean;
  hours: number;
}) {
  const { hydrated, enabled, autoDownload, hours } = options;

  useEffect(() => {
    const store = useUpdaterStore.getState();
    store.setReadyToastEnabled(true);
    void store.init().catch(() => undefined);
    return () => {
      useUpdaterStore.getState().setReadyToastEnabled(false);
    };
  }, []);

  useEffect(() => {
    if (!hydrated || !enabled) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const interval = Math.min(168, Math.max(1, Number(hours) || 4)) * 3_600_000;

    const runCycle = async () => {
      try {
        await useUpdaterStore
          .getState()
          .checkForUpdates({ manual: false, autoDownload });
      } catch {
        // 静默等待下一个检查周期。
      }
      if (!disposed) {
        timer = setTimeout(() => void runCycle(), interval);
      }
    };

    // 延迟首次后台检查，保证冷启动首屏流畅。
    timer = setTimeout(() => void runCycle(), 12_000);
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [autoDownload, enabled, hours, hydrated]);
}

export function resetUpdaterStoreForTest(): void {
  initPromise = null;
  downloadInFlight = null;
  installInFlight = null;
  unlistenState?.();
  unlistenState = null;
  useUpdaterStore.setState({
    snapshot: EMPTY_UPDATER_SNAPSHOT,
    hydrated: false,
    busy: false,
    dismissedVersion: null,
    toastedVersion: null,
    readyToastEnabled: false,
  });
}
