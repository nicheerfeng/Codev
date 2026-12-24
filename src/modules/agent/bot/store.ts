import { create } from "zustand";
import { agentClient, HOST_OPS, onHostEvent } from "@/shared/host-rpc";
import { botAppearancesList, isTauri, type BotAppearancePack } from "@/shared/ipc";
import { sortSessionsNaturally, type SessionManualAnchors } from "../sidebarOrder";
import { isBusy, type SessionSummary, type SessionView, type Workspace } from "../types";
import { DEFAULT_APPEARANCE_ID } from "./appearance";
import type {
  BlackboardEntry,
  BlackboardEntryKind,
  BotAvatarKey,
  BotBinding,
  BotConfig,
  BotFanOutRun,
  BotHostConfig,
  BotOrbMood,
  BotOrbPosition,
  BotRole,
  BotUiConfig,
  BotWorkspaceTab,
  InboxItem,
  PendingBotAction,
} from "./types";

export const BOT_UI_STORAGE_KEY = "codev.bot.ui.v1";
export const BOT_QUEUE_STORAGE_KEY = "codev.bot.pending.v1";
export const CHIEF_BOT_ID = "bot:chief";
export const DEFAULT_ORB_POSITION: BotOrbPosition = { right: 18, bottom: 108 };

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

export const DEFAULT_RUNTIME_PROTOCOL_NOTE = `<codev-bot protocol="v1">
- Zero-Wake Blackboard：白板写入与纠错标记永不自动唤醒任何 Bot。
- Single-Hop Fan-Out：多 @ 并发询问锁定 peer_cascade=false，回执标记 terminal=true。
- No-Ack Protocol：report 与 governance 为单向终态语义，禁止“收到/谢谢”乒乓回复。
- Attention Budget：常规进展静默落盘（FYI），仅审批/决策/交接异常进入 Needs you。
</codev-bot>`;

export const DEFAULT_BOT_CONFIG: BotConfig = {
  enabled: true,
  orbVisible: true,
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

function mapActorRow(row: Record<string, unknown>): BotBinding {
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
    boundAt: Number(row.createdAt ?? row.boundAt ?? 0),
    updatedAt: Number(row.updatedAt ?? 0),
  };
}

