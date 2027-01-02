import {
  STORAGE_KEYS,
  readNullableString,
  removeKey,
  writeString,
} from "@/lib/clientStorage";
import { create } from "zustand";
import {
  agentClient,
  type ConnectionOptions,
  type Frame,
  HOST_OPS,
  type HostOperation,
  isBusy,
  isChatWorkspace,
  type OrchestrationSettings,
  onHostEvent,
  type SessionView,
  type Workspace,
} from "@/shared/host-rpc";
import { markTaskRead } from "./reminders/unreadTasks";
import { onAgentForegroundGained } from "./reminders/visibility";
import { flushPendingDraftSave, scheduleSaveDrafts } from "./store/drafts";
import {
  applyHostFrame,
  mergeView,
  shareMessage,
  syncSummaryIntoView,
  toSessionSummary,
  withInflightPrompt as runWithInflightPrompt,
} from "./store/hostProjection";
import {
  classifyAgentNotice,
  markSessionsRead,
  notifyAgent,
} from "./store/reminders";
import type { AgentNoticeLevel, AgentState, Draft } from "./store/types";
import {
  guardUnexpectedMessageVanish,
  setSessionResyncHandler,
} from "./store/vanishGuard";
import {
  canAcceptViewportSlot,
  MAX_AGENT_VIEWPORTS,
  MAX_WARM_BG_VIEWS,
  notifyEvictedViews,
  pruneViewsMap,
  syncOpened,
  touchWarmView,
} from "./store/viewportLayout";

export {
  canAcceptViewportSlot,
  flushPendingDraftSave,
  guardUnexpectedMessageVanish,
  MAX_AGENT_VIEWPORTS,
  MAX_WARM_BG_VIEWS,
  mergeView,
  notifyAgent,
  setSessionResyncHandler,
  shareMessage,
  syncSummaryIntoView,
  toSessionSummary,
  type AgentNoticeLevel,
  type Draft,
};

let desktopInit: Promise<void> | null = null;
let stopReady: (() => void) | null = null;
const readLocal = (key: string) => readNullableString(key);
const saveLocal = (key: string, value: string) => writeString(key, value);

function readStored<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(readLocal(key) ?? "") as T;
  } catch {
    return fallback;
  }
}

function discardEmptySession(
  id: string | null,
  remainingSlots: Array<string | null>,
) {
  if (!id || remainingSlots.includes(id)) return;
  const state = useAgentStore.getState();
  const draft = state.drafts[id];
  const view = state.views[id];
  const summary = state.sessions[id];
  if (
    !(view?.temporary ?? summary?.temporary) ||
    (view?.pinned ?? summary?.pinned) ||
    state.mobile ||
    draft?.text.trim() ||
    draft?.images.length ||
    draft?.files?.length ||
    draft?.sessionRefs?.length ||
    draft?.browser ||
    view?.messages.some((message) => message.role === "user") ||
    isBusy(view)
  )
    return;
  void state.command(HOST_OPS.sessionDiscardEmpty, {}, id).catch(state.report);
}

/** @internal Exposed for unit tests only. */
export const discardEmptySessionForTest = discardEmptySession;

function storeView(incoming: SessionView) {
  touchWarmView(incoming.id);
  let evictedIds: string[] = [];
  useAgentStore.setState((state) => {
    const view = mergeView(state.views[incoming.id], incoming);
    const pruned = pruneViewsMap(
      { ...state.views, [view.id]: view },
      state.slots,
      state.selected,
      state.inflightPrompts,
      state.views,
    );
    evictedIds = pruned.evictedIds;
    return {
      views: pruned.views,
      sessions: {
        ...state.sessions,
        [view.id]: toSessionSummary(view),
      },
    };
  });
  notifyEvictedViews(evictedIds);
}

const openingSessions = new Map<string, Promise<void>>();

