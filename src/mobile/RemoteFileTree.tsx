import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { HostDirEntry } from "@/shared/transport";
import {
  DEFAULT_WORKSPACE_GROUP_ID,
  dissolveWorkspaceGroup,
  getOrderedDisplayRoots,
  getRootGroupId,
  getVisibleWorkspaceGroups,
  reorderWorkspaceGroups,
  rootBasename,
  rootColor,
  setGroupCollapsed,
  type WorkspaceOrganization,
  type WorkspaceProjectGroup,
} from "@/shared/workspace-org";
import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import File01Icon from "@hugeicons/core-free-icons/File01Icon";
import Folder01Icon from "@hugeicons/core-free-icons/Folder01Icon";
import MoreHorizontalIcon from "@hugeicons/core-free-icons/MoreHorizontalIcon";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  type RemoteFileActions,
  type RemoteFileGroupOptions,
  RemoteFileMenuItems,
} from "./RemoteFileMenuItems";
import { fileKey } from "./remoteTabs";

type Props = {
  reveal?: { path: string };
  roots: string[];
  activeRoot: string | null;
  selectedDirectory: string | null;
  selectedPath: string | null;
  showHidden: boolean;
  refreshKey: number;
  compact: boolean;
  onReadDir: (path: string, showHidden: boolean) => Promise<HostDirEntry[]>;
  onDirectorySelect: (path: string) => void;
  actions: RemoteFileActions;
  onRootSelect: (path: string) => void;
  organization: WorkspaceOrganization;
  onUpdateOrganization: (next: WorkspaceOrganization) => void;
  onOpenCreateGroup: (initialRoot?: string) => void;
  onOpenRenameGroup: (group: WorkspaceProjectGroup) => void;
};

type NodeProps = Pick<
  Props,
  | "reveal"
  | "selectedDirectory"
  | "selectedPath"
  | "showHidden"
  | "refreshKey"
  | "compact"
  | "onReadDir"
  | "onDirectorySelect"
  | "actions"
  | "onRootSelect"
> & {
  path: string;
  name: string;
  directory: boolean;
  depth: number;
  autoExpand?: boolean;
  accentColor?: string;
  groupOptions?: RemoteFileGroupOptions;
};