function mapBlackboardRow(row: Record<string, unknown>): BlackboardEntry {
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

function mapInboxRow(row: Record<string, unknown>): InboxItem {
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

function canUseLocalStorage(): boolean {
  try {
    return typeof window !== "undefined" && typeof window.localStorage !== "undefined";
  } catch {
    return false;
  }
}

interface PersistedUi {
  ui: BotUiConfig;
  orbPosition: BotOrbPosition;
  activeBotId: string | null;
  activeTab: BotWorkspaceTab;
}

function readUiState(): PersistedUi {
  const fallback: PersistedUi = {
    ui: {
      orbVisible: DEFAULT_BOT_CONFIG.orbVisible,
      appearanceId: DEFAULT_BOT_CONFIG.appearanceId,
      orbSize: DEFAULT_BOT_CONFIG.orbSize,
      petSize: DEFAULT_BOT_CONFIG.petSize,
      idleOpacity: DEFAULT_BOT_CONFIG.idleOpacity,
      includeCodexPets: DEFAULT_BOT_CONFIG.includeCodexPets,
    },
    orbPosition: { ...DEFAULT_ORB_POSITION },
    activeBotId: CHIEF_BOT_ID,
    activeTab: "chat",
  };
  if (!canUseLocalStorage()) return fallback;
  try {
    const raw = window.localStorage.getItem(BOT_UI_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<PersistedUi>;
    return {
      ui: {
        orbVisible:
          typeof parsed.ui?.orbVisible === "boolean"
            ? parsed.ui.orbVisible
            : fallback.ui.orbVisible,
        appearanceId:
          typeof parsed.ui?.appearanceId === "string" && parsed.ui.appearanceId.trim()
            ? parsed.ui.appearanceId.trim()
            : fallback.ui.appearanceId,
        orbSize: clampOrbSize(parsed.ui?.orbSize ?? fallback.ui.orbSize),
        petSize: clampPetSize(parsed.ui?.petSize ?? fallback.ui.petSize),
        idleOpacity: clampIdleOpacity(parsed.ui?.idleOpacity ?? fallback.ui.idleOpacity),
        includeCodexPets:
          typeof parsed.ui?.includeCodexPets === "boolean"
            ? parsed.ui.includeCodexPets
            : fallback.ui.includeCodexPets,
      },
      orbPosition:
        parsed.orbPosition &&
        typeof parsed.orbPosition.right === "number" &&
        typeof parsed.orbPosition.bottom === "number"
          ? parsed.orbPosition
          : fallback.orbPosition,
      activeBotId:
        typeof parsed.activeBotId === "string" || parsed.activeBotId === null
          ? parsed.activeBotId
          : CHIEF_BOT_ID,
      activeTab:
        parsed.activeTab === "chat" ||
        parsed.activeTab === "inbox" ||
        parsed.activeTab === "board"
          ? parsed.activeTab
          : "chat",
    };
  } catch {
    return fallback;
  }
}

function writeUiState(state: BotPrototypeState) {
  if (!canUseLocalStorage()) return;
  try {
    const payload: PersistedUi = {
      ui: {
        orbVisible: state.botConfig.orbVisible,
        appearanceId: state.botConfig.appearanceId,
        orbSize: state.botConfig.orbSize,
        petSize: state.botConfig.petSize,
        idleOpacity: state.botConfig.idleOpacity,
        includeCodexPets: state.botConfig.includeCodexPets,
      },
      orbPosition: state.orbPosition,
      activeBotId: state.activeBotId,
      activeTab: state.activeTab,
    };
    window.localStorage.setItem(BOT_UI_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    /* ignore quota */
  }
}

function readPendingQueue(): PendingBotAction[] {
  if (!canUseLocalStorage()) return [];
  try {
    const raw = window.localStorage.getItem(BOT_QUEUE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writePendingQueue(queue: PendingBotAction[]) {
  if (!canUseLocalStorage()) return;
  try {
    window.localStorage.setItem(BOT_QUEUE_STORAGE_KEY, JSON.stringify(queue));
  } catch {
    /* ignore */
  }
}

export interface BotPrototypeState {
  hydrated: boolean;
  bots: Record<string, BotBinding>;
  blackboard: BlackboardEntry[];
  inbox: InboxItem[];
  fanoutRuns: BotFanOutRun[];
  pendingActions: PendingBotAction[];
  activeBotId: string | null;
  activeTab: BotWorkspaceTab;
  orbPosition: BotOrbPosition;
  botConfig: BotConfig;
  appearancePacks: BotAppearancePack[];

  applyHostSnapshot: (payload: Record<string, unknown>) => void;
  refreshFromHost: () => Promise<void>;
  refreshAppearancePacks: () => Promise<BotAppearancePack[]>;
  syncWorkspaceTitles: (workspaces: Workspace[]) => void;

  bindChief: (input: {
    workspaceId: string;
    sessionId: string;
    displayName?: string;
  }) => Promise<BotBinding>;
  bindProjectBot: (input: {
    workspaceId: string;
    workspaceTitle: string;
    workspaceCwd?: string;
    sessionId: string;
    avatar?: BotAvatarKey;
  }) => Promise<BotBinding>;
  unbindBot: (botId: string) => Promise<void>;
  renameBot: (botId: string, nextName: string) => Promise<void>;
  resetBotName: (botId: string) => Promise<void>;
  setBotAvatar: (botId: string, avatar: BotAvatarKey) => Promise<void>;
  rotateBot: (botId: string, harnessId?: string) => Promise<BotBinding>;
  ensureBotFiles: (
    botId: string,
  ) => Promise<{ homeDir: string; soulPath: string; memoryPath: string }>;

  postBlackboard: (input: {
    authorBotId: string;
    kind: BlackboardEntryKind;
    content: string;
    workspaceId?: string;
  }) => Promise<BlackboardEntry | null>;
  flagBlackboard: (
    entryId: string,
    actorBotId: string,
    reason: string,
  ) => Promise<{ ok: boolean; error?: string }>;
  resolveBlackboard: (
    entryId: string,
    actor: string,
    action: "resolve" | "purge",
  ) => Promise<{ ok: boolean; error?: string }>;

  answerInboxItem: (itemId: string, answer: string) => Promise<void>;
  dismissInboxItem: (itemId: string) => Promise<void>;
  postChiefDigest: () => Promise<void>;

  sendFanOut: (input: {
    threadKey: string;
    targets: string[];
    text: string;
  }) => Promise<BotFanOutRun>;
  enqueuePendingAction: (action: Omit<PendingBotAction, "id" | "createdAt">) => void;
  flushPendingActions: () => Promise<void>;

  setActiveBotId: (botId: string | null) => void;
  setActiveTab: (tab: BotWorkspaceTab) => void;
  setOrbPosition: (pos: BotOrbPosition) => void;
  resetOrbPosition: () => void;
  updateBotConfig: (patch: Partial<BotConfig>) => void;
  resetBotPrompts: () => void;
  hydrateUiFromStorage: () => void;
}

const initialUi = readUiState();

export const useBotPrototypeStore = create<BotPrototypeState>((set, get) => {
  const commitUi = (updater: (s: BotPrototypeState) => Partial<BotPrototypeState>) => {
    set((s) => {
      const patch = updater(s);
      const next = { ...s, ...patch };
      writeUiState(next);
      return patch;
    });
  };

  return {
    hydrated: false,
    bots: {},
    blackboard: [],
    inbox: [],
    fanoutRuns: [],
    pendingActions: readPendingQueue(),
    activeBotId: initialUi.activeBotId,
    activeTab: initialUi.activeTab,
    orbPosition: initialUi.orbPosition,
    botConfig: {
      ...DEFAULT_BOT_CONFIG,
      ...initialUi.ui,
    },
    appearancePacks: [],

    applyHostSnapshot: (payload) => {
      const cfg = (payload.config ?? {}) as Partial<BotHostConfig>;
      const actorRows = Array.isArray(payload.actors)
        ? (payload.actors as Array<Record<string, unknown>>)
        : [];
      const bots: Record<string, BotBinding> = {};
      for (const row of actorRows) {
        const mapped = mapActorRow(row);
        if (mapped.id) bots[mapped.id] = mapped;
      }
      const blackboard = Array.isArray(payload.blackboard)
        ? (payload.blackboard as Array<Record<string, unknown>>).map(mapBlackboardRow)
        : [];
      const inbox = Array.isArray(payload.inbox)
        ? (payload.inbox as Array<Record<string, unknown>>).map(mapInboxRow)
        : [];
      set((s) => ({
        hydrated: true,
        bots,
        blackboard,
        inbox,
        botConfig: {
          ...s.botConfig,
          enabled: typeof cfg.enabled === "boolean" ? cfg.enabled : s.botConfig.enabled,
          chiefSoulTemplate:
            typeof cfg.chiefSoulTemplate === "string"
              ? cfg.chiefSoulTemplate
              : s.botConfig.chiefSoulTemplate,
          projectSoulTemplate:
            typeof cfg.projectSoulTemplate === "string"
              ? cfg.projectSoulTemplate
              : s.botConfig.projectSoulTemplate,
          runtimeProtocolNote:
            typeof cfg.runtimeProtocolNote === "string"
              ? cfg.runtimeProtocolNote
              : s.botConfig.runtimeProtocolNote,
        },
      }));
    },

    refreshFromHost: async () => {
      try {
        const snap = await agentClient.request<Record<string, unknown>>(
          HOST_OPS.botSnapshot,
        );
        if (snap && typeof snap === "object") {
          get().applyHostSnapshot(snap);
        }
      } catch {
        /* Host may not be connected yet; retry on ready event */
      }
    },

    refreshAppearancePacks: async () => {
      if (!isTauri()) return [];
      try {
        const packs = await botAppearancesList(get().botConfig.includeCodexPets);
        set({ appearancePacks: packs });
        return packs;
      } catch {
        return get().appearancePacks;
      }
    },

    syncWorkspaceTitles: (workspaces) => {
      const byId = new Map(workspaces.map((ws) => [ws.id, ws]));
      const bots = get().bots;
      let changed = false;
      const next: Record<string, BotBinding> = { ...bots };
      for (const bot of Object.values(bots)) {
        if (bot.role !== "project" || bot.customName) continue;
        const ws = byId.get(bot.workspaceId);
        if (!ws) continue;
        const expected = defaultBotName("project", ws.title);
        if (bot.displayName !== expected) {
          next[bot.id] = { ...bot, displayName: expected };
          changed = true;
        }
      }
      if (changed) set({ bots: next });
    },

    bindChief: async ({ workspaceId, sessionId, displayName }) => {
      const raw = await agentClient.request<Record<string, unknown>>(
        HOST_OPS.botBind,
        { role: "chief", workspaceId, sessionId, displayName },
      );
      const actor = mapActorRow(raw);
      commitUi((s) => ({
        bots: { ...s.bots, [actor.id]: actor },
        activeBotId: actor.id,
      }));
      return actor;
    },

    bindProjectBot: async ({
      workspaceId,
      workspaceTitle,
      workspaceCwd,
      sessionId,
      avatar,
    }) => {
      const raw = await agentClient.request<Record<string, unknown>>(
        HOST_OPS.botBind,
        { role: "project", workspaceId, sessionId, avatar },
      );
      const actor = mapActorRow(raw);
      if (!actor.homeDir) {
        actor.homeDir = defaultBotHomeDir("project", workspaceCwd);
      }
      if (!actor.displayName) {
        actor.displayName = defaultBotName("project", workspaceTitle);
      }
      commitUi((s) => ({
        bots: { ...s.bots, [actor.id]: actor },
        activeBotId: actor.id,
      }));
      return actor;
    },

    unbindBot: async (botId) => {
      await agentClient.request(HOST_OPS.botUnbind, { actorId: botId });
      commitUi((s) => {
        const bots = { ...s.bots };
        delete bots[botId];
        return {
          bots,
          activeBotId:
            s.activeBotId === botId
              ? bots[CHIEF_BOT_ID]
                ? CHIEF_BOT_ID
                : Object.keys(bots)[0] ?? CHIEF_BOT_ID
              : s.activeBotId,
        };
      });
    },

    renameBot: async (botId, nextName) => {
      const trimmed = nextName.trim();
      if (!trimmed) return;
      const raw = await agentClient.request<Record<string, unknown>>(
        HOST_OPS.botRename,
        { actorId: botId, displayName: trimmed },
      );
      const actor = mapActorRow(raw);
      set((s) => ({ bots: { ...s.bots, [actor.id]: actor } }));
    },

    resetBotName: async (botId) => {
      const raw = await agentClient.request<Record<string, unknown>>(
        HOST_OPS.botRename,
        { actorId: botId, resetDefault: true },
      );
      const actor = mapActorRow(raw);
      set((s) => ({ bots: { ...s.bots, [actor.id]: actor } }));
    },

    setBotAvatar: async (botId, avatar) => {
      const raw = await agentClient.request<Record<string, unknown>>(
        HOST_OPS.botAvatarSet,
        { actorId: botId, avatar },
      );
      const actor = mapActorRow(raw);
      set((s) => ({ bots: { ...s.bots, [actor.id]: actor } }));
    },

    rotateBot: async (botId, harnessId) => {
      const raw = await agentClient.request<Record<string, unknown>>(
        HOST_OPS.botRotate,
        { actorId: botId, harnessId },
      );
      const actor = mapActorRow(raw);
      set((s) => ({ bots: { ...s.bots, [actor.id]: actor } }));
      return actor;
    },

    ensureBotFiles: async (botId) => {
      return agentClient.request<{
        homeDir: string;
        soulPath: string;
        memoryPath: string;
      }>(HOST_OPS.botFilesEnsure, { actorId: botId });
    },

    postBlackboard: async ({ authorBotId, kind, content, workspaceId }) => {
      const trimmed = content.trim();
      if (!trimmed) return null;
      const raw = await agentClient.request<Record<string, unknown>>(
        HOST_OPS.botBoardPost,
        { authorActorId: authorBotId, kind, content: trimmed, workspaceId },
      );
      const entry = mapBlackboardRow(raw);
      set((s) => ({
        blackboard: s.blackboard.some((e) => e.id === entry.id)
          ? s.blackboard
          : [entry, ...s.blackboard],
      }));
      return entry;
    },

    flagBlackboard: async (entryId, actorBotId, reason) => {
      try {
        await agentClient.request(HOST_OPS.botBoardFlag, {
          entryId,
          actorId: actorBotId,
          reason,
        });
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },

    resolveBlackboard: async (entryId, actor, action) => {
      try {
        await agentClient.request(HOST_OPS.botBoardGovern, {
          entryId,
          actorId: actor,
          action,
        });
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },

    answerInboxItem: async (itemId, answer) => {
      await agentClient.request(HOST_OPS.botInboxAnswer, { itemId, answer });
    },

    dismissInboxItem: async (itemId) => {
      await agentClient.request(HOST_OPS.botInboxDismiss, { itemId });
    },

    postChiefDigest: async () => {
      await agentClient.request(HOST_OPS.botDigest, {});
    },

    sendFanOut: async ({ threadKey, targets, text }) => {
      const res = await agentClient.request<{
        fanoutId: string;
        text: string;
        targets: BotFanOutRun["targets"];
        createdAt: number;
      }>(HOST_OPS.botFanout, { targets, text });
      const run: BotFanOutRun = {
        fanoutId: res.fanoutId,
        threadKey,
        text: res.text,
        targets: res.targets ?? [],
        createdAt: res.createdAt ?? Date.now(),
      };
      set((s) => ({ fanoutRuns: [...s.fanoutRuns, run] }));
      return run;
    },

    enqueuePendingAction: (action) => {
      const next: PendingBotAction = {
        ...action,
        id: `q-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        createdAt: Date.now(),
      };
      set((s) => {
        const pendingActions = [...s.pendingActions, next];
        writePendingQueue(pendingActions);
        return { pendingActions };
      });
    },

    flushPendingActions: async () => {
      const queue = [...get().pendingActions];
      if (queue.length === 0) return;
      const remaining: PendingBotAction[] = [];
      for (const item of queue) {
        try {
          if (item.kind === "inbox_answer") {
            await agentClient.request(HOST_OPS.botInboxAnswer, item.payload);
          } else if (item.kind === "board_post") {
            await agentClient.request(HOST_OPS.botBoardPost, item.payload);
          } else if (item.kind === "prompt") {
            const sessionId = String(item.payload.sessionId ?? "");
            const text = String(item.payload.text ?? "");
            if (sessionId && text) {
              await agentClient.request(HOST_OPS.sessionPrompt, { text }, sessionId);
            }
          }
        } catch {
          remaining.push(item);
        }
      }
      set({ pendingActions: remaining });
      writePendingQueue(remaining);
    },

    setActiveBotId: (activeBotId) => commitUi(() => ({ activeBotId })),
    setActiveTab: (activeTab) => commitUi(() => ({ activeTab })),
    setOrbPosition: (orbPosition) => commitUi(() => ({ orbPosition })),
    resetOrbPosition: () => commitUi(() => ({ orbPosition: { ...DEFAULT_ORB_POSITION } })),

    updateBotConfig: (patch) => {
      commitUi((s) => ({
        botConfig: {
          ...s.botConfig,
          ...patch,
          orbSize:
            patch.orbSize !== undefined ? clampOrbSize(patch.orbSize) : s.botConfig.orbSize,
          petSize:
            patch.petSize !== undefined ? clampPetSize(patch.petSize) : s.botConfig.petSize,
          idleOpacity:
            patch.idleOpacity !== undefined
              ? clampIdleOpacity(patch.idleOpacity)
              : s.botConfig.idleOpacity,
        },
      }));
      const hostPatch: Partial<BotHostConfig> = {};
      if (patch.enabled !== undefined) hostPatch.enabled = patch.enabled;
      if (patch.chiefSoulTemplate !== undefined) {
        hostPatch.chiefSoulTemplate = patch.chiefSoulTemplate;
      }
      if (patch.projectSoulTemplate !== undefined) {
        hostPatch.projectSoulTemplate = patch.projectSoulTemplate;
      }
      if (patch.runtimeProtocolNote !== undefined) {
        hostPatch.runtimeProtocolNote = patch.runtimeProtocolNote;
      }
      if (Object.keys(hostPatch).length > 0) {
        void agentClient.request(HOST_OPS.botConfigSet, hostPatch).catch(() => {});
      }
    },

    resetBotPrompts: () => {
      get().updateBotConfig({
        chiefSoulTemplate: DEFAULT_CHIEF_SOUL_TEMPLATE,
        projectSoulTemplate: DEFAULT_PROJECT_SOUL_TEMPLATE,
        runtimeProtocolNote: DEFAULT_RUNTIME_PROTOCOL_NOTE,
      });
    },

    hydrateUiFromStorage: () => {
      const ui = readUiState();
      set((s) => ({
        orbPosition: ui.orbPosition,
        activeBotId: ui.activeBotId,
        activeTab: ui.activeTab,
        botConfig: { ...s.botConfig, ...ui.ui },
      }));
    },
  };
});

export function subscribeBotStorageSync(): () => void {
  const unlistenEvent = onHostEvent("bot.changed", (payload) => {
    useBotPrototypeStore.getState().applyHostSnapshot(payload);
  });
  const unlistenReady = agentClient.onReady(() => {
    void useBotPrototypeStore.getState().refreshFromHost();
    void useBotPrototypeStore.getState().flushPendingActions();
  });
  const onStorage = (event: StorageEvent) => {
    if (event.key === BOT_UI_STORAGE_KEY) {
      useBotPrototypeStore.getState().hydrateUiFromStorage();
    }
  };
  if (typeof window !== "undefined") {
    window.addEventListener("storage", onStorage);
  }
  return () => {
    unlistenEvent();
    unlistenReady();
    if (typeof window !== "undefined") {
      window.removeEventListener("storage", onStorage);
    }
  };
}