function readSessionHistory(id: string) {
  void agentClient.request(HOST_OPS.sessionHistory, {}, id).catch((error) => {
    const selected = useAgentStore.getState();
    if (selected.views[id]?.capabilities.isDesktopOnlyManaged) {
      const message = error instanceof Error ? error.message : String(error);
      useAgentStore.setState((state) => {
        const view = state.views[id];
        return view?.capabilities.isDesktopOnlyManaged
          ? { views: { ...state.views, [id]: { ...view, error: message } } }
          : {};
      });
    } else {
      console.warn("读取会话历史失败", error);
    }
  });
}

function openSession(id: string) {
  const serverId = useAgentStore.getState().serverId;
  const key = `${serverId}:${id}`;
  const pending = openingSessions.get(key);
  if (pending) return pending;
  const opened = (async () => {
    const view = await agentClient.request<SessionView>(
      HOST_OPS.sessionOpen,
      { loadHistory: false },
      id,
    );
    if (useAgentStore.getState().serverId !== serverId) return;
    storeView(view);
    if (!view.historyLoaded) readSessionHistory(id);
  })().finally(() => openingSessions.delete(key));
  openingSessions.set(key, opened);
  return opened;
}

export async function resolveAgentImageSupport(id: string): Promise<boolean> {
  const state = useAgentStore.getState();
  const view = state.views[id];
  if (!view || view.readOnly) return false;
  if (view.capabilities.supportsImages) return true;
  if (!view.instanceId || view.state === "starting") {
    const modelInput = view.model?.input;
    if (Array.isArray(modelInput)) {
      return modelInput.includes("image");
    }
    if (view.capabilities.isDesktopOnlyManaged) {
      const connected = await state.command<SessionView>(
        HOST_OPS.sessionConnect,
        {},
        id,
      );
      return connected.capabilities.supportsImages;
    }
    const harness = state.harnesses.find((h) => h.id === view.harnessId);
    if (harness?.capabilities.supportsImages) {
      return true;
    }
  }
  return Array.isArray(view.model?.input) && view.model.input.includes("image");
}

export function focusAgentSession(id: string, open = true) {
  const state = useAgentStore.getState();
  touchWarmView(id);
  markTaskRead(`agent:${id}`);
  saveLocal(STORAGE_KEYS.agentSelected, id);
  const sessionWsId = state.sessions[id]?.workspaceId;
  const sessionWs = state.workspaces.find((w) => w.id === sessionWsId);
  let evictedIds: string[] = [];
  const wasUnread = state.unread.includes(id);
  useAgentStore.setState((s) => {
    const pruned = pruneViewsMap(
      s.views,
      s.slots,
      id,
      s.inflightPrompts,
      s.views,
    );
    evictedIds = pruned.evictedIds;
    return {
      selected: id,
      activeViewport: Math.max(0, s.slots.indexOf(id)),
      opened: syncOpened(s.slots, id),
      views: pruned.views,
      workspaceId:
        sessionWs && !isChatWorkspace(sessionWs)
          ? sessionWs.id
          : s.workspaceId,
      unread: s.unread.filter((v) => v !== id),
    };
  });
  if (wasUnread && state.connection === "connected") {
    void state
      .command(HOST_OPS.sessionMarkRead, { sessionIds: [id] })
      .catch(() => {});
  }
  notifyEvictedViews(evictedIds);
  const view = state.views[id];
  if (open && (state.selected !== id || !view)) {
    void openSession(id).catch(state.report);
  }
}

export function consumeFrameForTest(frame: Frame) {
  applyHostFrame(useAgentStore, frame);
}

/** Disconnect the desktop WS client and release cached session state (used by `bot-float` on collapse). */
export function disconnectDesktop() {
  stopReady?.();
  stopReady = null;
  desktopInit = null;
  agentClient.disconnect();
  useAgentStore.setState({
    connection: "disconnected",
    workspaces: [],
    sessions: {},
    views: {},
    unread: [],
    needsAttentionCount: 0,
  });
}

export async function withInflightPrompt<T>(
  sessionId: string | undefined,
  operation: string,
  run: () => Promise<T>,
): Promise<T> {
  return runWithInflightPrompt(useAgentStore, sessionId, operation, run);
}

