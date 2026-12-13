import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { useT } from "@/lib/i18n";
import { folderIconUrl, useFileIconsReady } from "@/shared/file-icons";
import { COMPACT_CONTENT, COMPACT_ITEM } from "@/shared/ui-primitives";
import {
  DEFAULT_WORKSPACE_GROUP_ID,
  DEFAULT_WORKSPACE_GROUP_NAME,
  rootBasename as basename,
  rootColor,
  type WorkspaceProjectGroup,
} from "@/shared/workspace-org";
import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { AgentProjectMenuItems } from "./AgentProjectMenuItems";
import { InlineInput } from "./InlineInput";
import { useExplorerDnd } from "./lib/useExplorerDnd";
import type { ExplorerPathDropTarget } from "./lib/useExplorerDnd";

/** 为文件树空白区域提供稳定的添加工作区目录菜单。 */
export function EmptyExplorerContextMenu({
  onAddFolder,
  onCreateGroup,
  onPaste,
  children,
}: {
  onAddFolder: () => void;
  onCreateGroup?: () => void;
  onPaste?: () => void;
  children: React.ReactNode;
}) {
  const t = useT();
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className={COMPACT_CONTENT}>
        {onPaste ? (
          <ContextMenuItem className={COMPACT_ITEM} onSelect={onPaste}>
            <span>{t("Paste")}</span>
            <ContextMenuShortcut>Ctrl+V</ContextMenuShortcut>
          </ContextMenuItem>
        ) : null}
        <ContextMenuItem className={COMPACT_ITEM} onSelect={onAddFolder}>
          {t("Add folder to workspace")}
        </ContextMenuItem>
        {onCreateGroup ? (
          <ContextMenuItem className={COMPACT_ITEM} onSelect={onCreateGroup}>
            新建项目分类…
          </ContextMenuItem>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** 保留项目根目录的可见分组与独立管理入口。 */
export function RootSection({
  reorderHeaderProps,
  insertBefore,
  dragging = false,
  root,
  roots,
  selected,
  revealRequest,
  onRevealPath,
  onActivate,
  onSelectRoot,
  onOpenGit,
  onRemove,
  onCopy,
  onRename,
  onCreateFile,
  onCreateFolder,
  onAddFolder,
  onSearchInFolder,
  onOpenTerminal,
  onPaste,
  onShowProperties,
  groups = [],
  currentGroupId = DEFAULT_WORKSPACE_GROUP_ID,
  onMoveToGroup,
  onCreateGroupAndMove,
  open,
  onOpenChange,
  pathDropTarget,
  children,
}: {
  reorderHeaderProps: React.HTMLAttributes<HTMLDivElement>;
  insertBefore: boolean;
  dragging?: boolean;
  root: string;
  roots: string[];
  selected: boolean;
  revealRequest: { nonce: number; path: string } | null;
  onRevealPath: (root: string, path: string) => void;
  onActivate: () => void;
  onSelectRoot: () => void;
  onOpenGit?: (root: string) => void;
  onRemove: () => void;
  onCopy: () => void;
  onRename: (name: string) => void;
  onCreateFile: () => void;
  onCreateFolder: () => void;
  onAddFolder: () => void;
  onSearchInFolder?: () => void;
  onOpenTerminal?: () => void;
  onPaste?: () => void;
  onShowProperties?: () => void;
  groups?: WorkspaceProjectGroup[];
  currentGroupId?: string;
  onMoveToGroup?: (groupId: string) => void;
  onCreateGroupAndMove?: () => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pathDropTarget?: ExplorerPathDropTarget;
  children: React.ReactNode;
}) {
  const t = useT();
  const [renaming, setRenaming] = useState(false);
  const [rootHeaderHovered, setRootHeaderHovered] = useState(false);
  const iconsReady = useFileIconsReady();
  const color = rootColor(root, roots);
  const canRename = root !== "/" && !/^[A-Za-z]:\/$/.test(root);
  const rootDnd = useExplorerDnd({
    rootPath: root,
    isDir: (path) => path === root,
    selectedPaths: [root],
    onMove: () => {},
    pathDropTarget,
  });

  useEffect(() => {
    if (!revealRequest) return;
    onOpenChange(true);
    const frame = requestAnimationFrame(() =>
      onRevealPath(root, revealRequest.path),
    );
    return () => cancelAnimationFrame(frame);
  }, [onOpenChange, onRevealPath, revealRequest, root]);

  return (
    <div
      className="relative flex min-w-0 flex-col border-b border-border/50"
      data-explorer-drop=""
      data-fs-path={root}
      data-fs-kind="dir"
    >
      {insertBefore && (
        <span className="pointer-events-none absolute inset-x-0 top-0 z-20 h-0.5 bg-[#7894b0]" />
      )}
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            {...reorderHeaderProps}
            data-root-reorder-header=""
            className={`group/root relative mx-1 my-0.5 flex h-7 shrink-0 cursor-pointer items-center gap-1 overflow-hidden rounded-sm border px-1.5 text-xs font-medium select-none transition-colors ${
              selected
                ? "border-primary/35 bg-primary/12 text-foreground shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--primary)_10%,transparent)] hover:bg-primary/16"
                : "border-transparent hover:bg-accent/70"
            } ${dragging ? "opacity-50" : ""}`}
            style={{
              color: "var(--foreground)",
            }}
            onMouseEnter={() => setRootHeaderHovered(true)}
            onMouseLeave={() => setRootHeaderHovered(false)}
            onPointerDown={(event) => {
              reorderHeaderProps.onPointerDown?.(event);
              rootDnd.onPointerDown(event);
            }}
            onClickCapture={(event) => {
              reorderHeaderProps.onClickCapture?.(event);
              rootDnd.onClickCapture(event);
            }}
            onContextMenu={() => onSelectRoot()}
            onClick={() => {
              onSelectRoot();
              onActivate();
              onOpenChange(!open);
            }}
            title={root}
          >
            {selected && (
              <span className="pointer-events-none absolute top-1.5 bottom-1.5 left-0 w-0.5 rounded-full bg-primary" />
            )}
            <button
              type="button"
              className="size-4 shrink-0 text-muted-foreground hover:text-foreground"
              onClick={(event) => {
                event.stopPropagation();
                onOpenChange(!open);
              }}
              aria-label={open ? t("Collapse") : t("Expand")}
            >
              <span className="inline-block text-[10px] leading-4">
                {open ? "▾" : "▸"}
              </span>
            </button>
            <img
              src={folderIconUrl(basename(root), false, color, iconsReady)}
              alt=""
              height={14}
              width={14}
              className="mx-0.5 shrink-0"
            />
            {renaming ? (
              <span
                className="flex min-w-0 flex-1"
                onClick={(event) => event.stopPropagation()}
              >
                <InlineInput
                  initial={basename(root)}
                  onCommit={(name) => {
                    setRenaming(false);
                    onRename(name);
                  }}
                  onCancel={() => setRenaming(false)}
                />
              </span>
            ) : (
              <span className="min-w-0 flex-1 truncate pr-1">
                {basename(root) || root}
              </span>
            )}
            <button
              type="button"
              data-root-remove=""
              className="flex size-5 shrink-0 items-center justify-center text-foreground/80 transition-[opacity,color] hover:text-foreground focus-visible:text-foreground"
              style={{
                opacity: rootHeaderHovered ? 1 : 0,
                pointerEvents: rootHeaderHovered ? "auto" : "none",
              }}
              onClick={(event) => {
                event.stopPropagation();
                onRemove();
              }}
              aria-label={t("Remove root")}
              title={t("Remove from workspace")}
            >
              <HugeiconsIcon icon={Cancel01Icon} size={11} strokeWidth={1.5} />
            </button>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent className={COMPACT_CONTENT}>
          {onSearchInFolder ? (
            <ContextMenuItem
              className={COMPACT_ITEM}
              onSelect={onSearchInFolder}
            >
              在此文件夹中搜索
            </ContextMenuItem>
          ) : null}
          {onOpenTerminal ? (
            <ContextMenuItem className={COMPACT_ITEM} onSelect={onOpenTerminal}>
              {t("New terminal")}
            </ContextMenuItem>
          ) : null}
          <AgentProjectMenuItems cwd={root} />
          {(onMoveToGroup || onCreateGroupAndMove) && (
            <ContextMenuSub>
              <ContextMenuSubTrigger className={COMPACT_ITEM}>
                移动到分类
              </ContextMenuSubTrigger>
              <ContextMenuSubContent className={COMPACT_CONTENT}>
                {(groups.length > 0
                  ? groups
                  : [
                      {
                        id: DEFAULT_WORKSPACE_GROUP_ID,
                        name: DEFAULT_WORKSPACE_GROUP_NAME,
                      },
                    ]
                ).map((group) => (
                  <ContextMenuItem
                    key={group.id || "__default__"}
                    className={COMPACT_ITEM}
                    disabled={group.id === currentGroupId}
                    onSelect={() => onMoveToGroup?.(group.id)}
                  >
                    <span className="min-w-0 flex-1 truncate">
                      {group.name}
                    </span>
                    {group.id === currentGroupId ? (
                      <span className="text-[10px] text-muted-foreground">
                        当前
                      </span>
                    ) : null}
                  </ContextMenuItem>
                ))}
                {onCreateGroupAndMove ? (
                  <>
                    <ContextMenuSeparator className="my-0.5" />
                    <ContextMenuItem
                      className={COMPACT_ITEM}
                      onSelect={onCreateGroupAndMove}
                    >
                      新建分类并移入…
                    </ContextMenuItem>
                  </>
                ) : null}
              </ContextMenuSubContent>
            </ContextMenuSub>
          )}
          <ContextMenuItem className={COMPACT_ITEM} onSelect={onAddFolder}>
            {t("Add folder to workspace")}
          </ContextMenuItem>
          {onOpenGit ? (
            <ContextMenuItem
              className={COMPACT_ITEM}
              onSelect={() => onOpenGit(root)}
            >
              Git 管理…
            </ContextMenuItem>
          ) : null}
          <ContextMenuItem
            className={COMPACT_ITEM}
            onSelect={() =>
              void revealItemInDir(root).catch((error) =>
                toast.error("无法在文件管理器中显示", {
                  description: String(error),
                }),
              )
            }
          >
            {t("Reveal in Finder")}
          </ContextMenuItem>
          <ContextMenuSeparator className="my-0.5" />
          <ContextMenuItem
            className={COMPACT_ITEM}
            onSelect={() => {
              onOpenChange(true);
              requestAnimationFrame(onCreateFile);
            }}
          >
            {t("New file")}
          </ContextMenuItem>
          <ContextMenuItem
            className={COMPACT_ITEM}
            onSelect={() => {
              onOpenChange(true);
              requestAnimationFrame(onCreateFolder);
            }}
          >
            {t("New folder")}
          </ContextMenuItem>
          {onPaste ? (
            <ContextMenuItem className={COMPACT_ITEM} onSelect={onPaste}>
              <span>{t("Paste")}</span>
              <ContextMenuShortcut>Ctrl+V</ContextMenuShortcut>
            </ContextMenuItem>
          ) : null}
          <ContextMenuItem
            className={COMPACT_ITEM}
            disabled={!canRename}
            onSelect={() => setRenaming(true)}
          >
            {t("Rename")}
          </ContextMenuItem>
          <ContextMenuSeparator className="my-0.5" />
          <ContextMenuItem className={COMPACT_ITEM} onSelect={onCopy}>
            {t("Copy Path")}
          </ContextMenuItem>
          {onShowProperties ? (
            <ContextMenuItem
              className={COMPACT_ITEM}
              onSelect={onShowProperties}
            >
              属性
            </ContextMenuItem>
          ) : null}
          <ContextMenuSeparator className="my-0.5" />
          <ContextMenuItem className={COMPACT_ITEM} onSelect={onRemove}>
            {t("Remove from workspace")}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      {open ? <div className="min-w-0 pt-1">{children}</div> : null}
    </div>
  );
}
