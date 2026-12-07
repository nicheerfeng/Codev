import { useShallow } from "zustand/react/shallow";
import { STORAGE_KEYS, readJson, writeJson } from "@/lib/clientStorage";
import { save } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  ArrowDown01Icon,
  ArrowRight01Icon,
  Cancel01Icon,
  Folder01Icon,
  Layers01Icon,
  Refresh01Icon,
  Search01Icon,
} from "@hugeicons/core-free-icons";
import {
  anchorDraggedSession,
  moveDisplayedItem,
  pruneExpiredSessionAnchors,
  sortSessionsNaturally,
  type SessionManualAnchors,
} from "@/modules/agent/sidebarOrder";
import { useAgentProjectRequest } from "./agentProjectRequest";
import {
  canAcceptViewportSlot,
  MAX_AGENT_VIEWPORTS,
  notifyAgent,
  useAgentStore,
} from "./store";
import { ArchivedSessionsSection } from "./ArchivedSessionsSection";
import { HarnessIcon } from "./HarnessIcon";
import {
  isBusy,
  isChatWorkspace,
  isPiHarness,
  statusLabel,
  type SessionSummary,
  type SessionView,
} from "./types";

const WS_ORDER_KEY = STORAGE_KEYS.agentWorkspaceOrder;
const SESSION_ANCHORS_KEY = STORAGE_KEYS.agentSessionManualOrder;
const ORGANIZATION_KEY = STORAGE_KEYS.agentProjectOrganization;
const CHAT_GROUP_ID = "__chat__";
const SESSION_PAGE = 5;
const SESSION_MORE = 50;

type Organization = {
  groups: Array<{ id: string; name: string }>;
  projectGroups: Record<string, string>;
};

function readOrganization(): Organization {
  const value = readJson<Record<string, unknown>>(ORGANIZATION_KEY, {});
  return {
    groups: Array.isArray(value.groups)
      ? value.groups.filter(
          (group: unknown): group is { id: string; name: string } =>
            typeof group === "object" &&
            group !== null &&
            typeof (group as { id?: unknown }).id === "string" &&
            typeof (group as { name?: unknown }).name === "string",
        )
      : [],
    projectGroups:
      value.projectGroups &&
      typeof value.projectGroups === "object" &&
      !Array.isArray(value.projectGroups)
        ? (value.projectGroups as Record<string, string>)
        : {},
  };
}

function readOrder(key: string): string[] {
  const raw = readJson<unknown>(key, []);
  return Array.isArray(raw)
    ? raw.filter((v): v is string => typeof v === "string")
    : [];
}

function readSessionAnchors(key: string): SessionManualAnchors {
  const raw = readJson<unknown>(key, {});
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const result: SessionManualAnchors = {};
  for (const [id, entry] of Object.entries(raw)) {
    if (
      entry &&
      typeof entry === "object" &&
      typeof (entry as { sortTime?: unknown }).sortTime === "number" &&
      Number.isFinite((entry as { sortTime: number }).sortTime) &&
      typeof (entry as { baseUpdatedAt?: unknown }).baseUpdatedAt ===
        "number" &&
      Number.isFinite((entry as { baseUpdatedAt: number }).baseUpdatedAt)
    ) {
      result[id] = {
        sortTime: (entry as { sortTime: number }).sortTime,
        baseUpdatedAt: (entry as { baseUpdatedAt: number }).baseUpdatedAt,
      };
    }
  }
  return result;
}

function saveSessionAnchors(key: string, anchors: SessionManualAnchors) {
  writeJson(key, anchors);
}

function saveOrder(key: string, order: string[]) {
  writeJson(key, order);
}

