import { sortSessionsNaturally, type SessionManualAnchors } from "../sidebarOrder";
import { isBusy, type SessionSummary, type SessionView } from "../types";
import { DEFAULT_APPEARANCE_ID } from "./appearance";
import type {
  BlackboardEntry,
  BlackboardEntryKind,
  BotActorConfig,
  BotAvatarKey,
  BotBinding,
  BotConfig,
  BotHostConfig,
  BotOrbMood,
  BotRole,
  InboxItem,
} from "./types";

export const CHIEF_BOT_ID = "bot:chief";

export const DEFAULT_CHIEF_SOUL_TEMPLATE = `# SOUL.md — 总管家（Chief Steward）
- 角色：全局唯一跨项目管家（绑定于 chat 工作区，Home: <appData>/bots/chief/）。
- 职责：收菜汇总、白板治理（resolve / purge / compact）、向人类 Freedom 信息箱输出高信噪比决策卡。
- 边界：默认不直接修改业务项目代码；跨项目执行一律派发给对应项目 Bot。
- 防死循环：处理治理工单后仅更新白板状态，绝不回发确认消息唤醒提交者。`;

export const DEFAULT_PROJECT_SOUL_TEMPLATE = `# SOUL.md — 项目 Bot（<项目名称>-bot）
- 角色：本工作区常驻管家（Home: <workspace>/.agents/.codev/bot/）。
- 职责：维护本项目 MEMORY.md 与专题记忆，编排 worker 子代理（agent spawn / send / stop）。
- 白板权限：仅允许 read / post / flag（限本人误写条目）；清理归档交给总管家。
- 上供协议：常规进展静默写入白板或使用 report 单向上供（no-ack），高风险审批直投 Freedom 信息箱。`;

export const DEFAULT_RUNTIME_PROTOCOL_NOTE = `<codev-bot-protocol version="1">
- Zero-Wake Blackboard：白板写入与纠错标记永不自动唤醒任何 Bot。
- Single-Hop Fan-Out：多 @ 并发询问锁定 peer_cascade=false，回执标记 terminal=true。
- No-Ack Protocol：report 与 governance 为单向终态语义，禁止“收到/谢谢”乒乓回复。
- Attention Budget：常规进展静默落盘（FYI），仅审批/决策/交接异常进入 Needs you。
</codev-bot-protocol>`;

export const DEFAULT_AUTO_HANDOFF = true;
export const DEFAULT_HANDOFF_THRESHOLD_PERCENT = 70;

export const DEFAULT_BOT_CONFIG: BotConfig = {
  enabled: true,
  autoHandoff: DEFAULT_AUTO_HANDOFF,
  handoffThresholdPercent: DEFAULT_HANDOFF_THRESHOLD_PERCENT,
  orbVisible: true,
  alwaysOnTop: true,
  appearanceId: DEFAULT_APPEARANCE_ID,
  orbSize: 30,
  petSize: 44,
  idleOpacity: 0.88,
  includeCodexPets: true,
  chiefSoulTemplate: DEFAULT_CHIEF_SOUL_TEMPLATE,
  projectSoulTemplate: DEFAULT_PROJECT_SOUL_TEMPLATE,
  runtimeProtocolNote: DEFAULT_RUNTIME_PROTOCOL_NOTE,
};

const VALID_AVATARS: BotAvatarKey[] = [
  "orbit",
  "beacon",
  "sprout",
  "compass",
  "crystal",
  "shield",
];

function asAvatar(raw: unknown): BotAvatarKey {
  return VALID_AVATARS.includes(raw as BotAvatarKey)
    ? (raw as BotAvatarKey)
    : "orbit";
}

