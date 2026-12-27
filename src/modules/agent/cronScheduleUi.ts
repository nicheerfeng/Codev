import { getI18nLocale } from "@/lib/i18n";
import type { Locale } from "@/lib/i18n/types";

export type CronUiMode =
  | "daily"
  | "weekdays"
  | "weekly"
  | "monthly"
  | "interval"
  | "once"
  | "custom";

export type IntervalUnit = "m" | "h" | "d";

export type CronUiDraft = {
  mode: CronUiMode;
  time: string;
  weekday: string;
  dayOfMonth: string;
  intervalValue: number;
  intervalUnit: IntervalUnit;
  onceAt: string;
  customExpr: string;
};

export const WEEKDAY_OPTIONS = [
  { value: "1", label: "周一" },
  { value: "2", label: "周二" },
  { value: "3", label: "周三" },
  { value: "4", label: "周四" },
  { value: "5", label: "周五" },
  { value: "6", label: "周六" },
  { value: "0", label: "周日" },
] as const;

export const DAY_OF_MONTH_OPTIONS = Array.from({ length: 31 }, (_, index) => {
  const day = String(index + 1);
  return { value: day, label: `${day} 日` };
});

export const INTERVAL_UNIT_OPTIONS: ReadonlyArray<{
  value: IntervalUnit;
  label: string;
}> = [
  { value: "m", label: "分钟" },
  { value: "h", label: "小时" },
  { value: "d", label: "天" },
];

const WEEKDAY_LABEL_BY_VALUE: Record<string, string> = Object.fromEntries(
  WEEKDAY_OPTIONS.map((item) => [item.value, item.label]),
);

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function defaultOnceAtValue(now = new Date()): string {
  const target = new Date(now.getTime() + 60 * 60 * 1000);
  return `${target.getFullYear()}-${pad2(target.getMonth() + 1)}-${pad2(
    target.getDate(),
  )}T${pad2(target.getHours())}:${pad2(target.getMinutes())}`;
}

function createBaseDraft(): CronUiDraft {
  return {
    mode: "daily",
    time: "06:00",
    weekday: "1",
    dayOfMonth: "1",
    intervalValue: 30,
    intervalUnit: "m",
    onceAt: defaultOnceAtValue(),
    customExpr: "0 6 * * *",
  };
}

function parseTime(raw: string): { hour: number; minute: number } {
  const match = /^(\d{1,2}):(\d{1,2})$/.exec(raw.trim());
  if (!match) return { hour: 6, minute: 0 };
  const hour = Math.min(23, Math.max(0, Number(match[1])));
  const minute = Math.min(59, Math.max(0, Number(match[2])));
  return { hour, minute };
}

export function parseScheduleToUi(kind: string, expr: string): CronUiDraft {
  const base = createBaseDraft();
  const trimmed = expr.trim();

  if (kind === "every") {
    const match = /^(\d+)\s*([mhdw])$/i.exec(trimmed);
    if (match) {
      const value = Math.max(1, Number(match[1]));
      const unit = match[2].toLowerCase();
      if (unit === "w") {
        return {
          ...base,
          mode: "interval",
          intervalValue: value * 7,
          intervalUnit: "d",
        };
      }
      return {
        ...base,
        mode: "interval",
        intervalValue: value,
        intervalUnit: unit as IntervalUnit,
      };
    }
    return { ...base, mode: "custom", customExpr: trimmed };
  }

  if (kind === "at") {
    const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::\d{2})?$/.exec(
      trimmed,
    );
    if (match) {
      return { ...base, mode: "once", onceAt: `${match[1]}T${match[2]}` };
    }
    return { ...base, mode: "once", onceAt: base.onceAt };
  }

  if (kind === "cron") {
    const fields = trimmed.split(/\s+/);
    if (fields.length === 5) {
      const [minField, hourField, domField, monthField, dowField] = fields;
      if (
        /^\d{1,2}$/.test(minField) &&
        /^\d{1,2}$/.test(hourField) &&
        monthField === "*"
      ) {
        const minute = Number(minField);
        const hour = Number(hourField);
        if (minute >= 0 && minute <= 59 && hour >= 0 && hour <= 23) {
          const time = `${pad2(hour)}:${pad2(minute)}`;
          if (domField === "*" && dowField === "*") {
            return { ...base, mode: "daily", time };
          }
          if (domField === "*" && dowField === "1-5") {
            return { ...base, mode: "weekdays", time };
          }
          if (domField === "*" && /^[0-7]$/.test(dowField)) {
            const weekday = dowField === "7" ? "0" : dowField;
            return { ...base, mode: "weekly", time, weekday };
          }
          if (
            /^\d{1,2}$/.test(domField) &&
            Number(domField) >= 1 &&
            Number(domField) <= 31 &&
            dowField === "*"
          ) {
            return {
              ...base,
              mode: "monthly",
              time,
              dayOfMonth: String(Number(domField)),
            };
          }
        }
      }
    }
    return { ...base, mode: "custom", customExpr: trimmed };
  }

  return { ...base, mode: "custom", customExpr: trimmed };
}

