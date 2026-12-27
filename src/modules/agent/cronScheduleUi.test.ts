import { describe, expect, it } from "vitest";
import {
  formatScheduleSummary,
  parseScheduleToUi,
  serializeUiToSchedule,
  switchCronUiMode,
} from "./cronScheduleUi";

describe("cronScheduleUi", () => {
  it("round-trips common schedules without false dirty diffs", () => {
    const cases = [
      { kind: "cron", expr: "0 6 * * *", mode: "daily" },
      { kind: "cron", expr: "30 9 * * 1-5", mode: "weekdays" },
      { kind: "cron", expr: "0 9 * * 1", mode: "weekly" },
      { kind: "cron", expr: "0 9 1 * *", mode: "monthly" },
      { kind: "every", expr: "30m", mode: "interval" },
      { kind: "every", expr: "2h", mode: "interval" },
      { kind: "every", expr: "1d", mode: "interval" },
      { kind: "at", expr: "2026-05-01 09:00", mode: "once" },
      { kind: "cron", expr: "0 9,18 * * 1,3,5", mode: "custom" },
    ] as const;

    for (const item of cases) {
      const ui = parseScheduleToUi(item.kind, item.expr);
      expect(ui.mode).toBe(item.mode);
      expect(serializeUiToSchedule(ui)).toEqual({
        scheduleKind: item.kind,
        scheduleExpr: item.expr,
      });
    }
  });

  it("normalizes weekday 7 to Sunday (0)", () => {
    const ui = parseScheduleToUi("cron", "0 9 * * 7");
    expect(ui.mode).toBe("weekly");
    expect(ui.weekday).toBe("0");
    expect(formatScheduleSummary("cron", "0 9 * * 7")).toBe("每周日 09:00");
  });

  it("formats natural Chinese summaries including step expressions", () => {
    const now = new Date(2026, 0, 1, 8, 0);
    expect(formatScheduleSummary("cron", "0 6 * * *", now)).toBe("每天 06:00");
    expect(formatScheduleSummary("cron", "30 9 * * 1-5", now)).toBe("工作日 09:30");
    expect(formatScheduleSummary("cron", "0 9 * * 1", now)).toBe("每周一 09:00");
    expect(formatScheduleSummary("cron", "0 9 1 * *", now)).toBe("每月 1 日 09:00");
    expect(formatScheduleSummary("every", "30m", now)).toBe("每 30 分钟");
    expect(formatScheduleSummary("every", "2h", now)).toBe("每 2 小时");
    expect(formatScheduleSummary("every", "1d", now)).toBe("每天");
    expect(formatScheduleSummary("at", "2026-05-01 09:00", now)).toBe("05-01 09:00");
    expect(formatScheduleSummary("at", "2027-05-01 09:00", now)).toBe("2027-05-01 09:00");
    expect(formatScheduleSummary("cron", "*/15 * * * *", now)).toBe("每 15 分钟");
    expect(formatScheduleSummary("cron", "0 */3 * * *", now)).toBe("每 3 小时");
    expect(formatScheduleSummary("cron", "0 9,18 * * 1,3,5", now)).toBe("0 9,18 * * 1,3,5");
  });

  it("formats natural English summaries when locale is en", () => {
    const now = new Date(2026, 0, 1, 8, 0);
    expect(formatScheduleSummary("cron", "0 6 * * *", now, "en")).toBe("Daily 06:00");
    expect(formatScheduleSummary("cron", "30 9 * * 1-5", now, "en")).toBe("Weekdays 09:30");
    expect(formatScheduleSummary("cron", "0 9 * * 1", now, "en")).toBe("Every Mon 09:00");
    expect(formatScheduleSummary("cron", "0 9 1 * *", now, "en")).toBe("Monthly day 1 09:00");
    expect(formatScheduleSummary("every", "30m", now, "en")).toBe("Every 30 min");
    expect(formatScheduleSummary("every", "2h", now, "en")).toBe("Every 2 hr");
    expect(formatScheduleSummary("every", "1d", now, "en")).toBe("Daily");
    expect(formatScheduleSummary("cron", "*/15 * * * *", now, "en")).toBe("Every 15 min");
    expect(formatScheduleSummary("cron", "0 */3 * * *", now, "en")).toBe("Every 3 hr");
  });

  it("switches modes cleanly without leaking cron syntax into interval", () => {
    const initial = parseScheduleToUi("cron", "0 6 * * *");
    const interval = switchCronUiMode(initial, "interval", "cron", "0 6 * * *");
    expect(serializeUiToSchedule(interval)).toEqual({
      scheduleKind: "every",
      scheduleExpr: "30m",
    });

    const edited = { ...interval, intervalValue: 45 };
    const restored = switchCronUiMode(edited, "daily", "cron", "0 6 * * *");
    expect(serializeUiToSchedule(restored)).toEqual({
      scheduleKind: "cron",
      scheduleExpr: "0 6 * * *",
    });
  });
});
