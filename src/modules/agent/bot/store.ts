import { create } from "zustand";
import { STORAGE_KEYS } from "@/lib/clientStorage";
import {
  BOT_UI_SCHEMA_VERSION,
  migratePersistedBotUi,
} from "@/shared/bot-orb";
import { agentClient, HOST_OPS, onHostEvent } from "@/shared/host-rpc";
import { botAppearancesList, isTauri, type BotAppearancePack } from "@/shared/ipc";
import type { Workspace } from "../types";
import {
  CHIEF_BOT_ID,
  DEFAULT_AUTO_HANDOFF,
  DEFAULT_BOT_CONFIG,
  DEFAULT_CHIEF_REFLECT_PROMPT,
  DEFAULT_CHIEF_SOUL_TEMPLATE,
  DEFAULT_HANDOFF_THRESHOLD_PERCENT,
  DEFAULT_HEARTBEAT_PROMPT,
  DEFAULT_PROJECT_DISTILL_PROMPT,
  DEFAULT_PROJECT_INIT_PROMPT,
  DEFAULT_PROJECT_SOUL_TEMPLATE,
  DEFAULT_RUNTIME_PROTOCOL_NOTE,
  clampHandoffThreshold,
  clampIdleOpacity,
  clampOrbSize,
  clampPetSize,
  computeBotMood,
  countNeedsYou,
  defaultBotHomeDir,
  defaultBotName,
  mapActorRow,
  mapBlackboardRow,
  mapInboxRow,
  parseBotMentions,
  sortSessionsWithBotsPinned,
} from "./helpers";
import type {
  BlackboardEntry,
  BlackboardEntryKind,
  BotActorConfig,
  BotAvatarKey,
  BotBinding,
  BotConfig,
  BotFanOutRun,
  BotFloatPosition,
  BotHostConfig,
  BotUiConfig,
  BotWorkspaceTab,
  InboxItem,
  PendingBotAction,
} from "./types";

export {
  CHIEF_BOT_ID,
  DEFAULT_AUTO_HANDOFF,
  DEFAULT_BOT_CONFIG,
  DEFAULT_CHIEF_REFLECT_PROMPT,
  DEFAULT_CHIEF_SOUL_TEMPLATE,
  DEFAULT_HANDOFF_THRESHOLD_PERCENT,
  DEFAULT_HEARTBEAT_PROMPT,
  DEFAULT_PROJECT_DISTILL_PROMPT,
  DEFAULT_PROJECT_INIT_PROMPT,
  DEFAULT_PROJECT_SOUL_TEMPLATE,
  DEFAULT_RUNTIME_PROTOCOL_NOTE,
  clampHandoffThreshold,
  clampIdleOpacity,
  clampOrbSize,
  clampPetSize,
  computeBotMood,
  countNeedsYou,
  defaultBotHomeDir,
  defaultBotName,
  parseBotMentions,
  sortSessionsWithBotsPinned,
};

export const BOT_UI_STORAGE_KEY = STORAGE_KEYS.botUi;
export const BOT_QUEUE_STORAGE_KEY = STORAGE_KEYS.botQueue;
export const BOT_FANOUT_STORAGE_KEY = STORAGE_KEYS.botFanouts;

function canUseLocalStorage(): boolean {
  try {
    return typeof window !== "undefined" && typeof window.localStorage !== "undefined";
  } catch {
    return false;
  }
}

interface PersistedUi {
  uiSchemaVersion?: number;
  ui: BotUiConfig;
  floatPos: BotFloatPosition | null;
  activeBotId: string | null;
  activeTab: BotWorkspaceTab;
}

