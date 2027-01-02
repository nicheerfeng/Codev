import { useShallow } from "zustand/react/shallow";
import { writeJson } from "@/lib/clientStorage";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Input } from "@/components/ui/input";
import { HugeiconsIcon } from "@hugeicons/react";
import Search01Icon from "@hugeicons/core-free-icons/Search01Icon";
import {
  anchorDraggedSession,
  pruneExpiredSessionAnchors,
  sortSessionsNaturally,
  type SessionManualAnchors,
} from "@/modules/agent/sidebarOrder";
import { sortSessionsWithBotsPinned, useBotStore } from "./bot/store";
import type { BotBinding } from "./bot/types";
import {
  useAgentProjectRequest,
  useWorkspaceOrganization,
} from "@/shared/workspace-org";
import type { HostOperation } from "@/shared/host-rpc";
import { usePreferencesStore } from "@/modules/settings";
import {
  matchAgentProjectColors,
  useAgentProjectColorSyncEnabled,
} from "./projectColors";
import {
  getVisibleAgentGroups,
  moveAgentWorkspaceAcrossGroups,
  normalizeAgentOrganization,
  reorderAgentGroups,
  resolveAgentProjectGroupId,
} from "./projectGroups";
import {
  pushAgentOrganization,
  subscribeAgentOrganizationHostSync,
} from "./agentOrgSync";
import { useAgentStore } from "./store";
import { ArchivedSessionsSection } from "./ArchivedSessionsSection";
import {
  isBusy,
  isChatWorkspace,
  type SessionSummary,
} from "./types";
import { HOST_OPS } from "@/shared/host-rpc";
import { AgentSidebarChatSection } from "./AgentSidebarChatSection";
import { AgentSidebarDialogs } from "./AgentSidebarDialogs";
import { AgentSidebarProjectSection } from "./AgentSidebarProjectSection";
import { AgentSidebarSessionRow } from "./AgentSidebarSessionRow";
import {
  CHAT_GROUP_ID,
  ORGANIZATION_KEY,
  readOrder,
  readOrganization,
  readSessionAnchors,
  saveOrder,
  saveSessionAnchors,
  SESSION_ANCHORS_KEY,
  SESSION_MORE,
  SESSION_PAGE,
  WS_ORDER_KEY,
  type Organization,
} from "./AgentSidebarStorage";

