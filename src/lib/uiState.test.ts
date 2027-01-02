import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  tauri: false,
  db: new Map<string, string>(),
}));

vi.mock("@/lib/tauriStore", () => ({
  isTauriRuntime: () => state.tauri,
}));

vi.mock("@/shared/ipc", () => ({
  appDbUiLoadAll: vi.fn(async () => Object.fromEntries(state.db.entries())),
  appDbUiSet: vi.fn(async (key: string, value: string) => {
    state.db.set(key, value);
  }),
}));

beforeEach(() => {
  state.tauri = false;
  state.db.clear();
  vi.resetModules();
  vi.clearAllMocks();
});

it("migrates legacy layout into SQLite while keeping SQLite authoritative", async () => {
  state.tauri = true;
  state.db.set("codev.sidebar.width", "420");
  const old = new Map([
    ["codev.sidebar.width", "260"],
    ["codev.pi.sidebar.collapsed", '["project:a"]'],
    ["unrelated-token", "private"],
  ]);
  const { initUiState, uiState } = await import("./uiState");
  await initUiState({ getItem: (key) => old.get(key) ?? null });
  expect(uiState.getItem("codev.sidebar.width")).toBe("420");
  expect(state.db.get("codev.pi.sidebar.collapsed")).toBe('["project:a"]');
  expect(state.db.has("unrelated-token")).toBe(false);
});

it("serializes writes to SQLite and restores the last drag order after reload", async () => {
  state.tauri = true;
  const first = await import("./uiState");
  await first.initUiState({ getItem: () => null });
  first.uiState.setItem("codev.dock.order", '["pi","terminal","json","diff"]');
  first.uiState.setItem("codev.dock.order", '["json","pi","terminal","diff"]');
  await first.flushUiState();
  vi.resetModules();
  const next = await import("./uiState");
  await next.initUiState({ getItem: () => null });
  expect(next.uiState.getItem("codev.dock.order")).toBe(
    '["json","pi","terminal","diff"]',
  );
});

it("uses pure in-memory storage outside Tauri without calling IPC", async () => {
  state.tauri = false;
  const { appDbUiLoadAll, appDbUiSet } = await import("@/shared/ipc");
  const { flushUiState, initUiState, uiState } = await import("./uiState");
  await initUiState({
    getItem: (key) => (key === "codev.sidebar.width" ? "300" : null),
  });
  expect(uiState.getItem("codev.sidebar.width")).toBe("300");
  uiState.setItem("codev.dock.side", "left");
  await flushUiState();
  expect(uiState.getItem("codev.dock.side")).toBe("left");
  expect(appDbUiLoadAll).not.toHaveBeenCalled();
  expect(appDbUiSet).not.toHaveBeenCalled();
});

it("logs explicit error without falling back when SQLite load fails", async () => {
  state.tauri = true;
  const ipc = await import("@/shared/ipc");
  vi.mocked(ipc.appDbUiLoadAll).mockRejectedValueOnce(new Error("db offline"));
  const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const { initUiState, uiState } = await import("./uiState");
    await initUiState({ getItem: () => null });
    expect(uiState.getItem("codev.sidebar.width")).toBeNull();
    expect(errSpy).toHaveBeenCalled();
  } finally {
    errSpy.mockRestore();
  }
});
