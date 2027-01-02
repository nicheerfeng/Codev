import { describe, expect, it, vi } from "vitest";
import { createStore } from "zustand";
import type { AgentMessage, SessionSummary, SessionView } from "@/shared/host-rpc";
import { applyHostFrame, syncSummaryIntoView } from "./hostProjection";
import type { AgentState } from "./types";
import {
  guardUnexpectedMessageVanish,
  setSessionResyncHandler,
} from "./vanishGuard";

function makeMessage(overrides: Partial<AgentMessage> = {}): AgentMessage {
  return {
    id: "m1",
    kind: "message",
    role: "assistant",
    text: "hello",
    thinking: "",
    toolName: "",
    toolCallId: "",
    toolKind: "",
    arguments: null,
    locations: [],
    isError: false,
    status: "completed",
    images: [],
    streaming: false,
    rawKind: "",
    ...overrides,
  };
}

function makeView(overrides: Partial<SessionView> = {}): SessionView {
  return {
    id: "s1",
    workspaceId: "w1",
    harnessId: "pi",
    title: "Session 1",
    updatedAt: 1,
    archived: false,
    pinned: false,
    readOnly: false,
    imported: false,
    instanceId: "inst-1",
    revision: 1,
    state: "idle",
    capabilities: {
      supportsResume: true,
      supportsFork: true,
      supportsThinking: false,
      supportsPermission: true,
      supportsImages: true,
      supportsFileMentions: true,
      supportsQueue: true,
      supportsCompaction: false,
      supportsModelSelection: true,
      supportsSkills: true,
      supportsExtensionUi: false,
      supportsContextUsage: false,
      autoConnectOnCreate: true,
      supportsOfflineModelConfig: false,
      supportsWorkspaceSkills: true,
      supportsSlashSkillInvocation: false,
      supportsBackgroundSteerWait: false,
      supportsPartialFork: false,
      supportsLiveFork: false,
      isDesktopOnlyManaged: false,
      installableInApp: false,
      usesManagedProviderCatalog: false,
      providerConfigMode: "",
      filtersSkillSlashCommands: false,
      hidesModeConfigOption: false,
      supportsLiveSteer: false,
    },
    messages: [],
    models: [],
    model: null,
    activeModel: null,
    thinkingLevels: [],
    thinkingLevel: "",
    configOptions: [],
    commands: [],
    pendingRequests: [],
    queue: [],
    queuePaused: false,
    context: {},
    statuses: {},
    error: null,
    historyLoaded: true,
    historyOffset: 0,
    historyAvailable: false,
    truncated: false,
    ...overrides,
  };
}

function makeStore(initial: Partial<AgentState>) {
  return createStore<AgentState>()(() => ({
    connection: "connected",
    error: "",
    serverId: "srv-1",
    mobile: false,
    workspaces: [],
    sessions: {},
    views: {},
    harnesses: [],
    selected: "s1",
    workspaceId: "w1",
    harnessId: "pi",
    slots: ["s1"],
    activeViewport: 0,
    quotesBySession: {},
    addQuote: () => {},
    removeQuote: () => {},
    clearQuotes: () => {},
    openInSideSlot: () => {},
    opened: ["s1"],
    drafts: {},
    sendRevisions: {},
    inflightPrompts: {},
    browserEnabled: false,
    setBrowserEnabled: () => {},
    orchestrationSettings: {
      enabled: false,
      maxConcurrent: 4,
      maxPerParent: 30,
      idleTtlSecs: 180,
      maxDepth: 2,
      workspaceSessionRead: false,
      workspaceSessionManage: false,
      allowSubagentBrowser: false,
      allowCrossWorkspaceMail: false,
    },
    setOrchestrationSettings: async () => {},
    quickHarnesses: [],
    setQuickHarnesses: async () => {},
    projectHarnesses: {},
    setProjectHarnesses: async () => {},
    unread: [],
    needsAttentionCount: 0,
    attentionPrefs: { level: "all", digestMinutes: 0 },
    initDesktop: async () => {},
    connectRemote: () => {},
    select: async () => {},
    createSession: async () => {},
    createChatSession: async () => {},
    addWorkspace: async (cwd) => ({ id: "w1", title: "w1", cwd }),
    setWorkspace: () => {},
    setHarness: () => {},
    setDraft: () => {},
    bumpSend: () => {},
    setSlots: () => {},
    focusViewport: () => {},
    promoteSubagent: async () => {},
    command: async <T = unknown>() => undefined as T,
    report: () => {},
    ...initial,
  }));
}

describe("syncSummaryIntoView", () => {
  it("preserves pendingRequests when working and pendingRequestCount > 0", () => {
    const req = {
      id: "r1",
      kind: "permission",
      title: "Allow tool",
      message: "",
      options: [],
      defaultValue: "",
    };
    const prev = makeView({ pendingRequests: [req], revision: 2 });
    const summary: SessionSummary = {
      ...prev,
      revision: 3,
      state: "working",
      pendingRequestCount: 1,
    };
    const next = syncSummaryIntoView(prev, summary);
    expect(next?.pendingRequests).toEqual([req]);
  });

  it("clears pendingRequests when pendingRequestCount is 0 or instance changed", () => {
    const req = {
      id: "r1",
      kind: "permission",
      title: "Allow tool",
      message: "",
      options: [],
      defaultValue: "",
    };
    const prev = makeView({ pendingRequests: [req], revision: 2 });
    const cleared = syncSummaryIntoView(prev, {
      ...prev,
      revision: 3,
      state: "working",
      pendingRequestCount: 0,
    });
    expect(cleared?.pendingRequests).toEqual([]);

    const restarted = syncSummaryIntoView(prev, {
      ...prev,
      instanceId: "inst-2",
      revision: 1,
      state: "working",
      pendingRequestCount: 1,
    });
    expect(restarted?.pendingRequests).toEqual([]);
  });
});

describe("VanishGuard and missing-baseline patch protection", () => {
  it("does not store a truncated view when session.patch arrives with missing baseline", async () => {
    const resync = vi.fn();
    setSessionResyncHandler(resync);
    try {
      const store = makeStore({ views: {}, sessions: {} });
      applyHostFrame(store, {
        type: "event",
        event: {
          protocolVersion: 1,
          sequence: 10,
          kind: "session.patch",
          sessionId: "s1",
          instanceId: "inst-1",
          payload: {
            view: makeView({ revision: 5, state: "working" }),
            messageUpserts: [makeMessage({ id: "m3", text: "tail" })],
            messageOrder: ["m1", "m2", "m3"],
          },
        },
      });
      expect(store.getState().views.s1).toBeUndefined();
      expect(store.getState().sessions.s1?.revision).toBe(5);
      await Promise.resolve();
      expect(resync).toHaveBeenCalledWith("s1");
    } finally {
      setSessionResyncHandler(null);
    }
  });

  it("restores unexpectedly dropped durable messages in relative order", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const m1 = makeMessage({ id: "m1", text: "first" });
      const m2 = makeMessage({ id: "m2", text: "second" });
      const m3 = makeMessage({ id: "m3", text: "third" });
      const prev = makeView({ revision: 2, messages: [m1, m2, m3] });
      const incoming = makeView({ revision: 3, messages: [m1, m3] });
      const guarded = guardUnexpectedMessageVanish(prev, incoming);
      expect(guarded.vanishedCount).toBe(1);
      expect(guarded.view.messages.map((m) => m.id)).toEqual([
        "m1",
        "m2",
        "m3",
      ]);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });
});
