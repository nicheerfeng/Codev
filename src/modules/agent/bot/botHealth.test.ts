import { describe, expect, it } from "vitest";
import type { ScheduleRow } from "@/shared/host-rpc";
import { computeBotHealth, filterBotCronJobs } from "./botHealth";
import { mapActorRow } from "./helpers";
import type { BotBinding, InboxItem } from "./types";

const sampleBot: BotBinding = {
  id: "bot:chief",
  role: "chief",
  workspaceId: "ws-chat",
  sessionId: "sess-chief-1",
  displayName: "总管家",
  customName: false,
  avatar: "orbit",
  homeDir: "/tmp/chief",
  rotationEpoch: 1,
  config: {},
  boundAt: 1,
  updatedAt: 1,
};

function makeJob(overrides: Partial<ScheduleRow> = {}): ScheduleRow {
  return {
    id: "cron-1",
    kind: "cron",
    targetKind: "bot",
    targetId: "bot:chief",
    workspaceId: null,
    title: "早间汇总",
    payload: "汇总进度",
    scheduleKind: "cron",
    scheduleExpr: "0 9 * * *",
    tz: "Asia/Shanghai",
    policyJson: "{}",
    enabled: true,
    status: "active",
    nextRunAt: null,
    lastRunAt: null,
    lastStatus: "ok",
    lastError: null,
    runCount: 1,
    recentRunsJson: "[]",
    createdBy: "user",
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function makeInbox(overrides: Partial<InboxItem> = {}): InboxItem {
  return {
    id: "inb-1",
    botId: "bot:chief",
    botName: "总管家",
    severity: "needs_you",
    kind: "decision",
    title: "请选择方案",
    summary: "A 或 B",
    status: "open",
    createdAt: 1,
    ...overrides,
  };
}

describe("filterBotCronJobs", () => {
  it("matches jobs targeting bot id or session id", () => {
    const jobs = [
      makeJob({ id: "j1", targetKind: "bot", targetId: "bot:chief" }),
      makeJob({ id: "j2", targetKind: "session", targetId: "sess-chief-1" }),
      makeJob({ id: "j3", targetKind: "bot", targetId: "bot:other" }),
      makeJob({ id: "j4", targetKind: "inbox", targetId: "default" }),
    ];
    expect(filterBotCronJobs(jobs, sampleBot).map((j) => j.id)).toEqual(["j1", "j2"]);
    expect(filterBotCronJobs(jobs, null)).toEqual([]);
  });
});

describe("computeBotHealth", () => {
  it("returns offline when bot is missing", () => {
    const res = computeBotHealth({
      activeBot: null,
      contextPercent: null,
      handoffThresholdPercent: 70,
      autoHandoff: true,
      pendingCount: 0,
      hasSessionError: false,
      botInboxItems: [],
      botCronJobs: [],
    });
    expect(res.level).toBe("offline");
  });

  it("prioritizes handoff/session/cron errors over warnings", () => {
    const res = computeBotHealth({
      activeBot: sampleBot,
      contextPercent: 68,
      handoffThresholdPercent: 70,
      autoHandoff: true,
      pendingCount: 2,
      hasSessionError: false,
      botInboxItems: [makeInbox({ kind: "handoff", title: "交接待核验" })],
      botCronJobs: [makeJob({ status: "error", lastError: "timeout" })],
    });
    expect(res.level).toBe("error");
    expect(res.label).toBe("交接异常");
  });

  it("warns when cron fails even without session error", () => {
    const res = computeBotHealth({
      activeBot: sampleBot,
      contextPercent: 12,
      handoffThresholdPercent: 70,
      autoHandoff: true,
      pendingCount: 0,
      hasSessionError: false,
      botInboxItems: [],
      botCronJobs: [makeJob({ status: "error", lastError: "网络超时" })],
    });
    expect(res.level).toBe("error");
    expect(res.label).toBe("定时异常");
  });

  it("warns when context approaches threshold", () => {
    const res = computeBotHealth({
      activeBot: sampleBot,
      contextPercent: 58,
      handoffThresholdPercent: 70,
      autoHandoff: true,
      pendingCount: 0,
      hasSessionError: false,
      botInboxItems: [],
      botCronJobs: [],
    });
    expect(res.level).toBe("warn");
    expect(res.label).toBe("上下文偏高");
  });

  it("returns ok with heartbeat hint when heartbeat is disabled", () => {
    const res = computeBotHealth({
      activeBot: sampleBot,
      contextPercent: 18,
      handoffThresholdPercent: 70,
      autoHandoff: true,
      pendingCount: 0,
      hasSessionError: false,
      botInboxItems: [],
      botCronJobs: [makeJob({ createdBy: "bot:heartbeat", enabled: false, status: "paused" })],
    });
    expect(res.level).toBe("ok");
    expect(res.reason).toContain("18%");
    expect(res.reason).toContain("心跳自检未开启");
  });

  it("returns plain ok when heartbeat preset is active", () => {
    const res = computeBotHealth({
      activeBot: sampleBot,
      contextPercent: 18,
      handoffThresholdPercent: 70,
      autoHandoff: true,
      pendingCount: 0,
      hasSessionError: false,
      botInboxItems: [],
      botCronJobs: [makeJob({ createdBy: "bot:heartbeat", enabled: true, status: "active" })],
    });
    expect(res.level).toBe("ok");
    expect(res.reason).toBe("上下文 18% · 运行正常");
  });
});

describe("mapActorRow", () => {
  it("parses heartbeatIntervalMins and ignores legacy per-bot handoff overrides", () => {
    const mapped = mapActorRow({
      id: "bot:ws-a",
      role: "project",
      workspaceId: "ws-a",
      activeSessionId: "s-a",
      displayName: "Alpha-bot",
      configJson: JSON.stringify({
        autoHandoff: false,
        handoffThresholdPercent: 85,
        heartbeatIntervalMins: 30,
      }),
    });
    expect(mapped.config).toEqual({
      heartbeatIntervalMins: 30,
    });
  });
});
