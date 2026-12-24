import { create } from "zustand";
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
  BotFanOutReply,
  BotOrbMood,
  BotOrbPosition,
  BotRole,
  BotThreadMessage,
  BotWorkspaceTab,
  InboxItem,
} from "./types";

export const BOT_STORAGE_KEY = "codev.bot.stage0.v1";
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
  petSize: 48,
  idleOpacity: 0.78,
  includeCodexPets: true,
  chiefSoulTemplate: DEFAULT_CHIEF_SOUL_TEMPLATE,
  projectSoulTemplate: DEFAULT_PROJECT_SOUL_TEMPLATE,
  runtimeProtocolNote: DEFAULT_RUNTIME_PROTOCOL_NOTE,
};

const PROJECT_AVATARS: BotAvatarKey[] = [
  "beacon",
  "sprout",
  "compass",
  "crystal",
  "shield",
];

interface PersistedBotState {
  version: 1;
  bots: Record<string, BotBinding>;
  blackboard: BlackboardEntry[];
  inbox: InboxItem[];
  messages: BotThreadMessage[];
  activeBotId: string | null;
  activeTab: BotWorkspaceTab;
  orbPosition: BotOrbPosition;
  botConfig: BotConfig;
}

export interface BotPrototypeState extends Omit<PersistedBotState, "version"> {
  appearancePacks: BotAppearancePack[];
  refreshAppearancePacks: () => Promise<BotAppearancePack[]>;
  bindChief: (input: {
    workspaceId: string;
    sessionId: string;
    displayName?: string;
  }) => BotBinding;
  bindProjectBot: (input: {
    workspaceId: string;
    workspaceTitle: string;
    workspaceCwd?: string;
    sessionId: string;
    avatar?: BotAvatarKey;
  }) => BotBinding;
  unbindBot: (botId: string) => void;
  renameBot: (botId: string, nextName: string) => void;
  resetBotName: (botId: string, workspaceTitle?: string) => void;
  setBotAvatar: (botId: string, avatar: BotAvatarKey) => void;
  syncWorkspaceTitles: (workspaces: Workspace[]) => void;
  postBlackboard: (input: {
    authorBotId: string;
    kind: BlackboardEntryKind;
    content: string;
    workspaceId?: string;
  }) => BlackboardEntry | null;
  flagBlackboard: (
    entryId: string,
    actorBotId: string,
    reason: string,
  ) => { ok: boolean; error?: string };
  resolveBlackboard: (
    entryId: string,
    actor: string,
    action: "resolve" | "purge",
  ) => { ok: boolean; error?: string };
  answerInboxItem: (itemId: string, answer: string) => void;
  dismissInboxItem: (itemId: string) => void;
  postChiefDigest: () => InboxItem;
  postMockNeedsYou: () => InboxItem;
  sendMultiBotPrompt: (input: {
    activeBotId: string | null;
    text: string;
    mentions?: string[];
  }) => BotThreadMessage | null;
  setActiveBotId: (botId: string | null) => void;
  setActiveTab: (tab: BotWorkspaceTab) => void;
  setOrbPosition: (pos: BotOrbPosition) => void;
  resetOrbPosition: () => void;
  updateBotConfig: (patch: Partial<BotConfig>) => void;
  resetBotPrompts: () => void;
  hydrateFromStorage: () => void;
  resetPrototype: () => void;
}

export function clampOrbSize(size: number): number {
  if (!Number.isFinite(size)) return DEFAULT_BOT_CONFIG.orbSize;
  return Math.max(26, Math.min(36, Math.round(size)));
}

export function clampPetSize(size: number): number {
  if (!Number.isFinite(size)) return DEFAULT_BOT_CONFIG.petSize;
  return Math.max(32, Math.min(72, Math.round(size)));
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
    (a, b) => rank(a) - rank(b) || (naturalIndex.get(a.id) ?? 0) - (naturalIndex.get(b.id) ?? 0),
  );
}

/** One-time migration: downgrade the old v1 demo alert so stale localStorage boots serene. */
export function migrateLegacySeedInbox(inbox: InboxItem[]): InboxItem[] {
  return inbox.map((item) => {
    if (
      item.id === "inbox-seed-1" &&
      item.title === "确认 Stage 0 悬浮球与独立视口交互手感" &&
      item.severity === "needs_you"
    ) {
      return { ...item, severity: "fyi" };
    }
    return item;
  });
}

