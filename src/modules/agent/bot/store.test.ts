import { beforeEach, describe, expect, it } from "vitest";
import {
  CHIEF_BOT_ID,
  computeBotMood,
  defaultBotHomeDir,
  migrateLegacySeedInbox,
  parseBotMentions,
  sortSessionsWithBotsPinned,
  useBotPrototypeStore,
} from "./store";
import { resolveSpriteCol, resolveSpriteRow } from "./appearance";
import type { SessionSummary, Workspace } from "../types";

const wsAlpha: Workspace = {
  id: "ws-alpha",
  cwd: "D:\\proj\\alpha",
  title: "Alpha",
  manual: true,
};

const wsBeta: Workspace = {
  id: "ws-beta",
  cwd: "/home/dev/beta",
  title: "Beta",
  manual: true,
};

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

describe("bot prototype store", () => {
  beforeEach(() => {
    useBotPrototypeStore.getState().resetPrototype();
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

  it("enforces 1:1 project bot binding with rotation epoch increment", () => {
    const store = useBotPrototypeStore.getState();
    const first = store.bindProjectBot({
      workspaceId: wsAlpha.id,
      workspaceTitle: wsAlpha.title,
      workspaceCwd: wsAlpha.cwd,
      sessionId: "s-1",
    });
    expect(first.displayName).toBe("Alpha-bot");
    expect(first.rotationEpoch).toBe(1);

    const rotated = store.bindProjectBot({
      workspaceId: wsAlpha.id,
      workspaceTitle: wsAlpha.title,
      workspaceCwd: wsAlpha.cwd,
      sessionId: "s-2",
    });
    expect(rotated.id).toBe(first.id);
    expect(rotated.sessionId).toBe("s-2");
    expect(rotated.rotationEpoch).toBe(2);
    expect(Object.keys(useBotPrototypeStore.getState().bots)).toHaveLength(1);
  });

  it("syncs workspace renames unless user manually renamed the bot", () => {
    const store = useBotPrototypeStore.getState();
    const alpha = store.bindProjectBot({
      workspaceId: wsAlpha.id,
      workspaceTitle: wsAlpha.title,
      workspaceCwd: wsAlpha.cwd,
      sessionId: "s-a",
    });
    const beta = store.bindProjectBot({
      workspaceId: wsBeta.id,
      workspaceTitle: wsBeta.title,
      workspaceCwd: wsBeta.cwd,
      sessionId: "s-b",
    });
    store.renameBot(beta.id, "自定义管家");

    store.syncWorkspaceTitles([
      { ...wsAlpha, title: "AlphaPro" },
      { ...wsBeta, title: "BetaPro" },
    ]);

    const bots = useBotPrototypeStore.getState().bots;
    expect(bots[alpha.id].displayName).toBe("AlphaPro-bot");
    expect(bots[beta.id].displayName).toBe("自定义管家");

    store.resetBotName(beta.id, "BetaPro");
    expect(useBotPrototypeStore.getState().bots[beta.id].displayName).toBe("BetaPro-bot");
  });

  it("enforces zero-wake blackboard governance permissions", () => {
    const store = useBotPrototypeStore.getState();
    const alpha = store.bindProjectBot({
      workspaceId: wsAlpha.id,
      workspaceTitle: wsAlpha.title,
      workspaceCwd: wsAlpha.cwd,
      sessionId: "s-a",
    });
    const beta = store.bindProjectBot({
      workspaceId: wsBeta.id,
      workspaceTitle: wsBeta.title,
      workspaceCwd: wsBeta.cwd,
      sessionId: "s-b",
    });
    const messageCountBefore = useBotPrototypeStore.getState().messages.length;
    const entry = store.postBlackboard({
      authorBotId: alpha.id,
      kind: "note",
      content: "接口已联调",
      workspaceId: wsAlpha.id,
    });
    expect(entry).not.toBeNull();
    expect(useBotPrototypeStore.getState().messages.length).toBe(messageCountBefore);

    expect(store.flagBlackboard(entry!.id, beta.id, "误标记").ok).toBe(false);
    expect(store.flagBlackboard(entry!.id, alpha.id, "路径笔误").ok).toBe(true);
    expect(store.resolveBlackboard(entry!.id, alpha.id, "purge").ok).toBe(false);
    expect(store.resolveBlackboard(entry!.id, CHIEF_BOT_ID, "purge").ok).toBe(true);
  });

  it("parses multiple @mentions and fans out terminal single-hop replies", () => {
    const store = useBotPrototypeStore.getState();
    store.bindChief({ workspaceId: "chat", sessionId: "s-chief" });
    const alpha = store.bindProjectBot({
      workspaceId: wsAlpha.id,
      workspaceTitle: wsAlpha.title,
      workspaceCwd: wsAlpha.cwd,
      sessionId: "s-a",
    });
    const allBots = Object.values(useBotPrototypeStore.getState().bots);
    expect(parseBotMentions("@总管家 @Alpha-bot 汇总进度", allBots)).toEqual([
      CHIEF_BOT_ID,
      alpha.id,
    ]);

    const msg = store.sendMultiBotPrompt({
      activeBotId: CHIEF_BOT_ID,
      text: "@总管家 @Alpha-bot 汇总进度",
    });
    expect(msg?.role).toBe("fanout");
    expect(msg?.replies).toHaveLength(2);
    expect(msg?.replies?.every((r) => r.terminal)).toBe(true);
  });

  it("pins chief above project bots above normal pinned sessions", () => {
    const store = useBotPrototypeStore.getState();
    const chief = store.bindChief({ workspaceId: "chat", sessionId: "s-chief" });
    const alpha = store.bindProjectBot({
      workspaceId: wsAlpha.id,
      workspaceTitle: wsAlpha.title,
      workspaceCwd: wsAlpha.cwd,
      sessionId: "s-a",
    });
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

  it("starts in calm idle mood and switches to alert only on needs_you", () => {
    const state = useBotPrototypeStore.getState();
    expect(computeBotMood([], {}, {}, state.inbox)).toBe("idle");

    state.postMockNeedsYou();
    const withAlert = useBotPrototypeStore.getState().inbox;
    expect(computeBotMood([], {}, {}, withAlert)).toBe("alert");

    for (const item of withAlert) {
      if (item.severity === "needs_you") {
        useBotPrototypeStore.getState().dismissInboxItem(item.id);
      }
    }
    expect(computeBotMood([], {}, {}, useBotPrototypeStore.getState().inbox)).toBe("idle");
  });

  it("clamps orb/pet sizes, migrates legacy seed alert, and maps Codex Pets sprite rows", () => {
    const store = useBotPrototypeStore.getState();
    store.updateBotConfig({
      orbSize: 99,
      petSize: 120,
      idleOpacity: 0.1,
      appearanceId: "builtin:minimal-dot",
    });
    expect(useBotPrototypeStore.getState().botConfig.orbSize).toBe(36);
    expect(useBotPrototypeStore.getState().botConfig.petSize).toBe(72);
    expect(useBotPrototypeStore.getState().botConfig.idleOpacity).toBe(0.35);
    expect(useBotPrototypeStore.getState().botConfig.appearanceId).toBe(
      "builtin:minimal-dot",
    );

    const migrated = migrateLegacySeedInbox([
      {
        id: "inbox-seed-1",
        botId: CHIEF_BOT_ID,
        botName: "总管家",
        severity: "needs_you",
        kind: "decision",
        title: "确认 Stage 0 悬浮球与独立视口交互手感",
        summary: "legacy",
        status: "open",
        createdAt: 0,
      },
    ]);
    expect(migrated[0].severity).toBe("fyi");

    expect(resolveSpriteRow("idle", false, 2, false)).toBe(0);
    expect(resolveSpriteRow("idle", true, 2, false)).toBe(3);
    expect(resolveSpriteRow("idle", true, 2, true)).toBe(9);
    expect(resolveSpriteRow("working", false, 2, false)).toBe(7);
    expect(resolveSpriteRow("alert", false, 2, false)).toBe(6);
    expect(resolveSpriteCol(0, 8, 180, true)).toBe(4);
  });
});