function parseActorConfig(raw: unknown): BotActorConfig {
  let obj: Record<string, unknown> | null = null;
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        obj = parsed as Record<string, unknown>;
      }
    } catch {
      obj = null;
    }
  } else if (raw && typeof raw === "object") {
    obj = raw as Record<string, unknown>;
  }
  if (!obj) return {};
  const config: BotActorConfig = {};
  if (typeof obj.autoHandoff === "boolean") {
    config.autoHandoff = obj.autoHandoff;
  }
  if (
    typeof obj.handoffThresholdPercent === "number" &&
    Number.isFinite(obj.handoffThresholdPercent)
  ) {
    config.handoffThresholdPercent = Math.min(
      95,
      Math.max(50, Math.round(obj.handoffThresholdPercent)),
    );
  }
  if (
    typeof obj.heartbeatIntervalMins === "number" &&
    Number.isFinite(obj.heartbeatIntervalMins) &&
    obj.heartbeatIntervalMins > 0
  ) {
    config.heartbeatIntervalMins = Math.min(
      1440,
      Math.max(5, Math.round(obj.heartbeatIntervalMins)),
    );
  }
  return config;
}

export function resolveEffectiveBotHandoff(
  bot: BotBinding | null,
  globalCfg: Pick<BotHostConfig, "autoHandoff" | "handoffThresholdPercent">,
): {
  autoHandoff: boolean;
  thresholdPercent: number;
  isCustom: boolean;
} {
  const actorCfg = bot?.config ?? {};
  const hasCustomAuto = typeof actorCfg.autoHandoff === "boolean";
  const hasCustomThreshold = typeof actorCfg.handoffThresholdPercent === "number";
  return {
    autoHandoff: hasCustomAuto ? (actorCfg.autoHandoff as boolean) : globalCfg.autoHandoff,
    thresholdPercent: hasCustomThreshold
      ? (actorCfg.handoffThresholdPercent as number)
      : globalCfg.handoffThresholdPercent,
    isCustom: hasCustomAuto || hasCustomThreshold,
  };
}

export function mapActorRow(row: Record<string, unknown>): BotBinding {
  return {
    id: String(row.id ?? ""),
    role: row.role === "chief" ? "chief" : "project",
    workspaceId: String(row.workspaceId ?? ""),
    sessionId: String(row.activeSessionId ?? row.sessionId ?? ""),
    displayName: String(row.displayName ?? ""),
    customName: Boolean(row.customName),
    avatar: asAvatar(row.avatar),
    homeDir: String(row.homeDir ?? ""),
    rotationEpoch: Number(row.rotationEpoch ?? 1),
    config: parseActorConfig(row.configJson ?? row.config),
    boundAt: Number(row.createdAt ?? row.boundAt ?? 0),
    updatedAt: Number(row.updatedAt ?? 0),
  };
}

export function mapBlackboardRow(row: Record<string, unknown>): BlackboardEntry {
  return {
    id: String(row.id ?? ""),
    authorBotId: String(row.authorActorId ?? row.authorBotId ?? ""),
    authorName: String(row.authorName ?? ""),
    workspaceId: typeof row.workspaceId === "string" ? row.workspaceId : undefined,
    kind: (["milestone", "blocker", "decision", "note"].includes(String(row.kind))
      ? String(row.kind)
      : "note") as BlackboardEntryKind,
    content: String(row.content ?? ""),
    status: (["active", "flagged", "resolved", "purged"].includes(String(row.status))
      ? String(row.status)
      : "active") as BlackboardEntry["status"],
    flagReason: typeof row.flagReason === "string" ? row.flagReason : undefined,
    resolvedBy: typeof row.resolvedBy === "string" ? row.resolvedBy : undefined,
    createdAt: Number(row.createdAt ?? 0),
    updatedAt: Number(row.updatedAt ?? 0),
  };
}

export function mapInboxRow(row: Record<string, unknown>): InboxItem {
  return {
    id: String(row.id ?? ""),
    botId: String(row.botId ?? row.actorId ?? CHIEF_BOT_ID),
    botName: String(row.botName ?? row.actorName ?? "总管家"),
    sessionId: typeof row.sessionId === "string" ? row.sessionId : undefined,
    requestId: typeof row.requestId === "string" ? row.requestId : undefined,
    severity: row.severity === "needs_you" ? "needs_you" : "fyi",
    kind: (["approval", "decision", "handoff", "digest"].includes(String(row.kind))
      ? String(row.kind)
      : "digest") as InboxItem["kind"],
    title: String(row.title ?? ""),
    summary: String(row.summary ?? ""),
    options: Array.isArray(row.options)
      ? row.options.filter((v): v is string => typeof v === "string")
      : undefined,
    status: (["open", "answered", "dismissed"].includes(String(row.status))
      ? String(row.status)
      : "open") as InboxItem["status"],
    answer: typeof row.answer === "string" ? row.answer : undefined,
    createdAt: Number(row.createdAt ?? 0),
    resolvedAt: typeof row.resolvedAt === "number" ? row.resolvedAt : undefined,
  };
}

