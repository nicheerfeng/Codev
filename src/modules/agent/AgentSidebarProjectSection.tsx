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
import { useT } from "@/lib/i18n";
import { normalizeWorkspaceRoot } from "@/modules/settings";
import {
  COMPACT_CONTENT,
  COMPACT_ITEM,
  writeClipboardText,
} from "@/shared/ui-primitives";
import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon";
import Folder01Icon from "@hugeicons/core-free-icons/Folder01Icon";
import Layers01Icon from "@hugeicons/core-free-icons/Layers01Icon";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import type {
  CSSProperties,
  MutableRefObject,
  PointerEvent as ReactPointerEvent,
  ReactNode,
} from "react";
import { HarnessIcon } from "./HarnessIcon";
import {
  assignAgentProjectGroup,
  dissolveAgentGroup,
  resolveAgentProjectGroupId,
} from "./projectGroups";
import { notifyAgent, useAgentStore } from "./store";
import type { Harness, SessionSummary, Workspace } from "./types";
import {
  SESSION_MORE,
  SESSION_PAGE,
  type Organization,
} from "./AgentSidebarStorage";

type DropTarget = {
  kind: "group" | "workspace" | "workspace-to-group" | "session";
  id: string;
  after?: boolean;
};

export function AgentSidebarProjectSection({
  visibleProjectGroups,
  projectRows,
  rows,
  organization,
  collapsedGroups,
  search,
  expanded,
  workspaceId,
  activeProjectIds,
  projectColors,
  limits,
  quickHarnesses,
  harnesses,
  creating,
  mobile,
  refreshing,
  draggingGroupId,
  draggingWorkspaceId,
  dropTarget,
  suppressClickRef,
  workspaceRoots,
  onAdd,
  onRefreshSessions,
  onOpenGroupEdit,
  onToggleGroup,
  onUpdateOrganization,
  onToggleWorkspace,
  onRequestRemoveWorkspace,
  onExpandWorkspace,
  onSetCreating,
  onReport,
  onPiRustSettings,
  onAddWorkspaceRoot,
  onOpenTerminal,
  onOpenGit,
  onSetLimits,
  onClearGroupCollapse,
  renderSessionRow,
  startPointerReorder,
  movePointerReorder,
  endPointerReorder,
  cancelPointerReorder,
}: {
  visibleProjectGroups: Array<{ id: string; name: string }>;
  projectRows: Workspace[];
  rows: SessionSummary[];
  organization: Organization;
  collapsedGroups: string[];
  search: string;
  expanded: Record<string, boolean>;
  workspaceId: string | null;
  activeProjectIds: Set<string>;
  projectColors: Record<string, string>;
  limits: Record<string, number>;
  quickHarnesses: string[];
  harnesses: Harness[];
  creating: boolean;
  mobile: boolean;
  refreshing: boolean;
  draggingGroupId: string | null;
  draggingWorkspaceId: string | null;
  dropTarget: DropTarget | null;
  suppressClickRef: MutableRefObject<boolean>;
  workspaceRoots: string[];
  onAdd?: () => void;
  onRefreshSessions: () => void;
  onOpenGroupEdit: (group: { id: string; name: string }) => void;
  onToggleGroup: (groupId: string) => void;
  onUpdateOrganization: (org: Organization) => void;
  onToggleWorkspace: (id: string, isOpen: boolean, select?: boolean) => void;
  onRequestRemoveWorkspace: (id: string, title: string) => void;
  onExpandWorkspace: (id: string) => void;
  onSetCreating: (value: boolean) => void;
  onReport: (error: unknown) => void;
  onPiRustSettings?: () => void;
  onAddWorkspaceRoot?: (cwd: string) => void;
  onOpenTerminal?: (cwd: string) => void;
  onOpenGit?: (cwd: string) => void;
  onSetLimits: (id: string, delta: number) => void;
  onClearGroupCollapse: (groupId: string) => void;
  renderSessionRow: (session: SessionSummary) => ReactNode;
  startPointerReorder: (
    e: ReactPointerEvent<HTMLElement>,
    kind: "group" | "workspace" | "session",
    id: string,
  ) => void;
  movePointerReorder: (e: ReactPointerEvent<HTMLElement>) => void;
  endPointerReorder: (e: ReactPointerEvent<HTMLElement>) => void;
  cancelPointerReorder: () => void;
}) {
  const t = useT();

  return (
    <>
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
                    if (suppressClickRef.current) {
                      suppressClickRef.current = false;
                      return;
                    }
                    onToggleGroup(group.id);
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
                      onClick={onRefreshSessions}
                    >
                      <HugeiconsIcon icon={Refresh01Icon} size={13} />
                    </button>
                    {!mobile && (
                      <button
                        type="button"
                        title="新建组"
                        aria-label="新建组"
                        onClick={() =>
                          onOpenGroupEdit({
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
                  onSelect={() => onOpenGroupEdit(group)}
                >
                  重命名组
                </ContextMenuItem>
                <ContextMenuItem
                  className={COMPACT_ITEM}
                  onSelect={() =>
                    onUpdateOrganization(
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
                const list = rows.filter((s) => s.workspaceId === workspace.id);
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
                              onToggleWorkspace(workspace.id, isOpen)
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
                              startPointerReorder(e, "workspace", workspace.id)
                            }
                            onPointerMove={movePointerReorder}
                            onPointerUp={endPointerReorder}
                            onPointerCancel={cancelPointerReorder}
                            onLostPointerCapture={cancelPointerReorder}
                            onClick={() => {
                              if (suppressClickRef.current) {
                                suppressClickRef.current = false;
                                return;
                              }
                              onToggleWorkspace(workspace.id, isOpen, true);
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
                                (harness.capabilities.installableInApp &&
                                  !harness.installed)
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
                                    onExpandWorkspace(workspace.id);
                                    onSetCreating(true);
                                    void useAgentStore
                                      .getState()
                                      .createSession(workspace.id, id)
                                      .catch(onReport)
                                      .finally(() => onSetCreating(false));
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
                                onRequestRemoveWorkspace(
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
                          .filter(
                            (harness) => harness.capabilities.installableInApp,
                          )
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
                                onExpandWorkspace(workspace.id);
                                onSetCreating(true);
                                void useAgentStore
                                  .getState()
                                  .createSession(workspace.id, harness.id)
                                  .catch(onReport)
                                  .finally(() => onSetCreating(false));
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
                                    onUpdateOrganization(
                                      assignAgentProjectGroup(
                                        organization,
                                        workspace.id,
                                        target.id,
                                      ),
                                    );
                                    onClearGroupCollapse(target.id);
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
                                onReport,
                              )
                            }
                          >
                            {t("Reveal in Finder")}
                          </ContextMenuItem>
                        )}
                        <ContextMenuItem
                          className={COMPACT_ITEM}
                          onSelect={() =>
                            void writeClipboardText(workspace.cwd).catch(
                              onReport,
                            )
                          }
                        >
                          复制路径
                        </ContextMenuItem>
                        <ContextMenuSeparator className="my-0.5" />
                        <ContextMenuItem
                          className={COMPACT_ITEM}
                          onSelect={() =>
                            onRequestRemoveWorkspace(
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
                        onClick={() => onSetLimits(workspace.id, SESSION_MORE)}
                      >
                        显示更多（{list.length - visible.length}）
                      </button>
                    )}
                  </section>
                );
              })}
        </section>
      ))}
    </>
  );
}
