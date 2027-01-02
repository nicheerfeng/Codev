import type { StoreApi } from "zustand";
import { readNullableString, STORAGE_KEYS } from "@/lib/clientStorage";
import {
  type AgentMessage,
  emitHostEvent,
  type ForgeInboxSnapshot,
  type Frame,
  type HostSnapshot,
  isBusy,
  isChatWorkspace,
  type SessionSummary,
  type SessionView,
  type VcsSnapshot,
} from "@/shared/host-rpc";
import type { PairedDevices } from "../AgentSettingsPanels";
import { clearUnreadIds, markTaskRead } from "../reminders/unreadTasks";
import { handleSessionReminders } from "./reminders";
import type { AgentState } from "./types";
import {
  notifyEvictedViews,
  pruneViewsMap,
  resetWarmViewOrder,
  syncOpened,
  touchWarmView,
} from "./viewportLayout";

let sessionResyncHandler: ((sessionId: string) => void) | null = null;
const resyncInflight = new Set<string>();

export function setSessionResyncHandler(
  handler: ((sessionId: string) => void) | null,
): void {
  sessionResyncHandler = handler;
  if (!handler) {
    resyncInflight.clear();
  }
}

export function requestSessionResync(sessionId: string): void {
  if (!sessionResyncHandler || !sessionId || resyncInflight.has(sessionId)) {
    return;
  }
  resyncInflight.add(sessionId);
  queueMicrotask(() => {
    try {
      sessionResyncHandler?.(sessionId);
    } finally {
      resyncInflight.delete(sessionId);
    }
  });
}

type StoreHandle = Pick<StoreApi<AgentState>, "getState" | "setState">;

export function toSessionSummary(
  value: SessionSummary | SessionView,
): SessionSummary {
  const pendingRequestCount =
    "pendingRequests" in value && Array.isArray(value.pendingRequests)
      ? value.pendingRequests.length
      : value.pendingRequestCount;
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
    ...(value.temporary !== undefined ? { temporary: value.temporary } : {}),
    ...(value.subagent !== undefined ? { subagent: value.subagent } : {}),
    ...(value.tmpFork !== undefined ? { tmpFork: value.tmpFork } : {}),
    ...(value.unreadMail !== undefined ? { unreadMail: value.unreadMail } : {}),
    instanceId: value.instanceId,
    ...(value.revision !== undefined ? { revision: value.revision } : {}),
    state: value.state,
    ...(value.error !== undefined ? { error: value.error } : {}),
    ...(pendingRequestCount !== undefined ? { pendingRequestCount } : {}),
    ...(value.preview !== undefined ? { preview: value.preview } : {}),
  };
}

