import { useT } from "@/lib/i18n";
import { useShallow } from "zustand/react/shallow";
import { confirmDialog } from "@/lib/confirmDialog";
import { STORAGE_KEYS, readJson, writeJson } from "@/lib/clientStorage";
import { save } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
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
import { COMPACT_CONTENT, COMPACT_ITEM } from "@/shared/ui-primitives";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { HugeiconsIcon } from "@hugeicons/react";
import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon";
import Folder01Icon from "@hugeicons/core-free-icons/Folder01Icon";
import Layers01Icon from "@hugeicons/core-free-icons/Layers01Icon";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import Search01Icon from "@hugeicons/core-free-icons/Search01Icon";
import {
  anchorDraggedSession,
  pruneExpiredSessionAnchors,
  sortSessionsNaturally,
  type SessionManualAnchors,
} from "@/modules/agent/sidebarOrder";
import {
  useAgentProjectRequest,
  useWorkspaceOrganization,
} from "@/shared/workspace-org";
import type { HostOperation } from "@/shared/host-rpc";
import { usePreferencesStore } from "@/modules/settings";
import { normalizeWorkspaceRoot } from "@/modules/settings";
import {
  matchAgentProjectColors,
  useAgentProjectColorSyncEnabled,
} from "./projectColors";
import {
  type AgentOrganization,
  assignAgentProjectGroup,
  dissolveAgentGroup,
  getVisibleAgentGroups,
  moveAgentWorkspaceAcrossGroups,
  normalizeAgentOrganization,
  reorderAgentGroups,
  resolveAgentProjectGroupId,
  upsertAgentGroup,
} from "./projectGroups";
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

type Organization = AgentOrganization;