export function AgentSidebar({
  onAdd,
  onSelect,
  onViewportHover,
  onPiRustSettings,
  workspaceRoots = [],
  onAddWorkspaceRoot,
  onOpenTerminal,
  onOpenGit,
}: {
  onAdd?: () => void;
  onPiRustSettings?: () => void;
  onSelect?: () => void;
  onViewportHover?: (index: number | null) => void;
  workspaceRoots?: string[];
  onAddWorkspaceRoot?: (cwd: string) => void;
  onOpenTerminal?: (cwd: string) => void;
  onOpenGit?: (cwd: string) => void;
}) {
  const {
    workspaces,
    sessions,
    views,
    inflightPrompts,
    selected,
    workspaceId,
    harnesses,
    unread,
    mobile,
    quickHarnesses,
  } = useAgentStore(
    useShallow((s) => ({
      workspaces: s.workspaces,
      sessions: s.sessions,
      views: s.views,
      inflightPrompts: s.inflightPrompts,
      selected: s.selected,
      workspaceId: s.workspaceId,
      harnesses: s.harnesses,
      unread: s.unread,
      mobile: s.mobile,
      quickHarnesses: s.quickHarnesses,
    })),
  );
  const botMap = useBotStore((s) => s.bots);
  const botEnabled = useBotStore((s) => s.botConfig.enabled);
  const renameBot = useBotStore((s) => s.renameBot);
  const botsBySessionId = useMemo(() => {
    const map = new Map<string, BotBinding>();
    if (!botEnabled) return map;
    for (const bot of Object.values(botMap)) {
      map.set(bot.sessionId, bot);
    }
    return map;
  }, [botMap, botEnabled]);
  const [search, setSearch] = useState("");
  const [archive, setArchive] = useState(false);
  const [limits, setLimits] = useState<Record<string, number>>({});
  const [renaming, setRenaming] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [wsOrder, setWsOrder] = useState<string[]>(() =>
    readOrder(WS_ORDER_KEY),
  );
  const [sessionAnchors, setSessionAnchors] = useState<SessionManualAnchors>(
    () => readSessionAnchors(SESSION_ANCHORS_KEY),
  );
  const [creating, setCreating] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const [organization, setOrganization] =
    useState<Organization>(readOrganization);
  const projectColorSyncEnabled = useAgentProjectColorSyncEnabled();
  const explorerRoots = usePreferencesStore((s) => s.workspaceRoots);
  const explorerOrganization = useWorkspaceOrganization();
  const projectColors = useMemo(
    () =>
      projectColorSyncEnabled
        ? matchAgentProjectColors(
            workspaces,
            explorerRoots,
            explorerOrganization,
          ).colors
        : {},
    [
      projectColorSyncEnabled,
      workspaces,
      explorerRoots,
      explorerOrganization,
    ],
  );
  const [collapsedGroups, setCollapsedGroups] = useState<string[]>([]);
  const [expandedSubagents, setExpandedSubagents] = useState<Record<string, boolean>>({});
  const [groupEdit, setGroupEdit] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [dropTarget, setDropTarget] = useState<
    | {
        kind: "group" | "workspace" | "session";
        id: string;
        after: boolean;
      }
    | { kind: "workspace-to-group"; id: string }
    | null
  >(null);
  const [draggingGroupId, setDraggingGroupId] = useState<string | null>(null);
  const [draggingWorkspaceId, setDraggingWorkspaceId] = useState<string | null>(
    null,
  );
  const listRef = useRef<HTMLDivElement>(null);
  const selectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const visibleProjectGroups = useMemo(
    () => getVisibleAgentGroups(organization, { id: "", name: "项目" }),
    [organization],
  );

  const updateOrganization = (next: Organization) => {
    const normalized = normalizeAgentOrganization(next);
    setOrganization(normalized);
    writeJson(ORGANIZATION_KEY, normalized);
    pushAgentOrganization(normalized);
  };
  useEffect(
    () =>
      subscribeAgentOrganizationHostSync(readOrganization, (next) => {
        setOrganization(next);
        writeJson(ORGANIZATION_KEY, next);
      }),
    [],
  );
  useEffect(
    () => () => {
      if (selectTimer.current) clearTimeout(selectTimer.current);
    },
    [],
  );
  const cancelPointerReorderRef = useRef<() => void>(() => {});
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && dragState.current) {
        if (dragState.current.moving) {
          suppressClick.current = true;
          setTimeout(() => {
            suppressClick.current = false;
          }, 0);
        }
        cancelPointerReorderRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  useEffect(() => {
    if (!Object.keys(sessions).length) return;
    setSessionAnchors((current) => {
      const next = pruneExpiredSessionAnchors(sessions, current);
      if (next !== current) saveSessionAnchors(SESSION_ANCHORS_KEY, next);
      return next;
    });
  }, [sessions]);
  useEffect(() => {
    if (!workspaces.length) return;
    setWsOrder((current) => {
      const unseen = workspaces
        .filter(
          (workspace) =>
            !isChatWorkspace(workspace) && !current.includes(workspace.id),
        )
        .map((workspace) => workspace.id);
      if (!unseen.length) return current;
      const next = [...current, ...unseen];
      saveOrder(WS_ORDER_KEY, next);
      return next;
    });
  }, [workspaces]);

  const dragState = useRef<{
    kind: "group" | "workspace" | "session";
    id: string;
    pointer: number;
    y: number;
    x: number;
    moving: boolean;
    target: HTMLElement;
  } | null>(null);
  const suppressClick = useRef(false);

  const report = useAgentStore.getState().report;
  const refreshSessions = () => {
    if (refreshing) return;
    setRefreshing(true);
    void useAgentStore
      .getState()
      .command(HOST_OPS.workspaceSessionsRefresh)
      .catch(report)
      .finally(() => setRefreshing(false));
  };
  const command = (op: HostOperation, value: unknown, id: string) =>
    void useAgentStore.getState().command(op, value, id).catch(report);

  const requestRemoveWorkspace = (workspaceId: string, title: string) => {
    setRemoveTarget({ id: workspaceId, title });
  };

  const confirmRemoveWorkspace = () => {
    if (!removeTarget) return;
    const { id } = removeTarget;
    setRemoveTarget(null);
    void useAgentStore
      .getState()
      .command(HOST_OPS.workspaceRemove, { workspaceId: id })
      .catch(report);
  };

  const toggleWorkspace = (
    targetWorkspaceId: string,
    currentlyOpen: boolean,
    selectOnExpand = false,
  ) => {
    if (!currentlyOpen) {
      refreshSessions();
      if (selectOnExpand) {
        useAgentStore.getState().setWorkspace(targetWorkspaceId);
      }
    } else {
      setLimits((prev) => {
        if (!(targetWorkspaceId in prev)) return prev;
        const next = { ...prev };
        delete next[targetWorkspaceId];
        return next;
      });
    }
    setExpanded((prev) => ({
      ...prev,
      [targetWorkspaceId]: !currentlyOpen,
    }));
  };

  const projectRequest = useAgentProjectRequest((s) => s.request);
  useEffect(() => {
    if (!projectRequest) return;
    setSearch("");
    const targetKey = projectRequest.cwd
      .replace(/\\/g, "/")
      .replace(/\/+$/, "")
      .toLowerCase();
    const matched = workspaces.find(
      (workspace) =>
        workspace.cwd.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase() ===
        targetKey,
    );
    const targetId = matched?.id ?? workspaceId;
    if (!targetId) return;
    const groupId = organization.projectGroups[targetId] ?? "";
    setCollapsedGroups((current) => current.filter((id) => id !== groupId));
    setExpanded((prev) =>
      prev[targetId] ? prev : { ...prev, [targetId]: true },
    );
  }, [projectRequest, workspaces, workspaceId, organization.projectGroups]);

  useEffect(() => {
    if (workspaceId) {
      const groupId = organization.projectGroups[workspaceId] ?? "";
      setCollapsedGroups((current) =>
        current.includes(groupId)
          ? current.filter((id) => id !== groupId)
          : current,
      );
      setExpanded((prev) =>
        prev[workspaceId] ? prev : { ...prev, [workspaceId]: true },
      );
    }
  }, [workspaceId, organization.projectGroups]);

  const chatWorkspaceIds = useMemo(
    () => new Set(workspaces.filter(isChatWorkspace).map((w) => w.id)),
    [workspaces],
  );
  const isChatSession = (session?: SessionSummary | null) =>
    !!session && chatWorkspaceIds.has(session.workspaceId);

  const choose = (session: SessionSummary) => {
    void useAgentStore.getState().select(session.id).catch(report);
    onSelect?.();
  };
  const startChatSession = (harnessId?: string) => {
    setCollapsedGroups((current) =>
      current.filter((id) => id !== CHAT_GROUP_ID),
    );
    setCreating(true);
    void useAgentStore
      .getState()
      .createChatSession(harnessId)
      .catch(report)
      .finally(() => setCreating(false));
  };
  const finishRename = (session: SessionSummary) => {
    const title = name.trim();
    setRenaming(null);
    const boundBot = botsBySessionId.get(session.id);
    if (title && title !== (boundBot?.displayName ?? session.title)) {
      if (boundBot) void renameBot(boundBot.id, title).catch(report);
      else command(HOST_OPS.sessionRename, { title }, session.id);
    }
  };

  const matchesSearch = (s: SessionSummary) => {
    const query = search.toLowerCase();
    return (
      `${s.title} ${s.preview ?? ""}`.toLowerCase().includes(query) ||
      workspaces.some(
        (workspace) =>
          workspace.id === s.workspaceId &&
          (isChatWorkspace(workspace)
            ? "聊天 全局对话".includes(query)
            : `${workspace.title} ${workspace.cwd}`
                .toLowerCase()
                .includes(query)),
      )
    );
  };

  const childrenByParent = useMemo(() => {
    const map = new Map<string, SessionSummary[]>();
    for (const s of Object.values(sessions)) {
      if (s.archived) continue;
      const parentId =
        s.subagent && !s.subagent.promoted
          ? s.subagent.originParentSessionId
          : s.tmpFork
            ? s.tmpFork.parentSessionId
            : null;
      if (!parentId || !sessions[parentId] || sessions[parentId].archived) continue;
      const list = map.get(parentId) ?? [];
      list.push(s);
      map.set(parentId, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => (a.subagent?.agentName ?? a.title).localeCompare(b.subagent?.agentName ?? b.title));
    }
    return map;
  }, [sessions]);

  const rows = useMemo(
    () =>
      sortSessionsWithBotsPinned(
        Object.values(sessions).filter(
          (s) =>
            !s.archived &&
            (!s.subagent ||
              s.subagent.promoted ||
              !sessions[s.subagent.originParentSessionId] ||
              sessions[s.subagent.originParentSessionId].archived) &&
            (!s.tmpFork ||
              !sessions[s.tmpFork.parentSessionId] ||
              sessions[s.tmpFork.parentSessionId].archived) &&
            matchesSearch(s),
        ),
        sessionAnchors,
        botsBySessionId,
      ),
    [sessions, search, sessionAnchors, workspaces, botsBySessionId],
  );

  const activeProjectIds = useMemo(() => {
    const ids = new Set<string>();
    for (const session of Object.values(sessions)) {
      const view = views[session.id];
      if (
        !session.archived &&
        (isBusy(view ?? session) ||
          (inflightPrompts[session.id] ?? 0) > 0 ||
          (view?.pendingRequests.length ?? 0) > 0)
      ) {
        ids.add(session.workspaceId);
      }
    }
    return ids;
  }, [sessions, views, inflightPrompts]);

  const chatRows = useMemo(
    () => rows.filter((s) => chatWorkspaceIds.has(s.workspaceId)),
    [rows, chatWorkspaceIds],
  );
  const chatOpen = !collapsedGroups.includes(CHAT_GROUP_ID) || !!search;
  const hasActiveChat = useMemo(() => {
    for (const id of chatWorkspaceIds) {
      if (activeProjectIds.has(id)) return true;
    }
    return false;
  }, [chatWorkspaceIds, activeProjectIds]);
  const chatVisible = chatOpen
    ? chatRows.slice(
        0,
        search ? undefined : (limits[CHAT_GROUP_ID] ?? SESSION_PAGE),
      )
    : [];

  const archivedRows = useMemo(
    () =>
      sortSessionsNaturally(
        Object.values(sessions).filter(
          (s) => s.archived && matchesSearch(s),
        ),
        sessionAnchors,
      ),
    [sessions, search, sessionAnchors, workspaces],
  );

  const latest = (workspace: string) =>
    rows
      .filter((row) => row.workspaceId === workspace)
      .reduce((value, row) => Math.max(value, row.updatedAt), 0);

  const projectRows = useMemo(() => {
    const rank = new Map(wsOrder.map((id, idx) => [id, idx]));
    const query = search.trim().toLowerCase();
    return workspaces
      .filter(
        (workspace) =>
          !isChatWorkspace(workspace) &&
          (!query ||
            workspace.title.toLowerCase().includes(query) ||
            workspace.cwd.toLowerCase().includes(query) ||
            rows.some((row) => row.workspaceId === workspace.id)),
      )
      .sort((a, b) => {
        return (
          (rank.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
            (rank.get(b.id) ?? Number.MAX_SAFE_INTEGER) ||
          latest(b.id) - latest(a.id) ||
          a.title.localeCompare(b.title)
        );
      });
  }, [workspaces, rows, search, wsOrder]);

  const resolveGroupDragGap = (
    sourceId: string,
    clientX: number,
    clientY: number,
  ) => {
    const container = listRef.current;
    if (!container) return null;
    const bounds = container.getBoundingClientRect();
    if (clientY < bounds.top + 24) container.scrollTop -= 16;
    if (clientY > bounds.bottom - 24) container.scrollTop += 16;

    const groupEls = Array.from(
      container.querySelectorAll<HTMLElement>("[data-agent-group-id]"),
    );
    if (groupEls.length === 0) return null;

    let hit = document
      .elementFromPoint(clientX, clientY)
      ?.closest<HTMLElement>("[data-agent-group-id]");
    if (!hit) {
      const firstRect = groupEls[0].getBoundingClientRect();
      if (clientY < firstRect.top) {
        hit = groupEls[0];
      } else {
        hit =
          groupEls.find((el) => {
            const rect = el.getBoundingClientRect();
            return clientY >= rect.top && clientY <= rect.bottom;
          }) ?? groupEls[groupEls.length - 1];
      }
    }
    const targetId = hit?.dataset.agentGroupId;
    if (targetId === undefined) return null;
    const targetIdx = visibleProjectGroups.findIndex((g) => g.id === targetId);
    const from = visibleProjectGroups.findIndex((g) => g.id === sourceId);
    if (targetIdx < 0 || from < 0) return null;
    const rect = hit.getBoundingClientRect();
    const after = clientY > rect.top + rect.height / 2;
    const gap = targetIdx + (after ? 1 : 0);
    if (gap === from || gap === from + 1) return null;
    return { targetId, after, gap };
  };

  const resolveWorkspaceDragTarget = (
    sourceId: string,
    clientX: number,
    clientY: number,
  ): {
    drop:
      | { kind: "workspace"; id: string; after: boolean }
      | { kind: "workspace-to-group"; id: string };
    targetGroupId: string;
    gap: number;
  } | null => {
    const container = listRef.current;
    if (container) {
      const bounds = container.getBoundingClientRect();
      if (clientY < bounds.top + 24) container.scrollTop -= 16;
      if (clientY > bounds.bottom - 24) container.scrollTop += 16;
    }

    const hitEl = document.elementFromPoint(clientX, clientY);
    const hitGroup = hitEl?.closest<HTMLElement>("[data-agent-group-id]");
    if (!hitGroup) return null;
    const targetGroupId = hitGroup.dataset.agentGroupId ?? "";
    const sourceGroupId = resolveAgentProjectGroupId(organization, sourceId);
    const targetVisibleIds = projectRows
      .filter(
        (w) => resolveAgentProjectGroupId(organization, w.id) === targetGroupId,
      )
      .map((w) => w.id);

    const hitWs = hitEl?.closest<HTMLElement>("[data-agent-workspace-id]");
    if (hitWs && hitGroup.contains(hitWs)) {
      const targetId = hitWs.dataset.agentWorkspaceId;
      if (!targetId) return null;
      const targetIdx = targetVisibleIds.indexOf(targetId);
      if (targetIdx < 0) return null;
      const rect = hitWs.getBoundingClientRect();
      const after = clientY > rect.top + rect.height / 2;
      const gap = targetIdx + (after ? 1 : 0);
      if (targetGroupId === sourceGroupId) {
        const from = targetVisibleIds.indexOf(sourceId);
        if (targetId === sourceId || gap === from || gap === from + 1) {
          return null;
        }
      }
      return {
        drop: { kind: "workspace", id: targetId, after },
        targetGroupId,
        gap,
      };
    }

    const hitRoot = hitEl?.closest<HTMLElement>(
      "[data-agent-group-id] > .agent-sidebar-root",
    );
    if (hitRoot && hitGroup.contains(hitRoot)) {
      if (targetGroupId === sourceGroupId) return null;
      const isCollapsed = collapsedGroups.includes(targetGroupId);
      const gap =
        !isCollapsed && targetVisibleIds.length > 0
          ? 0
          : Number.MAX_SAFE_INTEGER;
      return {
        drop: { kind: "workspace-to-group", id: targetGroupId },
        targetGroupId,
        gap,
      };
    }

    const wsEls = Array.from(
      hitGroup.querySelectorAll<HTMLElement>("[data-agent-workspace-id]"),
    );
    if (wsEls.length === 0) {
      if (targetGroupId === sourceGroupId) return null;
      return {
        drop: { kind: "workspace-to-group", id: targetGroupId },
        targetGroupId,
        gap: Number.MAX_SAFE_INTEGER,
      };
    }

    const lastWsEl = wsEls[wsEls.length - 1];
    const lastId = lastWsEl.dataset.agentWorkspaceId;
    const lastProjectEl =
      lastWsEl.closest<HTMLElement>(".agent-project") ?? lastWsEl;
    if (lastId && clientY >= lastProjectEl.getBoundingClientRect().bottom - 4) {
      const gap = targetVisibleIds.length;
      if (
        targetGroupId === sourceGroupId &&
        targetVisibleIds.indexOf(sourceId) === targetVisibleIds.length - 1
      ) {
        return null;
      }
      return {
        drop: { kind: "workspace", id: lastId, after: true },
        targetGroupId,
        gap,
      };
    }

    return null;
  };

  const startPointerReorder = (
    event: ReactPointerEvent<HTMLElement>,
    kind: "group" | "workspace" | "session",
    id: string,
  ) => {
    if (mobile || event.button !== 0 || renaming || archive) return;
    if (kind === "group" && visibleProjectGroups.length <= 1) return;
    suppressClick.current = false;
    dragState.current = {
      kind,
      id,
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      moving: false,
      target: event.currentTarget,
    };
  };

  const movePointerReorder = (event: ReactPointerEvent<HTMLElement>) => {
    const cur = dragState.current;
    if (!cur || cur.pointer !== event.pointerId) return;
    if (
      !cur.moving &&
      Math.hypot(event.clientX - cur.x, event.clientY - cur.y) < 6
    ) {
      return;
    }
    if (!cur.moving) {
      if (selectTimer.current) clearTimeout(selectTimer.current);
      selectTimer.current = null;
      cur.moving = true;
      suppressClick.current = true;
      if (cur.kind === "group") setDraggingGroupId(cur.id);
      if (cur.kind === "workspace") setDraggingWorkspaceId(cur.id);
      cur.target.setPointerCapture(event.pointerId);
    }
    if (cur.kind === "session" && onViewportHover) {
      const viewport = document
        .elementFromPoint(event.clientX, event.clientY)
        ?.closest<HTMLElement>("[data-agent-viewport-index]");
      onViewportHover(
        viewport ? Number(viewport.dataset.agentViewportIndex) : null,
      );
    }
    if (search) {
      setDropTarget(null);
      return;
    }
    if (cur.kind === "group") {
      const resolved = resolveGroupDragGap(
        cur.id,
        event.clientX,
        event.clientY,
      );
      setDropTarget(
        resolved
          ? { kind: "group", id: resolved.targetId, after: resolved.after }
          : null,
      );
      return;
    }
    if (cur.kind === "workspace") {
      const resolved = resolveWorkspaceDragTarget(
        cur.id,
        event.clientX,
        event.clientY,
      );
      setDropTarget(resolved ? resolved.drop : null);
      return;
    }
    const hit = document
      .elementFromPoint(event.clientX, event.clientY)
      ?.closest<HTMLElement>("[data-agent-session-row]");
    const id = hit?.dataset.agentSessionRow;
    const sameContainer =
      (isChatSession(sessions[cur.id])
        ? isChatSession(sessions[id ?? ""])
        : !isChatSession(sessions[id ?? ""]) &&
          sessions[id ?? ""]?.workspaceId ===
            sessions[cur.id]?.workspaceId) &&
      sessions[id ?? ""]?.pinned === sessions[cur.id]?.pinned &&
      botsBySessionId.has(cur.id) === botsBySessionId.has(id ?? "");
    if (hit && id && id !== cur.id && sameContainer) {
      const rect = hit.getBoundingClientRect();
      setDropTarget({
        kind: "session",
        id,
        after: event.clientY > rect.top + rect.height / 2,
      });
    } else setDropTarget(null);
  };
  const cancelPointerReorder = () => {
    const current = dragState.current;
    dragState.current = null;
    setDropTarget(null);
    setDraggingGroupId(null);
    setDraggingWorkspaceId(null);
    onViewportHover?.(null);
    if (current?.target.hasPointerCapture(current.pointer))
      current.target.releasePointerCapture(current.pointer);
  };
  cancelPointerReorderRef.current = cancelPointerReorder;

  const endPointerReorder = (event: ReactPointerEvent<HTMLElement>) => {
    const cur = dragState.current;
    dragState.current = null;
    setDropTarget(null);
    setDraggingGroupId(null);
    setDraggingWorkspaceId(null);
    onViewportHover?.(null);
    if (cur?.target.hasPointerCapture(cur.pointer)) {
      cur.target.releasePointerCapture(cur.pointer);
    }
    if (!cur?.moving) return;
    setTimeout(() => {
      suppressClick.current = false;
    }, 0);

    if (cur.kind === "group") {
      if (search) return;
      const resolved = resolveGroupDragGap(
        cur.id,
        event.clientX,
        event.clientY,
      );
      if (resolved) {
        updateOrganization(
          reorderAgentGroups(organization, cur.id, resolved.gap),
        );
      }
      return;
    }

    const hitEl = document.elementFromPoint(event.clientX, event.clientY);
    if (cur.kind === "session") {
      const vp =
        onViewportHover &&
        hitEl?.closest<HTMLElement>("[data-agent-viewport-index]");
      if (vp) {
        const vpIdx = Number(vp.dataset.agentViewportIndex);
        if (Number.isFinite(vpIdx) && vpIdx >= 0) {
          void useAgentStore.getState().select(cur.id, vpIdx).catch(report);
          onSelect?.();
          return;
        }
      }
      if (search) return;
      const targetRow = hitEl?.closest<HTMLElement>("[data-agent-session-row]");
      const targetId = targetRow?.dataset.agentSessionRow;
      if (targetId && targetId !== cur.id) {
        const workspace = sessions[cur.id]?.workspaceId;
        const draggedChat = isChatSession(sessions[cur.id]);
        const targetChat = isChatSession(sessions[targetId]);
        if (
          !workspace ||
          (draggedChat
            ? !targetChat
            : targetChat || sessions[targetId]?.workspaceId !== workspace) ||
          sessions[targetId]?.pinned !== sessions[cur.id]?.pinned ||
          botsBySessionId.has(cur.id) !== botsBySessionId.has(targetId)
        )
          return;
        const limitKey = draggedChat ? CHAT_GROUP_ID : workspace;
        const visibleRows = rows
          .filter((r) =>
            draggedChat ? isChatSession(r) : r.workspaceId === workspace,
          )
          .slice(0, search ? undefined : (limits[limitKey] ?? SESSION_PAGE))
          .filter((r) => r.pinned === sessions[cur.id]?.pinned);
        const visibleIds = visibleRows.map((r) => r.id);
        const rect = targetRow!.getBoundingClientRect();
        const gap =
          visibleIds.indexOf(targetId) +
          (event.clientY > rect.top + rect.height / 2 ? 1 : 0);
        const next = anchorDraggedSession(
          visibleRows,
          sessionAnchors,
          cur.id,
          gap,
        );
        setSessionAnchors(next);
        saveSessionAnchors(SESSION_ANCHORS_KEY, next);
      }
    } else if (cur.kind === "workspace") {
      if (search) return;
      const resolved = resolveWorkspaceDragTarget(
        cur.id,
        event.clientX,
        event.clientY,
      );
      if (!resolved) return;
      const moved = moveAgentWorkspaceAcrossGroups({
        organization,
        wsOrder,
        orderedWorkspaceIds: projectRows.map((w) => w.id),
        sourceId: cur.id,
        targetGroupId: resolved.targetGroupId,
        gap: resolved.gap,
      });
      if (!moved.changed) return;
      if (moved.organization !== organization) {
        updateOrganization(moved.organization);
      }
      if (moved.wsOrder !== wsOrder) {
        setWsOrder(moved.wsOrder);
        saveOrder(WS_ORDER_KEY, moved.wsOrder);
      }
      setCollapsedGroups((current) =>
        current.filter((id) => id !== resolved.targetGroupId),
      );
    }
  };

  const slots = useAgentStore((s) => s.slots);
  const renderSessionRow = (session: SessionSummary) => (
    <AgentSidebarSessionRow
      key={session.id}
      session={session}
      liveSession={views[session.id] ?? session}
      boundBot={botsBySessionId.get(session.id)}
      childList={childrenByParent.get(session.id) ?? []}
      childrenByParent={childrenByParent}
      subagentsExpanded={!!expandedSubagents[session.id]}
      onToggleSubagents={() =>
        setExpandedSubagents((cur) => ({
          ...cur,
          [session.id]: !cur[session.id],
        }))
      }
      onExpandSubagents={() =>
        setExpandedSubagents((cur) => ({ ...cur, [session.id]: true }))
      }
      views={views}
      harnesses={harnesses}
      selected={selected}
      slots={slots}
      unread={unread}
      mobile={mobile}
      dropClass={
        dropTarget?.kind === "session" && dropTarget.id === session.id
          ? dropTarget.after
            ? "agent-drop-after"
            : "agent-drop-before"
          : ""
      }
      renaming={renaming === session.id}
      renameValue={name}
      onRenameChange={setName}
      onRenameStart={(initial) => {
        setRenaming(session.id);
        setName(initial);
      }}
      onRenameCancel={() => setRenaming(null)}
      onRenameSubmit={() => finishRename(session)}
      selectTimerRef={selectTimer}
      suppressClickRef={suppressClick}
      onChoose={choose}
      onPointerDown={(e) => startPointerReorder(e, "session", session.id)}
      onPointerMove={movePointerReorder}
      onPointerUp={endPointerReorder}
      onPointerCancel={cancelPointerReorder}
    />
  );

  return (
    <aside className="agent-sidebar">
      <div className="agent-sidebar-search">
        <HugeiconsIcon
          icon={Search01Icon}
          size={13}
          className="agent-sidebar-search-icon"
        />
        <Input
          placeholder="筛选项目与线程"
          aria-label="筛选项目与线程"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="h-7 rounded-lg pl-7 text-xs!"
        />
      </div>
      <div
        ref={listRef}
        className="reader-scrollbar min-h-0 flex-1 overflow-y-auto"
      >
        <AgentSidebarProjectSection
          visibleProjectGroups={visibleProjectGroups}
          projectRows={projectRows}
          rows={rows}
          organization={organization}
          collapsedGroups={collapsedGroups}
          search={search}
          expanded={expanded}
          workspaceId={workspaceId}
          activeProjectIds={activeProjectIds}
          projectColors={projectColors}
          limits={limits}
          quickHarnesses={quickHarnesses}
          harnesses={harnesses}
          creating={creating}
          mobile={mobile}
          refreshing={refreshing}
          draggingGroupId={draggingGroupId}
          draggingWorkspaceId={draggingWorkspaceId}
          dropTarget={dropTarget}
          suppressClickRef={suppressClick}
          workspaceRoots={workspaceRoots}
          onAdd={onAdd}
          onRefreshSessions={refreshSessions}
          onOpenGroupEdit={setGroupEdit}
          onToggleGroup={(groupId) =>
            setCollapsedGroups((current) =>
              current.includes(groupId)
                ? current.filter((id) => id !== groupId)
                : [...current, groupId],
            )
          }
          onUpdateOrganization={updateOrganization}
          onToggleWorkspace={toggleWorkspace}
          onRequestRemoveWorkspace={requestRemoveWorkspace}
          onExpandWorkspace={(id) =>
            setExpanded((prev) => ({ ...prev, [id]: true }))
          }
          onSetCreating={setCreating}
          onReport={report}
          onPiRustSettings={onPiRustSettings}
          onAddWorkspaceRoot={onAddWorkspaceRoot}
          onOpenTerminal={onOpenTerminal}
          onOpenGit={onOpenGit}
          onSetLimits={(id, delta) =>
            setLimits((s) => ({
              ...s,
              [id]: (s[id] ?? SESSION_PAGE) + delta,
            }))
          }
          onClearGroupCollapse={(groupId) =>
            setCollapsedGroups((current) =>
              current.filter((id) => id !== groupId),
            )
          }
          renderSessionRow={renderSessionRow}
          startPointerReorder={startPointerReorder}
          movePointerReorder={movePointerReorder}
          endPointerReorder={endPointerReorder}
          cancelPointerReorder={cancelPointerReorder}
        />
        {!workspaces.some((w) => !isChatWorkspace(w)) && (
          <div className="agent-sidebar-empty">点击上方文件夹图标添加工作目录。</div>
        )}
        <AgentSidebarChatSection
          collapsed={collapsedGroups.includes(CHAT_GROUP_ID)}
          onToggleCollapse={() =>
            setCollapsedGroups((current) =>
              current.includes(CHAT_GROUP_ID)
                ? current.filter((id) => id !== CHAT_GROUP_ID)
                : [...current, CHAT_GROUP_ID],
            )
          }
          chatOpen={chatOpen}
          hasActiveChat={hasActiveChat}
          quickHarnesses={quickHarnesses}
          harnesses={harnesses}
          creating={creating}
          mobile={mobile}
          search={search}
          chatRows={chatRows}
          chatVisible={chatVisible}
          renderSessionRow={renderSessionRow}
          onStartChatSession={startChatSession}
          onPiRustSettings={onPiRustSettings}
          onShowMore={() =>
            setLimits((s) => ({
              ...s,
              [CHAT_GROUP_ID]:
                (s[CHAT_GROUP_ID] ?? SESSION_PAGE) + SESSION_MORE,
            }))
          }
        />
        <ArchivedSessionsSection
          archive={archive}
          onToggleArchive={() => setArchive(!archive)}
          search={search}
          totalArchivedCount={
            Object.values(sessions).filter((s) => s.archived).length
          }
          archivedRows={archivedRows}
          workspaces={workspaces}
          selected={selected}
          onChoose={choose}
          onRestore={(sessionId) =>
            command(HOST_OPS.sessionArchive, { value: false }, sessionId)
          }
          onDelete={(sessionId) => command(HOST_OPS.sessionDelete, {}, sessionId)}
        />
      </div>
      <AgentSidebarDialogs
        removeTarget={removeTarget}
        onCloseRemove={() => setRemoveTarget(null)}
        onConfirmRemove={confirmRemoveWorkspace}
        groupEdit={groupEdit}
        onChangeGroupEdit={setGroupEdit}
        organization={organization}
        onUpdateOrganization={updateOrganization}
      />
    </aside>
  );
}
