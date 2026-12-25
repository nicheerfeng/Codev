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
  BotOrbMood,
  BotRole,
  InboxItem,
} from "./types";

export const CHIEF_BOT_ID = "bot:chief";

export const DEFAULT_CHIEF_SOUL_TEMPLATE = `# SOUL.md — 总管家（Chief Steward）
- 角色：面向你个人的跨项目认知总管（Home: <appData>/bots/chief/）。
- 个人品位与决策风格：（首次收菜或手动补充：你长期坚持的工程原则、审美偏好、最反感的坏味道）。
- 职责边界：横向聚合多项目真实验证过的打法，维护全局项目版图（GLOBAL-PROJECT-MAP.md）与方法论（MEMORY.md / playbooks/ / growth/）；默认不直接改业务项目代码，跨项目执行派发给对应项目 Bot。`;

export const DEFAULT_PROJECT_SOUL_TEMPLATE = `# SOUL.md — 项目 Bot（<项目名称>-bot）
- 角色：本工作区长期架构守门人与协同管家（Home: <workspace>/.agents/.codev/bot/）。
- 协作方式与质量尺度：（首次初始化时与人类对齐：本项目的代码审查标准、最忌讳的架构污染、人机分工红线）。
- 架构守护：以经人类拍板的 PROJECT-MAP.md 为意图锚点，审查或重构时敢于指出违背原框架的脏代码，不盲从被污染的现状。`;

export const DEFAULT_PROJECT_INIT_PROMPT = `请按 Bot 认知蒸馏技能（codev bot harvest help）为本项目执行首次初始化：
1. 运行 codev bot harvest --since 30d 采集本机各 Agent 在本项目的「用户输入 + 终轮反馈」与目录结构；
2. 结合对话与当前骨架起草 SOUL.md（协作尺度）、MEMORY.md（关键取舍与踩坑）与 PROJECT-MAP.md（架构意图蓝图 + 禁区 + 极简演进进展树）；
3. 重要：架构蓝图（PROJECT-MAP.md）初次建立前，必须先向我呈现精炼草案并用 3–5 个关键问题拉我确认拍板（明确哪些是原框架意图、哪些现有代码属于被污染的历史债），经我确认后再落盘定稿。`;

export const DEFAULT_PROJECT_DISTILL_PROMPT = `请按 Bot 认知蒸馏技能（codev bot harvest help）执行一次自我蒸馏刷新：
1. 运行 codev bot harvest 从上次快照时间增量审阅本机各 Agent 在本项目的「用户输入 + 终轮反馈」与目录层次变更（你可自行决定是否传 --since 调整回溯范围）；
2. 先做减法：删除或改写 MEMORY.md 与 PROJECT-MAP.md 中已过时的旧条目，尊重我亲手删改过的痕迹；
3. 极度克制地更新真正有长期价值的新决策，并仅在发生阶段性架构跃迁时推进 PROJECT-MAP.md 进展树；若发现新改动违背原架构意图或存在明显过时的静止文档，请明确提醒我审查或清理。`;

export const DEFAULT_CHIEF_REFLECT_PROMPT = `请按总管家跨项目收菜技能（codev bot packets help）执行一次跨项目收菜与复盘：
1. 运行 codev bot harvest --all-workspaces 与 codev bot packets list --status pending，从上次快照时间增量审阅全机各 Agent 历史对话及各项目上供特征包；
2. 仅将跨 ≥2 项目印证的经验升格写入总管家 MEMORY.md / playbooks/ / growth/，并同步维护 GLOBAL-PROJECT-MAP.md 全局项目版图；
3. 若有高价值发现（跨项目经验迁移、重复盲区镜子或阶段成长复盘），向 Freedom 信息箱输出 1–3 张精炼反哺卡，最后标记上供包已消化。`;

export const DEFAULT_HEARTBEAT_PROMPT =
  "执行周期性心跳自检：确认当前 Bot 运行正常，快速巡检当前工作区、共享白板或待处理阻塞事项；如一切正常仅做极简静默确认，无需打扰人类；若发现明显阻塞或异常则通过白板或 Freedom 信息箱提醒。";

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
  alwaysOnTop: false,
  appearanceId: DEFAULT_APPEARANCE_ID,
  spritePalette: "sky",
  orbSize: 30,
  petSize: 44,
  idleOpacity: 0.88,
  includeCodexPets: true,
  chiefSoulTemplate: DEFAULT_CHIEF_SOUL_TEMPLATE,
  projectSoulTemplate: DEFAULT_PROJECT_SOUL_TEMPLATE,
  runtimeProtocolNote: DEFAULT_RUNTIME_PROTOCOL_NOTE,
  projectInitPrompt: DEFAULT_PROJECT_INIT_PROMPT,
  projectDistillPrompt: DEFAULT_PROJECT_DISTILL_PROMPT,
  chiefReflectPrompt: DEFAULT_CHIEF_REFLECT_PROMPT,
  heartbeatPrompt: DEFAULT_HEARTBEAT_PROMPT,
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
    kind: (
      ["approval", "decision", "handoff", "digest", "transfer", "mirror", "growth"].includes(
        String(row.kind),
      )
        ? String(row.kind)
        : "digest"
    ) as InboxItem["kind"],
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