export function shareMessage(
  previous: AgentMessage | undefined,
  next: AgentMessage,
): AgentMessage {
  return previous &&
    previous.text === next.text &&
    previous.thinking === next.thinking &&
    previous.status === next.status &&
    previous.rawKind === next.rawKind &&
    previous.streaming === next.streaming &&
    previous.toolName === next.toolName &&
    previous.toolCallId === next.toolCallId &&
    previous.toolKind === next.toolKind &&
    previous.isError === next.isError &&
    previous.sourceEventId === next.sourceEventId &&
    previous.kind === next.kind &&
    previous.arguments === next.arguments &&
    previous.diff === next.diff &&
    previous.locations === next.locations &&
    previous.images === next.images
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

export function syncSummaryIntoView(
  prevView: SessionView | undefined,
  summary: SessionSummary,
): SessionView | undefined {
  if (!prevView) return undefined;
  const sameInstance = prevView.instanceId === summary.instanceId;
  if (sameInstance && (prevView.revision ?? 0) > (summary.revision ?? 0)) {
    return prevView;
  }
  return {
    ...prevView,
    ...summary,
    pendingRequests:
      sameInstance &&
      (summary.pendingRequestCount === undefined ||
        summary.pendingRequestCount > 0)
        ? prevView.pendingRequests
        : [],
  };
}

export async function withInflightPrompt<T>(
  store: StoreHandle,
  sessionId: string | undefined,
  operation: string,
  run: () => Promise<T>,
): Promise<T> {
  if (!sessionId || operation !== "session.prompt") return run();
  store.setState((s) => ({
    inflightPrompts: {
      ...s.inflightPrompts,
      [sessionId]: (s.inflightPrompts[sessionId] ?? 0) + 1,
    },
  }));
  try {
    return await run();
  } finally {
    let evictedIds: string[] = [];
    store.setState((s) => {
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

export function restoreHostSnapshot(
  store: StoreHandle,
  snapshot: HostSnapshot,
) {
  const previous = store.getState();
  const sessions = Object.fromEntries(
    snapshot.sessions.map((session) => [
      session.id,
      toSessionSummary(session),
    ]),
  );
  const sameHost = previous.serverId === snapshot.serverId;
  if (!sameHost) resetWarmViewOrder();
  const survivingViews = Object.fromEntries(
    Object.entries(previous.views).filter(
      ([id, view]) => sameHost && sessions[id]?.instanceId === view.instanceId,
    ),
  );
  const saved = readNullableString(STORAGE_KEYS.agentSelected);
  const preferred =
    previous.selected && sessions[previous.selected]
      ? previous.selected
      : saved && sessions[saved]
        ? saved
        : null;
  let savedSlots: Array<string | null> | null = null;
  if (!previous.slots.some(Boolean)) {
    try {
      const raw = readNullableString(STORAGE_KEYS.agentSlots);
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
  const hostUnread = Array.isArray(snapshot.unreadSessionIds)
    ? snapshot.unreadSessionIds
    : previous.unread;
  const nextUnread = hostUnread.filter(
    (id) => sessions[id] && !sessions[id].archived && !isBusy(sessions[id]),
  );
  const removedUnread = previous.unread.filter(
    (id) => !nextUnread.includes(id),
  );
  if (removedUnread.length > 0) {
    clearUnreadIds(removedUnread.map((id) => `agent:${id}`));
  }
  store.setState({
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
    needsAttentionCount: snapshot.needsAttentionCount ?? nextUnread.length,
    ...(snapshot.attentionPrefs ? { attentionPrefs: snapshot.attentionPrefs } : {}),
  });
  notifyEvictedViews(evictedIds);
  if (snapshot.vcsSnapshots?.length || snapshot.forgeInboxes?.length) {
    emitHostEvent("host.snapshot", {
      vcsSnapshots: snapshot.vcsSnapshots,
      forgeInboxes: snapshot.forgeInboxes,
    });
  }
}

export function applyHostFrame(store: StoreHandle, frame: Frame) {
  if (frame.type === "snapshot" || frame.type === "resync") {
    restoreHostSnapshot(store, frame.snapshot);
    return;
  }
  if (frame.type !== "event") return;
  const event = frame.event;
  if (event.kind === "host.notepad.changed") {
    const change = event.payload as import("@/shared/host-rpc").NotepadChanged;
    if (Number.isInteger(change?.revision)) emitHostEvent(event.kind, change);
    return;
  }
  if (event.kind === "host.org.changed") {
    const data = event.payload as { scope?: string; organization?: unknown };
    if (data && typeof data === "object" && "organization" in data) {
      emitHostEvent("host.org.changed", {
        scope: data.scope === "agent" ? "agent" : "workspace",
        organization: data.organization,
      });
    }
    return;
  }
  if (event.kind === "host.attention.changed") {
    const data = event.payload as {
      unreadSessionIds?: string[];
      needsAttentionCount?: number;
      attentionPrefs?: import("@/shared/host-rpc").AttentionPrefs;
    };
    if (data && typeof data === "object") {
      store.setState((s) => {
        const nextUnread = Array.isArray(data.unreadSessionIds)
          ? data.unreadSessionIds
          : s.unread;
        const removed = s.unread.filter((id) => !nextUnread.includes(id));
        if (removed.length > 0) {
          clearUnreadIds(removed.map((id) => `agent:${id}`));
        }
        return {
          unread: nextUnread,
          needsAttentionCount:
            typeof data.needsAttentionCount === "number"
              ? data.needsAttentionCount
              : nextUnread.length,
          ...(data.attentionPrefs ? { attentionPrefs: data.attentionPrefs } : {}),
        };
      });
    }
    return;
  }
  if (event.kind === "pty.changed") {
    const data = event.payload as { sessions: import("@/shared/host-rpc").PtySessionInfo[] };
    if (Array.isArray(data?.sessions)) emitHostEvent("pty.changed", data);
    return;
  }
  if (event.kind === "vcs.changed") {
    const snap = (event.payload as { snapshot?: VcsSnapshot })?.snapshot;
    if (snap) emitHostEvent("vcs.changed", { snapshot: snap });
    return;
  }
  if (event.kind === "forge.updated") {
    const inbox = (event.payload as { inbox?: ForgeInboxSnapshot })?.inbox;
    if (inbox) emitHostEvent("forge.updated", { inbox });
    return;
  }
  if (event.kind === "host.devices.changed") {
    const devices = event.payload as PairedDevices;
    if (Array.isArray(devices?.devices) && Array.isArray(devices?.pending)) {
      emitHostEvent("host.devices.changed", devices);
    }
    return;
  }
  if (event.kind === "bot.changed") {
    if (event.payload && typeof event.payload === "object") {
      emitHostEvent("bot.changed", event.payload as Record<string, unknown>);
    }
    return;
  }
  if (event.kind === "cron.changed") {
    if (event.payload && typeof event.payload === "object") {
      emitHostEvent("cron.changed", event.payload as Record<string, unknown>);
    }
    return;
  }
  if (event.kind === "cron.triggered") {
    if (event.payload && typeof event.payload === "object") {
      emitHostEvent("cron.triggered", event.payload as Record<string, unknown>);
    }
    return;
  }
  if (event.kind === "host.changed") {
    const value = event.payload as Pick<
      HostSnapshot,
      "workspaces" | "sessions" | "harnesses"
    >;
    const beforeState = store.getState();
    const transitions: Array<{
      previous?: SessionSummary;
      next: SessionSummary;
    }> = [];
    let evictedIds: string[] = [];
    store.setState((s) => {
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
      handleSessionReminders(store, {
        previous: item.previous,
        next: item.next,
      });
    }
    for (const id of beforeState.unread) {
      if (!store.getState().sessions[id]) {
        markTaskRead(`agent:${id}`);
      }
    }
    notifyEvictedViews(evictedIds);
    return;
  }
  if (event.kind !== "session.patch" && event.kind !== "session.summary")
    return;
  const state = store.getState();
  let view: SessionView;
  if (event.kind === "session.patch") {
    const patch = event.payload as {
      baseRevision?: number | null;
      view: SessionView;
      messageUpserts: AgentMessage[];
      messageOrder: string[];
      reason?: string;
    };
    const previous = state.views[patch.view.id];
    if (
      previous?.instanceId === patch.view.instanceId &&
      (previous?.revision ?? 0) > (patch.view.revision ?? 0)
    )
      return;
    const baseMismatch =
      previous !== undefined &&
      previous.instanceId === patch.view.instanceId &&
      typeof patch.baseRevision === "number" &&
      (previous.revision ?? 0) < patch.baseRevision;
    if (baseMismatch) {
      console.warn(
        `[HostProjection] session=${patch.view.id} baseRevision mismatch (local=${previous.revision ?? 0}, expected=${patch.baseRevision}, next=${patch.view.revision}); requesting full resync`,
      );
      const prevSummary = state.sessions[patch.view.id];
      const nextSummary = toSessionSummary(
        prevSummary ? { ...prevSummary, ...patch.view } : patch.view,
      );
      store.setState((s) => ({
        sessions: { ...s.sessions, [patch.view.id]: nextSummary },
      }));
      requestSessionResync(patch.view.id);
      return;
    }
    const messages = new Map(previous?.messages.map((m) => [m.id, m]) ?? []);
    for (const message of patch.messageUpserts)
      messages.set(message.id, message);
    const missingIds = patch.messageOrder.filter((id) => !messages.has(id));
    if (missingIds.length > 0) {
      // Missing baseline: Host emitted an incremental patch against a warm
      // published_messages cache that this client lacks (e.g. after view eviction
      // or reconnect race). Never store a truncated view; update summary only and
      // request a full session open/resync if the view is visible.
      const prevSummary = state.sessions[patch.view.id];
      const nextSummary = toSessionSummary(
        prevSummary ? { ...prevSummary, ...patch.view } : patch.view,
      );
      store.setState((s) => ({
        sessions: { ...s.sessions, [patch.view.id]: nextSummary },
      }));
      requestSessionResync(patch.view.id);
      return;
    }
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

  handleSessionReminders(store, {
    previous,
    next: view,
    prevPendingCount,
    nextPendingCount,
    pendingTitle: view.pendingRequests?.[0]?.title,
    lastAssistantText: lastAssistant?.text,
    lastAssistantId: lastAssistant?.id,
    allowVoiceSpeak: event.kind === "session.patch",
    reason:
      event.kind === "session.patch"
        ? ((event.payload as { reason?: string })?.reason)
        : ((view as unknown as { reason?: string })?.reason),
  });
  let evictedIds: string[] = [];
  store.setState((s) => {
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