function TreeNode({
  path,
  name,
  directory,
  depth,
  autoExpand = false,
  accentColor,
  groupOptions,
  ...tree
}: NodeProps) {
  const entryRef = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(autoExpand);
  const [loaded, setLoaded] = useState<{
    entries: HostDirEntry[];
    hidden: boolean;
    refresh: number;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const { onReadDir, showHidden, refreshKey, reveal } = tree;
  useEffect(() => {
    if (!directory || !reveal) return;
    const target = fileKey(reveal.path);
    const key = fileKey(path).replace(/\/$/, "");
    if (target === key || target.startsWith(`${key}/`)) setExpanded(true);
    if (target === key) entryRef.current?.scrollIntoView({ block: "nearest" });
  }, [directory, reveal, path]);

  useEffect(() => {
    if (autoExpand) setExpanded(true);
  }, [autoExpand]);

  useEffect(() => {
    if (!directory || !expanded) return;
    if (loaded?.hidden === showHidden && loaded.refresh === refreshKey) return;
    let alive = true;
    setLoading(true);
    setError("");
    void onReadDir(path, showHidden)
      .then((entries) => {
        if (alive)
          setLoaded({ entries, hidden: showHidden, refresh: refreshKey });
      })
      .catch((reason) => {
        if (alive)
          setError(String(reason instanceof Error ? reason.message : reason));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [directory, expanded, loaded, onReadDir, path, refreshKey, showHidden]);

  const target = { path, directory, isRoot: directory && depth === 0 };
  const selected = directory
    ? fileKey(tree.selectedDirectory ?? "") === fileKey(path)
    : fileKey(tree.selectedPath ?? "") === fileKey(path);
  return (
    <div>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            className={`group flex min-w-0 items-center rounded-md ${selected ? "bg-accent text-accent-foreground" : "hover:bg-accent/50"}`}
          >
            <button
              type="button"
              ref={entryRef}
              title={path}
              aria-expanded={directory ? expanded : undefined}
              onClick={() => {
                if (directory) {
                  tree.onDirectorySelect(path);
                  if (depth === 0) tree.onRootSelect(path);
                  setExpanded((value) => !value);
                } else tree.actions.open(path);
              }}
              className={`flex min-w-0 flex-1 items-center gap-1.5 pr-1 text-left text-[13px] ${tree.compact ? "min-h-8" : "min-h-11"} ${depth === 0 ? "font-medium" : ""}`}
              style={{ paddingLeft: 6 + depth * 14 }}
            >
              {directory ? (
                <HugeiconsIcon
                  icon={expanded ? ArrowDown01Icon : ArrowRight01Icon}
                  size={13}
                  className="shrink-0 text-muted-foreground"
                />
              ) : (
                <span className="w-[13px] shrink-0" />
              )}
              <HugeiconsIcon
                icon={directory ? Folder01Icon : File01Icon}
                size={15}
                className="shrink-0 text-muted-foreground"
                style={accentColor ? { color: accentColor } : undefined}
              />
              {accentColor && (
                <span
                  aria-hidden="true"
                  className="size-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: accentColor }}
                />
              )}
              <span className="min-w-0 truncate">{name}</span>
            </button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  title={`${name}的操作`}
                  aria-label={`${name}的操作`}
                  className={`mr-0.5 grid shrink-0 place-items-center rounded text-muted-foreground hover:bg-accent focus-visible:opacity-100 ${tree.compact ? "size-7 opacity-0 group-hover:opacity-100 data-[state=open]:opacity-100" : "size-10"}`}
                >
                  <HugeiconsIcon icon={MoreHorizontalIcon} size={16} />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <RemoteFileMenuItems
                  target={target}
                  actions={tree.actions}
                  dropdown
                  groupOptions={depth === 0 ? groupOptions : undefined}
                />
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <RemoteFileMenuItems
            target={target}
            actions={tree.actions}
            groupOptions={depth === 0 ? groupOptions : undefined}
          />
        </ContextMenuContent>
      </ContextMenu>
      {directory && (
        <div hidden={!expanded}>
          {loading && (
            <p className="px-8 py-1 text-xs text-muted-foreground">正在加载…</p>
          )}
          {error && (
            <p
              role="alert"
              className="break-words px-5 py-2 text-xs text-destructive"
            >
              {error}
            </p>
          )}
          {!loading && !error && loaded?.entries.length === 0 && (
            <p className="px-8 py-1 text-xs text-muted-foreground">空文件夹</p>
          )}
          {loaded?.entries.map((entry) => (
            <TreeNode
              key={entry.name}
              {...tree}
              path={`${path.replace(/[\\/]+$/, "")}/${entry.name}`}
              name={entry.name}
              directory={entry.kind === "dir"}
              depth={depth + 1}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function GroupMenuItems({
  group,
  index,
  total,
  dropdown = false,
  organization,
  onUpdateOrganization,
  onOpenCreateGroup,
  onOpenRenameGroup,
}: {
  group: WorkspaceProjectGroup;
  index: number;
  total: number;
  dropdown?: boolean;
  organization: WorkspaceOrganization;
  onUpdateOrganization: (next: WorkspaceOrganization) => void;
  onOpenCreateGroup: (initialRoot?: string) => void;
  onOpenRenameGroup: (group: WorkspaceProjectGroup) => void;
}) {
  const Item = dropdown ? DropdownMenuItem : ContextMenuItem;
  const Separator = dropdown ? DropdownMenuSeparator : ContextMenuSeparator;
  const isCustom = group.id !== DEFAULT_WORKSPACE_GROUP_ID;
  return (
    <>
      <Item onSelect={() => onOpenCreateGroup()}>新建项目分类…</Item>
      {isCustom && (
        <>
          <Item onSelect={() => onOpenRenameGroup(group)}>重命名分类</Item>
          <Item
            onSelect={() =>
              onUpdateOrganization(dissolveWorkspaceGroup(organization, group.id))
            }
          >
            解散分类（保留文件夹）
          </Item>
        </>
      )}
      {total > 1 && (
        <>
          <Separator />
          <Item
            disabled={index === 0}
            onSelect={() =>
              onUpdateOrganization(
                reorderWorkspaceGroups(organization, group.id, index - 1),
              )
            }
          >
            上移分类
          </Item>
          <Item
            disabled={index >= total - 1}
            onSelect={() =>
              onUpdateOrganization(
                reorderWorkspaceGroups(organization, group.id, index + 2),
              )
            }
          >
            下移分类
          </Item>
        </>
      )}
    </>
  );
}

/** Each directory owns its expansion and cached children, preserving sibling branches. */
export function RemoteFileTree({
  roots,
  activeRoot,
  organization,
  onUpdateOrganization,
  onOpenCreateGroup,
  onOpenRenameGroup,
  ...tree
}: Props) {
  const visibleGroups = useMemo(
    () => getVisibleWorkspaceGroups(organization),
    [organization],
  );
  const orderedRoots = useMemo(
    () => getOrderedDisplayRoots(roots, organization),
    [roots, organization],
  );
  const renderRoot = (root: string, showColor: boolean) => {
    const currentGroupId = getRootGroupId(organization, root);
    return (
      <TreeNode
        key={root}
        {...tree}
        path={root}
        name={rootBasename(root)}
        directory
        depth={0}
        autoExpand={root === activeRoot}
        accentColor={showColor ? rootColor(root, orderedRoots) : undefined}
        groupOptions={{ groups: visibleGroups, currentGroupId }}
      />
    );
  };

  return (
    <div className="reader-scrollbar min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-1.5 py-1">
      {visibleGroups.length > 0 ? (
        <div className="flex flex-col gap-1">
          {visibleGroups.map((group, index) => {
            const groupRoots = roots.filter(
              (root) => getRootGroupId(organization, root) === group.id,
            );
            const groupOpen = !organization.collapsedGroups.includes(group.id);
            return (
              <section
                key={group.id || "__default__"}
                data-remote-workspace-group-id={group.id}
                className="min-w-0"
              >
                <ContextMenu>
                  <ContextMenuTrigger asChild>
                    <div className="group/wsgroup flex h-7 items-center gap-1 rounded-md border-b border-border/50 px-1.5 text-[11px] font-medium select-none hover:bg-accent/40">
                      <button
                        type="button"
                        aria-expanded={groupOpen}
                        onClick={() =>
                          onUpdateOrganization(
                            setGroupCollapsed(organization, group.id, groupOpen),
                          )
                        }
                        className="flex min-w-0 flex-1 items-center gap-1 text-left"
                      >
                        <HugeiconsIcon
                          icon={groupOpen ? ArrowDown01Icon : ArrowRight01Icon}
                          size={12}
                          className="shrink-0 text-muted-foreground"
                        />
                        <span className="min-w-0 flex-1 truncate">
                          {group.name}
                        </span>
                        <span className="shrink-0 text-[10px] text-muted-foreground">
                          {groupRoots.length}
                        </span>
                      </button>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button
                            type="button"
                            title={`${group.name}分类操作`}
                            aria-label={`${group.name}分类操作`}
                            className={`grid shrink-0 place-items-center rounded text-muted-foreground hover:bg-accent focus-visible:opacity-100 ${tree.compact ? "size-5 opacity-0 group-hover/wsgroup:opacity-100 data-[state=open]:opacity-100" : "size-6"}`}
                          >
                            <HugeiconsIcon icon={MoreHorizontalIcon} size={14} />
                          </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <GroupMenuItems
                            group={group}
                            index={index}
                            total={visibleGroups.length}
                            dropdown
                            organization={organization}
                            onUpdateOrganization={onUpdateOrganization}
                            onOpenCreateGroup={onOpenCreateGroup}
                            onOpenRenameGroup={onOpenRenameGroup}
                          />
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </ContextMenuTrigger>
                  <ContextMenuContent>
                    <GroupMenuItems
                      group={group}
                      index={index}
                      total={visibleGroups.length}
                      organization={organization}
                      onUpdateOrganization={onUpdateOrganization}
                      onOpenCreateGroup={onOpenCreateGroup}
                      onOpenRenameGroup={onOpenRenameGroup}
                    />
                  </ContextMenuContent>
                </ContextMenu>
                {groupOpen && (
                  <div className="pt-0.5">
                    {groupRoots.length > 0 ? (
                      groupRoots.map((root) => renderRoot(root, true))
                    ) : (
                      <p className="px-6 py-1.5 text-[11px] text-muted-foreground">
                        暂无文件夹
                      </p>
                    )}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      ) : (
        roots.map((root) => renderRoot(root, false))
      )}
      {roots.length === 0 && (
        <p className="p-5 text-center text-xs text-muted-foreground">
          通过右上角添加工作区目录
        </p>
      )}
    </div>
  );
}
