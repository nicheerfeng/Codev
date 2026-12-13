import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useT } from "@/lib/i18n";
import { folderIconUrl, useFileIconsReady } from "@/shared/file-icons";
import { COMPACT_CONTENT, COMPACT_ITEM } from "@/shared/ui-primitives";
import {
  collapseAllWorkspaceGroups,
  DEFAULT_WORKSPACE_GROUP_ID,
  dissolveWorkspaceGroup,
  expandAllWorkspaceGroups,
  rootBasename as basename,
  rootColor,
  type WorkspaceOrganization,
  type WorkspaceProjectGroup,
} from "@/shared/workspace-org";
import Folder01Icon from "@hugeicons/core-free-icons/Folder01Icon";
import GitBranchIcon from "@hugeicons/core-free-icons/GitBranchIcon";
import Layers01Icon from "@hugeicons/core-free-icons/Layers01Icon";
import PlusSignIcon from "@hugeicons/core-free-icons/PlusSignIcon";
import Search01Icon from "@hugeicons/core-free-icons/Search01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { copyToClipboard } from "./lib/contextActions";

type ExplorerToolbarProps = {
  roots: string[];
  activeRoot: string | null;
  organization: WorkspaceOrganization;
  visibleGroups: WorkspaceProjectGroup[];
  rootsByGroup: Map<string, string[]>;
  pasteAvailable: boolean;
  activeGitHandler?: (root: string) => void;
  onFocusSearch: () => void;
  onOpenCreateGroupDialog: (initialAssignRoot?: string) => void;
  onRequestAddFolder: (defaultPath?: unknown, targetGroupId?: string) => void;
  onEditGroup: (group: WorkspaceProjectGroup) => void;
  onUpdateOrganization: (
    updater:
      | WorkspaceOrganization
      | ((prev: WorkspaceOrganization) => WorkspaceOrganization),
  ) => void;
  onPasteClipboard: (root: string) => Promise<void>;
  onRemoveRoot: (root: string) => void;
};