function exportSessionMarkdown(
  view: SessionView | undefined,
  summary: SessionSummary,
) {
  const title = (summary.title || "session").replace(/[\\/:*?"<>|]+/g, "_");
  const lines: string[] = [`# ${summary.title || "Agent 会话"}`, ""];
  for (const m of view?.messages ?? []) {
    if (m.kind === "message") {
      lines.push(`## ${m.role === "user" ? "用户" : "助手"}`);
      if (m.thinking)
        lines.push(
          `<details><summary>思考</summary>\n\n${m.thinking}\n\n</details>`,
        );
      if (m.text) lines.push(m.text);
      lines.push("");
    } else if (m.kind === "toolCall") {
      lines.push(`- [工具] ${m.toolName} (${m.status})`);
    }
  }
  const blob = new Blob([lines.join("\n")], {
    type: "text/markdown;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${title}.md`;
  a.click();
  URL.revokeObjectURL(url);
}

export function AgentSidebar({
  onAdd,
  onSelect,
  onViewportHover,
  onPiRustSettings,
}: {
  onAdd?: () => void;
  onPiRustSettings?: () => void;
  onSelect?: () => void;
  onViewportHover?: (index: number | null) => void;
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
  const [organization, setOrganization] =
    useState<Organization>(readOrganization);
  const [collapsedGroups, setCollapsedGroups] = useState<string[]>([]);
  const [groupEdit, setGroupEdit] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [dropTarget, setDropTarget] = useState<{
    kind: "workspace" | "session";
    id: string;
    after: boolean;
  } | null>(null);
  const selectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const updateOrganization = (next: Organization) => {
    setOrganization(next);
    writeJson(ORGANIZATION_KEY, next);
  };
  useEffect(
    () => () => {
      if (selectTimer.current) clearTimeout(selectTimer.current);
    },
    [],
  );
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
    kind: "workspace" | "session";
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
      .command("workspace.sessions.refresh")
      .catch(report)
      .finally(() => setRefreshing(false));
  };
  const command = (op: string, value: unknown, id: string) =>
    void useAgentStore.getState().command(op, value, id).catch(report);

  const removeWorkspace = (workspaceId: string, title: string) => {
    if (!window.confirm(`从 Agent 工作区移除项目“${title}”？`)) return;
    void useAgentStore
      .getState()
      .command("workspace.remove", { workspaceId })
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
    if (title && title !== session.title)
      command("session.rename", { title }, session.id);
  };
  const loadSession = (id: string) =>
    useAgentStore.getState().command<SessionView>("session.open", {}, id);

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

  const rows = useMemo(
    () =>
      sortSessionsNaturally(
        Object.values(sessions).filter((s) => !s.archived && matchesSearch(s)),
        sessionAnchors,
      ),
    [sessions, search, sessionAnchors, workspaces],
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
        Object.values(sessions).filter((s) => s.archived && matchesSearch(s)),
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

  const startPointerReorder = (
    event: ReactPointerEvent<HTMLElement>,
    kind: "workspace" | "session",
    id: string,
  ) => {
    if (mobile || event.button !== 0 || renaming || archive) return;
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
    const selector =
      cur.kind === "session"
        ? "[data-agent-session-row]"
        : "[data-agent-workspace-id]";
    const hit = document
      .elementFromPoint(event.clientX, event.clientY)
      ?.closest<HTMLElement>(selector);
    const id =
      cur.kind === "session"
        ? hit?.dataset.agentSessionRow
        : hit?.dataset.agentWorkspaceId;
    const sameContainer =
      cur.kind === "session"
        ? (isChatSession(sessions[cur.id])
            ? isChatSession(sessions[id ?? ""])
            : !isChatSession(sessions[id ?? ""]) &&
              sessions[id ?? ""]?.workspaceId ===
                sessions[cur.id]?.workspaceId) &&
          sessions[id ?? ""]?.pinned === sessions[cur.id]?.pinned
        : (organization.projectGroups[id ?? ""] ?? "") ===
          (organization.projectGroups[cur.id] ?? "");
    if (hit && id && id !== cur.id && sameContainer) {
      const rect = hit.getBoundingClientRect();
      setDropTarget({
        kind: cur.kind,
        id,
        after: event.clientY > rect.top + rect.height / 2,
      });
    } else setDropTarget(null);
  };
  const cancelPointerReorder = () => {
    const current = dragState.current;
    dragState.current = null;
    setDropTarget(null);
    onViewportHover?.(null);
    if (current?.target.hasPointerCapture(current.pointer))
      current.target.releasePointerCapture(current.pointer);
  };

  const endPointerReorder = (event: ReactPointerEvent<HTMLElement>) => {
    const cur = dragState.current;
    dragState.current = null;
    setDropTarget(null);
    onViewportHover?.(null);
    if (cur?.target.hasPointerCapture(cur.pointer)) {
      cur.target.releasePointerCapture(cur.pointer);
    }
    if (!cur?.moving) return;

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
          sessions[targetId]?.pinned !== sessions[cur.id]?.pinned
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
      const targetWs = hitEl?.closest<HTMLElement>("[data-agent-workspace-id]");
      const targetId = targetWs?.dataset.agentWorkspaceId;
      if (targetId && targetId !== cur.id) {
        const group = organization.projectGroups[cur.id] ?? "";
        if ((organization.projectGroups[targetId] ?? "") !== group) return;
        const visibleIds = projectRows
          .filter((w) => (organization.projectGroups[w.id] ?? "") === group)
          .map((w) => w.id);
        const base = [
          ...new Set([...wsOrder, ...projectRows.map((w) => w.id)]),
        ];
        const rect = targetWs!.getBoundingClientRect();
        const gap =
          visibleIds.indexOf(targetId) +
          (event.clientY > rect.top + rect.height / 2 ? 1 : 0);
        const next = moveDisplayedItem(base, visibleIds, cur.id, gap);
        setWsOrder(next);
        saveOrder(WS_ORDER_KEY, next);
      }
    }
  };

  const renderSessionRow = (session: SessionSummary) => {
    const liveSession = views[session.id] ?? session;
    return (
      <ContextMenu key={session.id}>
        <ContextMenuTrigger asChild>
          <div
            className={`agent-session-row ${session.id === selected ? "is-selected" : ""} ${dropTarget?.kind === "session" && dropTarget.id === session.id ? (dropTarget.after ? "agent-drop-after" : "agent-drop-before") : ""}`}
            data-agent-session-row={session.id}
            onContextMenu={() => {
              if (selectTimer.current) clearTimeout(selectTimer.current);
              selectTimer.current = null;
            }}
          >
            {renaming === session.id ? (
              <form
                className="flex min-w-0 flex-1"
                onSubmit={(e) => {
                  e.preventDefault();
                  finishRename(session);
                }}
              >
                <Input
                  autoFocus
                  aria-label="重命名会话"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  onBlur={() => finishRename(session)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") setRenaming(null);
                  }}
                  className="h-6 text-xs!"
                />
              </form>
            ) : (
              <button
                type="button"
                className="agent-session-select"
                onPointerDown={(e) =>
                  startPointerReorder(e, "session", session.id)
                }
                onPointerMove={movePointerReorder}
                onPointerUp={endPointerReorder}
                onPointerCancel={cancelPointerReorder}
                onLostPointerCapture={cancelPointerReorder}
                onDoubleClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  if (selectTimer.current) clearTimeout(selectTimer.current);
                  selectTimer.current = null;
                  setRenaming(session.id);
                  setName(session.title);
                }}
                onKeyDown={(e) => {
                  if (e.key === "F2") {
                    e.preventDefault();
                    if (selectTimer.current) clearTimeout(selectTimer.current);
                    selectTimer.current = null;
                    setRenaming(session.id);
                    setName(session.title);
                  }
                }}
                onClick={() => {
                  if (suppressClick.current) {
                    suppressClick.current = false;
                    return;
                  }
                  if (selectTimer.current) clearTimeout(selectTimer.current);
                  selectTimer.current = setTimeout(() => {
                    selectTimer.current = null;
                    choose(session);
                  }, 220);
                }}
                title={`${session.title}\n${harnesses.find((h) => h.id === session.harnessId)?.displayName ?? session.harnessId} · ${statusLabel(liveSession.state)}\n可拖拽排序或拖入视口；双击或 F2 重命名`}
              >
                <span
                  role="img"
                  aria-label={
                    views[session.id]?.pendingRequests?.length
                      ? "等待输入"
                      : isBusy(liveSession)
                        ? "运行中"
                        : unread.includes(session.id)
                          ? "已完成，待查看"
                          : "就绪"
                  }
                  className={`agent-state-dot ${views[session.id]?.pendingRequests?.length ? "is-waiting" : isBusy(liveSession) ? "is-working" : unread.includes(session.id) ? "is-unread" : ""}`}
                />
                <HarnessIcon
                  harnessId={session.harnessId}
                  harness={harnesses.find((h) => h.id === session.harnessId)}
                  readOnly={session.readOnly}
                  size={14}
                />
                <span className="min-w-0 flex-1 truncate">
                  {session.pinned ? "· " : ""}
                  {session.title || "新会话"}
                </span>
              </button>
            )}
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent className="rounded-xl">
          <ContextMenuItem
            onSelect={() => {
              setRenaming(session.id);
              setName(session.title);
            }}
          >
            重命名
          </ContextMenuItem>
          {!mobile &&
            (views[session.id]?.capabilities.supportsFork ??
              harnesses.find((h) => h.id === session.harnessId)?.capabilities
                .supportsFork ??
              isPiHarness(session.harnessId)) &&
            !session.readOnly && (
              <ContextMenuItem
                disabled={isBusy(liveSession)}
                onSelect={() => {
                  const state = useAgentStore.getState();
                  if (!canAcceptViewportSlot(state.slots)) {
                    notifyAgent(
                      `最多支持 ${MAX_AGENT_VIEWPORTS} 个视口，请先清空或关闭一个视口后再分叉`,
                      "info",
                    );
                    return;
                  }
                  void loadSession(session.id)
                    .then(() =>
                      useAgentStore
                        .getState()
                        .command<SessionView>("session.fork", {}, session.id),
                    )
                    .then((view) => {
                      useAgentStore.setState((state) => ({
                        sessions: {
                          ...state.sessions,
                          [view.id]: view,
                        },
                        views: {
                          ...state.views,
                          [view.id]: view,
                        },
                      }));
                      return useAgentStore.getState().select(view.id);
                    })
                    .catch(report);
                }}
              >
                分叉线程
              </ContextMenuItem>
            )}
          {!isChatSession(session) && (
            <ContextMenuItem
              onSelect={() =>
                void loadSession(session.id)
                  .then((view) => {
                    if (!view.nativeSessionPath)
                      throw new Error("当前线程没有本地会话路径");
                    return navigator.clipboard.writeText(
                      view.nativeSessionPath,
                    );
                  })
                  .catch(report)
              }
            >
              复制会话路径
            </ContextMenuItem>
          )}
          <ContextMenuItem
            onSelect={() =>
              void loadSession(session.id)
                .then((view) => exportSessionMarkdown(view, session))
                .catch(report)
            }
          >
            导出 Markdown
          </ContextMenuItem>
          {!mobile && isPiHarness(session.harnessId) && (
            <ContextMenuItem
              onSelect={() =>
                void (async () => {
                  const title = (session.title || "Pi 会话").replace(
                    /[\\/:*?"<>|]/g,
                    "_",
                  );
                  const outputPath = await save({
                    title: "导出完整 Pi 会话",
                    defaultPath: `${title}.html`,
                    filters: [{ name: "网页", extensions: ["html"] }],
                  });
                  if (!outputPath) return;
                  await useAgentStore
                    .getState()
                    .command("session.export_html", { outputPath }, session.id);
                  notifyAgent("已导出完整 Pi 会话");
                })().catch(report)
              }
            >
              导出完整网页
            </ContextMenuItem>
          )}
          <ContextMenuSeparator />
          <ContextMenuItem
            onSelect={() =>
              command("session.pin", { value: !session.pinned }, session.id)
            }
          >
            {session.pinned ? "取消置顶" : "置顶"}
          </ContextMenuItem>
          <ContextMenuItem
            disabled={isBusy(liveSession)}
            onSelect={() =>
              command(
                "session.archive",
                { value: !session.archived },
                session.id,
              )
            }
          >
            {session.archived ? "恢复线程" : "归档线程"}
          </ContextMenuItem>
          {!mobile && (
            <ContextMenuItem
              onSelect={() => {
                if (
                  isBusy(liveSession) &&
                  !window.confirm("该线程正在运行，确定要断开并终止任务吗？")
                )
                  return;
                command(
                  "session.close",
                  isBusy(liveSession) ? { force: true } : {},
                  session.id,
                );
              }}
            >
              {isBusy(liveSession) ? "强制断开并终止任务" : "断开代理进程"}
            </ContextMenuItem>
          )}
        </ContextMenuContent>
      </ContextMenu>
    );
  };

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
      <div className="reader-scrollbar min-h-0 flex-1 overflow-y-auto">
        {[{ id: "", name: "项目" }, ...organization.groups].map((group) => (
          <section key={group.id} className="agent-project-group">
            <ContextMenu>
              <ContextMenuTrigger asChild>
                <div className="agent-sidebar-root">
                  <button
                    type="button"
                    className="agent-group-toggle"
                    aria-expanded={!collapsedGroups.includes(group.id)}
                    onClick={() =>
                      setCollapsedGroups((current) =>
                        current.includes(group.id)
                          ? current.filter((id) => id !== group.id)
                          : [...current, group.id],
                      )
                    }
                  >
                    <HugeiconsIcon
                      icon={
                        collapsedGroups.includes(group.id)
                          ? ArrowRight01Icon
                          : ArrowDown01Icon
                      }
                      size={12}
                    />
                    <span className="truncate">{group.name}</span>
                  </button>
                  {!group.id && (
                    <>
                      <button
                        type="button"
                        title="刷新会话"
                        aria-label="刷新会话"
                        disabled={refreshing}
                        onClick={refreshSessions}
                      >
                        <HugeiconsIcon icon={Refresh01Icon} size={13} />
                      </button>
                      {!mobile && (
                        <>
                          <button
                            type="button"
                            title="新建组"
                            aria-label="新建组"
                            onClick={() =>
                              setGroupEdit({
                                id: crypto.randomUUID(),
                                name: "",
                              })
                            }
                          >
                            <HugeiconsIcon icon={Layers01Icon} size={13} />
                          </button>
                          <button
                            type="button"
                            title="添加项目"
                            aria-label="添加项目"
                            onClick={onAdd}
                          >
                            <HugeiconsIcon icon={Folder01Icon} size={13} />
                          </button>
                        </>
                      )}
                    </>
                  )}
                </div>
              </ContextMenuTrigger>
              {!!group.id && (
                <ContextMenuContent>
                  <ContextMenuItem onSelect={() => setGroupEdit(group)}>
                    重命名组
                  </ContextMenuItem>
                  <ContextMenuItem
                    onSelect={() =>
                      updateOrganization({
                        groups: organization.groups.filter(
                          (item) => item.id !== group.id,
                        ),
                        projectGroups: Object.fromEntries(
                          Object.entries(organization.projectGroups).filter(
                            ([, id]) => id !== group.id,
                          ),
                        ),
                      })
                    }
                  >
                    解散组（保留项目）
                  </ContextMenuItem>
                </ContextMenuContent>
              )}
            </ContextMenu>
            {(!collapsedGroups.includes(group.id) || !!search) &&
              projectRows
                .filter(
                  (workspace) =>
                    (organization.projectGroups[workspace.id] ?? "") ===
                    group.id,
                )
                .map((workspace) => {
                  const list = rows.filter(
                    (s) => s.workspaceId === workspace.id,
                  );
                  const isOpen =
                    !!search ||
                    (expanded[workspace.id] ?? workspace.id === workspaceId);
                  const showActivity =
                    !isOpen && activeProjectIds.has(workspace.id);
                  const visible = isOpen
                    ? list.slice(
                        0,
                        search
                          ? undefined
                          : (limits[workspace.id] ?? SESSION_PAGE),
                      )
                    : [];
                  return (
                    <section className="agent-project" key={workspace.id}>
                      <ContextMenu>
                        <ContextMenuTrigger asChild>
                          <div
                            data-agent-workspace-id={workspace.id}
                            className={`agent-project-heading ${workspace.id === workspaceId ? "is-selected" : ""} ${showActivity ? "is-live" : ""} ${dropTarget?.kind === "workspace" && dropTarget.id === workspace.id ? (dropTarget.after ? "agent-drop-after" : "agent-drop-before") : ""}`}
                          >
                            <button
                              type="button"
                              className="w-3 shrink-0 text-[10px] opacity-70"
                              aria-label={isOpen ? "折叠项目" : "展开项目"}
                              aria-expanded={isOpen}
                              onClick={() =>
                                toggleWorkspace(workspace.id, isOpen)
                              }
                            >
                              <HugeiconsIcon
                                icon={
                                  isOpen ? ArrowDown01Icon : ArrowRight01Icon
                                }
                                size={12}
                              />
                            </button>
                            <button
                              type="button"
                              className="agent-project-name min-w-0 flex-1 text-left"
                              aria-expanded={isOpen}
                              title={`${workspace.cwd}${showActivity ? "\n项目运行中" : ""}\n点击展开或折叠；可按住拖拽排序`}
                              onPointerDown={(e) =>
                                startPointerReorder(
                                  e,
                                  "workspace",
                                  workspace.id,
                                )
                              }
                              onPointerMove={movePointerReorder}
                              onPointerUp={endPointerReorder}
                              onPointerCancel={cancelPointerReorder}
                              onLostPointerCapture={cancelPointerReorder}
                              onClick={() => {
                                if (suppressClick.current) {
                                  suppressClick.current = false;
                                  return;
                                }
                                toggleWorkspace(workspace.id, isOpen, true);
                              }}
                            >
                              <HugeiconsIcon
                                icon={Folder01Icon}
                                size={14}
                                className="mr-1.5 shrink-0"
                              />
                              <span className="min-w-0 truncate">
                                {workspace.title}
                              </span>
                              {showActivity && (
                                <span
                                  role="img"
                                  aria-label="项目运行中"
                                  className="agent-state-dot is-working agent-project-activity"
                                />
                              )}
                            </button>
                            {!mobile && (
                              <div className="agent-project-actions">
                                {quickHarnesses.map((id) => {
                                  const harness = harnesses.find(
                                    (item) => item.id === id,
                                  );
                                  if (
                                    !harness ||
                                    (id === "pi-rust" && !harness.installed)
                                  )
                                    return null;
                                  return (
                                    <button
                                      type="button"
                                      key={id}
                                      disabled={creating}
                                      title={`使用 ${harness.displayName} 新建线程`}
                                      aria-label={`在 ${workspace.title} 使用 ${harness.displayName} 新建线程`}
                                      onClick={() => {
                                        setExpanded((prev) => ({
                                          ...prev,
                                          [workspace.id]: true,
                                        }));
                                        setCreating(true);
                                        void useAgentStore
                                          .getState()
                                          .createSession(workspace.id, id)
                                          .catch(report)
                                          .finally(() => setCreating(false));
                                      }}
                                    >
                                      <HarnessIcon
                                        harnessId={id}
                                        harness={harness}
                                      />
                                    </button>
                                  );
                                })}
                                <button
                                  type="button"
                                  title={`移除项目 ${workspace.title}`}
                                  aria-label={`移除项目 ${workspace.title}`}
                                  onClick={() =>
                                    removeWorkspace(
                                      workspace.id,
                                      workspace.title,
                                    )
                                  }
                                >
                                  <HugeiconsIcon
                                    icon={Cancel01Icon}
                                    size={14}
                                  />
                                </button>
                              </div>
                            )}
                          </div>
                        </ContextMenuTrigger>
                        {!mobile && (
                          <ContextMenuContent>
                            {harnesses
                              .filter((harness) => harness.id === "pi-rust")
                              .map((harness) => (
                                <ContextMenuItem
                                  key={harness.id}
                                  disabled={creating}
                                  onSelect={() => {
                                    if (!harness.installed) {
                                      onPiRustSettings?.();
                                      return;
                                    }
                                    setExpanded((prev) => ({
                                      ...prev,
                                      [workspace.id]: true,
                                    }));
                                    setCreating(true);
                                    void useAgentStore
                                      .getState()
                                      .createSession(workspace.id, harness.id)
                                      .catch(report)
                                      .finally(() => setCreating(false));
                                  }}
                                >
                                  <HarnessIcon
                                    harnessId={harness.id}
                                    harness={harness}
                                  />
                                  {harness.installed
                                    ? "使用 Pi Rust 新建会话"
                                    : "配置 Pi Rust"}
                                </ContextMenuItem>
                              ))}
                            <ContextMenuSub>
                              <ContextMenuSubTrigger>
                                移到组
                              </ContextMenuSubTrigger>
                              <ContextMenuSubContent>
                                {[
                                  { id: "", name: "项目" },
                                  ...organization.groups,
                                ].map((target) => (
                                  <ContextMenuItem
                                    key={target.id}
                                    onSelect={() => {
                                      updateOrganization({
                                        ...organization,
                                        projectGroups: {
                                          ...organization.projectGroups,
                                          [workspace.id]: target.id,
                                        },
                                      });
                                      setCollapsedGroups((current) =>
                                        current.filter(
                                          (id) => id !== target.id,
                                        ),
                                      );
                                    }}
                                  >
                                    {target.name}
                                  </ContextMenuItem>
                                ))}
                              </ContextMenuSubContent>
                            </ContextMenuSub>
                            <ContextMenuItem
                              onSelect={() =>
                                void revealItemInDir(workspace.cwd).catch(
                                  report,
                                )
                              }
                            >
                              在目录中显示
                            </ContextMenuItem>
                            <ContextMenuItem
                              onSelect={() =>
                                void navigator.clipboard
                                  .writeText(workspace.cwd)
                                  .catch(report)
                              }
                            >
                              复制路径
                            </ContextMenuItem>
                            <ContextMenuSeparator />
                            <ContextMenuItem
                              onSelect={() =>
                                removeWorkspace(workspace.id, workspace.title)
                              }
                            >
                              从工作区移除
                            </ContextMenuItem>
                          </ContextMenuContent>
                        )}
                      </ContextMenu>
                      {!list.length && isOpen && (
                        <p className="agent-sidebar-empty">暂无会话</p>
                      )}
                      {visible.map(renderSessionRow)}
                      {isOpen && list.length > visible.length && (
                        <button
                          type="button"
                          className="agent-sidebar-empty"
                          onClick={() =>
                            setLimits((s) => ({
                              ...s,
                              [workspace.id]:
                                (s[workspace.id] ?? SESSION_PAGE) +
                                SESSION_MORE,
                            }))
                          }
                        >
                          显示更多（{list.length - visible.length}）
                        </button>
                      )}
                    </section>
                  );
                })}
          </section>
        ))}
        {!workspaces.some((w) => !isChatWorkspace(w)) && (
          <div className="agent-sidebar-empty">
            {mobile ? "请先在桌面添加工作目录。" : "添加工作目录。"}
          </div>
        )}
        <section className="agent-project-group" data-agent-chat-section="">
          <ContextMenu>
            <ContextMenuTrigger asChild>
              <div
                className={`agent-sidebar-root agent-chat-heading ${!chatOpen && hasActiveChat ? "is-live" : ""}`}
              >
                <button
                  type="button"
                  className="agent-group-toggle"
                  aria-expanded={!collapsedGroups.includes(CHAT_GROUP_ID)}
                  onClick={() =>
                    setCollapsedGroups((current) =>
                      current.includes(CHAT_GROUP_ID)
                        ? current.filter((id) => id !== CHAT_GROUP_ID)
                        : [...current, CHAT_GROUP_ID],
                    )
                  }
                >
                  <HugeiconsIcon
                    icon={
                      collapsedGroups.includes(CHAT_GROUP_ID)
                        ? ArrowRight01Icon
                        : ArrowDown01Icon
                    }
                    size={12}
                  />
                  <span className="truncate">聊天</span>
                  {!chatOpen && hasActiveChat && (
                    <span
                      role="img"
                      aria-label="聊天运行中"
                      className="agent-state-dot is-working agent-project-activity"
                    />
                  )}
                </button>
                {!mobile && (
                  <div className="agent-project-actions">
                    {quickHarnesses.map((id) => {
                      const harness = harnesses.find((item) => item.id === id);
                      if (!harness || (id === "pi-rust" && !harness.installed))
                        return null;
                      return (
                        <button
                          type="button"
                          key={id}
                          disabled={creating}
                          title={`使用 ${harness.displayName} 新建聊天`}
                          aria-label={`使用 ${harness.displayName} 新建聊天`}
                          onClick={() => startChatSession(id)}
                        >
                          <HarnessIcon harnessId={id} harness={harness} />
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </ContextMenuTrigger>
            {!mobile && (
              <ContextMenuContent>
                {harnesses.map((harness) => (
                  <ContextMenuItem
                    key={harness.id}
                    disabled={creating}
                    onSelect={() => {
                      if (harness.id === "pi-rust" && !harness.installed)
                        onPiRustSettings?.();
                      else startChatSession(harness.id);
                    }}
                  >
                    <HarnessIcon harnessId={harness.id} harness={harness} />
                    {harness.id === "pi-rust" && !harness.installed
                      ? "配置 Pi Rust"
                      : `使用 ${harness.displayName} 新建聊天`}
                  </ContextMenuItem>
                ))}
              </ContextMenuContent>
            )}
          </ContextMenu>
          {chatOpen && (
            <>
              {!chatRows.length && (
                <p className="agent-sidebar-empty">
                  {search ? "暂无匹配聊天" : "暂无聊天，悬停选择代理开始"}
                </p>
              )}
              {chatVisible.map(renderSessionRow)}
              {chatRows.length > chatVisible.length && (
                <button
                  type="button"
                  className="agent-sidebar-empty"
                  onClick={() =>
                    setLimits((s) => ({
                      ...s,
                      [CHAT_GROUP_ID]:
                        (s[CHAT_GROUP_ID] ?? SESSION_PAGE) + SESSION_MORE,
                    }))
                  }
                >
                  显示更多（{chatRows.length - chatVisible.length}）
                </button>
              )}
            </>
          )}
        </section>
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
          mobile={mobile}
          onChoose={choose}
          onRestore={(sessionId) =>
            command("session.archive", { value: false }, sessionId)
          }
          onDelete={(sessionId) => command("session.delete", {}, sessionId)}
        />
      </div>
      <Dialog
        open={!!groupEdit}
        onOpenChange={(open) => {
          if (!open) setGroupEdit(null);
        }}
      >
        <DialogContent showCloseButton={false}>
          <DialogTitle>
            {organization.groups.some((group) => group.id === groupEdit?.id)
              ? "重命名组"
              : "新建组"}
          </DialogTitle>
          <DialogDescription>将项目整理到组中。</DialogDescription>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!groupEdit?.name.trim()) return;
              const value = { ...groupEdit, name: groupEdit.name.trim() };
              const exists = organization.groups.some(
                (group) => group.id === value.id,
              );
              updateOrganization({
                ...organization,
                groups: exists
                  ? organization.groups.map((group) =>
                      group.id === value.id ? value : group,
                    )
                  : [...organization.groups, value],
              });
              setGroupEdit(null);
            }}
          >
            <Input
              autoFocus
              aria-label="组名称"
              value={groupEdit?.name ?? ""}
              onChange={(event) =>
                setGroupEdit((current) =>
                  current ? { ...current, name: event.target.value } : current,
                )
              }
            />
            <div className="mt-4 flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setGroupEdit(null)}
              >
                取消
              </Button>
              <Button type="submit" disabled={!groupEdit?.name.trim()}>
                保存
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </aside>
  );
}