function readUiState(): PersistedUi {
  const fallback: PersistedUi = {
    uiSchemaVersion: BOT_UI_SCHEMA_VERSION,
    ui: {
      orbVisible: DEFAULT_BOT_CONFIG.orbVisible,
      alwaysOnTop: DEFAULT_BOT_CONFIG.alwaysOnTop,
      appearanceId: DEFAULT_BOT_CONFIG.appearanceId,
      spritePalette: DEFAULT_BOT_CONFIG.spritePalette,
      orbSize: DEFAULT_BOT_CONFIG.orbSize,
      petSize: DEFAULT_BOT_CONFIG.petSize,
      idleOpacity: DEFAULT_BOT_CONFIG.idleOpacity,
      includeCodexPets: DEFAULT_BOT_CONFIG.includeCodexPets,
    },
    floatPos: null,
    activeBotId: CHIEF_BOT_ID,
    activeTab: "chat",
  };
  if (!canUseLocalStorage()) return fallback;
  try {
    const raw = window.localStorage.getItem(BOT_UI_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<PersistedUi>;
    const fp = parsed.floatPos;
    const { ui, migrated } = migratePersistedBotUi(parsed, fallback.ui);
    const result: PersistedUi = {
      uiSchemaVersion: BOT_UI_SCHEMA_VERSION,
      ui,
      floatPos:
        fp &&
        typeof fp.x === "number" &&
        Number.isFinite(fp.x) &&
        typeof fp.y === "number" &&
        Number.isFinite(fp.y)
          ? { x: Math.round(fp.x), y: Math.round(fp.y) }
          : null,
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
    if (migrated) {
      window.localStorage.setItem(BOT_UI_STORAGE_KEY, JSON.stringify(result));
    }
    return result;
  } catch {
    return fallback;
  }
}

function writeUiState(state: BotStoreState) {
  if (!canUseLocalStorage()) return;
  try {
    const payload: PersistedUi = {
      uiSchemaVersion: BOT_UI_SCHEMA_VERSION,
      ui: {
        orbVisible: state.botConfig.orbVisible,
        alwaysOnTop: state.botConfig.alwaysOnTop,
        appearanceId: state.botConfig.appearanceId,
        spritePalette: state.botConfig.spritePalette,
        orbSize: state.botConfig.orbSize,
        petSize: state.botConfig.petSize,
        idleOpacity: state.botConfig.idleOpacity,
        includeCodexPets: state.botConfig.includeCodexPets,
      },
      floatPos: state.floatPos,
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

function mapFanOutRuns(raw: unknown): BotFanOutRun[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
    .map((item) => ({
      fanoutId: String(item.fanoutId ?? ""),
      threadKey: String(item.threadKey ?? CHIEF_BOT_ID),
      text: String(item.text ?? ""),
      targets: Array.isArray(item.targets) ? (item.targets as BotFanOutRun["targets"]) : [],
      createdAt: typeof item.createdAt === "number" ? item.createdAt : 0,
    }))
    .filter((run) => Boolean(run.fanoutId));
}

export interface BotStoreState {
  hydrated: boolean;
  bots: Record<string, BotBinding>;
  blackboard: BlackboardEntry[];
  inbox: InboxItem[];
  fanoutRuns: BotFanOutRun[];
  pendingActions: PendingBotAction[];
  handoffInflight: Record<string, boolean>;
  activeBotId: string | null;
  activeTab: BotWorkspaceTab;
  floatPos: BotFloatPosition | null;
  pendingOpenSettings: boolean;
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
  updateBotActorConfig: (botId: string, patch: Partial<BotActorConfig>) => Promise<BotBinding>;
  handoffBot: (
    botId: string,
    options?: { harnessId?: string; skipSummary?: boolean },
  ) => Promise<BotBinding>;
  rotateBot: (botId: string, harnessId?: string) => Promise<BotBinding>;
  ensureBotFiles: (
    botId: string,
    opts?: { ensureProjectMap?: boolean },
  ) => Promise<{
    homeDir: string;
    soulPath: string;
    memoryPath: string;
    projectMapPath: string;
    projectMapName?: string;
  }>;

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
  setFloatPos: (pos: BotFloatPosition | null) => void;
  resetFloatPos: () => void;
  requestOpenSettings: () => void;
  consumeOpenSettings: () => void;
  updateBotConfig: (patch: Partial<BotConfig>) => void;
  resetBotPrompts: () => void;
  hydrateUiFromStorage: () => void;
}

const initialUi = readUiState();

export const useBotStore = create<BotStoreState>((set, get) => {
  const commitUi = (updater: (s: BotStoreState) => Partial<BotStoreState>) => {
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
    handoffInflight: {},
    activeBotId: initialUi.activeBotId,
    activeTab: initialUi.activeTab,
    floatPos: initialUi.floatPos,
    pendingOpenSettings: false,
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
      const hasFanouts = Array.isArray(payload.fanouts);
      const fanoutRuns = hasFanouts ? mapFanOutRuns(payload.fanouts) : null;
      set((s) => ({
        hydrated: true,
        bots,
        blackboard,
        inbox,
        fanoutRuns: fanoutRuns ?? s.fanoutRuns,
        botConfig: {
          ...s.botConfig,
          enabled: typeof cfg.enabled === "boolean" ? cfg.enabled : s.botConfig.enabled,
          autoHandoff:
            typeof cfg.autoHandoff === "boolean" ? cfg.autoHandoff : s.botConfig.autoHandoff,
          handoffThresholdPercent:
            typeof cfg.handoffThresholdPercent === "number"
              ? clampHandoffThreshold(cfg.handoffThresholdPercent)
              : s.botConfig.handoffThresholdPercent,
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
          projectInitPrompt:
            typeof cfg.projectInitPrompt === "string"
              ? cfg.projectInitPrompt
              : s.botConfig.projectInitPrompt,
          projectDistillPrompt:
            typeof cfg.projectDistillPrompt === "string"
              ? cfg.projectDistillPrompt
              : s.botConfig.projectDistillPrompt,
          chiefReflectPrompt:
            typeof cfg.chiefReflectPrompt === "string"
              ? cfg.chiefReflectPrompt
              : s.botConfig.chiefReflectPrompt,
          heartbeatPrompt:
            typeof cfg.heartbeatPrompt === "string"
              ? cfg.heartbeatPrompt
              : s.botConfig.heartbeatPrompt,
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

    updateBotActorConfig: async (botId, patch) => {
      const raw = await agentClient.request<Record<string, unknown>>(
        HOST_OPS.botActorConfigSet,
        { actorId: botId, ...patch },
      );
      const actor = mapActorRow(raw);
      set((s) => ({ bots: { ...s.bots, [actor.id]: actor } }));
      return actor;
    },

    handoffBot: async (botId, options) => {
      if (get().handoffInflight[botId]) {
        const existing = get().bots[botId];
        if (existing) return existing;
      }
      set((s) => ({
        handoffInflight: { ...s.handoffInflight, [botId]: true },
      }));
      try {
        const raw = await agentClient.request<Record<string, unknown>>(
          HOST_OPS.botHandoff,
          {
            actorId: botId,
            ...(options?.harnessId ? { harnessId: options.harnessId } : {}),
            ...(options?.skipSummary !== undefined
              ? { skipSummary: options.skipSummary }
              : {}),
          },
        );
        const actor = mapActorRow(raw);
        set((s) => ({ bots: { ...s.bots, [actor.id]: actor } }));
        return actor;
      } finally {
        set((s) => {
          const next = { ...s.handoffInflight };
          delete next[botId];
          return { handoffInflight: next };
        });
      }
    },

    rotateBot: async (botId, harnessId) => {
      return get().handoffBot(botId, harnessId ? { harnessId } : undefined);
    },

    ensureBotFiles: async (botId, opts) => {
      return agentClient.request<{
        homeDir: string;
        soulPath: string;
        memoryPath: string;
        projectMapPath: string;
        projectMapName?: string;
      }>(HOST_OPS.botFilesEnsure, {
        actorId: botId,
        ...(opts?.ensureProjectMap ? { ensureProjectMap: "true" } : {}),
      });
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
        threadKey?: string;
        text: string;
        targets: BotFanOutRun["targets"];
        createdAt: number;
      }>(HOST_OPS.botFanout, { threadKey, targets, text });
      const run: BotFanOutRun = {
        fanoutId: res.fanoutId,
        threadKey: res.threadKey ?? threadKey,
        text: res.text,
        targets: res.targets ?? [],
        createdAt: res.createdAt ?? Date.now(),
      };
      set((s) => {
        const exists = s.fanoutRuns.some((item) => item.fanoutId === run.fanoutId);
        const fanoutRuns = exists
          ? s.fanoutRuns.map((item) => (item.fanoutId === run.fanoutId ? run : item))
          : [...s.fanoutRuns, run].slice(-20);
        return { fanoutRuns };
      });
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
    setFloatPos: (floatPos) => commitUi(() => ({ floatPos })),
    resetFloatPos: () => commitUi(() => ({ floatPos: null })),
    requestOpenSettings: () => set({ pendingOpenSettings: true }),
    consumeOpenSettings: () => set({ pendingOpenSettings: false }),

    updateBotConfig: (patch) => {
      const clampedThreshold =
        patch.handoffThresholdPercent !== undefined
          ? clampHandoffThreshold(patch.handoffThresholdPercent)
          : undefined;
      commitUi((s) => ({
        botConfig: {
          ...s.botConfig,
          ...patch,
          handoffThresholdPercent:
            clampedThreshold !== undefined
              ? clampedThreshold
              : s.botConfig.handoffThresholdPercent,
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
      if (patch.autoHandoff !== undefined) hostPatch.autoHandoff = patch.autoHandoff;
      if (clampedThreshold !== undefined) {
        hostPatch.handoffThresholdPercent = clampedThreshold;
      }
      if (patch.chiefSoulTemplate !== undefined) {
        hostPatch.chiefSoulTemplate = patch.chiefSoulTemplate;
      }
      if (patch.projectSoulTemplate !== undefined) {
        hostPatch.projectSoulTemplate = patch.projectSoulTemplate;
      }
      if (patch.runtimeProtocolNote !== undefined) {
        hostPatch.runtimeProtocolNote = patch.runtimeProtocolNote;
      }
      if (patch.projectInitPrompt !== undefined) {
        hostPatch.projectInitPrompt = patch.projectInitPrompt;
      }
      if (patch.projectDistillPrompt !== undefined) {
        hostPatch.projectDistillPrompt = patch.projectDistillPrompt;
      }
      if (patch.chiefReflectPrompt !== undefined) {
        hostPatch.chiefReflectPrompt = patch.chiefReflectPrompt;
      }
      if (patch.heartbeatPrompt !== undefined) {
        hostPatch.heartbeatPrompt = patch.heartbeatPrompt;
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
        projectInitPrompt: DEFAULT_PROJECT_INIT_PROMPT,
        projectDistillPrompt: DEFAULT_PROJECT_DISTILL_PROMPT,
        chiefReflectPrompt: DEFAULT_CHIEF_REFLECT_PROMPT,
        heartbeatPrompt: DEFAULT_HEARTBEAT_PROMPT,
      });
    },

    hydrateUiFromStorage: () => {
      const ui = readUiState();
      set((s) => ({
        floatPos: ui.floatPos,
        activeBotId: ui.activeBotId,
        activeTab: ui.activeTab,
        botConfig: { ...s.botConfig, ...ui.ui },
      }));
    },
  };
});

export function subscribeBotStorageSync(): () => void {
  const unlistenEvent = onHostEvent("bot.changed", (payload) => {
    useBotStore.getState().applyHostSnapshot(payload);
  });
  const unlistenReady = agentClient.onReady(() => {
    void useBotStore.getState().refreshFromHost();
    void useBotStore.getState().flushPendingActions();
  });
  const onStorage = (event: StorageEvent) => {
    if (event.key === BOT_UI_STORAGE_KEY) {
      useBotStore.getState().hydrateUiFromStorage();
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