export function ExplorerToolbar({
  roots,
  activeRoot,
  organization,
  visibleGroups,
  rootsByGroup,
  pasteAvailable,
  activeGitHandler,
  onFocusSearch,
  onOpenCreateGroupDialog,
  onRequestAddFolder,
  onEditGroup,
  onUpdateOrganization,
  onPasteClipboard,
  onRemoveRoot,
}: ExplorerToolbarProps) {
  const t = useT();

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          className="flex h-8 shrink-0 items-center gap-1 border-b border-border/60 px-2"
          data-workspace-folder-drop=""
        >
          <span className="flex min-w-0 flex-1 items-center truncate text-xs font-medium text-foreground/80">
            {t("Workspace")}
          </span>
          <Button
            variant="ghost"
            size="icon"
            className="size-6 text-muted-foreground hover:text-foreground disabled:opacity-35"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              onFocusSearch();
            }}
            disabled={!activeRoot}
            title={t("Search files")}
            aria-label={t("Search files")}
          >
            <HugeiconsIcon icon={Search01Icon} size={13} strokeWidth={2} />
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="size-6 text-muted-foreground hover:text-foreground"
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => event.stopPropagation()}
                title="项目管理"
                aria-label="项目管理"
              >
                <HugeiconsIcon icon={Layers01Icon} size={13} strokeWidth={2} />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className={COMPACT_CONTENT}>
              <DropdownMenuItem
                className={COMPACT_ITEM}
                onSelect={() => onOpenCreateGroupDialog()}
              >
                <HugeiconsIcon icon={Layers01Icon} size={13} strokeWidth={2} />
                <span>新建项目分类…</span>
              </DropdownMenuItem>
              {organization.groups.length > 0 ? (
                <>
                  <DropdownMenuSeparator className="my-0.5" />
                  <DropdownMenuItem
                    className={COMPACT_ITEM}
                    onSelect={() =>
                      onUpdateOrganization(expandAllWorkspaceGroups)
                    }
                  >
                    全部展开分类
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className={COMPACT_ITEM}
                    onSelect={() =>
                      onUpdateOrganization(collapseAllWorkspaceGroups)
                    }
                  >
                    全部折叠分类
                  </DropdownMenuItem>
                  <DropdownMenuSeparator className="my-0.5" />
                  {visibleGroups
                    .filter((group) => group.id !== DEFAULT_WORKSPACE_GROUP_ID)
                    .map((group) => (
                      <DropdownMenuSub key={group.id}>
                        <DropdownMenuSubTrigger className={COMPACT_ITEM}>
                          <span className="min-w-0 flex-1 truncate">
                            {group.name}
                          </span>
                          <span className="ml-2 text-[10px] tabular-nums text-muted-foreground">
                            {(rootsByGroup.get(group.id) ?? []).length}
                          </span>
                        </DropdownMenuSubTrigger>
                        <DropdownMenuSubContent className={COMPACT_CONTENT}>
                          <DropdownMenuItem
                            className={COMPACT_ITEM}
                            onSelect={() =>
                              onRequestAddFolder(undefined, group.id)
                            }
                          >
                            添加文件夹到此分类…
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            className={COMPACT_ITEM}
                            onSelect={() => onEditGroup(group)}
                          >
                            重命名分类
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            className={COMPACT_ITEM}
                            onSelect={() =>
                              onUpdateOrganization((prev) =>
                                dissolveWorkspaceGroup(prev, group.id),
                              )
                            }
                          >
                            解散分类（保留文件夹）
                          </DropdownMenuItem>
                        </DropdownMenuSubContent>
                      </DropdownMenuSub>
                    ))}
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            variant="ghost"
            size="icon"
            className="size-6 text-muted-foreground hover:text-foreground"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              onRequestAddFolder();
            }}
            title={t("Add folder to workspace")}
            aria-label={t("Add folder to workspace")}
          >
            <HugeiconsIcon icon={PlusSignIcon} size={13} strokeWidth={2} />
          </Button>
          {activeGitHandler && (
            <Button
              variant="ghost"
              size="icon"
              className="size-6 text-muted-foreground hover:text-foreground disabled:opacity-35"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                const target = activeRoot ?? roots[0];
                if (target) activeGitHandler(target);
              }}
              disabled={roots.length === 0}
              title="打开 Git 工作台"
              aria-label="打开 Git 工作台"
            >
              <HugeiconsIcon icon={GitBranchIcon} size={13} strokeWidth={2} />
            </Button>
          )}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className={COMPACT_CONTENT}>
        {pasteAvailable && activeRoot ? (
          <ContextMenuItem
            className={COMPACT_ITEM}
            onSelect={() => void onPasteClipboard(activeRoot)}
          >
            <span>{t("Paste")}</span>
            <ContextMenuShortcut>Ctrl+V</ContextMenuShortcut>
          </ContextMenuItem>
        ) : null}
        <ContextMenuItem
          className={COMPACT_ITEM}
          onSelect={() => onRequestAddFolder()}
        >
          {t("Add folder to workspace")}
        </ContextMenuItem>
        <ContextMenuItem
          className={COMPACT_ITEM}
          onSelect={() => onOpenCreateGroupDialog()}
        >
          新建项目分类…
        </ContextMenuItem>
        {roots.length > 0 ? (
          <>
            <ContextMenuSeparator className="my-0.5" />
            {roots.map((root) => (
              <ContextMenuItem
                key={`copy:${root}`}
                className={COMPACT_ITEM}
                onSelect={() => void copyToClipboard(root)}
              >
                {t("Copy Path")} · {basename(root)}
              </ContextMenuItem>
            ))}
            {roots.map((root) => (
              <ContextMenuItem
                key={`remove:${root}`}
                className={COMPACT_ITEM}
                onSelect={() => onRemoveRoot(root)}
              >
                {t("Remove from workspace")} · {basename(root)}
              </ContextMenuItem>
            ))}
          </>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
}

export function ExplorerEmptyState({
  onRequestAddFolder,
  onOpenCreateGroupDialog,
}: {
  onRequestAddFolder: () => void;
  onOpenCreateGroupDialog: () => void;
}) {
  const t = useT();
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center"
          data-workspace-folder-drop=""
        >
          <HugeiconsIcon
            icon={Folder01Icon}
            size={24}
            strokeWidth={1.5}
            className="text-muted-foreground"
          />
          <div className="text-xs text-muted-foreground">
            {t("No folders in workspace")}
          </div>
          <div className="text-[11px] text-muted-foreground/70">
            {t("Choose a project folder to add to the file tree.")}
          </div>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className={COMPACT_CONTENT}>
        <ContextMenuItem
          className={COMPACT_ITEM}
          onSelect={() => onRequestAddFolder()}
        >
          {t("Add folder to workspace")}
        </ContextMenuItem>
        <ContextMenuItem
          className={COMPACT_ITEM}
          onSelect={() => onOpenCreateGroupDialog()}
        >
          新建项目分类…
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

export function ExplorerRootDragGhost({
  source,
  clientX,
  clientY,
  orderedDisplayRoots,
  draggedTargetGroupName,
}: {
  source: string;
  clientX: number;
  clientY: number;
  orderedDisplayRoots: string[];
  draggedTargetGroupName: string | null;
}) {
  const iconsReady = useFileIconsReady();
  return (
    <div
      data-web-overlay="true"
      className="pointer-events-none fixed z-50 flex items-center gap-1.5 rounded-md border border-border bg-popover/95 px-2 py-1 text-xs font-medium text-popover-foreground shadow-md backdrop-blur-xs"
      style={{ left: clientX + 12, top: clientY + 8 }}
    >
      <img
        src={folderIconUrl(
          basename(source),
          false,
          rootColor(source, orderedDisplayRoots),
          iconsReady,
        )}
        alt=""
        height={13}
        width={13}
        className="shrink-0"
      />
      <span className="max-w-44 truncate">{basename(source) || source}</span>
      {draggedTargetGroupName ? (
        <span className="text-[11px] text-primary">
          → {draggedTargetGroupName}
        </span>
      ) : null}
    </div>
  );
}