export function clampOrbSize(size: number): number {
  if (!Number.isFinite(size)) return DEFAULT_BOT_CONFIG.orbSize;
  return Math.max(26, Math.min(44, Math.round(size)));
}

export function clampPetSize(size: number): number {
  if (!Number.isFinite(size)) return DEFAULT_BOT_CONFIG.petSize;
  return Math.max(36, Math.min(64, Math.round(size)));
}

export function clampIdleOpacity(opacity: number): number {
  if (!Number.isFinite(opacity)) return DEFAULT_BOT_CONFIG.idleOpacity;
  return Math.max(0.35, Math.min(1, Math.round(opacity * 100) / 100));
}

export function clampHandoffThreshold(percent: number): number {
  if (!Number.isFinite(percent)) return DEFAULT_HANDOFF_THRESHOLD_PERCENT;
  return Math.max(50, Math.min(95, Math.round(percent)));
}

export function defaultBotName(role: BotRole, workspaceTitle?: string): string {
  if (role === "chief") return "总管家";
  const base = (workspaceTitle ?? "").trim() || "项目";
  return `${base}-bot`;
}

export function defaultBotHomeDir(role: BotRole, workspaceCwd?: string): string {
  if (role === "chief") return "<appData>/bots/chief";
  const normalized = (workspaceCwd ?? "").trim().replace(/[\\/]+$/, "");
  if (!normalized) return "<workspace>/.agents/.codev/bot";
  const sep = normalized.includes("\\") && !normalized.includes("/") ? "\\" : "/";
  return `${normalized}${sep}.agents${sep}.codev${sep}bot`;
}

export function parseBotMentions(text: string, bots: BotBinding[]): string[] {
  if (!text.includes("@") || bots.length === 0) return [];
  const sorted = [...bots].sort(
    (a, b) => b.displayName.length - a.displayName.length,
  );
  const found: string[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    const at = text.indexOf("@", cursor);
    if (at < 0) break;
    const after = text.slice(at + 1);
    const match = sorted.find((bot) => {
      if (!after.startsWith(bot.displayName)) return false;
      const boundary = after[bot.displayName.length];
      return !boundary || /[\s,，。；;：:!?！？()（）[\]]/.test(boundary);
    });
    if (match) {
      if (!found.includes(match.id)) found.push(match.id);
      cursor = at + 1 + match.displayName.length;
    } else {
      cursor = at + 1;
    }
  }
  return found;
}

export function countNeedsYou(inbox: InboxItem[]): number {
  let count = 0;
  for (const item of inbox) {
    if (item.status === "open" && item.severity === "needs_you") {
      count += 1;
    }
  }
  return count;
}

export function computeBotMood(
  bots: BotBinding[],
  sessions: Record<string, SessionSummary>,
  views: Record<string, SessionView>,
  inbox: InboxItem[],
): BotOrbMood {
  if (countNeedsYou(inbox) > 0) return "alert";
  for (const bot of bots) {
    if (views[bot.sessionId]?.pendingRequests?.length) return "alert";
  }
  for (const bot of bots) {
    const live = views[bot.sessionId] ?? sessions[bot.sessionId];
    if (live && isBusy(live)) return "working";
  }
  return "idle";
}

export function formatShortTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

export function sortSessionsWithBotsPinned<
  T extends { id: string; pinned: boolean; updatedAt: number },
>(
  list: T[],
  anchors: SessionManualAnchors,
  botsBySessionId: Map<string, BotBinding>,
): T[] {
  const rank = (item: T) => {
    const bot = botsBySessionId.get(item.id);
    if (!bot) return 2;
    return bot.role === "chief" ? 0 : 1;
  };
  const natural = sortSessionsNaturally(list, anchors);
  const naturalIndex = new Map(natural.map((item, idx) => [item.id, idx]));
  return [...natural].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (naturalIndex.get(a.id) ?? 0) - (naturalIndex.get(b.id) ?? 0),
  );
}
