import {
  STORAGE_KEYS,
  readNullableString,
  removeKey,
  writeString,
} from "@/lib/clientStorage";
import { toast } from "sonner";
import { create } from "zustand";
import {
  agentClient,
  type AgentImage,
  type AgentMessage,
  type ConnectionOptions,
  emitHostEvent,
  type Frame,
  type Harness,
  HOST_OPS,
  type HostOperation,
  type HostSnapshot,
  isBusy,
  isChatWorkspace,
  onHostEvent,
  type PiPathAttachment,
  type SessionSummary,
  type SessionView,
  type Workspace,
} from "@/shared/host-rpc";
import {
  clearUnreadIds,
  markTaskRead,
  markUnreadTask,
} from "./reminders/unreadTasks";
import { playAgentSoundIfEnabled } from "./reminders/sound";
import {
  isSessionVisibleOnDesktop,
  onAgentForegroundGained,
} from "./reminders/visibility";

export type Draft = {
  text: string;
  images: AgentImage[];
  files?: PiPathAttachment[];
  localCommand?: "compact" | "fork" | null;
};
type State = {
  connection: string;
  error: string;
  serverId: string | null;
  mobile: boolean;
  workspaces: Workspace[];
  sessions: Record<string, SessionSummary>;
  views: Record<string, SessionView>;
  harnesses: Harness[];
  selected: string | null;
  workspaceId: string | null;
  harnessId: string;
  slots: Array<string | null>;
  activeViewport: number;
  opened: string[];
  drafts: Record<string, Draft>;
  sendRevisions: Record<string, number>;
  inflightPrompts: Record<string, number>;
  temporarySessions: string[];
  quickHarnesses: string[];
  projectHarnesses: Record<string, string[]>;
  unread: string[];
  initDesktop: () => Promise<void>;
  connectRemote: (options: ConnectionOptions) => void;
  select: (id: string, viewport?: number) => Promise<void>;
  createSession: (workspaceId?: string, harnessId?: string) => Promise<void>;
  createChatSession: (harnessId?: string) => Promise<void>;
  setQuickHarnesses: (harnessIds: string[]) => Promise<void>;
  setProjectHarnesses: (
    workspaceId: string,
    harnessIds: string[],
  ) => Promise<void>;
  addWorkspace: (cwd: string) => Promise<Workspace>;
  setWorkspace: (id: string) => void;
  setHarness: (id: string) => void;
  setDraft: (id: string, draft: Partial<Draft>) => void;
  bumpSend: (id: string) => void;
  setSlots: (slots: Array<string | null>) => void;
  focusViewport: (index: number) => void;
  command: <T = unknown>(
    operation: HostOperation,
    payload?: unknown,
    id?: string,
  ) => Promise<T>;
  report: (error: unknown, level?: AgentNoticeLevel) => void;
};
export const MAX_AGENT_VIEWPORTS = 6;
export const MAX_WARM_BG_VIEWS = 2;

const warmViewOrder: string[] = [];

function touchWarmView(id: string) {
  const index = warmViewOrder.indexOf(id);
  if (index >= 0) warmViewOrder.splice(index, 1);
  warmViewOrder.push(id);
}

function syncOpened(
  slots: Array<string | null>,
  selected: string | null,
): string[] {
  const result: string[] = [];
  for (const id of slots) {
    if (id && !result.includes(id)) result.push(id);
  }
  if (selected && !result.includes(selected)) result.push(selected);
  return result;
}

export function toSessionSummary(
  value: SessionSummary | SessionView,
): SessionSummary {
  return {
    id: value.id,
    workspaceId: value.workspaceId,
    harnessId: value.harnessId,
    title: value.title,
    updatedAt: value.updatedAt,
    archived: value.archived,
    pinned: value.pinned,
    readOnly: value.readOnly,
    imported: value.imported,
    instanceId: value.instanceId,
    ...(value.revision !== undefined ? { revision: value.revision } : {}),
    state: value.state,
    ...(value.error !== undefined ? { error: value.error } : {}),
    ...(value.preview !== undefined ? { preview: value.preview } : {}),
  };
}

function isProtectedView(
  id: string,
  view: SessionView,
  slots: Array<string | null>,
  selected: string | null,
  inflightPrompts: Record<string, number>,
): boolean {
  return (
    selected === id ||
    slots.includes(id) ||
    isBusy(view) ||
    (view.pendingRequests?.length ?? 0) > 0 ||
    (inflightPrompts[id] ?? 0) > 0
  );
}

