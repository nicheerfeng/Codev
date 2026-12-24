import { describe, expect, it, vi } from "vitest";

const ipcMocks = vi.hoisted(() => ({
  isTauri: vi.fn(() => true),
  convertFileSrc: vi.fn((p: string) => `asset://localhost/${p}`),
  fsReadDir: vi.fn(async () => [{ name: "a.ts", isDir: false, isSymlink: false, size: 12, modifiedAt: 100 }]),
  fsStat: vi.fn(async () => ({ isDir: true, isSymlink: false, size: 0, modifiedAt: 200 })),
  fsCreateFile: vi.fn(async () => undefined),
  fsCreateDir: vi.fn(async () => undefined),
  fsRename: vi.fn(async () => undefined),
  fsDelete: vi.fn(async () => undefined),
  ptyClose: vi.fn(async () => undefined),
  ptyWrite: vi.fn(async () => undefined),
  ptyResize: vi.fn(async () => undefined),
  appDbNotepadLoad: vi.fn(async () => ({ revision: 3, projects: [], readOnly: false })),
  appDbNotepadSave: vi.fn(async () => 4),
}));

vi.mock("@/shared/ipc", () => ipcMocks);

import { getActiveTransport, TauriLocalTransport } from "./index";

describe("TauriLocalTransport", () => {
  it("selects TauriLocalTransport in desktop shell when no remote transport is active", () => {
    const active = getActiveTransport();
    expect(active).toBeInstanceOf(TauriLocalTransport);
    expect(active.mode).toBe("tauri-local");
    expect(active.isDesktopShell).toBe(true);
    expect(active.isRemoteSession).toBe(false);
  });

  it("delegates readDir, stat, blob URLs, and notepad operations to typed IPC", async () => {
    const transport = new TauriLocalTransport();
    const entries = await transport.readDir("/repo");
    expect(entries).toEqual([{ name: "a.ts", kind: "file", size: 12, mtime: 100 }]);
    const st = await transport.stat("/repo");
    expect(st).toEqual({ kind: "dir", size: 0, mtime: 200 });
    expect(transport.resolveBlobUrl("pic.png")).toBe("asset://localhost/pic.png");
    expect(await transport.loadHostNotepad()).toEqual({ revision: 3, projects: [], readOnly: false });
    expect(await transport.saveHostNotepad({ revision: 3, projects: [], readOnly: false })).toBe(4);
  });
});