function makeSeedState(): Omit<PersistedBotState, "version"> {
  const now = Date.now();
  const min = 60_000;
  return {
    bots: {},
    blackboard: [
      {
        id: "bb-seed-1",
        authorBotId: CHIEF_BOT_ID,
        authorName: "总管家",
        kind: "decision",
        content:
          "Stage 0 交互原型：共享白板写入永远零唤醒（Zero-Wake），项目 Bot 仅可追加或标记本人误写，清理归档仅限总管家与人类执行。",
        status: "active",
        createdAt: now - 35 * min,
        updatedAt: now - 35 * min,
      },
      {
        id: "bb-seed-2",
        authorBotId: "bot:demo-project",
        authorName: "示例项目-bot",
        kind: "milestone",
        content: "已升级三层 Bot 外观（内置极简 / 上传图片动图 / 兼容 Codex Pets 桌宠包）。",
        status: "active",
        createdAt: now - 14 * min,
        updatedAt: now - 14 * min,
      },
    ],
    inbox: [
      {
        id: "inbox-seed-1",
        botId: CHIEF_BOT_ID,
        botName: "总管家",
        severity: "fyi",
        kind: "digest",
        title: "静默汇总示例：当前无待拍板事项",
        summary:
          "常规进展与白板写入默认静默落盘，不触发系统弹窗或角标打扰。如需预览琥珀态提示，可点击右上角「模拟待拍板」。",
        status: "open",
        createdAt: now - 4 * min,
      },
    ],
    messages: [
      {
        id: "msg-seed-1",
        threadKey: CHIEF_BOT_ID,
        role: "bot",
        senderBotId: CHIEF_BOT_ID,
        text: "这里是 Bot 专属工作台（Stage 0 原型）。右键任意项目线程选择「绑定为项目 Bot」，或右键聊天线程选择「设为总管家」，绑定后将自动改名、置顶并禁止误删。",
        createdAt: now - 25 * min,
      },
    ],
    activeBotId: CHIEF_BOT_ID,
    activeTab: "chat",
    orbPosition: { ...DEFAULT_ORB_POSITION },
    botConfig: { ...DEFAULT_BOT_CONFIG },
  };
}

function normalizeBotConfig(raw: unknown): BotConfig {
  const input = (raw && typeof raw === "object" ? raw : {}) as Partial<BotConfig> & {
    skinId?: string;
  };
  let appearanceId = DEFAULT_APPEARANCE_ID as string;
  if (typeof input.appearanceId === "string" && input.appearanceId.trim()) {
    appearanceId = input.appearanceId.trim();
  } else if (input.skinId === "minimal-dot") {
    appearanceId = "builtin:minimal-dot";
  }
  return {
    enabled: typeof input.enabled === "boolean" ? input.enabled : DEFAULT_BOT_CONFIG.enabled,
    orbVisible:
      typeof input.orbVisible === "boolean" ? input.orbVisible : DEFAULT_BOT_CONFIG.orbVisible,
    appearanceId,
    orbSize: clampOrbSize(typeof input.orbSize === "number" ? input.orbSize : DEFAULT_BOT_CONFIG.orbSize),
    petSize: clampPetSize(typeof input.petSize === "number" ? input.petSize : DEFAULT_BOT_CONFIG.petSize),
    idleOpacity: clampIdleOpacity(
      typeof input.idleOpacity === "number" ? input.idleOpacity : DEFAULT_BOT_CONFIG.idleOpacity,
    ),
    includeCodexPets:
      typeof input.includeCodexPets === "boolean"
        ? input.includeCodexPets
        : DEFAULT_BOT_CONFIG.includeCodexPets,
    chiefSoulTemplate:
      typeof input.chiefSoulTemplate === "string"
        ? input.chiefSoulTemplate
        : DEFAULT_CHIEF_SOUL_TEMPLATE,
    projectSoulTemplate:
      typeof input.projectSoulTemplate === "string"
        ? input.projectSoulTemplate
        : DEFAULT_PROJECT_SOUL_TEMPLATE,
    runtimeProtocolNote:
      typeof input.runtimeProtocolNote === "string"
        ? input.runtimeProtocolNote
        : DEFAULT_RUNTIME_PROTOCOL_NOTE,
  };
}

