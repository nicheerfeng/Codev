import { beforeEach, describe, expect, it } from "vitest";
import {
  CHIEF_BOT_ID,
  clampHandoffThreshold,
  computeBotMood,
  defaultBotHomeDir,
  parseBotMentions,
  sortSessionsWithBotsPinned,
  useBotStore,
} from "./store";
import { splitReferences, stripBotInjectedTags } from "../sessionReferences";
import {
  effectiveEntrySize,
  resolveSpriteCol,
  resolveSpriteRow,
} from "@/shared/bot-orb";
import { resolveFanOutTargetOutcome } from "./BotFanOutRunCard";
import { resolveSidebarDrag } from "./BotWorkspaceView";
import type { AgentMessage, SessionSummary, Workspace } from "../types";
import type { BotBinding } from "./types";

const wsAlpha: Workspace = {
  id: "ws-alpha",
  cwd: "D:\\proj\\alpha",
  title: "Alpha",
  manual: true,
};

function makeBot(overrides: Partial<BotBinding>): BotBinding {
  return {
    id: "bot:ws-alpha",
    role: "project",
    workspaceId: wsAlpha.id,
    sessionId: "s-a",
    displayName: "Alpha-bot",
    customName: false,
    avatar: "beacon",
    homeDir: "D:\\proj\\alpha\\.agents\\.codev\\bot",
    rotationEpoch: 1,
    config: {},
    boundAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function makeSession(
  id: string,
  workspaceId: string,
  updatedAt: number,
  pinned = false,
): SessionSummary {
  return {
    id,
    workspaceId,
    harnessId: "pi-rust",
    title: id,
    state: "idle",
    pinned,
    archived: false,
    readOnly: false,
    imported: false,
    instanceId: null,
    updatedAt,
  };
}

describe("bot steward store & helpers", () => {
  beforeEach(() => {
    useBotStore.setState({
      hydrated: false,
      bots: {},
      blackboard: [],
      inbox: [],
      fanoutRuns: [],
      pendingActions: [],
    });
  });

  it("uses .agents/.codev/bot for project bots and appData path for chief", () => {
    expect(defaultBotHomeDir("chief")).toBe("<appData>/bots/chief");
    expect(defaultBotHomeDir("project", "D:\\proj\\alpha\\")).toBe(
      "D:\\proj\\alpha\\.agents\\.codev\\bot",
    );
    expect(defaultBotHomeDir("project", "/home/dev/beta/")).toBe(
      "/home/dev/beta/.agents/.codev/bot",
    );
  });

  it("applies host snapshot for actors, blackboard, inbox, and config", () => {
    useBotStore.getState().applyHostSnapshot({
      config: { enabled: true, runtimeProtocolNote: "<codev-bot/>" },
      actors: [
        {
          id: CHIEF_BOT_ID,
          role: "chief",
          workspaceId: "chat",
          activeSessionId: "s-chief",
          displayName: "总管家",
          customName: false,
          avatar: "orbit",
          homeDir: "<appData>/bots/chief",
          rotationEpoch: 2,
          createdAt: 10,
          updatedAt: 20,
        },
      ],
      blackboard: [
        {
          id: "bb-1",
          authorActorId: CHIEF_BOT_ID,
          authorName: "总管家",
          kind: "decision",
          content: "ready",
          status: "active",
          createdAt: 10,
          updatedAt: 10,
        },
      ],
      inbox: [
        {
          id: "in-1",
          botId: CHIEF_BOT_ID,
          botName: "总管家",
          severity: "needs_you",
          kind: "approval",
          title: "Approve",
          summary: "run test",
          status: "open",
          createdAt: 10,
        },
      ],
    });

    const state = useBotStore.getState();
    expect(state.hydrated).toBe(true);
    expect(state.bots[CHIEF_BOT_ID].sessionId).toBe("s-chief");
    expect(state.bots[CHIEF_BOT_ID].rotationEpoch).toBe(2);
    expect(state.blackboard).toHaveLength(1);
    expect(state.inbox).toHaveLength(1);
    expect(computeBotMood([], {}, {}, state.inbox)).toBe("alert");
  });

  it("syncs workspace renames unless customName is set", () => {
    const alpha = makeBot({ id: "bot:a", workspaceId: "ws-a", displayName: "Alpha-bot" });
    const beta = makeBot({
      id: "bot:b",
      workspaceId: "ws-b",
      displayName: "自定义管家",
      customName: true,
    });
    useBotStore.setState({ bots: { [alpha.id]: alpha, [beta.id]: beta } });

    useBotStore.getState().syncWorkspaceTitles([
      { id: "ws-a", cwd: "D:\\a", title: "AlphaPro", manual: true },
      { id: "ws-b", cwd: "D:\\b", title: "BetaPro", manual: true },
    ]);

    const bots = useBotStore.getState().bots;
    expect(bots["bot:a"].displayName).toBe("AlphaPro-bot");
    expect(bots["bot:b"].displayName).toBe("自定义管家");
  });

  it("parses multiple @mentions cleanly and ignores trailing punctuation", () => {
    const chief = makeBot({
      id: CHIEF_BOT_ID,
      role: "chief",
      displayName: "总管家",
      sessionId: "s-chief",
    });
    const alpha = makeBot({ id: "bot:a", displayName: "Alpha-bot" });
    expect(parseBotMentions("@总管家 @Alpha-bot，汇报进度", [chief, alpha])).toEqual([
      CHIEF_BOT_ID,
      "bot:a",
    ]);
  });

  it("pins chief above project bots above normal pinned sessions", () => {
    const chief = makeBot({
      id: CHIEF_BOT_ID,
      role: "chief",
      sessionId: "s-chief",
      displayName: "总管家",
    });
    const alpha = makeBot({ id: "bot:a", sessionId: "s-a" });
    const list = [
      makeSession("s-normal-pinned", "chat", 999, true),
      makeSession("s-a", wsAlpha.id, 100, false),
      makeSession("s-chief", "chat", 50, false),
      makeSession("s-regular", "chat", 500, false),
    ];
    const sorted = sortSessionsWithBotsPinned(
      list,
      {},
      new Map([
        [chief.sessionId, chief],
        [alpha.sessionId, alpha],
      ]),
    );
    expect(sorted.map((s) => s.id)).toEqual([
      "s-chief",
      "s-a",
      "s-normal-pinned",
      "s-regular",
    ]);
  });

  it("clamps orb/pet sizes and maps Codex Pets v2 sprite rows", () => {
    expect(useBotStore.getState().botConfig.alwaysOnTop).toBe(false);
    useBotStore.getState().updateBotConfig({
      orbSize: 99,
      petSize: 120,
      idleOpacity: 0.1,
      alwaysOnTop: true,
      appearanceId: "builtin:minimal-dot",
    });
    const cfg = useBotStore.getState().botConfig;
    expect(cfg.orbSize).toBe(44);
    expect(cfg.petSize).toBe(100);
    expect(cfg.idleOpacity).toBe(0.35);
    expect(cfg.alwaysOnTop).toBe(true);
    expect(cfg.appearanceId).toBe("builtin:minimal-dot");

    useBotStore.getState().setFloatPos({ x: 320, y: 480 });
    expect(useBotStore.getState().floatPos).toEqual({ x: 320, y: 480 });
    useBotStore.getState().resetFloatPos();
    expect(useBotStore.getState().floatPos).toBeNull();

    useBotStore.getState().requestOpenSettings();
    expect(useBotStore.getState().pendingOpenSettings).toBe(true);
    useBotStore.getState().consumeOpenSettings();
    expect(useBotStore.getState().pendingOpenSettings).toBe(false);

    const samplePacks = [
      {
        id: "img-demo",
        displayName: "Demo",
        kind: "image" as const,
        source: "managed" as const,
        assetPath: "C:\\demo.png",
      },
      {
        id: "pet-neko",
        displayName: "Neko",
        kind: "sprite" as const,
        source: "managed" as const,
        assetPath: "C:\\sheet.webp",
      },
    ];
    expect(effectiveEntrySize("builtin:stellar-core", 30, 44, samplePacks)).toBe(30);
    expect(effectiveEntrySize("img-demo", 28, 44, samplePacks)).toBe(32);
    expect(effectiveEntrySize("pet-neko", 30, 44, samplePacks)).toBe(44);

    expect(resolveSpriteRow("idle", false, 2, false)).toBe(0);
    expect(resolveSpriteRow("idle", true, 2, false)).toBe(3);
    expect(resolveSpriteRow("idle", true, 2, true)).toBe(9);
    expect(resolveSpriteRow("working", false, 2, false)).toBe(7);
    expect(resolveSpriteRow("alert", false, 2, false)).toBe(6);
    expect(resolveSpriteCol(0, 8, 180, true)).toBe(4);
  });

  it("extracts assistant replies and post-mail error notices anchored by mailId", () => {
    const mk = (overrides: Partial<AgentMessage>): AgentMessage => ({
      id: "m",
      kind: "message",
      role: "assistant",
      text: "",
      thinking: "",
      toolName: "",
      toolCallId: "",
      arguments: null,
      status: "completed",
      images: [],
      streaming: false,
      rawKind: "message",
      ...overrides,
    });
    const messages: AgentMessage[] = [
      mk({ id: "m0", kind: "notice", role: "system", text: "old error", isError: true }),
      mk({
        id: "m1",
        kind: "message",
        role: "user",
        text: '<codev-mail id="mail-1" from="human:bot:chief" fromName="人类" kind="ask" hop="1">\nhi\n</codev-mail>',
      }),
      mk({ id: "m2", kind: "notice", role: "system", text: "Provider HTTP 503: model_not_found", isError: true }),
    ];
    expect(resolveFanOutTargetOutcome(messages, "mail-1", null)).toEqual({
      reply: null,
      errorText: "Provider HTTP 503: model_not_found",
    });
    expect(resolveFanOutTargetOutcome(messages, "mail-missing", "view fallback error")).toEqual({
      reply: null,
      errorText: "view fallback error",
    });
    expect(
      resolveFanOutTargetOutcome(
        [
          ...messages,
          mk({ id: "m2b", kind: "message", role: "assistant", text: "", thinking: "thinking..." }),
          mk({ id: "m3", kind: "message", role: "assistant", text: "我是项目 Bot", streaming: false }),
        ],
        "mail-1",
        null,
      ),
    ).toEqual({
      reply: { text: "我是项目 Bot", streaming: false },
      errorText: "Provider HTTP 503: model_not_found",
    });
  });

  it("snaps bot sidebar to collapsed rail below threshold and clamps expanded widths", () => {
    expect(resolveSidebarDrag(80, 196)).toEqual({ collapsed: true, width: 196 });
    expect(resolveSidebarDrag(120, 196)).toEqual({ collapsed: false, width: 140 });
    expect(resolveSidebarDrag(220, 196)).toEqual({ collapsed: false, width: 220 });
    expect(resolveSidebarDrag(450, 196)).toEqual({ collapsed: false, width: 300 });
  });

  it("defaults autoHandoff to true at 70%, clamps threshold, and syncs host snapshot", () => {
    const initial = useBotStore.getState().botConfig;
    expect(initial.autoHandoff).toBe(true);
    expect(initial.handoffThresholdPercent).toBe(70);

    expect(clampHandoffThreshold(20)).toBe(50);
    expect(clampHandoffThreshold(99)).toBe(95);
    expect(clampHandoffThreshold(Number.NaN)).toBe(70);

    useBotStore.getState().updateBotConfig({
      autoHandoff: false,
      handoffThresholdPercent: 40,
    });
    expect(useBotStore.getState().botConfig.autoHandoff).toBe(false);
    expect(useBotStore.getState().botConfig.handoffThresholdPercent).toBe(50);

    useBotStore.getState().applyHostSnapshot({
      config: { autoHandoff: true, handoffThresholdPercent: 85 },
      actors: [],
      blackboard: [],
      inbox: [],
    });
    expect(useBotStore.getState().botConfig.autoHandoff).toBe(true);
    expect(useBotStore.getState().botConfig.handoffThresholdPercent).toBe(85);
  });

  it("strips bot envelopes, turn trailers, and handoff requests in stripBotInjectedTags & splitReferences", () => {
    const withEnvelope =
      '帮我看下构建状态\n\n<codev-bot role="chief" id="bot:chief">\n<soul-pointer/>\n</codev-bot>\n\n<codev-bot-turn sessionId="s-1" name="总管家">\n注意边界\n</codev-bot-turn>';
    expect(stripBotInjectedTags(withEnvelope)).toBe("帮我看下构建状态");
    expect(splitReferences(withEnvelope).text).toBe("帮我看下构建状态");

    const handoffReq =
      "<codev-bot-handoff-request>\n请整理六段交接摘要\n</codev-bot-handoff-request>";
    expect(stripBotInjectedTags(handoffReq)).toBe("整理交接摘要");
    expect(splitReferences(handoffReq).text).toBe("整理交接摘要");

    const trailingHandoff =
      "用户消息\n\n<codev-bot-handoff-request>\nignore\n</codev-bot-handoff-request>";
    expect(stripBotInjectedTags(trailingHandoff)).toBe("用户消息");
    expect(splitReferences(trailingHandoff).text).toBe("用户消息");
  });
});