function establish(options: ConnectionOptions, mobile: boolean) {
  useAgentStore.setState({ mobile, error: "" });
  stopReady?.();
  setSessionResyncHandler((sessionId) => {
    const state = useAgentStore.getState();
    if (state.selected === sessionId || state.slots.includes(sessionId)) {
      void openSession(sessionId).catch(state.report);
    }
  });
  let initialReady = true;
  stopReady = agentClient.onReady(() => {
    const state = useAgentStore.getState();
    if (state.selected) void openSession(state.selected).catch(state.report);
    for (const id of new Set(state.slots)) {
      if (!id || id === state.selected || !state.sessions[id]) continue;
      void openSession(id).catch(state.report);
    }
    void agentClient
      .request<OrchestrationSettings>(HOST_OPS.hostOrchestrationGet)
      .then((orchestrationSettings) => {
        if (orchestrationSettings) {
          useAgentStore.setState({ orchestrationSettings });
        }
      })
      .catch(() => {});
    void agentClient
      .request<string[] | null>(HOST_OPS.hostQuickHarnessesGet)
      .then((quickHarnesses) => {
        if (Array.isArray(quickHarnesses)) {
          useAgentStore.setState({ quickHarnesses });
        }
      })
      .catch(state.report);
    void agentClient
      .request<Record<string, string[]> | null>("host.project_harnesses.get")
      .then(async (projectHarnesses) => {
        if (projectHarnesses === null && !mobile) {
          const legacy = readStored<Record<string, string[]>>(
            STORAGE_KEYS.agentProjectHarnesses,
            {},
          );
          const available = new Set(state.harnesses.map((item) => item.id));
          for (const workspace of state.workspaces) {
            if (!Array.isArray(legacy[workspace.id])) continue;
            const harnessIds = legacy[workspace.id].filter((id) =>
              available.has(id),
            );
            await agentClient.request(HOST_OPS.hostProjectHarnessesSet, {
              workspaceId: workspace.id,
              harnessIds,
            });
          }
          projectHarnesses = await agentClient.request<Record<
            string,
            string[]
          > | null>("host.project_harnesses.get");
        }
        useAgentStore.setState({ projectHarnesses: projectHarnesses ?? {} });
      })
      .catch(state.report);
    if (initialReady && !mobile) {
      for (const summary of Object.values(state.sessions)) {
        if (!summary.temporary || state.slots.includes(summary.id)) continue;
        void agentClient
          .request<SessionView>(HOST_OPS.sessionOpen, {}, summary.id)
          .then((view) => {
            storeView(view);
            discardEmptySession(summary.id, useAgentStore.getState().slots);
          })
          .catch(state.report);
      }
    }
    initialReady = false;
  });
  agentClient.connect(
    options,
    (frame) => applyHostFrame(useAgentStore, frame),
    (connection, error) =>
      useAgentStore.setState({
        connection,
        ...(error ? { error } : connection === "connected" ? { error: "" } : {}),
      }),
  );
}