function readOrganization(): Organization {
  return normalizeAgentOrganization(
    readJson<Record<string, unknown>>(ORGANIZATION_KEY, {}),
  );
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
  const t = useT();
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
    setOrganization(next);
    writeJson(ORGANIZATION_KEY, next);
  };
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
      .command("workspace.sessions.refresh")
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
      .command("workspace.remove", { workspaceId: id })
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
      sessions[id ?? ""]?.pinned === sessions[cur.id]?.pinned;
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
        <ContextMenuContent className={COMPACT_CONTENT}>
          <ContextMenuItem
            className={COMPACT_ITEM}
            onSelect={() => {
              setRenaming(session.id);
              setName(session.title);
            }}
          >
            重命名
          </ContextMenuItem>
          {(views[session.id]?.capabilities.supportsFork ??
            harnesses.find((h) => h.id === session.harnessId)?.capabilities
              .supportsFork ??
            isPiHarness(session.harnessId)) &&
            !session.readOnly && (
              <ContextMenuItem
                className={COMPACT_ITEM}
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
          {!mobile && (
            <ContextMenuItem
              className={COMPACT_ITEM}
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
            className={COMPACT_ITEM}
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
              className={COMPACT_ITEM}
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
          <ContextMenuSeparator className="my-0.5" />
          <ContextMenuItem
            className={COMPACT_ITEM}
            onSelect={() =>
              command("session.pin", { value: !session.pinned }, session.id)
            }
          >
            {session.pinned ? "取消置顶" : "置顶"}
          </ContextMenuItem>
          <ContextMenuItem
            className={COMPACT_ITEM}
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
          <ContextMenuItem
            className={COMPACT_ITEM}
            onSelect={() => {
              const run = () =>
                command(
                  "session.close",
                  isBusy(liveSession) ? { force: true } : {},
                  session.id,
                );
              if (!isBusy(liveSession)) {
                run();
                return;
              }
              void confirmDialog("该线程正在运行，确定要断开并终止任务吗？", {
                title: "终止任务",
                kind: "warning",
                okLabel: "强制断开",
                cancelLabel: "取消",
              }).then((confirmed) => {
                if (confirmed) run();
              });
            }}
          >
            {isBusy(liveSession) ? "强制断开并终止任务" : "断开代理进程"}
          </ContextMenuItem>
          <ContextMenuItem
            className={`${COMPACT_ITEM} text-destructive`}
            disabled={isBusy(liveSession)}
            onSelect={() => {
              void confirmDialog(`确认永久删除「${session.title}」？`, {
                title: "删除线程",
                kind: "warning",
                okLabel: "删除",
                cancelLabel: "取消",
              }).then((confirmed) => {
                if (confirmed) command("session.delete", {}, session.id);
              });
            }}
          >
            删除线程
          </ContextMenuItem>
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
      <div
        ref={listRef}
        className="reader-scrollbar min-h-0 flex-1 overflow-y-auto"
      >
        {visibleProjectGroups.map((group) => (
          <section
            key={group.id || "__default__"}
            data-agent-group-id={group.id}
            className={`agent-project-group ${draggingGroupId === group.id ? "opacity-50" : ""} ${dropTarget?.kind === "group" && dropTarget.id === group.id ? (dropTarget.after ? "agent-drop-after" : "agent-drop-before") : ""}`}
          >
            <ContextMenu>
              <ContextMenuTrigger asChild>
                <div
                  className={`agent-sidebar-root ${dropTarget?.kind === "workspace-to-group" && dropTarget.id === group.id ? "is-drop-target" : ""}`}
                >
                  <button
                    type="button"
                    className="agent-group-toggle"
                    aria-expanded={!collapsedGroups.includes(group.id)}
                    onDragStart={(e) => e.preventDefault()}
                    onPointerDown={(e) =>
                      startPointerReorder(e, "group", group.id)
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
                      setCollapsedGroups((current) =>
                        current.includes(group.id)
                          ? current.filter((id) => id !== group.id)
                          : [...current, group.id],
                      );
                    }}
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
                      )}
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
                </div>
              </ContextMenuTrigger>
              {!!group.id && (
                <ContextMenuContent className={COMPACT_CONTENT}>
                  <ContextMenuItem
                    className={COMPACT_ITEM}
                    onSelect={() => setGroupEdit(group)}
                  >
                    重命名组
                  </ContextMenuItem>
                  <ContextMenuItem
                    className={COMPACT_ITEM}
                    onSelect={() =>
                      updateOrganization(
                        dissolveAgentGroup(organization, group.id),
                      )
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
                    resolveAgentProjectGroupId(organization, workspace.id) ===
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
                  const syncedColor = !showActivity
                    ? projectColors[workspace.id]
                    : undefined;
                  const visible = isOpen
                    ? list.slice(
                        0,
                        search
                          ? undefined
                          : (limits[workspace.id] ?? SESSION_PAGE),
                      )
                    : [];
                  return (
                    <section
                      className={`agent-project ${draggingWorkspaceId === workspace.id ? "opacity-50" : ""}`}
                      key={workspace.id}
                    >
                      <ContextMenu>
                        <ContextMenuTrigger asChild>
                          <div
                            data-agent-workspace-id={workspace.id}
                            data-has-project-color={
                              syncedColor ? "true" : undefined
                            }
                            style={
                              syncedColor
                                ? ({
                                    "--agent-project-color": syncedColor,
                                  } as CSSProperties)
                                : undefined
                            }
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
                                className="agent-project-icon mr-1.5 shrink-0"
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
                                onClick={(event) => {
                                  event.stopPropagation();
                                  requestRemoveWorkspace(
                                    workspace.id,
                                    workspace.title,
                                  );
                                }}
                              >
                                <HugeiconsIcon icon={Cancel01Icon} size={14} />
                              </button>
                            </div>
                          </div>
                        </ContextMenuTrigger>
                        <ContextMenuContent className={COMPACT_CONTENT}>
                          {harnesses
                            .filter((harness) => harness.id === "pi-rust")
                            .map((harness) => (
                              <ContextMenuItem
                                key={harness.id}
                                className={COMPACT_ITEM}
                                disabled={
                                  creating || (mobile && !harness.installed)
                                }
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
                                  : mobile
                                    ? "配置 Pi Rust（需桌面端安装）"
                                    : "配置 Pi Rust"}
                              </ContextMenuItem>
                            ))}
                          {!mobile && (
                            <ContextMenuSub>
                              <ContextMenuSubTrigger className={COMPACT_ITEM}>
                                移到组
                              </ContextMenuSubTrigger>
                              <ContextMenuSubContent className={COMPACT_CONTENT}>
                                {visibleProjectGroups.map((target) => (
                                  <ContextMenuItem
                                    key={target.id || "__default__"}
                                    className={COMPACT_ITEM}
                                    onSelect={() => {
                                      updateOrganization(
                                        assignAgentProjectGroup(
                                          organization,
                                          workspace.id,
                                          target.id,
                                        ),
                                      );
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
                          )}
                          {onAddWorkspaceRoot && (
                            <ContextMenuItem
                              className={COMPACT_ITEM}
                              onSelect={() => {
                                const targetKey = normalizeWorkspaceRoot(
                                  workspace.cwd,
                                )?.toLowerCase();
                                const existsInExplorer =
                                  !!targetKey &&
                                  workspaceRoots.some(
                                    (root) =>
                                      normalizeWorkspaceRoot(
                                        root,
                                      )?.toLowerCase() === targetKey,
                                  );
                                onAddWorkspaceRoot(workspace.cwd);
                                notifyAgent(
                                  existsInExplorer
                                    ? `“${workspace.title}”已在左侧工作区，已为你定位`
                                    : `已将“${workspace.title}”添加到左侧工作区`,
                                  "info",
                                );
                              }}
                            >
                              添加到左侧工作区
                            </ContextMenuItem>
                          )}
                          {onOpenTerminal && (
                            <ContextMenuItem
                              className={COMPACT_ITEM}
                              onSelect={() => onOpenTerminal(workspace.cwd)}
                            >
                              {t("Open in Terminal")}
                            </ContextMenuItem>
                          )}
                          {onOpenGit && (
                            <ContextMenuItem
                              className={COMPACT_ITEM}
                              onSelect={() => onOpenGit(workspace.cwd)}
                            >
                              Git 管理…
                            </ContextMenuItem>
                          )}
                          {!mobile && (
                            <ContextMenuItem
                              className={COMPACT_ITEM}
                              onSelect={() =>
                                void revealItemInDir(workspace.cwd).catch(
                                  report,
                                )
                              }
                            >
                              {t("Reveal in Finder")}
                            </ContextMenuItem>
                          )}
                          <ContextMenuItem
                            className={COMPACT_ITEM}
                            onSelect={() =>
                              void navigator.clipboard
                                .writeText(workspace.cwd)
                                .catch(report)
                            }
                          >
                            复制路径
                          </ContextMenuItem>
                          <ContextMenuSeparator className="my-0.5" />
                          <ContextMenuItem
                            className={COMPACT_ITEM}
                            onSelect={() =>
                              requestRemoveWorkspace(
                                workspace.id,
                                workspace.title,
                              )
                            }
                          >
                            从工作区移除
                          </ContextMenuItem>
                        </ContextMenuContent>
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
          <div className="agent-sidebar-empty">点击上方文件夹图标添加工作目录。</div>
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
              </div>
            </ContextMenuTrigger>
            <ContextMenuContent className={COMPACT_CONTENT}>
              {harnesses.map((harness) => (
                <ContextMenuItem
                  key={harness.id}
                  className={COMPACT_ITEM}
                  disabled={
                    creating ||
                    (mobile && harness.id === "pi-rust" && !harness.installed)
                  }
                  onSelect={() => {
                    if (harness.id === "pi-rust" && !harness.installed)
                      onPiRustSettings?.();
                    else startChatSession(harness.id);
                  }}
                >
                  <HarnessIcon harnessId={harness.id} harness={harness} />
                  {harness.id === "pi-rust" && !harness.installed
                    ? mobile
                      ? "配置 Pi Rust（需桌面端安装）"
                      : "配置 Pi Rust"
                    : `使用 ${harness.displayName} 新建聊天`}
                </ContextMenuItem>
              ))}
            </ContextMenuContent>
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
          onChoose={choose}
          onRestore={(sessionId) =>
            command("session.archive", { value: false }, sessionId)
          }
          onDelete={(sessionId) => command("session.delete", {}, sessionId)}
        />
      </div>
      <Dialog
        open={!!removeTarget}
        onOpenChange={(open) => {
          if (!open) setRemoveTarget(null);
        }}
      >
        <DialogContent className="sm:max-w-sm" showCloseButton={false}>
          <DialogTitle>移除项目“{removeTarget?.title}”？</DialogTitle>
          <DialogDescription>
            仅从 Agent 侧边栏移除该项目，不会删除本地目录或任何会话文件。
          </DialogDescription>
          <div className="mt-2 flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setRemoveTarget(null)}
            >
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={confirmRemoveWorkspace}
            >
              仅移除
            </Button>
          </div>
        </DialogContent>
      </Dialog>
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
              updateOrganization(upsertAgentGroup(organization, value));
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
