import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  downloadProgressPercent,
  EMPTY_UPDATER_SNAPSHOT,
  formatUpdateBytes,
  resetUpdaterStoreForTest,
  type UpdaterSnapshot,
  useUpdaterStore,
} from "./index";

const mocks = vi.hoisted(() => ({
  isTauri: vi.fn(() => true),
  updaterGetState: vi.fn(),
  updaterCheck: vi.fn(),
  updaterDownload: vi.fn(),
  updaterCancelDownload: vi.fn(),
  updaterInstallAndRestart: vi.fn(),
  flushUiState: vi.fn(async () => undefined),
  flushPendingDraftSave: vi.fn(),
  emitTo: vi.fn(async () => undefined),
  listen: vi.fn(async () => () => {}),
  toastInfo: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/modules/agent", () => ({
  flushPendingDraftSave: mocks.flushPendingDraftSave,
}));

vi.mock("@/shared/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/shared/ipc")>();
  return {
    ...actual,
    isTauri: mocks.isTauri,
    updaterGetState: mocks.updaterGetState,
    updaterCheck: mocks.updaterCheck,
    updaterDownload: mocks.updaterDownload,
    updaterCancelDownload: mocks.updaterCancelDownload,
    updaterInstallAndRestart: mocks.updaterInstallAndRestart,
    listenTauriEvent: mocks.listen,
    emitTauriEventTo: mocks.emitTo,
  };
});

vi.mock("@/lib/uiState", () => ({
  flushUiState: mocks.flushUiState,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: mocks.listen,
  emitTo: mocks.emitTo,
}));

vi.mock("sonner", () => ({
  toast: {
    info: mocks.toastInfo,
    error: mocks.toastError,
  },
}));

function makeSnapshot(over: Partial<UpdaterSnapshot> = {}): UpdaterSnapshot {
  return {
    ...EMPTY_UPDATER_SNAPSHOT,
    currentVersion: "1.2.5",
    installMode: "windowsPortable",
    canInPlaceUpdate: true,
    ...over,
  };
}

