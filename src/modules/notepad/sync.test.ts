import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NotepadSnapshot } from "@/shared/host-rpc";
import type { NoteProject } from "./types";

const mocks = vi.hoisted(() => ({
  appDbNotepadLoad: vi.fn(),
  appDbNotepadSave: vi.fn(),
  loadHostNotepad: vi.fn(),
  saveHostNotepad: vi.fn(),
  isRemoteSession: vi.fn(() => true),
  isHostConnected: vi.fn(() => true),
  onHostEvent: vi.fn(() => () => {}),
  onReady: vi.fn(() => () => {}),
}));

vi.mock("@/shared/ipc", () => ({
  appDbNotepadLoad: mocks.appDbNotepadLoad,
  appDbNotepadSave: mocks.appDbNotepadSave,
}));

vi.mock("@/shared/transport", () => ({
  isRemoteSession: mocks.isRemoteSession,
  getWebRemoteTransport: () => ({
    loadHostNotepad: mocks.loadHostNotepad,
    saveHostNotepad: mocks.saveHostNotepad,
  }),
}));

vi.mock("@/shared/host-rpc", () => ({
  HostRequestError: class HostRequestError extends Error {
    code: string;
    constructor(message: string, code: string) {
      super(message);
      this.code = code;
    }
  },
  isHostConnected: mocks.isHostConnected,
  onHostEvent: mocks.onHostEvent,
  agentClient: {
    onReady: mocks.onReady,
  },
}));

import { createNotepadSync } from "./sync";

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function makeSnapshot(revision = 1): NotepadSnapshot {
  return {
    revision,
    readOnly: false,
    projects: [],
  };
}

describe("createNotepadSync", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isRemoteSession.mockReturnValue(true);
    mocks.isHostConnected.mockReturnValue(true);
    mocks.loadHostNotepad.mockResolvedValue(makeSnapshot(1));
    mocks.saveHostNotepad.mockResolvedValue(2);
    mocks.appDbNotepadLoad.mockResolvedValue(makeSnapshot(1));
    mocks.appDbNotepadSave.mockResolvedValue(2);
  });

  it("uses host remote transport when isRemoteSession is true and host is connected", async () => {
    let current: NoteProject[] = [];
    const sync = createNotepadSync(
      () => current,
      (patch) => {
        if (patch.projects) current = patch.projects;
      },
    );

    sync.reload();
    await flush();
    expect(mocks.loadHostNotepad).toHaveBeenCalledTimes(1);
    expect(mocks.appDbNotepadLoad).not.toHaveBeenCalled();

    current = [
      ...current,
      {
        id: "proj-1",
        name: "Test",
        locked: false,
        collapsed: false,
        doneCollapsed: false,
        createdAt: Date.now(),
        deletedAt: null,
        updatedAt: Date.now(),
        items: [],
      },
    ];
    sync.save();
    await flush();
    expect(mocks.saveHostNotepad).toHaveBeenCalledTimes(1);
    expect(mocks.appDbNotepadSave).not.toHaveBeenCalled();
  });

  it("uses desktop IPC when isRemoteSession is false", async () => {
    mocks.isRemoteSession.mockReturnValue(false);
    let current: NoteProject[] = [];
    const sync = createNotepadSync(
      () => current,
      (patch) => {
        if (patch.projects) current = patch.projects;
      },
    );

    sync.reload();
    await flush();
    expect(mocks.appDbNotepadLoad).toHaveBeenCalledTimes(1);
    expect(mocks.loadHostNotepad).not.toHaveBeenCalled();
  });
});
