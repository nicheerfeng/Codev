import { describe, expect, it, vi } from "vitest";
import { createStore } from "zustand";
import type { SessionSummary } from "@/shared/host-rpc";
import { sendKeyOf } from "../AgentTranscript";
import { computeDecodeTokensPerSec } from "../UsageDialog";
import { handleSessionReminders } from "./reminders";
import type { AgentState } from "./types";

function makeSummary(overrides: Partial<SessionSummary> = {}): SessionSummary {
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
    ...overrides,
  };
}

describe("Wave 2 helpers", () => {
  it("sendKeyOf prefers optimisticId over raw id", () => {
    expect(sendKeyOf({ id: "srv-1", optimisticId: "opt-1" })).toBe("opt-1");
    expect(sendKeyOf({ id: "srv-1" })).toBe("srv-1");
  });

  it("computeDecodeTokensPerSec subtracts TTFT when >= 250ms", () => {
    // 1000 output in 5000ms total with 3000ms TTFT => 2000ms decode => 500 tok/s
    expect(computeDecodeTokensPerSec(1000, 5000, 3000)).toBe(500);
    // Without TTFT => total duration => 200 tok/s
    expect(computeDecodeTokensPerSec(1000, 5000, null)).toBe(200);
    // Tiny output skipped
    expect(computeDecodeTokensPerSec(50, 1000, 200)).toBeNull();
  });

  it("handleSessionReminders suppresses reset broadcasts and honors attentionPrefs.level", () => {
    const store = createStore<AgentState>()(
      () =>
        ({
          connection: "connected",
          error: "",
          serverId: "srv-1",
          mobile: false,
          workspaces: [],
          sessions: {},
          views: {},
          harnesses: [],
          selected: null,
          workspaceId: null,
          harnessId: "pi",
          slots: [null],
          activeViewport: 0,
          opened: [],
          drafts: {},
          quotesBySession: {},
          addQuote: () => {},
          removeQuote: () => {},
          clearQuotes: () => {},
          openInSideSlot: () => {},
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
          promoteSubagent: async () => {},
          quickHarnesses: [],
          projectHarnesses: {},
          unread: [],
          needsAttentionCount: 0,
          attentionPrefs: { level: "all", digestMinutes: 0 },
          initDesktop: async () => {},
          connectRemote: () => {},
          select: async () => {},
          createSession: async () => {},
          createChatSession: async () => {},
          setQuickHarnesses: async () => {},
          setProjectHarnesses: async () => {},
          addWorkspace: async (cwd) => ({ id: "w1", title: "w1", cwd }),
          setWorkspace: () => {},
          setHarness: () => {},
          setDraft: () => {},
          bumpSend: () => {},
          setSlots: () => {},
          focusViewport: () => {},
          command: vi.fn(async () => undefined) as AgentState["command"],
          report: () => {},
        }) as AgentState,
    );

    // reason === "reset" must NOT mark unread even on working -> idle.
    handleSessionReminders(store, {
      previous: makeSummary({ state: "working" }),
      next: makeSummary({ state: "idle" }),
      reason: "reset",
    });
    expect(store.getState().unread).toEqual([]);

    // Real completion marks unread.
    handleSessionReminders(store, {
      previous: makeSummary({ state: "working" }),
      next: makeSummary({ state: "idle" }),
      reason: "turn_completed",
    });
    expect(store.getState().unread).toEqual(["s1"]);
  });
});