describe("updater store", () => {
  beforeEach(() => {
    resetUpdaterStoreForTest();
    vi.clearAllMocks();
    mocks.isTauri.mockReturnValue(true);
    mocks.updaterGetState.mockResolvedValue(makeSnapshot());
  });

  afterEach(() => {
    resetUpdaterStoreForTest();
  });

  it("computes download percentage and readable byte sizes accurately", () => {
    expect(downloadProgressPercent(makeSnapshot())).toBeNull();
    expect(
      downloadProgressPercent(
        makeSnapshot({ downloadedBytes: 512, totalBytes: 1024 }),
      ),
    ).toBe(50);
    expect(
      downloadProgressPercent(
        makeSnapshot({ downloadedBytes: 2048, totalBytes: 1024 }),
      ),
    ).toBe(100);
    expect(formatUpdateBytes(512)).toBe("512 B");
    expect(formatUpdateBytes(5 * 1024 * 1024)).toBe("5.0 MB");
  });

  it("subscribes to updater-state events on init and notifies ready once per version", async () => {
    const readySnap = makeSnapshot({
      phase: "ready",
      latestVersion: "1.2.6",
      sha256Verified: true,
      downloadedBytes: 10_485_760,
      totalBytes: 10_485_760,
    });
    mocks.updaterGetState.mockResolvedValue(readySnap);

    useUpdaterStore.getState().setReadyToastEnabled(true);
    await useUpdaterStore.getState().init();

    expect(mocks.listen).toHaveBeenCalledWith(
      "codev://updater-state",
      expect.any(Function),
    );
    expect(mocks.toastInfo).toHaveBeenCalledTimes(1);

    // Re-applying the same ready version does not spam duplicate toasts.
    useUpdaterStore.getState().applySnapshot(readySnap);
    expect(mocks.toastInfo).toHaveBeenCalledTimes(1);
  });

  it("suppresses toast for dismissed versions until manually re-checked", async () => {
    const store = useUpdaterStore.getState();
    store.setReadyToastEnabled(true);
    store.dismissVersion("1.2.6");

    store.applySnapshot(
      makeSnapshot({
        phase: "ready",
        latestVersion: "1.2.6",
      }),
    );
    expect(mocks.toastInfo).not.toHaveBeenCalled();

    mocks.updaterCheck.mockResolvedValue(
      makeSnapshot({
        phase: "ready",
        latestVersion: "1.2.6",
      }),
    );
    await store.checkForUpdates({ manual: true, autoDownload: true });
    expect(useUpdaterStore.getState().dismissedVersion).toBeNull();
    expect(mocks.toastInfo).toHaveBeenCalledTimes(1);
  });

  it("clears dismissed version on manual check even when current snapshot has no latestVersion yet", async () => {
    const store = useUpdaterStore.getState();
    store.setReadyToastEnabled(true);
    store.dismissVersion("1.2.6");
    // Simulate post-restart state where snapshot.latestVersion is still null.
    expect(useUpdaterStore.getState().snapshot.latestVersion).toBeNull();

    mocks.updaterCheck.mockResolvedValue(
      makeSnapshot({
        phase: "ready",
        latestVersion: "1.2.6",
        sha256Verified: true,
      }),
    );

    await store.checkForUpdates({ manual: true, autoDownload: true });
    expect(useUpdaterStore.getState().dismissedVersion).toBeNull();
    expect(mocks.toastInfo).toHaveBeenCalledTimes(1);
  });

  it("persists Later for this version and suppresses failed attempts only", () => {
    const store = useUpdaterStore.getState();
    store.setReadyToastEnabled(true);
    store.applySnapshot(makeSnapshot({ phase: "ready", latestVersion: "1.3.1", error: "取消" }));
    expect(mocks.toastInfo).not.toHaveBeenCalled();
    store.applySnapshot(makeSnapshot({ phase: "ready", latestVersion: "1.3.2" }));
    mocks.toastInfo.mock.calls[0][1].cancel.onClick();
    expect(useUpdaterStore.getState().dismissedVersion).toBe("1.3.2");
    store.clearDismissedVersion();
  });

  it("routes settings requests to main and does not exit if confirmation is declined", async () => {
    const store = useUpdaterStore.getState();
    store.applySnapshot(makeSnapshot({ phase: "ready", latestVersion: "1.3.2" }));
    await store.installAndRestart();
    expect(mocks.emitTo).toHaveBeenCalledWith("main", "codev://request-update-install", "1.3.2");
    useUpdaterStore.setState({ confirmInstall: async () => false });
    await store.installAndRestart();
    expect(mocks.updaterInstallAndRestart).not.toHaveBeenCalled();
  });

  it("does not start a background check while installing", async () => {
    const store = useUpdaterStore.getState();
    store.applySnapshot(makeSnapshot({ phase: "installing" }));
    await store.checkForUpdates();
    expect(mocks.updaterCheck).not.toHaveBeenCalled();
  });

  it("flushes drafts and UI state before invoking updater_install_and_restart and deduplicates concurrent calls", async () => {
    useUpdaterStore.setState({ confirmInstall: async () => true });
    useUpdaterStore.getState().applySnapshot(makeSnapshot({ phase: "ready", latestVersion: "1.3.2" }));
    const holder: { resolve: (() => void) | null } = { resolve: null };
    mocks.updaterInstallAndRestart.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          holder.resolve = resolve;
        }),
    );

    const p1 = useUpdaterStore.getState().installAndRestart();
    const p2 = useUpdaterStore.getState().installAndRestart();
    await vi.waitFor(() => {
      expect(holder.resolve).not.toBeNull();
    });
    holder.resolve?.();
    await Promise.all([p1, p2]);

    expect(mocks.flushPendingDraftSave).toHaveBeenCalledTimes(1);
    expect(mocks.flushUiState).toHaveBeenCalledTimes(1);
    expect(mocks.updaterInstallAndRestart).toHaveBeenCalledTimes(1);
    expect(mocks.flushUiState.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.updaterInstallAndRestart.mock.invocationCallOrder[0],
    );
  });
});