function pruneViewsMap(
  views: Record<string, SessionView>,
  slots: Array<string | null>,
  selected: string | null,
  inflightPrompts: Record<string, number>,
  previousViews?: Record<string, SessionView>,
): { views: Record<string, SessionView>; evictedIds: string[] } {
  const nextViews: Record<string, SessionView> = {};
  const bgIdleIds: string[] = [];
  for (const [id, view] of Object.entries(views)) {
    if (isProtectedView(id, view, slots, selected, inflightPrompts)) {
      nextViews[id] = view;
    } else {
      bgIdleIds.push(id);
    }
  }
  if (bgIdleIds.length > MAX_WARM_BG_VIEWS) {
    const orderMap = new Map(warmViewOrder.map((id, index) => [id, index]));
    bgIdleIds.sort(
      (a, b) => (orderMap.get(a) ?? -1) - (orderMap.get(b) ?? -1),
    );
    const keepStart = bgIdleIds.length - MAX_WARM_BG_VIEWS;
    for (let i = keepStart; i < bgIdleIds.length; i += 1) {
      const id = bgIdleIds[i];
      nextViews[id] = views[id];
    }
  } else {
    for (const id of bgIdleIds) {
      nextViews[id] = views[id];
    }
  }
  const source = previousViews ?? views;
  const evictedIds = Object.keys(source).filter((id) => !(id in nextViews));
  for (const id of evictedIds) {
    const index = warmViewOrder.indexOf(id);
    if (index >= 0) warmViewOrder.splice(index, 1);
  }
  return { views: nextViews, evictedIds };
}

function notifyEvictedViews(evictedIds: string[]) {
  if (evictedIds.length > 0) {
    emitHostEvent("views.evicted", { sessionIds: evictedIds });
  }
}

export type AgentNoticeLevel = "info" | "warning" | "error";

export function notifyAgent(message: string, level: AgentNoticeLevel = "info") {
  const text = message.trim();
  if (!text) return;
  if (level === "info") {
    toast.info(text, { duration: 3000 });
  } else if (level === "warning") {
    toast.warning(text, { duration: 4000 });
  } else {
    toast.error(text, { duration: 5000 });
  }
}

function classifyAgentNotice(text: string): AgentNoticeLevel {
  if (
    /最多支持\s*\d+\s*个视口|视口已满|已自动新增视口|已复制|已归档|已恢复|分叉命令不接受参数/.test(
      text,
    )
  ) {
    return "info";
  }
  if (
    /请先选择|请先等待|只读|不支持|无法|尚未|未安装|未配置|不能为空|待确认|正在运行/.test(
      text,
    )
  ) {
    return "warning";
  }
  return "error";
}

export function canAcceptViewportSlot(slots: Array<string | null>): boolean {
  return (
    slots.length <= 1 ||
    slots.includes(null) ||
    slots.length < MAX_AGENT_VIEWPORTS
  );
}

let desktopInit: Promise<void> | null = null;
let stopReady: (() => void) | null = null;
const readLocal = (key: string) => readNullableString(key);
const saveLocal = (key: string, value: string) => writeString(key, value);

const DRAFT_SAVE_DEBOUNCE_MS = 300;
let draftSaveTimer: ReturnType<typeof setTimeout> | null = null;
let pendingDrafts: Record<string, Draft> | null = null;
let draftFlushRegistered = false;

function serializeDraftsForStorage(drafts: Record<string, Draft>): string {
  const sanitized: Record<string, Draft> = {};
  for (const [id, draft] of Object.entries(drafts)) {
    const files = draft.files ?? [];
    if (!draft.text && files.length === 0) continue;
    // Strip binary/base64 images from localStorage to avoid main-thread stalls & quota exhaustion.
    sanitized[id] = { text: draft.text, images: [], files };
  }
  return JSON.stringify(sanitized);
}

export function flushPendingDraftSave(): void {
  if (draftSaveTimer !== null) {
    clearTimeout(draftSaveTimer);
    draftSaveTimer = null;
  }
  if (pendingDrafts !== null) {
    saveLocal("codev.agent.drafts", serializeDraftsForStorage(pendingDrafts));
    pendingDrafts = null;
  }
}