function canUseLocalStorage(): boolean {
  try {
    return typeof window !== "undefined" && typeof window.localStorage !== "undefined";
  } catch {
    return false;
  }
}

function readPersistedState(): Omit<PersistedBotState, "version"> {
  if (!canUseLocalStorage()) return makeSeedState();
  try {
    const raw = window.localStorage.getItem(BOT_STORAGE_KEY);
    if (!raw) return makeSeedState();
    const parsed = JSON.parse(raw) as Partial<PersistedBotState> | null;
    if (!parsed || parsed.version !== 1) return makeSeedState();
    const seed = makeSeedState();
    const inbox = Array.isArray(parsed.inbox)
      ? migrateLegacySeedInbox(parsed.inbox)
      : seed.inbox;
    return {
      bots: parsed.bots && typeof parsed.bots === "object" ? parsed.bots : seed.bots,
      blackboard: Array.isArray(parsed.blackboard) ? parsed.blackboard : seed.blackboard,
      inbox,
      messages: Array.isArray(parsed.messages) ? parsed.messages : seed.messages,
      activeBotId:
        typeof parsed.activeBotId === "string" || parsed.activeBotId === null
          ? parsed.activeBotId
          : seed.activeBotId,
      activeTab:
        parsed.activeTab === "chat" ||
        parsed.activeTab === "inbox" ||
        parsed.activeTab === "board"
          ? parsed.activeTab
          : seed.activeTab,
      orbPosition:
        parsed.orbPosition &&
        typeof parsed.orbPosition.right === "number" &&
        typeof parsed.orbPosition.bottom === "number"
          ? parsed.orbPosition
          : seed.orbPosition,
      botConfig: normalizeBotConfig(parsed.botConfig),
    };
  } catch {
    return makeSeedState();
  }
}

