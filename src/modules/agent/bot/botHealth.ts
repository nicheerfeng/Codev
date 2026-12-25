import type { ScheduleRow } from "@/shared/host-rpc";
import type { BotBinding, InboxItem } from "./types";

export type BotHealthLevel = "ok" | "warn" | "error" | "offline";

export interface BotHealthStatus {
  level: BotHealthLevel;
  label: string;
  reason: string;
}

export interface ComputeBotHealthInput {
  activeBot: BotBinding | null;
  contextPercent: number | null;
  handoffThresholdPercent: number;
  autoHandoff: boolean;
  pendingCount: number;
  hasSessionError: boolean;
  sessionErrorMessage?: string | null;
  botInboxItems: InboxItem[];
  botCronJobs: ScheduleRow[];
}

export function filterBotCronJobs(
  jobs: ScheduleRow[],
  bot: BotBinding | null,
): ScheduleRow[] {
  if (!bot) return [];
  return jobs.filter((job) => {
    if (job.targetKind === "bot") {
      return job.targetId === bot.id || job.targetId === bot.sessionId;
    }
    if (job.targetKind === "session") {
      return job.targetId === bot.sessionId;
    }
    return false;
  });
}

export function computeBotHealth({
  activeBot,
  contextPercent,
  handoffThresholdPercent,
  autoHandoff,
  pendingCount,
  hasSessionError,
  sessionErrorMessage,
  botInboxItems,
  botCronJobs,
}: ComputeBotHealthInput): BotHealthStatus {
  if (!activeBot?.sessionId) {
    return {
      level: "offline",
      label: "未绑定",
      reason: "尚未绑定活跃线程",
    };
  }

  const openHandoffIssue = botInboxItems.find(
    (item) => item.status === "open" && item.kind === "handoff",
  );
  if (openHandoffIssue) {
    return {
      level: "error",
      label: "交接异常",
      reason: openHandoffIssue.title || "存在待核验的交接异常",
    };
  }

  if (hasSessionError) {
    return {
      level: "error",
      label: "运行异常",
      reason: sessionErrorMessage?.trim() || "当前绑定线程出现运行错误",
    };
  }

  const failingCron = botCronJobs.find(
    (job) =>
      job.enabled &&
      job.status !== "paused" &&
      job.status !== "completed" &&
      (job.status === "error" || job.lastStatus === "error"),
  );
  if (failingCron) {
    return {
      level: "error",
      label: "定时异常",
      reason: failingCron.lastError?.trim() || `定时任务「${failingCron.title}」执行失败`,
    };
  }

  const warnThreshold = Math.max(0, handoffThresholdPercent - 15);
  if (contextPercent !== null && contextPercent >= warnThreshold) {
    const rounded = Math.round(contextPercent);
    return {
      level: "warn",
      label: "上下文偏高",
      reason: autoHandoff
        ? `当前上下文 ${rounded}%，接近自动交接阈值（${handoffThresholdPercent}%）`
        : `当前上下文 ${rounded}%，建议及时交接或压缩`,
    };
  }

  if (pendingCount > 0) {
    return {
      level: "warn",
      label: "有待发队列",
      reason: `有 ${pendingCount} 条离线操作等待同步`,
    };
  }

  const needsYouCount = botInboxItems.filter(
    (item) => item.status === "open" && item.severity === "needs_you",
  ).length;
  if (needsYouCount > 0) {
    return {
      level: "warn",
      label: "待你拍板",
      reason: `有 ${needsYouCount} 项决策或审批等待处理`,
    };
  }

  const hasActiveHeartbeat = botCronJobs.some(
    (job) =>
      job.createdBy === "bot:heartbeat" &&
      job.enabled &&
      job.status !== "paused",
  );
  const baseDetail =
    contextPercent !== null
      ? `上下文 ${Math.round(contextPercent)}% · 运行正常`
      : "运行正常";
  const detail = hasActiveHeartbeat
    ? baseDetail
    : `${baseDetail} · 心跳自检未开启（可在定时任务中启用以监控存活）`;
  return {
    level: "ok",
    label: "健康",
    reason: detail,
  };
}