export function serializeUiToSchedule(draft: CronUiDraft): {
  scheduleKind: "cron" | "every" | "at";
  scheduleExpr: string;
} {
  const { hour, minute } = parseTime(draft.time);
  switch (draft.mode) {
    case "daily":
      return { scheduleKind: "cron", scheduleExpr: `${minute} ${hour} * * *` };
    case "weekdays":
      return {
        scheduleKind: "cron",
        scheduleExpr: `${minute} ${hour} * * 1-5`,
      };
    case "weekly":
      return {
        scheduleKind: "cron",
        scheduleExpr: `${minute} ${hour} * * ${draft.weekday}`,
      };
    case "monthly":
      return {
        scheduleKind: "cron",
        scheduleExpr: `${minute} ${hour} ${draft.dayOfMonth} * *`,
      };
    case "interval": {
      const value = Math.max(1, Math.round(draft.intervalValue || 1));
      return {
        scheduleKind: "every",
        scheduleExpr: `${value}${draft.intervalUnit}`,
      };
    }
    case "once":
      return {
        scheduleKind: "at",
        scheduleExpr: draft.onceAt.replace("T", " ").trim(),
      };
    case "custom":
      return {
        scheduleKind: "cron",
        scheduleExpr: draft.customExpr.trim(),
      };
  }
}

export function switchCronUiMode(
  current: CronUiDraft,
  nextMode: CronUiMode,
  originalKind: string,
  originalExpr: string,
): CronUiDraft {
  const orig = parseScheduleToUi(originalKind, originalExpr);
  if (orig.mode === nextMode) return orig;

  const currentSerialized = serializeUiToSchedule(current);
  return {
    ...current,
    mode: nextMode,
    customExpr:
      nextMode === "custom"
        ? currentSerialized.scheduleKind === "cron"
          ? currentSerialized.scheduleExpr
          : "0 6 * * *"
        : current.customExpr,
    onceAt:
      nextMode === "once"
        ? current.onceAt || defaultOnceAtValue()
        : current.onceAt,
  };
}

const WEEKDAY_EN_BY_VALUE: Record<string, string> = {
  "1": "Mon",
  "2": "Tue",
  "3": "Wed",
  "4": "Thu",
  "5": "Fri",
  "6": "Sat",
  "0": "Sun",
};

export function formatScheduleSummary(
  kind: string,
  expr: string,
  now = new Date(),
  locale: Locale = getI18nLocale(),
): string {
  const trimmed = expr.trim();
  const parsed = parseScheduleToUi(kind, trimmed);
  const isEn = locale === "en";

  switch (parsed.mode) {
    case "daily":
      return isEn ? `Daily ${parsed.time}` : `每天 ${parsed.time}`;
    case "weekdays":
      return isEn ? `Weekdays ${parsed.time}` : `工作日 ${parsed.time}`;
    case "weekly": {
      if (isEn) {
        const label = WEEKDAY_EN_BY_VALUE[parsed.weekday] ?? "Mon";
        return `Every ${label} ${parsed.time}`;
      }
      const label = WEEKDAY_LABEL_BY_VALUE[parsed.weekday] ?? "周一";
      return `每${label} ${parsed.time}`;
    }
    case "monthly":
      return isEn
        ? `Monthly day ${parsed.dayOfMonth} ${parsed.time}`
        : `每月 ${parsed.dayOfMonth} 日 ${parsed.time}`;
    case "interval":
      if (parsed.intervalUnit === "m") {
        return isEn
          ? `Every ${parsed.intervalValue} min`
          : `每 ${parsed.intervalValue} 分钟`;
      }
      if (parsed.intervalUnit === "h") {
        return isEn
          ? `Every ${parsed.intervalValue} hr`
          : `每 ${parsed.intervalValue} 小时`;
      }
      if (parsed.intervalValue === 1) return isEn ? "Daily" : "每天";
      return isEn
        ? `Every ${parsed.intervalValue} days`
        : `每 ${parsed.intervalValue} 天`;
    case "once": {
      const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})$/.exec(
        parsed.onceAt,
      );
      if (!match) return trimmed;
      const [, year, month, day, time] = match;
      return Number(year) === now.getFullYear()
        ? `${month}-${day} ${time}`
        : `${year}-${month}-${day} ${time}`;
    }
    case "custom": {
      if (kind === "cron") {
        const everyMin = /^\*\/(\d+)\s+\*\s+\*\s+\*\s+\*$/.exec(trimmed);
        if (everyMin) {
          return isEn
            ? `Every ${Number(everyMin[1])} min`
            : `每 ${Number(everyMin[1])} 分钟`;
        }
        const everyHour = /^0\s+\*\/(\d+)\s+\*\s+\*\s+\*$/.exec(trimmed);
        if (everyHour) {
          return isEn
            ? `Every ${Number(everyHour[1])} hr`
            : `每 ${Number(everyHour[1])} 小时`;
        }
      }
      return trimmed;
    }
  }
}
