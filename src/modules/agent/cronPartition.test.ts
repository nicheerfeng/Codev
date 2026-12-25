import { describe, expect, it } from "vitest";
import type { ScheduleRow } from "@/shared/host-rpc";
import { EVOLUTION_PANELS } from "./AgentSettingsNavigation";
import { isBuiltinCronJob, partitionCronJobs } from "./CronSettingsCard";

function makeJob(id: string, createdBy: string): ScheduleRow {
  return {
    id,
    kind: "cron",
    title: id,
    payload: "test",
    scheduleKind: "cron",
    scheduleExpr: "0 6 * * *",
    tz: "local",
    targetKind: "bot",
    targetId: "bot:chief",
    workspaceId: null,
    enabled: true,
    status: "active",
    policyJson: "{}",
    runCount: 0,
    nextRunAt: null,
    lastRunAt: null,
    lastStatus: null,
    lastError: null,
    recentRunsJson: "[]",
    createdBy,
    createdAt: 0,
    updatedAt: 0,
  };
}

describe("Cron settings tab & job partitioning", () => {
  it("registers standalone 定时任务（cron） panel under EVOLUTION_PANELS", () => {
    const entry = EVOLUTION_PANELS.find((p) => p.id === "cron");
    expect(entry?.label).toBe("定时任务（cron）");
  });

  it("partitions jobs into 系统内置 and 自定义", () => {
    const jobs = [
      makeJob("j-distill", "bot:distill"),
      makeJob("j-heartbeat", "bot:heartbeat"),
      makeJob("j-user-1", "human"),
      makeJob("j-user-2", "session:abc"),
    ];
    expect(isBuiltinCronJob(jobs[0])).toBe(true);
    expect(isBuiltinCronJob(jobs[1])).toBe(true);
    expect(isBuiltinCronJob(jobs[2])).toBe(false);
    expect(isBuiltinCronJob(jobs[3])).toBe(false);

    const { builtin, custom } = partitionCronJobs(jobs);
    expect(builtin.map((j) => j.id)).toEqual(["j-distill", "j-heartbeat"]);
    expect(custom.map((j) => j.id)).toEqual(["j-user-1", "j-user-2"]);
  });
});