function scheduleSaveDrafts(drafts: Record<string, Draft>): void {
  pendingDrafts = drafts;
  if (!draftFlushRegistered && typeof window !== "undefined") {
    draftFlushRegistered = true;
    window.addEventListener("beforeunload", flushPendingDraftSave);
    window.addEventListener("pagehide", flushPendingDraftSave);
  }
  if (draftSaveTimer !== null) clearTimeout(draftSaveTimer);
  draftSaveTimer = setTimeout(flushPendingDraftSave, DRAFT_SAVE_DEBOUNCE_MS);
}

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
  if (
    !state.temporarySessions.includes(id) ||
    state.mobile ||
    draft?.text.trim() ||
    draft?.images.length ||
    draft?.files?.length ||
    view?.messages.some((message) => message.role === "user") ||
    isBusy(view)
  )
    return;
  void state
    .command("session.discard_empty", {}, id)
    .then(() => {
      const current = useAgentStore.getState();
      const temporarySessions = current.temporarySessions.filter(
        (item) => item !== id,
      );
      saveLocal(
        "codev.agent.temporarySessions",
        JSON.stringify(temporarySessions),
      );
      useAgentStore.setState({ temporarySessions });
    })
    .catch(state.report);
}

export function shareMessage(
  previous: AgentMessage | undefined,
  next: AgentMessage,
): AgentMessage {
  return previous &&
    previous.text === next.text &&
    previous.thinking === next.thinking &&
    previous.status === next.status &&
    previous.streaming === next.streaming &&
    previous.toolName === next.toolName &&
    previous.toolKind === next.toolKind &&
    previous.isError === next.isError &&
    previous.sourceEventId === next.sourceEventId &&
    previous.kind === next.kind &&
    JSON.stringify(previous.arguments) === JSON.stringify(next.arguments) &&
    JSON.stringify(previous.diff) === JSON.stringify(next.diff) &&
    JSON.stringify(previous.locations) === JSON.stringify(next.locations) &&
    JSON.stringify(previous.images) === JSON.stringify(next.images)
    ? previous
    : next;
}
export function mergeView(
  previous: SessionView | undefined,
  incoming: SessionView,
): SessionView {
  if (!previous) return incoming;
  const old = new Map(previous.messages.map((m) => [m.id, m]));
  if (
    previous.instanceId === incoming.instanceId &&
    (previous.revision ?? 0) > (incoming.revision ?? 0)
  ) {
    const fill = new Map(incoming.messages.map((m) => [m.id, m]));
    return {
      ...previous,
      messages: (previous._messageOrder ?? previous.messages.map((m) => m.id))
        .map((id) => old.get(id) ?? fill.get(id))
        .filter((m): m is AgentMessage => !!m),
    };
  }
  return {
    ...incoming,
    messages: incoming.messages.map((m) => shareMessage(old.get(m.id), m)),
  };
}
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
const connectingSessions = new Set<string>();

function connectNewAcpSession(id: string) {
  const serverId = useAgentStore.getState().serverId;
  const key = `${serverId}:${id}`;
  if (connectingSessions.has(key)) return;
  connectingSessions.add(key);
  void agentClient
    .request<SessionView>("session.connect", {}, id)
    .then((connectedView) => {
      if (useAgentStore.getState().serverId === serverId) {
        storeView(connectedView);
        discardEmptySession(id, useAgentStore.getState().slots);
      }
    })
    .catch((error) => {
      const current = useAgentStore.getState();
      const existing = current.views[id];
      if (
        current.serverId !== serverId ||
        !existing ||
        existing.state === "idle"
      )
        return;
      const message = error instanceof Error ? error.message : String(error);
      useAgentStore.setState({
        views: {
          ...current.views,
          [id]: { ...existing, error: existing.error || message },
        },
      });
    })
    .finally(() => connectingSessions.delete(key));
}