function writePersistedState(state: BotPrototypeState) {
  if (!canUseLocalStorage()) return;
  try {
    const payload: PersistedBotState = {
      version: 1,
      bots: state.bots,
      blackboard: state.blackboard,
      inbox: state.inbox,
      messages: state.messages,
      activeBotId: state.activeBotId,
      activeTab: state.activeTab,
      orbPosition: state.orbPosition,
      botConfig: state.botConfig,
    };
    window.localStorage.setItem(BOT_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    /* ignore quota errors in prototype */
  }
}

function pickAvatar(index: number): BotAvatarKey {
  return PROJECT_AVATARS[index % PROJECT_AVATARS.length] ?? "beacon";
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function buildMockReplyText(target: BotBinding, prompt: string): string {
  const snippet = prompt.trim().slice(0, 48);
  if (target.role === "chief") {
    return `【Stage 0 模拟回执】已收到「${snippet}」。本轮为单跳扇出（peer_cascade=false，terminal=true），总管家汇总后不会反过来唤醒其他项目 Bot。`;
  }
  return `【Stage 0 模拟回执】${target.displayName} 已记录「${snippet}」（Home: ${target.homeDir}）。终态回执已锁定，不会触发 Bot 间循环唤醒。`;
}

export const useBotPrototypeStore = create<BotPrototypeState>((set, get) => {
  const commit = (
    updater: (state: BotPrototypeState) => Partial<BotPrototypeState>,
  ) => {
    set((state) => {
      const patch = updater(state);
      const next = { ...state, ...patch };
      writePersistedState(next);
      return patch;
    });
  };

  return {
    ...readPersistedState(),
    appearancePacks: [],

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

    bindChief: ({ workspaceId, sessionId, displayName }) => {
      const now = Date.now();
      const existing = get().bots[CHIEF_BOT_ID];
      const name = (displayName ?? "").trim();
      const next: BotBinding = existing
        ? {
            ...existing,
            workspaceId,
            sessionId,
            displayName: name || existing.displayName || defaultBotName("chief"),
            rotationEpoch:
              existing.sessionId === sessionId
                ? existing.rotationEpoch
                : existing.rotationEpoch + 1,
            updatedAt: now,
          }
        : {
            id: CHIEF_BOT_ID,
            role: "chief",
            workspaceId,
            sessionId,
            displayName: name || defaultBotName("chief"),
            customName: Boolean(name && name !== "总管家"),
            avatar: "orbit",
            homeDir: defaultBotHomeDir("chief"),
            rotationEpoch: 1,
            boundAt: now,
            updatedAt: now,
          };
      commit((s) => ({
        bots: { ...s.bots, [CHIEF_BOT_ID]: next },
        activeBotId: CHIEF_BOT_ID,
      }));
      return next;
    },

    bindProjectBot: ({
      workspaceId,
      workspaceTitle,
      workspaceCwd,
      sessionId,
      avatar,
    }) => {
      const now = Date.now();
      const currentBots = get().bots;
      const existing = Object.values(currentBots).find(
        (bot) => bot.role === "project" && bot.workspaceId === workspaceId,
      );
      const projectCount = Object.values(currentBots).filter(
        (bot) => bot.role === "project",
      ).length;
      const next: BotBinding = existing
        ? {
            ...existing,
            sessionId,
            homeDir: defaultBotHomeDir("project", workspaceCwd),
            displayName: existing.customName
              ? existing.displayName
              : defaultBotName("project", workspaceTitle),
            avatar: avatar ?? existing.avatar,
            rotationEpoch:
              existing.sessionId === sessionId
                ? existing.rotationEpoch
                : existing.rotationEpoch + 1,
            updatedAt: now,
          }
        : {
            id: `bot:${workspaceId}`,
            role: "project",
            workspaceId,
            sessionId,
            displayName: defaultBotName("project", workspaceTitle),
            customName: false,
            avatar: avatar ?? pickAvatar(projectCount),
            homeDir: defaultBotHomeDir("project", workspaceCwd),
            rotationEpoch: 1,
            boundAt: now,
            updatedAt: now,
          };
      commit((s) => ({
        bots: { ...s.bots, [next.id]: next },
        activeBotId: next.id,
      }));
      return next;
    },

    unbindBot: (botId) => {
      commit((s) => {
        if (!s.bots[botId]) return {};
        const bots = { ...s.bots };
        delete bots[botId];
        const activeBotId =
          s.activeBotId === botId
            ? bots[CHIEF_BOT_ID]
              ? CHIEF_BOT_ID
              : Object.keys(bots)[0] ?? CHIEF_BOT_ID
            : s.activeBotId;
        return { bots, activeBotId };
      });
    },

    renameBot: (botId, nextName) => {
      const trimmed = nextName.trim();
      if (!trimmed) return;
      commit((s) => {
        const bot = s.bots[botId];
        if (!bot) return {};
        return {
          bots: {
            ...s.bots,
            [botId]: {
              ...bot,
              displayName: trimmed,
              customName: true,
              updatedAt: Date.now(),
            },
          },
        };
      });
    },

    resetBotName: (botId, workspaceTitle) => {
      commit((s) => {
        const bot = s.bots[botId];
        if (!bot) return {};
        return {
          bots: {
            ...s.bots,
            [botId]: {
              ...bot,
              displayName: defaultBotName(bot.role, workspaceTitle),
              customName: false,
              updatedAt: Date.now(),
            },
          },
        };
      });
    },

    setBotAvatar: (botId, avatar) => {
      commit((s) => {
        const bot = s.bots[botId];
        if (!bot) return {};
        return {
          bots: {
            ...s.bots,
            [botId]: { ...bot, avatar, updatedAt: Date.now() },
          },
        };
      });
    },

    syncWorkspaceTitles: (workspaces) => {
      const byId = new Map(workspaces.map((ws) => [ws.id, ws]));
      const bots = get().bots;
      let changed = false;
      const nextBots: Record<string, BotBinding> = { ...bots };
      for (const bot of Object.values(bots)) {
        if (bot.role !== "project" || bot.customName) continue;
        const ws = byId.get(bot.workspaceId);
        if (!ws) continue;
        const expectedName = defaultBotName("project", ws.title);
        const expectedHome = defaultBotHomeDir("project", ws.cwd);
        if (bot.displayName !== expectedName || bot.homeDir !== expectedHome) {
          nextBots[bot.id] = {
            ...bot,
            displayName: expectedName,
            homeDir: expectedHome,
            updatedAt: Date.now(),
          };
          changed = true;
        }
      }
      if (changed) commit(() => ({ bots: nextBots }));
    },

    postBlackboard: ({ authorBotId, kind, content, workspaceId }) => {
      const trimmed = content.trim();
      if (!trimmed) return null;
      const bot = get().bots[authorBotId];
      const now = Date.now();
      const entry: BlackboardEntry = {
        id: makeId("bb"),
        authorBotId,
        authorName:
          authorBotId === "human"
            ? "人类"
            : bot?.displayName ?? (authorBotId === CHIEF_BOT_ID ? "总管家" : authorBotId),
        workspaceId: workspaceId ?? bot?.workspaceId,
        kind,
        content: trimmed,
        status: "active",
        createdAt: now,
        updatedAt: now,
      };
      commit((s) => ({ blackboard: [entry, ...s.blackboard] }));
      return entry;
    },

    flagBlackboard: (entryId, actorBotId, reason) => {
      const entry = get().blackboard.find((item) => item.id === entryId);
      if (!entry) return { ok: false, error: "白板条目不存在" };
      const isPrivileged = actorBotId === "human" || actorBotId === CHIEF_BOT_ID;
      if (!isPrivileged && entry.authorBotId !== actorBotId) {
        return { ok: false, error: "项目 Bot 仅可标记本人写入的条目" };
      }
      const trimmed = reason.trim() || "请求总管家治理核对";
      commit((s) => ({
        blackboard: s.blackboard.map((item) =>
          item.id === entryId
            ? {
                ...item,
                status: "flagged",
                flagReason: trimmed,
                updatedAt: Date.now(),
              }
            : item,
        ),
      }));
      return { ok: true };
    },

    resolveBlackboard: (entryId, actor, action) => {
      if (actor !== "human" && actor !== CHIEF_BOT_ID) {
        return {
          ok: false,
          error: "仅总管家或人类可执行白板清理与治理操作",
        };
      }
      const exists = get().blackboard.some((item) => item.id === entryId);
      if (!exists) return { ok: false, error: "白板条目不存在" };
      commit((s) => ({
        blackboard: s.blackboard.map((item) =>
          item.id === entryId
            ? {
                ...item,
                status: action === "resolve" ? "resolved" : "purged",
                resolvedBy: actor === "human" ? "人类" : "总管家",
                updatedAt: Date.now(),
              }
            : item,
        ),
      }));
      return { ok: true };
    },

    answerInboxItem: (itemId, answer) => {
      const trimmed = answer.trim();
      if (!trimmed) return;
      commit((s) => ({
        inbox: s.inbox.map((item) =>
          item.id === itemId
            ? {
                ...item,
                status: "answered",
                answer: trimmed,
                resolvedAt: Date.now(),
              }
            : item,
        ),
      }));
    },

    dismissInboxItem: (itemId) => {
      commit((s) => ({
        inbox: s.inbox.map((item) =>
          item.id === itemId
            ? { ...item, status: "dismissed", resolvedAt: Date.now() }
            : item,
        ),
      }));
    },

    postChiefDigest: () => {
      const state = get();
      const projectBots = Object.values(state.bots).filter(
        (bot) => bot.role === "project",
      );
      const activeEntries = state.blackboard.filter((e) => e.status === "active").length;
      const flaggedEntries = state.blackboard.filter((e) => e.status === "flagged").length;
      const item: InboxItem = {
        id: makeId("inbox"),
        botId: CHIEF_BOT_ID,
        botName: state.bots[CHIEF_BOT_ID]?.displayName ?? "总管家",
        severity: flaggedEntries > 0 ? "needs_you" : "fyi",
        kind: "digest",
        title: `总管家收菜摘要：${projectBots.length} 个项目 Bot · ${flaggedEntries} 条待治理`,
        summary: `当前白板有效条目 ${activeEntries} 条，待治理标记 ${flaggedEntries} 条。已按零唤醒策略聚合，不打扰子代理运行。`,
        options: flaggedEntries > 0 ? ["立即治理白板", "稍后处理"] : undefined,
        status: "open",
        createdAt: Date.now(),
      };
      commit((s) => ({ inbox: [item, ...s.inbox] }));
      return item;
    },

    postMockNeedsYou: () => {
      const state = get();
      const item: InboxItem = {
        id: makeId("inbox"),
        botId: CHIEF_BOT_ID,
        botName: state.bots[CHIEF_BOT_ID]?.displayName ?? "总管家",
        severity: "needs_you",
        kind: "decision",
        title: "模拟审批：是否允许子代理同步更新文档索引？",
        summary: "用于预览悬浮入口克制的琥珀色 Needs you 提示效果。",
        options: ["批准执行", "暂缓"],
        status: "open",
        createdAt: Date.now(),
      };
      commit((s) => ({ inbox: [item, ...s.inbox] }));
      return item;
    },

    sendMultiBotPrompt: ({ activeBotId, text, mentions }) => {
      const trimmed = text.trim();
      if (!trimmed) return null;
      const state = get();
      const allBots = Object.values(state.bots);
      const parsedIds =
        mentions && mentions.length > 0
          ? mentions.filter((id) => Boolean(state.bots[id]))
          : parseBotMentions(trimmed, allBots);
      const targetIds =
        parsedIds.length > 0
          ? parsedIds
          : activeBotId && state.bots[activeBotId]
            ? [activeBotId]
            : [];
      const threadKey = activeBotId ?? targetIds[0] ?? CHIEF_BOT_ID;
      const now = Date.now();
      const userMsg: BotThreadMessage = {
        id: makeId("msg"),
        threadKey,
        role: "user",
        text: trimmed,
        mentions: parsedIds,
        createdAt: now,
      };
      const replies: BotFanOutReply[] = targetIds.map((botId) => {
        const bot = state.bots[botId];
        return {
          botId,
          botName: bot.displayName,
          avatar: bot.avatar,
          status: "done",
          text: buildMockReplyText(bot, trimmed),
          terminal: true,
          createdAt: now + 1,
        };
      });
      const responseMsg: BotThreadMessage | null =
        replies.length > 1
          ? {
              id: makeId("msg"),
              threadKey,
              role: "fanout",
              text: "",
              mentions: targetIds,
              replies,
              createdAt: now + 1,
            }
          : replies.length === 1
            ? {
                id: makeId("msg"),
                threadKey,
                role: "bot",
                senderBotId: replies[0].botId,
                text: replies[0].text,
                createdAt: now + 1,
              }
            : {
                id: makeId("msg"),
                threadKey,
                role: "bot",
                senderBotId: CHIEF_BOT_ID,
                text: "尚未绑定 Bot 线程：请在 Agent 侧栏右键线程选择「设为总管家」或「绑定为项目 Bot」，即可对真实会话锚点进行多 @ 单跳扇出演示。",
                createdAt: now + 1,
              };
      commit((s) => ({
        messages: [...s.messages, userMsg, ...(responseMsg ? [responseMsg] : [])],
      }));
      return responseMsg;
    },

    setActiveBotId: (activeBotId) => commit(() => ({ activeBotId })),
    setActiveTab: (activeTab) => commit(() => ({ activeTab })),
    setOrbPosition: (orbPosition) => commit(() => ({ orbPosition })),
    resetOrbPosition: () => commit(() => ({ orbPosition: { ...DEFAULT_ORB_POSITION } })),
    updateBotConfig: (patch) =>
      commit((s) => ({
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
      })),
    resetBotPrompts: () =>
      commit((s) => ({
        botConfig: {
          ...s.botConfig,
          chiefSoulTemplate: DEFAULT_CHIEF_SOUL_TEMPLATE,
          projectSoulTemplate: DEFAULT_PROJECT_SOUL_TEMPLATE,
          runtimeProtocolNote: DEFAULT_RUNTIME_PROTOCOL_NOTE,
        },
      })),
    hydrateFromStorage: () => {
      set(readPersistedState());
    },
    resetPrototype: () => {
      const seed = makeSeedState();
      commit(() => seed);
    },
  };
});

export function subscribeBotStorageSync(): () => void {
  if (!canUseLocalStorage()) return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key === BOT_STORAGE_KEY) {
      useBotPrototypeStore.getState().hydrateFromStorage();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}