export const useAgentStore = create<AgentState>((set, get) => ({
  connection: "disconnected",
  error: "",
  serverId: null,
  mobile: false,
  workspaces: [],
  sessions: {},
  views: {},
  harnesses: [],
  selected: null,
  workspaceId: null,
  harnessId: "pi",
  slots: [null],
  activeViewport: 0,
  opened: [],
  drafts: readStored<Record<string, Draft>>(STORAGE_KEYS.agentDrafts, {}),
  quotesBySession: {},
  addQuote: (sessionId, text, entryId) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const id =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `q-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    set((s) => {
      const current = s.quotesBySession[sessionId] ?? [];
      return {
        quotesBySession: {
          ...s.quotesBySession,
          [sessionId]: [...current, { id, text: trimmed, entryId }],
        },
      };
    });
  },
  removeQuote: (sessionId, quoteId) =>
    set((s) => {
      const current = s.quotesBySession[sessionId];
      if (!current) return s;
      const next = current.filter((q) => q.id !== quoteId);
      const map = { ...s.quotesBySession };
      if (next.length > 0) map[sessionId] = next;
      else delete map[sessionId];
      return { quotesBySession: map };
    }),
  clearQuotes: (sessionId) =>
    set((s) => {
      if (!(sessionId in s.quotesBySession)) return s;
      const map = { ...s.quotesBySession };
      delete map[sessionId];
      return { quotesBySession: map };
    }),
  openInSideSlot: (parentId, childView) => {
    const summary = toSessionSummary(childView);
    set((s) => ({
      sessions: { ...s.sessions, [childView.id]: summary },
      views: { ...s.views, [childView.id]: childView },
    }));
    const state = get();
    const current = state.slots.length ? [...state.slots] : [parentId];
    let nextSlots: Array<string | null>;
    if (current.length === 1) {
      nextSlots = [current[0] ?? parentId, childView.id];
    } else {
      const emptyIdx = current.indexOf(null);
      if (emptyIdx >= 0) {
        nextSlots = [...current];
        nextSlots[emptyIdx] = childView.id;
      } else {
        const reusableTmpIdx = current.findIndex(
          (sid) =>
            sid && sid !== parentId && Boolean(state.sessions[sid]?.tmpFork),
        );
        if (reusableTmpIdx >= 0) {
          nextSlots = [...current];
          nextSlots[reusableTmpIdx] = childView.id;
        } else if (current.length < MAX_AGENT_VIEWPORTS) {
          nextSlots = [...current, childView.id];
        } else {
          let replaceIdx = current.length - 1;
          for (let i = current.length - 1; i >= 0; i--) {
            if (current[i] !== parentId) {
              replaceIdx = i;
              break;
            }
          }
          nextSlots = [...current];
          nextSlots[replaceIdx] = childView.id;
        }
      }
    }
    get().setSlots(nextSlots);
    focusAgentSession(childView.id);
  },
  sendRevisions: {},
  inflightPrompts: {},
  browserEnabled: readLocal(STORAGE_KEYS.agentBrowserEnabled) === "1",
  setBrowserEnabled: (enabled) => {
    saveLocal(STORAGE_KEYS.agentBrowserEnabled, enabled ? "1" : "0");
    set({ browserEnabled: enabled });
    if (!enabled) {
      const { drafts, setDraft } = get();
      for (const [id, draft] of Object.entries(drafts)) {
        if (draft.browser) setDraft(id, { browser: undefined });
      }
    }
  },
  orchestrationSettings: {
    enabled: false,
    maxConcurrent: 4,
    maxPerParent: 30,
    idleTtlSecs: 180,
    maxDepth: 2,
    workspaceSessionRead: false,
    workspaceSessionManage: false,
    allowSubagentBrowser: false,
    allowCrossWorkspaceMail: false,
  },
  setOrchestrationSettings: async (next) => {
    const merged = { ...get().orchestrationSettings, ...next };
    const saved = await agentClient.request<OrchestrationSettings>(
      HOST_OPS.hostOrchestrationSet,
      merged,
    );
    set({ orchestrationSettings: saved });
  },
  promoteSubagent: async (id) => {
    await get().command(HOST_OPS.sessionPromote, {}, id);
  },
  quickHarnesses: ["pi", "acp:codex", "acp:antigravity"],
  projectHarnesses: {},
  unread: [],
  needsAttentionCount: 0,
  attentionPrefs: { level: "all", digestMinutes: 0 },
  initDesktop: () => {
    if (desktopInit) return desktopInit;
    desktopInit = (async () => {
      const { agentHostBootstrap } = await import("@/shared/ipc");
      const connection = await agentHostBootstrap<ConnectionOptions>();
      establish(connection, false);
    })().catch((error) => {
      desktopInit = null;
      get().report(error);
      throw error;
    });
    return desktopInit;
  },
  connectRemote: (options) => establish(options, true),
  select: async (id, viewport) => {
    const state = get();
    const existing = state.slots.indexOf(id);
    const empty = state.slots.indexOf(null);
    const activeEmpty =
      state.selected === null && state.slots[state.activeViewport] === null
        ? state.activeViewport
        : -1;
    let slots = [...state.slots];
    let index =
      viewport ??
      (existing >= 0
        ? existing
        : activeEmpty >= 0
          ? activeEmpty
          : empty >= 0
            ? empty
            : slots.length > 1
              ? -1
              : 0);
    if (
      viewport === undefined &&
      index < 0 &&
      slots.length < MAX_AGENT_VIEWPORTS
    ) {
      index = slots.length;
      slots = [...slots, null];
    }
    if (index < 0 || index >= slots.length) {
      notifyAgent(
        `最多支持 ${MAX_AGENT_VIEWPORTS} 个视口，请拖拽线程到目标视口替换或先清空一个视口`,
        "info",
      );
      return;
    }
    const previous = slots.indexOf(id);
    if (previous >= 0 && previous !== index)
      [slots[index], slots[previous]] = [slots[previous], slots[index]];
    else slots[index] = id;
    touchWarmView(id);
    let evictedIds: string[] = [];
    set((s) => {
      const pruned = pruneViewsMap(
        s.views,
        slots,
        id,
        s.inflightPrompts,
        s.views,
      );
      evictedIds = pruned.evictedIds;
      return {
        slots,
        activeViewport: index,
        opened: syncOpened(slots, id),
        views: pruned.views,
      };
    });
    notifyEvictedViews(evictedIds);
    if (state.selected !== id) discardEmptySession(state.selected, slots);
    saveLocal(STORAGE_KEYS.agentSlots, JSON.stringify(slots));
    focusAgentSession(id, false);
    await openSession(id);
    const current = get();
    if (current.selected !== id) discardEmptySession(id, current.slots);
  },
  createSession: async (workspaceId, harnessId) => {
    const state = get();
    if (!canAcceptViewportSlot(state.slots)) {
      notifyAgent(
        `最多支持 ${MAX_AGENT_VIEWPORTS} 个视口，请先清空或关闭一个视口后再新建`,
        "info",
      );
      return;
    }
    const targetWorkspace = workspaceId ?? state.workspaceId;
    if (!targetWorkspace) {
      notifyAgent("请先选择工作目录", "warning");
      return;
    }
    const targetHarness = harnessId ?? state.harnessId;
    const view = await agentClient.request<SessionView>(HOST_OPS.sessionCreate, {
      workspaceId: targetWorkspace,
      harnessId: targetHarness,
      connect: false,
      autoConnect: true,
    });
    storeView(view);
    await get().select(view.id);
  },
  createChatSession: async (harnessId) => {
    const state = get();
    if (!canAcceptViewportSlot(state.slots)) {
      notifyAgent(
        `最多支持 ${MAX_AGENT_VIEWPORTS} 个视口，请先清空或关闭一个视口后再新建`,
        "info",
      );
      return;
    }
    const targetHarness = harnessId ?? state.harnessId;
    const view = await agentClient.request<SessionView>(HOST_OPS.sessionCreate, {
      kind: "chat",
      harnessId: targetHarness,
      connect: false,
      autoConnect: true,
    });
    set((current) => ({
      workspaces: current.workspaces.some((w) => w.id === view.workspaceId)
        ? current.workspaces
        : [
            ...current.workspaces,
            {
              id: view.workspaceId,
              cwd: "",
              title: "聊天",
              manual: true,
              kind: "chat",
            },
          ],
    }));
    storeView(view);
    await get().select(view.id);
  },
  setQuickHarnesses: async (harnessIds) => {
    await get().command(HOST_OPS.hostQuickHarnessesSet, { harnessIds });
    set({ quickHarnesses: harnessIds });
  },
  setProjectHarnesses: async (workspaceId, harnessIds) => {
    await get().command(HOST_OPS.hostProjectHarnessesSet, {
      workspaceId,
      harnessIds,
    });
    set((state) => ({
      projectHarnesses: {
        ...state.projectHarnesses,
        [workspaceId]: harnessIds,
      },
    }));
  },
  addWorkspace: async (cwd) => {
    if (!get().mobile && get().connection !== "connected") {
      await get().initDesktop();
    }
    const workspace = await agentClient.request<Workspace>(HOST_OPS.workspaceAdd, {
      cwd,
    });
    set((state) => ({
      workspaceId: workspace.id,
      workspaces: [
        ...state.workspaces.filter((w) => w.id !== workspace.id),
        workspace,
      ],
    }));
    return workspace;
  },
  setWorkspace: (id) => set({ workspaceId: id }),
  setHarness: (id) => set({ harnessId: id }),
  setDraft: (id, draft) =>
    set((s) => {
      const drafts = {
        ...s.drafts,
        [id]: {
          ...(s.drafts[id] ?? { text: "", images: [], files: [] }),
          ...draft,
        },
      };
      scheduleSaveDrafts(drafts);
      return { drafts };
    }),
  bumpSend: (id) =>
    set((s) => ({
      sendRevisions: {
        ...s.sendRevisions,
        [id]: (s.sendRevisions[id] ?? 0) + 1,
      },
    })),
  setSlots: (slots) => {
    const nextSlots = slots.length ? slots : [null];
    const previous = get();
    for (const id of previous.slots) discardEmptySession(id, nextSlots);
    saveLocal(STORAGE_KEYS.agentSlots, JSON.stringify(nextSlots));
    let evictedIds: string[] = [];
    set((s) => {
      const nextSelected =
        s.selected && nextSlots.includes(s.selected)
          ? s.selected
          : s.selected === null && nextSlots.includes(null)
            ? null
            : (nextSlots.find(Boolean) ?? null);
      const emptyIndex =
        nextSlots[s.activeViewport] === null
          ? s.activeViewport
          : nextSlots.indexOf(null);
      if (nextSelected) saveLocal(STORAGE_KEYS.agentSelected, nextSelected);
      else removeKey(STORAGE_KEYS.agentSelected);
      const pruned = pruneViewsMap(
        s.views,
        nextSlots,
        nextSelected,
        s.inflightPrompts,
        s.views,
      );
      evictedIds = pruned.evictedIds;
      return {
        slots: nextSlots,
        opened: syncOpened(nextSlots, nextSelected),
        views: pruned.views,
        selected: nextSelected,
        activeViewport: nextSelected
          ? nextSlots.indexOf(nextSelected)
          : Math.max(0, emptyIndex),
      };
    });
    notifyEvictedViews(evictedIds);
  },
  focusViewport: (index) => {
    const state = get();
    if (index < 0 || index >= state.slots.length) return;
    const id = state.slots[index];
    if (id) focusAgentSession(id);
    else {
      discardEmptySession(state.selected, state.slots);
      removeKey(STORAGE_KEYS.agentSelected);
      set({ selected: null, activeViewport: index });
    }
  },
  command: async <T>(
    operation: HostOperation,
    payload: unknown = {},
    id?: string,
  ) => {
    const session = id ? get().views[id] : undefined;
    if (
      id &&
      (operation === HOST_OPS.sessionPrompt ||
        operation === HOST_OPS.sessionQueueSteer)
    ) {
      get().bumpSend(id);
    }
    const result = await withInflightPrompt(id, operation, () =>
      agentClient.request<T>(operation, payload, id, session?.instanceId),
    );
    if (
      [
        "session.connect",
        "session.history",
        "session.open",
        "session.models.refresh",
      ].includes(operation) &&
      id
    ) {
      const view = result as SessionView;
      if (view?.id) storeView(view);
    }
    return result;
  },
  report: (error, level?: AgentNoticeLevel) => {
    const message = error instanceof Error ? error.message : String(error);
    notifyAgent(message, level ?? classifyAgentNotice(message));
  },
}));

onAgentForegroundGained(() => {
  const state = useAgentStore.getState();
  if (state.mobile || state.unread.length === 0) return;
  const visibleIds = [
    ...(state.selected ? [state.selected] : []),
    ...state.slots.filter((id): id is string => !!id),
  ];
  markSessionsRead(useAgentStore, visibleIds);
});

onHostEvent("agent.focusSession", ({ cwd, sessionId }) => {
  const store = useAgentStore.getState();
  void store
    .addWorkspace(cwd)
    .then(() => store.select(sessionId))
    .catch(store.report);
});