function readSessionHistory(id: string) {
  void agentClient.request("session.history", {}, id).catch((error) => {
    const selected = useAgentStore.getState();
    if (selected.views[id]?.harnessId === "pi-rust") {
      const message = error instanceof Error ? error.message : String(error);
      useAgentStore.setState((state) => {
        const view = state.views[id];
        return view?.harnessId === "pi-rust"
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
      "session.open",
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
    if (view.harnessId === "pi-rust") {
      if (state.mobile) return false;
      const connected = await state.command<SessionView>(
        "session.connect",
        {},
        id,
      );
      return connected.capabilities.supportsImages;
    }
    const harness = state.harnesses.find((h) => h.id === view.harnessId);
    if (
      harness?.capabilities.supportsImages ||
      view.harnessId === "acp:antigravity" ||
      view.harnessId === "acp:codex" ||
      view.harnessId === "pi"
    ) {
      return true;
    }
  }
  return false;
}

export function focusAgentSession(id: string, open = true) {
  const state = useAgentStore.getState();
  touchWarmView(id);
  markTaskRead(`agent:${id}`);
  saveLocal("codev.agent.selected", id);
  const sessionWsId = state.sessions[id]?.workspaceId;
  const sessionWs = state.workspaces.find((w) => w.id === sessionWsId);
  let evictedIds: string[] = [];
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
  notifyEvictedViews(evictedIds);
  const view = state.views[id];
  if (open && (state.selected !== id || !view)) {
    void openSession(id).catch(state.report);
  }
}
function markSessionsRead(sessionIds: string[]) {
  const unique = Array.from(new Set(sessionIds.filter(Boolean)));
  if (unique.length === 0) return;
  clearUnreadIds(unique.map((id) => `agent:${id}`));
  const current = useAgentStore.getState();
  if (!unique.some((id) => current.unread.includes(id))) return;
  const readSet = new Set(unique);
  useAgentStore.setState((s) => ({
    unread: s.unread.filter((id) => !readSet.has(id)),
  }));
}

onAgentForegroundGained(() => {
  const state = useAgentStore.getState();
  if (state.mobile || state.unread.length === 0) return;
  const visibleIds = [
    ...(state.selected ? [state.selected] : []),
    ...state.slots.filter((id): id is string => !!id),
  ];
  markSessionsRead(visibleIds);
});

export function consumeFrameForTest(frame: Frame) {
  consume(frame);
}
function restore(snapshot: HostSnapshot) {
  const previous = useAgentStore.getState();
  const sessions = Object.fromEntries(
    snapshot.sessions.map((session) => [
      session.id,
      toSessionSummary(session),
    ]),
  );
  const sameHost = previous.serverId === snapshot.serverId;
  if (!sameHost) warmViewOrder.length = 0;
  const survivingViews = Object.fromEntries(
    Object.entries(previous.views).filter(
      ([id, view]) => sameHost && sessions[id]?.instanceId === view.instanceId,
    ),
  );
  const saved = readLocal("codev.agent.selected");
  const preferred =
    previous.selected && sessions[previous.selected]
      ? previous.selected
      : saved && sessions[saved]
        ? saved
        : null;
  let savedSlots: Array<string | null> | null = null;
  if (!previous.slots.some(Boolean)) {
    try {
      const raw = readLocal("codev.agent.slots");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length) {
          savedSlots = parsed
            .slice(0, 6)
            .map((id) => (typeof id === "string" && sessions[id] ? id : null));
        }
      }
    } catch {
      savedSlots = null;
    }
  }
  const baseSlots = (savedSlots ?? previous.slots).map((id) =>
    id && sessions[id] ? id : null,
  );
  const nextSlots = baseSlots.length ? baseSlots : [null];
  if (preferred && !nextSlots.some(Boolean) && nextSlots.length === 1)
    nextSlots[0] = preferred;
  const preserveEmptyFocus =
    sameHost &&
    previous.selected === null &&
    nextSlots[previous.activeViewport] === null;
  const selected = preserveEmptyFocus
    ? null
    : preferred && nextSlots.includes(preferred)
      ? preferred
      : (nextSlots.find(Boolean) ?? null);
  const nextOpened = syncOpened(nextSlots, selected);
  for (const id of nextOpened) {
    if (survivingViews[id]) touchWarmView(id);
  }
  const { views, evictedIds } = pruneViewsMap(
    survivingViews,
    nextSlots,
    selected,
    previous.inflightPrompts,
    previous.views,
  );
  const regularWorkspaces = snapshot.workspaces.filter(
    (w) => !isChatWorkspace(w),
  );
  const selectedWs = selected
    ? snapshot.workspaces.find((w) => w.id === sessions[selected]?.workspaceId)
    : undefined;
  const workspaceId =
    previous.workspaceId &&
    regularWorkspaces.some((w) => w.id === previous.workspaceId)
      ? previous.workspaceId
      : selectedWs && !isChatWorkspace(selectedWs)
        ? selectedWs.id
        : (regularWorkspaces[0]?.id ?? null);
  const nextUnread = previous.unread.filter(
    (id) => sessions[id] && !sessions[id].archived && !isBusy(sessions[id]),
  );
  const removedUnread = previous.unread.filter(
    (id) => !nextUnread.includes(id),
  );
  if (removedUnread.length > 0) {
    clearUnreadIds(removedUnread.map((id) => `agent:${id}`));
  }
  useAgentStore.setState({
    serverId: snapshot.serverId,
    workspaces: snapshot.workspaces,
    sessions,
    views,
    harnesses: snapshot.harnesses,
    selected,
    workspaceId,
    slots: nextSlots,
    activeViewport: preserveEmptyFocus
      ? previous.activeViewport
      : Math.max(0, nextSlots.indexOf(selected)),
    opened: nextOpened,
    unread: nextUnread,
  });
  notifyEvictedViews(evictedIds);
  if (snapshot.vcsSnapshots?.length || snapshot.forgeInboxes?.length) {
    emitHostEvent("host.snapshot", {
      vcsSnapshots: snapshot.vcsSnapshots,
      forgeInboxes: snapshot.forgeInboxes,
    });
  }
}
export function syncSummaryIntoView(
  prevView: State["views"][string] | undefined,
  summary: State["sessions"][string],
): State["views"][string] | undefined {
  if (!prevView) return undefined;
  const sameInstance = prevView.instanceId === summary.instanceId;
  if (sameInstance && (prevView.revision ?? 0) > (summary.revision ?? 0)) {
    return prevView;
  }
  return {
    ...prevView,
    ...summary,
    pendingRequests:
      sameInstance && summary.state === "waiting"
        ? prevView.pendingRequests
        : [],
  };
}

export async function withInflightPrompt<T>(
  sessionId: string | undefined,
  operation: string,
  run: () => Promise<T>,
): Promise<T> {
  if (!sessionId || operation !== "session.prompt") return run();
  useAgentStore.setState((s) => ({
    inflightPrompts: {
      ...s.inflightPrompts,
      [sessionId]: (s.inflightPrompts[sessionId] ?? 0) + 1,
    },
  }));
  try {
    return await run();
  } finally {
    let evictedIds: string[] = [];
    useAgentStore.setState((s) => {
      const nextCount = (s.inflightPrompts[sessionId] ?? 1) - 1;
      const next = { ...s.inflightPrompts };
      if (nextCount > 0) next[sessionId] = nextCount;
      else delete next[sessionId];
      const pruned = pruneViewsMap(
        s.views,
        s.slots,
        s.selected,
        next,
        s.views,
      );
      evictedIds = pruned.evictedIds;
      return { inflightPrompts: next, views: pruned.views };
    });
    notifyEvictedViews(evictedIds);
  }
}

function handleSessionReminders(input: {
  previous?: SessionSummary;
  next: SessionSummary;
  prevPendingCount?: number;
  nextPendingCount?: number;
  pendingTitle?: string;
  lastAssistantText?: string;
  lastAssistantId?: string;
  allowVoiceSpeak?: boolean;
}) {
  const { previous, next } = input;
  const state = useAgentStore.getState();

  if (next.archived) {
    markSessionsRead([next.id]);
    return;
  }

  if (isBusy(next) && (!previous || !isBusy(previous))) {
    markSessionsRead([next.id]);
  }

  const completedFromActive =
    !!previous &&
    isBusy(previous) &&
    previous.state !== "compacting" &&
    previous.state !== "stopping" &&
    ((next.state === "idle" && previous.state !== "starting") ||
      next.state === "crashed");

  if (completedFromActive) {
    const failed = next.state === "crashed" || !!next.error;
    const viewedNow =
      !state.mobile &&
      isSessionVisibleOnDesktop(next.id, state.selected, state.slots);

    if (!viewedNow) {
      markUnreadTask(`agent:${next.id}`);
      if (!state.unread.includes(next.id)) {
        useAgentStore.setState((s) =>
          s.unread.includes(next.id)
            ? s
            : { unread: [...s.unread, next.id] },
        );
      }
      if (!state.mobile) {
        playAgentSoundIfEnabled(failed ? "attention" : "finished");
      }
    }

    if (!state.mobile) {
      const workspaceTitle = state.workspaces.find(
        (w) => w.id === next.workspaceId,
      )?.title;
      void import("./notify")
        .then((m) =>
          m.notifyAgentTurnFinished({
            sessionTitle: next.title,
            workspaceTitle,
            failed,
            kind: failed ? "failed" : "finished",
            preview: input.lastAssistantText?.slice(0, 120),
          }),
        )
        .catch(() => undefined);
    }

    if (
      !state.mobile &&
      input.allowVoiceSpeak &&
      !next.error &&
      input.lastAssistantText &&
      input.lastAssistantId
    ) {
      void import("@/modules/voice")
        .then((module) =>
          module.speakFinalIfEnabled(
            input.lastAssistantText as string,
            `${state.serverId}:${next.id}:${input.lastAssistantId}`,
          ),
        )
        .catch((e) => console.warn("Agent 语音输出不可用", e));
    }
    return;
  }

  const enteredWaiting =
    (input.prevPendingCount ?? 0) === 0 && (input.nextPendingCount ?? 0) > 0;
  if (enteredWaiting && !state.mobile) {
    const viewedNow = isSessionVisibleOnDesktop(
      next.id,
      state.selected,
      state.slots,
    );
    if (!viewedNow) {
      playAgentSoundIfEnabled("attention");
    }
    const workspaceTitle = state.workspaces.find(
      (w) => w.id === next.workspaceId,
    )?.title;
    void import("./notify")
      .then((m) =>
        m.notifyAgentTurnFinished({
          sessionTitle: next.title,
          workspaceTitle,
          kind: "waiting",
          preview: input.pendingTitle,
        }),
      )
      .catch(() => undefined);
  }
}

function consume(frame: Frame) {
  if (frame.type === "snapshot" || frame.type === "resync") {
    restore(frame.snapshot);
    return;
  }
  if (frame.type !== "event") return;
  const event = frame.event;
  if (event.kind === "vcs.changed") {
    const snap = (
      event.payload as { snapshot?: import("@/shared/host-rpc").VcsSnapshot }
    )?.snapshot;
    if (snap) {
      emitHostEvent("vcs.changed", { snapshot: snap });
    }
    return;
  }
  if (event.kind === "forge.updated") {
    const inbox = (
      event.payload as {
        inbox?: import("@/shared/host-rpc").ForgeInboxSnapshot;
      }
    )?.inbox;
    if (inbox) {
      emitHostEvent("forge.updated", { inbox });
    }
    return;
  }
  if (event.kind === "host.devices.changed") {
    const devices = event.payload as import("./AgentSettingsPanels").PairedDevices;
    if (Array.isArray(devices?.devices) && Array.isArray(devices?.pending)) {
      emitHostEvent("host.devices.changed", devices);
    }
    return;
  }
  if (event.kind === "host.changed") {
    const value = event.payload as Pick<
      HostSnapshot,
      "workspaces" | "sessions" | "harnesses"
    >;
    const beforeState = useAgentStore.getState();
    const transitions: Array<{
      previous?: SessionSummary;
      next: SessionSummary;
    }> = [];
    let evictedIds: string[] = [];
    useAgentStore.setState((s) => {
      const nextSessions = Object.fromEntries(
        value.sessions.map((v) => {
          const prevSummary = s.sessions[v.id];
          const prevView = s.views[v.id];
          const merged = toSessionSummary(
            prevSummary ? { ...prevSummary, ...v } : v,
          );
          const resolved =
            prevView &&
            prevView.instanceId === v.instanceId &&
            (prevView.revision ?? 0) > (v.revision ?? 0)
              ? {
                  ...merged,
                  state: prevView.state,
                  revision: prevView.revision,
                }
              : merged;
          if (
            prevSummary?.state !== resolved.state ||
            prevSummary?.archived !== resolved.archived
          ) {
            transitions.push({ previous: prevSummary, next: resolved });
          }
          return [v.id, resolved];
        }),
      );
      const removedUnread = s.unread.filter((id) => !nextSessions[id]);
      if (removedUnread.length > 0) {
        clearUnreadIds(removedUnread.map((id) => `agent:${id}`));
      }
      const survivingViews = Object.fromEntries(
        Object.entries(s.views)
          .filter(([id]) => !!nextSessions[id])
          .map(([id, prevView]) => [
            id,
            syncSummaryIntoView(prevView, nextSessions[id]) ?? prevView,
          ]),
      );
      const nextSlots = s.slots.map((id) =>
        id && nextSessions[id] ? id : null,
      );
      const nextSelected =
        s.selected && nextSessions[s.selected] ? s.selected : null;
      const pruned = pruneViewsMap(
        survivingViews,
        nextSlots,
        nextSelected,
        s.inflightPrompts,
        s.views,
      );
      evictedIds = pruned.evictedIds;
      return {
        workspaces: value.workspaces,
        harnesses: value.harnesses,
        sessions: nextSessions,
        views: pruned.views,
        slots: nextSlots,
        opened: syncOpened(nextSlots, nextSelected),
        selected: nextSelected,
        unread: s.unread.filter((id) => !!nextSessions[id]),
        workspaceId:
          s.workspaceId &&
          value.workspaces.some(
            (w) => w.id === s.workspaceId && !isChatWorkspace(w),
          )
            ? s.workspaceId
            : (value.workspaces.find((w) => !isChatWorkspace(w))?.id ?? null),
      };
    });
    for (const item of transitions) {
      handleSessionReminders({
        previous: item.previous,
        next: item.next,
      });
    }
    for (const id of beforeState.unread) {
      if (!useAgentStore.getState().sessions[id]) {
        markTaskRead(`agent:${id}`);
      }
    }
    notifyEvictedViews(evictedIds);
    return;
  }
  if (event.kind !== "session.patch" && event.kind !== "session.summary")
    return;
  const state = useAgentStore.getState();
  let view: SessionView;
  if (event.kind === "session.patch") {
    const patch = event.payload as {
      view: SessionView;
      messageUpserts: AgentMessage[];
      messageOrder: string[];
    };
    const previous = state.views[patch.view.id];
    if (
      previous?.instanceId === patch.view.instanceId &&
      (previous?.revision ?? 0) > (patch.view.revision ?? 0)
    )
      return;
    const messages = new Map(previous?.messages.map((m) => [m.id, m]) ?? []);
    for (const message of patch.messageUpserts)
      messages.set(message.id, shareMessage(messages.get(message.id), message));
    view = {
      ...patch.view,
      _messageOrder: patch.messageOrder,
      messages: patch.messageOrder
        .map((id) => messages.get(id))
        .filter((m): m is AgentMessage => !!m),
    };
  } else view = event.payload as SessionView;
  const previous = state.sessions[view.id];
  const prevView = state.views[view.id];
  const isStaleSummary =
    event.kind === "session.summary" &&
    ((previous &&
      previous.instanceId === view.instanceId &&
      (previous.revision ?? 0) > (view.revision ?? 0)) ||
      (prevView &&
        prevView.instanceId === view.instanceId &&
        (prevView.revision ?? 0) > (view.revision ?? 0)));
  if (isStaleSummary) return;

  const messages = Array.isArray(view.messages)
    ? view.messages
    : (prevView?.messages ?? []);
  const lastAssistant = [...messages]
    .reverse()
    .find((m) => m.role === "assistant" && m.kind === "message" && !!m.text);

  const prevPendingCount = prevView?.pendingRequests?.length ?? 0;
  const nextPendingCount = Array.isArray(view.pendingRequests)
    ? view.pendingRequests.length
    : prevPendingCount;

  handleSessionReminders({
    previous,
    next: view,
    prevPendingCount,
    nextPendingCount,
    pendingTitle: view.pendingRequests?.[0]?.title,
    lastAssistantText: lastAssistant?.text,
    lastAssistantId: lastAssistant?.id,
    allowVoiceSpeak: event.kind === "session.patch",
  });
  let evictedIds: string[] = [];
  useAgentStore.setState((s) => {
    const prevSummary = s.sessions[view.id];
    const prevView = s.views[view.id];
    const nextSummary = toSessionSummary(
      prevSummary ? { ...prevSummary, ...view } : view,
    );
    if (event.kind === "session.patch") {
      touchWarmView(view.id);
      const pruned = pruneViewsMap(
        { ...s.views, [view.id]: view },
        s.slots,
        s.selected,
        s.inflightPrompts,
        s.views,
      );
      evictedIds = pruned.evictedIds;
      return {
        sessions: { ...s.sessions, [view.id]: nextSummary },
        views: pruned.views,
      };
    }
    const syncedView = syncSummaryIntoView(prevView, nextSummary);
    const keepNewerView =
      prevView &&
      syncedView === prevView &&
      prevView.instanceId === nextSummary.instanceId &&
      (prevView.revision ?? 0) > (nextSummary.revision ?? 0);
    const candidateViews = syncedView
      ? { ...s.views, [view.id]: syncedView }
      : s.views;
    if (syncedView) touchWarmView(view.id);
    const pruned = pruneViewsMap(
      candidateViews,
      s.slots,
      s.selected,
      s.inflightPrompts,
      s.views,
    );
    evictedIds = pruned.evictedIds;
    return {
      sessions: {
        ...s.sessions,
        [view.id]: keepNewerView
          ? {
              ...nextSummary,
              state: prevView.state,
              revision: prevView.revision,
            }
          : nextSummary,
      },
      views: pruned.views,
    };
  });
  notifyEvictedViews(evictedIds);
}
function establish(options: ConnectionOptions, mobile: boolean) {
  useAgentStore.setState({ mobile, error: "" });
  stopReady?.();
  let initialReady = true;
  stopReady = agentClient.onReady(() => {
    const state = useAgentStore.getState();
    if (state.selected) void openSession(state.selected).catch(state.report);
    for (const id of new Set(state.slots)) {
      if (!id || id === state.selected || !state.sessions[id]?.instanceId)
        continue;
      void openSession(id).catch(state.report);
    }
    if (!mobile) {
      void agentClient
        .request<string[] | null>("host.quick_harnesses.get")
        .then((quickHarnesses) => {
          if (Array.isArray(quickHarnesses)) {
            useAgentStore.setState({ quickHarnesses });
          }
        })
        .catch(state.report);
      void agentClient
        .request<Record<string, string[]> | null>("host.project_harnesses.get")
        .then(async (projectHarnesses) => {
          if (projectHarnesses === null) {
            const legacy = readStored<Record<string, string[]>>(
              "codev.agent.projectHarnesses",
              {},
            );
            const available = new Set(state.harnesses.map((item) => item.id));
            for (const workspace of state.workspaces) {
              if (!Array.isArray(legacy[workspace.id])) continue;
              const harnessIds = legacy[workspace.id].filter((id) =>
                available.has(id),
              );
              await agentClient.request("host.project_harnesses.set", {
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
    }
    if (initialReady && !mobile) {
      for (const id of state.temporarySessions) {
        if (!state.sessions[id] || state.slots.includes(id)) continue;
        void agentClient
          .request<SessionView>("session.open", {}, id)
          .then((view) => {
            storeView(view);
            discardEmptySession(id, useAgentStore.getState().slots);
          })
          .catch(state.report);
      }
    }
    initialReady = false;
  });
  agentClient.connect(options, consume, (connection, error) =>
    useAgentStore.setState({
      connection,
      ...(error ? { error } : connection === "connected" ? { error: "" } : {}),
    }),
  );
}

export const useAgentStore = create<State>((set, get) => ({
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
  drafts: readStored<Record<string, Draft>>("codev.agent.drafts", {}),
  sendRevisions: {},
  inflightPrompts: {},
  temporarySessions: readStored<string[]>("codev.agent.temporarySessions", []),
  quickHarnesses: ["pi", "acp:codex", "acp:antigravity"],
  projectHarnesses: {},
  unread: [],
  initDesktop: () => {
    if (desktopInit) return desktopInit;
    desktopInit = (async () => {
      const { invoke } = await import("@tauri-apps/api/core");
      const connection = await invoke<ConnectionOptions>(
        "agent_host_bootstrap",
      );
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
    saveLocal("codev.agent.slots", JSON.stringify(slots));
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
    const view = await agentClient.request<SessionView>("session.create", {
      workspaceId: targetWorkspace,
      harnessId: targetHarness,
      connect: false,
    });
    const temporarySessions = [...get().temporarySessions, view.id];
    saveLocal(
      "codev.agent.temporarySessions",
      JSON.stringify(temporarySessions),
    );
    set({ temporarySessions });
    storeView(view);
    await get().select(view.id);
    if (
      (targetHarness === "acp:antigravity" || targetHarness === "acp:codex") &&
      get().selected === view.id &&
      !get().views[view.id]?.instanceId &&
      !view.readOnly
    ) {
      connectNewAcpSession(view.id);
    }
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
    const view = await agentClient.request<SessionView>("session.create", {
      kind: "chat",
      harnessId: targetHarness,
      connect: false,
    });
    const temporarySessions = [...get().temporarySessions, view.id];
    saveLocal(
      "codev.agent.temporarySessions",
      JSON.stringify(temporarySessions),
    );
    set((current) => ({
      temporarySessions,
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
    if (
      (targetHarness === "acp:antigravity" || targetHarness === "acp:codex") &&
      get().selected === view.id &&
      !get().views[view.id]?.instanceId &&
      !view.readOnly
    ) {
      connectNewAcpSession(view.id);
    }
  },
  setQuickHarnesses: async (harnessIds) => {
    await get().command(HOST_OPS.hostQuickHarnessesSet, { harnessIds });
    set({ quickHarnesses: harnessIds });
  },
  setProjectHarnesses: async (workspaceId, harnessIds) => {
    await get().command("host.project_harnesses.set", {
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
    const workspace = await agentClient.request<Workspace>("workspace.add", {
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
    saveLocal("codev.agent.slots", JSON.stringify(nextSlots));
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
  command: async <T>(operation: HostOperation, payload: unknown = {}, id?: string) => {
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
      operation === "session.prompt" &&
      id &&
      get().temporarySessions.includes(id)
    ) {
      const temporarySessions = get().temporarySessions.filter(
        (item) => item !== id,
      );
      saveLocal(
        "codev.agent.temporarySessions",
        JSON.stringify(temporarySessions),
      );
      set({ temporarySessions });
    }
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

onHostEvent("agent.focusSession", ({ cwd, sessionId }) => {
  const store = useAgentStore.getState();
  void store
    .addWorkspace(cwd)
    .then(() => store.select(sessionId))
    .catch(store.report);
});
