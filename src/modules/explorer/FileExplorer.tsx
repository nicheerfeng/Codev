import { Button } from "@/components/ui/button";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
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
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useT } from "@/lib/i18n";
import { replacePathPrefix } from "@/lib/pathPrefix";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { useGlobalShortcuts } from "@/modules/shortcuts";
import { currentWorkspaceEnv } from "@/modules/workspace";
import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon";
import Folder01Icon from "@hugeicons/core-free-icons/Folder01Icon";
import GitBranchIcon from "@hugeicons/core-free-icons/GitBranchIcon";
import Layers01Icon from "@hugeicons/core-free-icons/Layers01Icon";
import PlusSignIcon from "@hugeicons/core-free-icons/PlusSignIcon";
import Search01Icon from "@hugeicons/core-free-icons/Search01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { AgentProjectMenuItems } from "./AgentProjectMenuItems";
import { ExplorerPropertiesDialog } from "./ExplorerPropertiesDialog";
import { ExplorerSearch, type ExplorerSearchHandle } from "./ExplorerSearch";
import { ExplorerStatusBar } from "./ExplorerStatusBar";
import { InlineInput } from "./InlineInput";
import {
  type ExplorerClipboardPayload,
  selectExplorerClipboard,
} from "./lib/clipboardPriority";
import { copyToClipboard } from "./lib/contextActions";
import { folderIconUrl } from "./lib/iconResolver";
import { COMPACT_CONTENT, COMPACT_ITEM } from "./lib/menuItemClass";
import { rootBasename as basename, rootColor } from "./lib/rootColors";
import {
  mergeNewCollapsedRoots,
  readFileTreeRootCollapsed,
  rootCollapseKey,
  writeFileTreeRootCollapsed,
} from "./lib/rootCollapse";
import { useExplorerDnd } from "./lib/useExplorerDnd";
import { useFileTransfer } from "./lib/useFileTransfer";
import { cacheRenamedExpansion } from "./lib/useFileTree";
import { useGroupReorder } from "./lib/useGroupReorder";
import { useRootReorder } from "./lib/useRootReorder";
import { useSelectedFileMeta } from "./lib/useSelectedFileMeta";
import { useWorkspaceFolderDrop } from "./lib/useWorkspaceFolderDrop";
import {
  assignRootToGroup,
  collapseAllWorkspaceGroups,
  computeFlatGapForGroupMove,
  createWorkspaceGroup,
  DEFAULT_WORKSPACE_GROUP_ID,
  DEFAULT_WORKSPACE_GROUP_NAME,
  dissolveWorkspaceGroup,
  expandAllWorkspaceGroups,
  getRootGroupId,
  getVisibleWorkspaceGroups,
  migrateRenamedRootInOrganization,
  readWorkspaceOrganization,
  removeRootFromOrganization,
  renameWorkspaceGroup,
  reorderWorkspaceGroups,
  setGroupCollapsed,
  type WorkspaceOrganization,
  type WorkspaceProjectGroup,
  writeWorkspaceOrganization,
} from "./lib/workspaceOrganization";
import { RootTree, type RootTreeHandle, type RootTreeProps } from "./RootTree";

export type FileExplorerHandle = {
  focus: () => void;
  isFocused: () => boolean;
  focusSearch: () => void;
  revealRoot: (path: string) => void;
};

type Props = Omit<
  RootTreeProps,
  | "rootPath"
  | "selectedPaths"
  | "onSelectPath"
  | "onActivateRoot"
  | "showToolbar"
  | "onAddAsRoot"
  | "onRequestAddRoot"
> & {
  /** Imported workspace roots (forward-slash absolute paths). */
  roots: string[];
  activeRoot: string | null;
  onAddRoot: (path: string) => void;
  onRemoveRoot: (path: string) => void;
  onRenameRoot: (from: string, to: string) => void | Promise<void>;
  onReorderRoot: (source: string, gap: number) => void | Promise<void>;
  onSetActiveRoot: (path: string | null) => void;
  onOpenGit?: (root: string) => void;
};

type ClipboardKind = "files" | "directories" | "mixed";

type ExternalFileClipboard = ExplorerClipboardPayload;

/** 为文件树空白区域提供稳定的添加工作区目录菜单。 */
function EmptyExplorerContextMenu({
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
function RootSection({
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
  pathDropTarget?: RootTreeProps["pathDropTarget"];
  children: React.ReactNode;
}) {
  const t = useT();
  const [renaming, setRenaming] = useState(false);
  const [rootHeaderHovered, setRootHeaderHovered] = useState(false);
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
              src={folderIconUrl(basename(root), false, color)}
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

export const FileExplorer = memo(
  forwardRef<FileExplorerHandle, Props>(function FileExplorer(
    {
      roots,
      activeRoot,
      onAddRoot,
      onRemoveRoot,
      onRenameRoot,
      onReorderRoot,
      onSetActiveRoot,
      onOpenGit,
      ...treeProps
    },
    ref,
  ) {
    const t = useT();
    const gitUiEnabled = usePreferencesStore((s) => s.gitUiEnabled);
    const activeGitHandler = gitUiEnabled ? onOpenGit : undefined;
    const storedRootCollapsed = useRef(readFileTreeRootCollapsed());
    const [collapsedRoots, setCollapsedRoots] = useState<Set<string>>(
      () => storedRootCollapsed.current.keys,
    );
    const [propertiesPath, setPropertiesPath] = useState<string | null>(null);
    const knownCollapsedRoots = useRef(
      new Set(storedRootCollapsed.current.keys),
    );
    const seededCollapsedRoots = useRef(false);
    const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
    useEffect(() => {
      const keys = roots.map(rootCollapseKey);
      if (!seededCollapsedRoots.current) {
        seededCollapsedRoots.current = true;
        if (!storedRootCollapsed.current.ready) {
          knownCollapsedRoots.current = new Set(keys);
          setCollapsedRoots(new Set(keys));
          return;
        }
        knownCollapsedRoots.current = new Set([
          ...knownCollapsedRoots.current,
          ...keys,
        ]);
        return;
      }
      setCollapsedRoots((current) => {
        const next = mergeNewCollapsedRoots(
          current,
          knownCollapsedRoots.current,
          keys,
        );
        knownCollapsedRoots.current = next.known;
        return next.changed ? next.collapsed : current;
      });
    }, [roots]);
    useEffect(() => {
      if (!seededCollapsedRoots.current) return;
      writeFileTreeRootCollapsed(collapsedRoots);
    }, [collapsedRoots]);
    const setRootOpen = useCallback((root: string, nextOpen: boolean) => {
      const key = rootCollapseKey(root);
      setCollapsedRoots((current) => {
        const next = new Set(current);
        if (nextOpen) next.delete(key);
        else next.add(key);
        return next;
      });
    }, []);
    const [clipboard, setClipboard] = useState<{
      paths: string[];
      mode: "copy" | "move";
      kind: ClipboardKind;
      sequence: number;
    } | null>(null);
    const [externalClipboard, setExternalClipboard] =
      useState<ExternalFileClipboard | null>(null);
    const transfer = useFileTransfer();
    const selectedMeta = useSelectedFileMeta(treeProps.activeFilePath ?? null);
    const containerRef = useRef<HTMLDivElement>(null);
    const [organization, setOrganization] = useState<WorkspaceOrganization>(
      readWorkspaceOrganization,
    );
    const organizationRef = useRef(organization);
    organizationRef.current = organization;
    const updateOrganization = useCallback(
      (
        updater:
          | WorkspaceOrganization
          | ((prev: WorkspaceOrganization) => WorkspaceOrganization),
      ) => {
        setOrganization((prev) => {
          const next = typeof updater === "function" ? updater(prev) : updater;
          organizationRef.current = next;
          writeWorkspaceOrganization(next);
          return next;
        });
      },
      [],
    );
    const [groupEdit, setGroupEdit] = useState<{
      id: string;
      name: string;
      initialAssignRoot?: string;
    } | null>(null);
    const visibleGroups = useMemo(
      () => getVisibleWorkspaceGroups(organization),
      [organization],
    );
    const rootsByGroup = useMemo(() => {
      if (visibleGroups.length === 0) return new Map<string, string[]>();
      const grouped = new Map<string, string[]>(
        visibleGroups.map((group) => [group.id, []]),
      );
      for (const root of roots) {
        const owner = getRootGroupId(organization, root);
        const bucket =
          grouped.get(owner) ?? grouped.get(DEFAULT_WORKSPACE_GROUP_ID);
        bucket?.push(root);
      }
      return grouped;
    }, [organization, roots, visibleGroups]);
    /** 按当前面板展示顺序排列的根目录列表，保证同组与相邻目录顺次取色避免撞色。 */
    const orderedDisplayRoots = useMemo(() => {
      if (visibleGroups.length === 0) return roots;
      return visibleGroups.flatMap((group) => rootsByGroup.get(group.id) ?? []);
    }, [roots, rootsByGroup, visibleGroups]);

    /** 处理工作区根目录跨分类移动及同/跨分类排序持久化。 */
    const moveRootAcrossGroups = useCallback(
      async (source: string, targetGroupId: string, gap: number) => {
        const currentOrg = organizationRef.current;
        const flatGap = computeFlatGapForGroupMove(
          roots,
          currentOrg,
          source,
          targetGroupId,
          gap,
        );
        updateOrganization((prev) =>
          assignRootToGroup(prev, source, targetGroupId, true),
        );
        if (flatGap === null) return;
        try {
          await onReorderRoot(source, flatGap);
        } catch (error) {
          toast.error(`根目录排序保存失败：${String(error)}`);
        }
      },
      [onReorderRoot, roots, updateOrganization],
    );
    const rootReorder = useRootReorder(containerRef, moveRootAcrossGroups);
    const groupReorder = useGroupReorder(
      containerRef,
      useCallback(
        (sourceGroupId, gap) => {
          updateOrganization((prev) =>
            reorderWorkspaceGroups(prev, sourceGroupId, gap),
          );
        },
        [updateOrganization],
      ),
    );
    const showGroupGap = (gap: number) => {
      const pos = groupReorder.position;
      if (!pos || pos.gap !== gap) return false;
      const sourceIndex = visibleGroups.findIndex((g) => g.id === pos.sourceId);
      if (
        sourceIndex >= 0 &&
        (gap === sourceIndex || gap === sourceIndex + 1)
      ) {
        return false;
      }
      return true;
    };
    /** 仅显示实际改变顺序的根目录插入位置。 */
    const showRootGap = (
      groupId: string,
      gap: number,
      groupRoots: string[],
    ) => {
      const pos = rootReorder.position;
      if (pos?.mode !== "gap" || pos.groupId !== groupId || pos.gap !== gap) {
        return false;
      }
      const sourceIndex = groupRoots.indexOf(pos.source);
      if (
        sourceIndex >= 0 &&
        (gap === sourceIndex || gap === sourceIndex + 1)
      ) {
        return false;
      }
      return true;
    };
    const treeRefs = useRef<Map<string, RootTreeHandle>>(new Map());
    const rootRevealNonceRef = useRef(0);
    const [rootRevealRequest, setRootRevealRequest] = useState<{
      root: string;
      nonce: number;
      path: string;
    } | null>(null);
    const refreshedTransferIds = useRef<Set<string>>(new Set());
    const { onPathDeleted } = treeProps;

    /** 查询系统文件剪贴板及其变更序号。 */
    const readExternalClipboard = useCallback(async () => {
      return invoke<ExternalFileClipboard>("fs_get_file_clipboard").catch(
        () => null,
      );
    }, []);

    /** 刷新外部剪贴板快照，供右键菜单判断粘贴是否可用。 */
    const refreshExternalClipboard = useCallback(async () => {
      setExternalClipboard(await readExternalClipboard());
    }, [readExternalClipboard]);

    useEffect(() => {
      void refreshExternalClipboard();
      const onWindowFocus = () => void refreshExternalClipboard();
      window.addEventListener("focus", onWindowFocus);
      return () => window.removeEventListener("focus", onWindowFocus);
    }, [refreshExternalClipboard]);

    /** 将文件路径转换为当前文件树内部可执行的父目录。 */
    const parentPath = useCallback((path: string): string => {
      const index = path.lastIndexOf("/");
      return index > 0 ? path.slice(0, index) : path;
    }, []);

    /** 判断应用内剪切板内容是否全部为文件。 */
    const detectClipboardKind = useCallback(async (paths: string[]) => {
      const stats = await Promise.all(
        paths.map((path) =>
          invoke<{ kind: "file" | "dir" | "symlink" }>("fs_stat", {
            path,
            workspace: currentWorkspaceEnv(),
          }).catch(() => null),
        ),
      );
      if (stats.every((stat) => stat?.kind === "file")) return "files";
      if (stats.every((stat) => stat?.kind === "dir")) return "directories";
      return "mixed";
    }, []);

    /** 将选中路径放入应用内复制剪切板，不写入系统文本剪贴板。 */
    const copyPaths = useCallback(
      async (paths: string[]) => {
        const uniquePaths = [...new Set(paths)];
        if (uniquePaths.length === 0) return;
        const kind = await detectClipboardKind(uniquePaths);
        const system = await readExternalClipboard();
        if (system) setExternalClipboard(system);
        transfer.clear();
        setClipboard({
          paths: uniquePaths,
          mode: "copy",
          kind,
          sequence: system?.sequence ?? externalClipboard?.sequence ?? 0,
        });
      },
      [
        detectClipboardKind,
        externalClipboard?.sequence,
        readExternalClipboard,
        transfer.clear,
      ],
    );

    /** 将选中路径放入应用内剪切剪贴板。 */
    const cutPaths = useCallback(
      async (paths: string[]) => {
        const uniquePaths = [...new Set(paths)];
        if (uniquePaths.length === 0) return;
        const kind = await detectClipboardKind(uniquePaths);
        const system = await readExternalClipboard();
        if (system) setExternalClipboard(system);
        transfer.clear();
        setClipboard({
          paths: uniquePaths,
          mode: "move",
          kind,
          sequence: system?.sequence ?? externalClipboard?.sequence ?? 0,
        });
      },
      [
        detectClipboardKind,
        externalClipboard?.sequence,
        readExternalClipboard,
        transfer.clear,
      ],
    );

    /** 将复制、剪切和拖拽统一提交到后台迁移任务。 */
    const startTransfer = useCallback(
      (sources: string[], toDir: string, copy: boolean) => {
        void transfer.start(sources, toDir, copy ? "copy" : "move");
      },
      [transfer.start],
    );

    /** 处理系统文件拖入，统一作为复制任务执行。 */
    const startExternalCopy = useCallback(
      (sources: string[], toDir: string) => {
        startTransfer(sources, toDir, true);
      },
      [startTransfer],
    );

    /** 将外部拖入的目录直接登记为新的工作区根目录（新目录默认归入既有默认分类）。 */
    const addDroppedRoots = useCallback(
      (paths: string[]) => {
        for (const rawPath of paths) {
          const normalized = rawPath.replace(/\\/g, "/");
          const existing = roots.find(
            (r) => rootCollapseKey(r) === rootCollapseKey(normalized),
          );
          const ownerGroup = existing
            ? getRootGroupId(organizationRef.current, existing)
            : DEFAULT_WORKSPACE_GROUP_ID;
          updateOrganization((prev) =>
            setGroupCollapsed(prev, ownerGroup, false),
          );
          onAddRoot(normalized);
        }
      },
      [onAddRoot, roots, updateOrganization],
    );

    useWorkspaceFolderDrop({ onAddRoot: addDroppedRoots });

    /** 删除当前右键选中的文件或目录，并同步编辑器路径状态。 */
    const deletePaths = useCallback(
      async (paths: string[]) => {
        for (const path of paths) {
          try {
            await invoke("fs_delete", {
              path,
              workspace: currentWorkspaceEnv(),
            });
            onPathDeleted?.(path);
            const parent = parentPath(path);
            for (const [root, tree] of treeRefs.current) {
              if (parent === root || parent.startsWith(`${root}/`)) {
                tree.refreshPath(parent);
                break;
              }
            }
          } catch (error) {
            toast.error(`删除失败：${String(error)}`);
          }
        }
        setSelectedPaths([]);
      },
      [onPathDeleted, parentPath],
    );

    /** 通过 Ctrl+V 将应用内或系统文件剪贴板迁移到当前选中的目录。 */
    const pasteClipboard = useCallback(
      async (targetDirectory?: string) => {
        const system = await readExternalClipboard();
        if (system) setExternalClipboard(system);
        const pending = selectExplorerClipboard(clipboard, system);
        if (!pending || pending.paths.length === 0) return;
        const selected = selectedPaths[selectedPaths.length - 1];
        const destination =
          targetDirectory ?? selected ?? activeRoot ?? roots[0];
        if (!destination) return;
        try {
          let toDir = targetDirectory;
          if (!toDir) {
            const stat = await invoke<{ kind: "file" | "dir" | "symlink" }>(
              "fs_stat",
              { path: destination, workspace: currentWorkspaceEnv() },
            );
            toDir = stat.kind === "dir" ? destination : parentPath(destination);
          }
          const norm = (value: string) =>
            value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
          const normDest = norm(toDir);
          const includesSelf = pending.paths.some(
            (source) => norm(source) === normDest,
          );
          if (includesSelf) {
            if (pending.mode === "move") {
              toast.info("项目已在当前目录中");
              return;
            }
            const parent = parentPath(toDir);
            if (norm(parent) !== normDest) {
              toDir = parent;
            }
          }
          const result = await transfer.start(
            pending.paths,
            toDir,
            pending.mode === "copy" ? "copy" : "move",
          );
          if (pending.mode === "move" && result?.status === "completed") {
            if (pending.source === "internal") setClipboard(null);
            setExternalClipboard(null);
          }
        } catch (error) {
          toast.error(`迁移启动失败：${String(error)}`);
        }
      },
      [
        activeRoot,
        clipboard,
        parentPath,
        readExternalClipboard,
        roots,
        selectedPaths,
        transfer.start,
      ],
    );

    const pasteAvailable =
      selectExplorerClipboard(clipboard, externalClipboard) !== null;

    /** 仅在文件树获得焦点时接管复制、剪切、粘贴快捷键。 */
    const handleExplorerKeyDown = useCallback(
      (event: React.KeyboardEvent<HTMLDivElement>) => {
        const target = event.target as HTMLElement;
        if (
          target.closest("input, textarea, [contenteditable='true']") ||
          !(event.ctrlKey || event.metaKey)
        ) {
          return;
        }
        const key = event.key.toLowerCase();
        if (key === "c" && selectedPaths.length > 0) {
          event.preventDefault();
          copyPaths(selectedPaths);
        } else if (key === "x" && selectedPaths.length > 0) {
          event.preventDefault();
          cutPaths(selectedPaths);
        } else if (key === "v") {
          event.preventDefault();
          void pasteClipboard();
        }
      },
      [copyPaths, cutPaths, pasteClipboard, selectedPaths],
    );

    useEffect(() => {
      const current = transfer.event;
      if (
        !current ||
        (current.status !== "completed" &&
          current.status !== "failed" &&
          current.status !== "cancelled") ||
        refreshedTransferIds.current.has(current.id)
      ) {
        return;
      }
      refreshedTransferIds.current.add(current.id);
      for (const tree of treeRefs.current.values()) tree.refresh();
    }, [transfer.event]);

    /** 直接打开系统目录选择器并把所选目录加入工作区；未指定分类时归入既有默认分类。 */
    const requestAddFolder = useCallback(
      (defaultPath?: unknown, targetGroupId?: string) => {
        void open({
          directory: true,
          multiple: false,
          defaultPath:
            typeof defaultPath === "string" ? defaultPath : undefined,
          title: t("Select folder"),
        })
          .then((result) => {
            if (typeof result !== "string") return;
            const normalized = result.replace(/\\/g, "/");
            if (targetGroupId !== undefined) {
              updateOrganization((prev) =>
                assignRootToGroup(prev, normalized, targetGroupId, true),
              );
            } else {
              const existing = roots.find(
                (r) => rootCollapseKey(r) === rootCollapseKey(normalized),
              );
              const ownerGroup = existing
                ? getRootGroupId(organizationRef.current, existing)
                : DEFAULT_WORKSPACE_GROUP_ID;
              updateOrganization((prev) =>
                setGroupCollapsed(prev, ownerGroup, false),
              );
            }
            onAddRoot(normalized);
          })
          .catch((cause) => {
            console.error("[Codev] folder picker failed:", cause);
          });
      },
      [onAddRoot, roots, t, updateOrganization],
    );

    /** 更新整个侧栏共享的 Ctrl/⌘ 多选路径集合。 */
    const selectPath = useCallback((path: string, multi: boolean) => {
      setSelectedPaths((paths) => {
        if (!multi) return [path];
        return paths.includes(path)
          ? paths.filter((item) => item !== path)
          : [...paths, path];
      });
    }, []);

    /** 选择工作区根目录并清理之前残留的子目录选择。 */
    const selectRoot = useCallback(
      (root: string) => {
        setSelectedPaths([root]);
        onSetActiveRoot(root);
      },
      [onSetActiveRoot],
    );

    /** 移除项目根目录时同步清理侧栏中的选中路径与分类归属。 */
    const removeRoot = useCallback(
      (root: string) => {
        setSelectedPaths((paths) =>
          paths.filter((path) => path !== root && !path.startsWith(`${root}/`)),
        );
        updateOrganization((prev) => removeRootFromOrganization(prev, root));
        onRemoveRoot(root);
      },
      [onRemoveRoot, updateOrganization],
    );

    /** 同步目录重命名影响的共享选中项、剪贴板和标签路径。 */
    const handleTreePathRenamed = useCallback(
      (from: string, to: string) => {
        setSelectedPaths((paths) =>
          paths.map((path) => replacePathPrefix(path, from, to)),
        );
        setClipboard((current) =>
          current
            ? {
                ...current,
                paths: current.paths.map((path) =>
                  replacePathPrefix(path, from, to),
                ),
              }
            : null,
        );
        treeProps.onPathRenamed?.(from, to);
      },
      [treeProps.onPathRenamed],
    );

    /** 重命名磁盘根目录并同步工作区、展开缓存和关联路径。 */
    const renameRoot = useCallback(
      async (root: string, newName: string) => {
        const trimmed = newName.trim();
        if (!trimmed || trimmed === basename(root)) return;
        if (/[\\/]/.test(trimmed)) {
          toast.error("名称不能包含路径分隔符");
          return;
        }
        const separator = root.lastIndexOf("/");
        if (separator < 0) return;
        const to = `${root.slice(0, separator + 1)}${trimmed}`;
        try {
          await invoke("fs_rename", {
            from: root,
            to,
            workspace: currentWorkspaceEnv(),
          });
          cacheRenamedExpansion(
            root,
            to,
            treeRefs.current.get(root)?.expandedPaths() ?? [],
          );
          const fromKey = rootCollapseKey(root);
          const toKey = rootCollapseKey(to);
          if (fromKey !== toKey) {
            knownCollapsedRoots.current.delete(fromKey);
            knownCollapsedRoots.current.add(toKey);
            setCollapsedRoots((current) => {
              if (!current.has(fromKey)) return current;
              const next = new Set(current);
              next.delete(fromKey);
              next.add(toKey);
              return next;
            });
          }
          handleTreePathRenamed(root, to);
          updateOrganization((prev) =>
            migrateRenamedRootInOrganization(prev, root, to),
          );
          await onRenameRoot(root, to);
        } catch (error) {
          toast.error(`重命名失败：${String(error)}`);
        }
      },
      [handleTreePathRenamed, onRenameRoot, updateOrganization],
    );

    const getActiveTree = useCallback((): RootTreeHandle | null => {
      if (activeRoot) return treeRefs.current.get(activeRoot) ?? null;
      return null;
    }, [activeRoot]);

    /** 在目标根树挂载后定位目录，并消费请求以免后续渲染重复展开。 */
    const revealRootPath = useCallback((root: string, path: string) => {
      treeRefs.current.get(root)?.revealPath(path);
      setRootRevealRequest(null);
    }, []);

    /** 将搜索命中的目录路由到拥有它的工作区根树。 */
    const revealSearchDirectory = useCallback(
      (path: string) => {
        const target = path.replace(/\\/g, "/").replace(/\/+$/, "");
        let owner: string | null = null;
        for (const root of roots) {
          const normalized = root.replace(/\\/g, "/").replace(/\/+$/, "");
          if (
            (target === normalized || target.startsWith(`${normalized}/`)) &&
            (!owner || normalized.length > owner.length)
          ) {
            owner = root;
          }
        }
        if (owner) {
          const ownerGroupId = getRootGroupId(organizationRef.current, owner);
          updateOrganization((prev) =>
            setGroupCollapsed(prev, ownerGroupId, false),
          );
          const nonce = ++rootRevealNonceRef.current;
          setRootRevealRequest({ root: owner, nonce, path });
          onSetActiveRoot(owner);
        }
      },
      [onSetActiveRoot, roots, updateOrganization],
    );

    const [searchOpen, setSearchOpen] = useState(false);
    const [searchActive, setSearchActive] = useState(false);
    const [searchScope, setSearchScope] = useState<string | null>(null);
    const searchRef = useRef<ExplorerSearchHandle>(null);

    const searchRoot = searchScope ?? activeRoot ?? roots[0] ?? null;

    const searchScopeLabel = (() => {
      if (!searchRoot) return undefined;
      const norm = searchRoot.replace(/\\/g, "/").replace(/\/+$/, "");
      const owner = roots.find((r) => {
        const rn = r.replace(/\\/g, "/").replace(/\/+$/, "");
        return norm === rn || norm.startsWith(`${rn}/`);
      });
      if (!owner) return basename(searchRoot) || searchRoot;
      const on = owner.replace(/\\/g, "/").replace(/\/+$/, "");
      const base = basename(owner) || owner;
      if (norm === on) return base;
      return `${base}/${norm.slice(on.length + 1)}`;
    })();

    const openSearchInFolder = useCallback((dirPath?: string | null) => {
      setSearchScope(dirPath ?? null);
      setSearchOpen(true);
      requestAnimationFrame(() => searchRef.current?.focus());
    }, []);

    /** 在当前选中的目录（或项目根）打开文件搜索。 */
    const focusActiveSearch = useCallback(() => {
      if (selectedPaths.length === 1) {
        const chosen = selectedPaths[0];
        if (roots.includes(chosen)) {
          openSearchInFolder(chosen);
          return;
        }
        for (const handle of treeRefs.current.values()) {
          const dir = handle.selectedDir();
          if (dir) {
            openSearchInFolder(dir);
            return;
          }
        }
      }
      openSearchInFolder(activeRoot ?? roots[0] ?? null);
    }, [activeRoot, openSearchInFolder, roots, selectedPaths]);

    useGlobalShortcuts({
      "explorer.search": () => {
        if (searchRef.current?.isFocused()) {
          setSearchOpen(false);
          return;
        }
        focusActiveSearch();
      },
    });

    const openCreateGroupDialog = useCallback((initialAssignRoot?: string) => {
      setGroupEdit({
        id: crypto.randomUUID(),
        name: "",
        initialAssignRoot,
      });
    }, []);

    const renderRootSection = (
      root: string,
      groupId: string,
      groupIndex: number,
      groupRoots: string[],
    ) => (
      <RootSection
        key={root}
        reorderHeaderProps={rootReorder.headerProps(root)}
        insertBefore={showRootGap(groupId, groupIndex, groupRoots)}
        dragging={rootReorder.position?.source === root}
        root={root}
        roots={orderedDisplayRoots}
        selected={selectedPaths.includes(root)}
        revealRequest={
          rootRevealRequest?.root === root ? rootRevealRequest : null
        }
        onRevealPath={revealRootPath}
        onActivate={() => onSetActiveRoot(root)}
        onSelectRoot={() => selectRoot(root)}
        onOpenGit={activeGitHandler}
        onRemove={() => removeRoot(root)}
        onCopy={() => void copyToClipboard(root)}
        onRename={(name) => void renameRoot(root, name)}
        onCreateFile={() => treeRefs.current.get(root)?.createFile()}
        onCreateFolder={() => treeRefs.current.get(root)?.createFolder()}
        onAddFolder={() => requestAddFolder(root, groupId)}
        onSearchInFolder={() => openSearchInFolder(root)}
        onOpenTerminal={
          treeProps.onRevealInTerminal
            ? () => treeProps.onRevealInTerminal?.(root)
            : undefined
        }
        onPaste={pasteAvailable ? () => void pasteClipboard(root) : undefined}
        onShowProperties={() => setPropertiesPath(root)}
        groups={visibleGroups}
        currentGroupId={groupId}
        onMoveToGroup={(targetId) => {
          updateOrganization((prev) =>
            assignRootToGroup(prev, root, targetId, true),
          );
        }}
        onCreateGroupAndMove={() => openCreateGroupDialog(root)}
        open={!collapsedRoots.has(rootCollapseKey(root))}
        onOpenChange={(nextOpen) => setRootOpen(root, nextOpen)}
        pathDropTarget={treeProps.pathDropTarget}
      >
        <RootTree
          ref={(h) => {
            if (h) treeRefs.current.set(root, h);
            else treeRefs.current.delete(root);
          }}
          rootPath={root}
          onAddAsRoot={onAddRoot}
          onRequestAddRoot={() => requestAddFolder(root, groupId)}
          selectedPaths={selectedPaths}
          onSelectPath={selectPath}
          onActivateRoot={() => onSetActiveRoot(root)}
          onSearchInFolder={openSearchInFolder}
          showToolbar={false}
          {...treeProps}
          onPathRenamed={handleTreePathRenamed}
          onRevealDirectory={revealSearchDirectory}
          onTransfer={startTransfer}
          onExternalCopy={startExternalCopy}
          onCopyPaths={copyPaths}
          onCutPaths={cutPaths}
          onDeletePaths={deletePaths}
          onShowProperties={(targetPath) => setPropertiesPath(targetPath)}
          clipboardAvailable={pasteAvailable}
          onPasteTo={(path) => void pasteClipboard(path)}
          sharedScroll
        />
      </RootSection>
    );

    const draggedTargetGroupName = useMemo(() => {
      const pos = rootReorder.position;
      if (!pos || visibleGroups.length === 0) return null;
      const sourceGroupId = getRootGroupId(organization, pos.source);
      if (pos.gap === null || pos.groupId === sourceGroupId) return null;
      return (
        visibleGroups.find((group) => group.id === pos.groupId)?.name ?? null
      );
    }, [organization, rootReorder.position, visibleGroups]);

    const pendingRevealRootRef = useRef<string | null>(null);
    const applyRevealRoot = useCallback(
      (rawPath: string): boolean => {
        const targetKey = rootCollapseKey(rawPath);
        if (!targetKey) return false;
        const matched = roots.find(
          (root) => rootCollapseKey(root) === targetKey,
        );
        if (!matched) return false;
        const ownerGroupId = getRootGroupId(organizationRef.current, matched);
        updateOrganization((prev) =>
          setGroupCollapsed(prev, ownerGroupId, false),
        );
        setSelectedPaths([matched]);
        onSetActiveRoot(matched);
        requestAnimationFrame(() => {
          const container = containerRef.current;
          if (!container) return;
          const targetEl = Array.from(
            container.querySelectorAll<HTMLElement>("[data-fs-path]"),
          ).find((el) => el.dataset.fsPath === matched);
          const header =
            targetEl?.querySelector<HTMLElement>("[data-root-reorder-header]") ??
            targetEl;
          header?.scrollIntoView({ block: "nearest" });
        });
        return true;
      },
      [onSetActiveRoot, roots, updateOrganization],
    );
    useEffect(() => {
      if (!pendingRevealRootRef.current) return;
      if (applyRevealRoot(pendingRevealRootRef.current)) {
        pendingRevealRootRef.current = null;
      }
    }, [applyRevealRoot]);

    useImperativeHandle(
      ref,
      () => ({
        focus: () => {
          getActiveTree()?.focus() ?? containerRef.current?.focus();
        },
        isFocused: () => {
          const c = containerRef.current;
          if (!c) return false;
          const active = document.activeElement;
          return active instanceof Node && c.contains(active);
        },
        focusSearch: () => focusActiveSearch(),
        revealRoot: (path: string) => {
          if (!applyRevealRoot(path)) {
            pendingRevealRootRef.current = path;
          }
        },
      }),
      [applyRevealRoot, focusActiveSearch, getActiveTree],
    );

    return (
      <div
        ref={containerRef}
        className="flex h-full flex-col outline-none"
        tabIndex={0}
        role="tree"
        onKeyDown={handleExplorerKeyDown}
      >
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
                  focusActiveSearch();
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
                    <HugeiconsIcon
                      icon={Layers01Icon}
                      size={13}
                      strokeWidth={2}
                    />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className={COMPACT_CONTENT}>
                  <DropdownMenuItem
                    className={COMPACT_ITEM}
                    onSelect={() => openCreateGroupDialog()}
                  >
                    <HugeiconsIcon
                      icon={Layers01Icon}
                      size={13}
                      strokeWidth={2}
                    />
                    <span>新建项目分类…</span>
                  </DropdownMenuItem>
                  {organization.groups.length > 0 ? (
                    <>
                      <DropdownMenuSeparator className="my-0.5" />
                      <DropdownMenuItem
                        className={COMPACT_ITEM}
                        onSelect={() =>
                          updateOrganization(expandAllWorkspaceGroups)
                        }
                      >
                        全部展开分类
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        className={COMPACT_ITEM}
                        onSelect={() =>
                          updateOrganization(collapseAllWorkspaceGroups)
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
                                requestAddFolder(undefined, group.id)
                              }
                            >
                              添加文件夹到此分类…
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              className={COMPACT_ITEM}
                              onSelect={() => setGroupEdit(group)}
                            >
                              重命名分类
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              className={COMPACT_ITEM}
                              onSelect={() =>
                                updateOrganization((prev) =>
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
                  requestAddFolder();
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
                  <HugeiconsIcon
                    icon={GitBranchIcon}
                    size={13}
                    strokeWidth={2}
                  />
                </Button>
              )}
            </div>
          </ContextMenuTrigger>
          <ContextMenuContent className={COMPACT_CONTENT}>
            {pasteAvailable && activeRoot ? (
              <ContextMenuItem
                className={COMPACT_ITEM}
                onSelect={() => void pasteClipboard(activeRoot)}
              >
                <span>{t("Paste")}</span>
                <ContextMenuShortcut>Ctrl+V</ContextMenuShortcut>
              </ContextMenuItem>
            ) : null}
            <ContextMenuItem
              className={COMPACT_ITEM}
              onSelect={() => requestAddFolder()}
            >
              {t("Add folder to workspace")}
            </ContextMenuItem>
            <ContextMenuItem
              className={COMPACT_ITEM}
              onSelect={() => openCreateGroupDialog()}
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
                    onSelect={() => removeRoot(root)}
                  >
                    {t("Remove from workspace")} · {basename(root)}
                  </ContextMenuItem>
                ))}
              </>
            ) : null}
          </ContextMenuContent>
        </ContextMenu>

        {searchRoot ? (
          <ExplorerSearch
            ref={searchRef}
            rootPath={searchRoot}
            scopeLabel={searchScopeLabel}
            onClearScope={
              searchScope && activeRoot && searchScope !== activeRoot
                ? () => setSearchScope(activeRoot)
                : undefined
            }
            onOpenFile={treeProps.onOpenFile}
            onRevealDirectory={(path) => {
              setSearchOpen(false);
              revealSearchDirectory(path);
            }}
            open={searchOpen}
            onRequestClose={() => setSearchOpen(false)}
            onActiveChange={setSearchActive}
            onRevealInTerminal={treeProps.onRevealInTerminal}
            onAddAsRoot={onAddRoot}
            onCopyPaths={copyPaths}
            onCutPaths={cutPaths}
            clipboardAvailable={pasteAvailable}
            onPasteTo={(path) => void pasteClipboard(path)}
            selectedPaths={selectedPaths}
            onSelectPath={selectPath}
          />
        ) : null}

        {roots.length === 0 ? (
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
                onSelect={() => requestAddFolder()}
              >
                {t("Add folder to workspace")}
              </ContextMenuItem>
              <ContextMenuItem
                className={COMPACT_ITEM}
                onSelect={() => openCreateGroupDialog()}
              >
                新建项目分类…
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
        ) : (
          <EmptyExplorerContextMenu
            onAddFolder={() => requestAddFolder()}
            onCreateGroup={() => openCreateGroupDialog()}
            onPaste={
              pasteAvailable && activeRoot
                ? () => void pasteClipboard(activeRoot)
                : undefined
            }
          >
            <div
              className={`min-h-0 min-w-0 flex-1 ${searchActive ? "hidden" : ""}`}
              data-explorer-empty=""
            >
              <ScrollArea className="explorer-scroll-flow h-full min-h-0 min-w-0">
                <div className="min-w-0">
                  {visibleGroups.length === 0 ? (
                    <>
                      {roots.map((root, index) =>
                        renderRootSection(root, "", index, roots),
                      )}
                      {showRootGap("", roots.length, roots) && (
                        <div className="relative h-0">
                          <span className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 bg-[#7894b0]" />
                        </div>
                      )}
                    </>
                  ) : (
                    <>
                      {visibleGroups.map((group, groupIndex) => {
                        const groupRoots = rootsByGroup.get(group.id) ?? [];
                        const groupOpen = !organization.collapsedGroups.includes(
                          group.id,
                        );
                        const isGroupDropHighlight =
                          rootReorder.position?.mode === "header" &&
                          rootReorder.position.groupId === group.id;
                        const isGroupDragging =
                          groupReorder.position?.sourceId === group.id;
                        const isCustomGroup =
                          group.id !== DEFAULT_WORKSPACE_GROUP_ID;
                        return (
                          <section
                            key={group.id || "__default__"}
                            data-workspace-group-id={group.id}
                            className={`relative min-w-0 ${isGroupDragging ? "opacity-50" : ""}`}
                          >
                            {showGroupGap(groupIndex) && (
                              <span className="pointer-events-none absolute inset-x-0 top-0 z-20 h-0.5 bg-[#7894b0]" />
                            )}
                            <ContextMenu>
                              <ContextMenuTrigger asChild>
                                <div
                                  {...groupReorder.headerProps(group.id)}
                                  data-workspace-group-header={group.id}
                                  data-workspace-group-expanded={
                                    groupOpen ? "true" : "false"
                                  }
                                  className={`group/wsgroup flex h-7 items-center gap-1 border-b border-border/50 px-1.5 text-[11px] font-medium select-none transition-colors ${
                                    isGroupDropHighlight
                                      ? "bg-primary/15 text-foreground ring-1 ring-inset ring-primary"
                                      : "bg-muted/25 text-muted-foreground hover:bg-muted/45 hover:text-foreground"
                                  }`}
                                >
                                <button
                                  type="button"
                                  aria-expanded={groupOpen}
                                  className="flex min-w-0 flex-1 items-center gap-1 text-left"
                                  onClick={() =>
                                    updateOrganization((prev) =>
                                      setGroupCollapsed(
                                        prev,
                                        group.id,
                                        groupOpen,
                                      ),
                                    )
                                  }
                                  onDoubleClick={(event) => {
                                    if (!isCustomGroup) return;
                                    event.stopPropagation();
                                    setGroupEdit(group);
                                  }}
                                  title={
                                    isCustomGroup
                                      ? `${group.name}（双击可重命名，支持拖入工作区根目录）`
                                      : `${group.name}（未归类及新增目录默认位置，支持拖入工作区根目录）`
                                  }
                                >
                                  <span className="flex size-4 shrink-0 items-center justify-center">
                                    <HugeiconsIcon
                                      icon={
                                        groupOpen
                                          ? ArrowDown01Icon
                                          : ArrowRight01Icon
                                      }
                                      size={12}
                                    />
                                  </span>
                                  <span className="min-w-0 flex-1 truncate">
                                    {group.name}
                                  </span>
                                  <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground/70">
                                    {groupRoots.length}
                                  </span>
                                </button>
                                  <button
                                    type="button"
                                    data-workspace-group-add=""
                                    className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground group-hover/wsgroup:opacity-100 focus-visible:opacity-100"
                                  onPointerDown={(event) =>
                                    event.stopPropagation()
                                  }
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    requestAddFolder(undefined, group.id);
                                  }}
                                  title={`向“${group.name}”添加文件夹`}
                                  aria-label={`向“${group.name}”添加文件夹`}
                                >
                                  <HugeiconsIcon
                                    icon={PlusSignIcon}
                                    size={11}
                                    strokeWidth={2}
                                  />
                                </button>
                              </div>
                            </ContextMenuTrigger>
                            <ContextMenuContent className={COMPACT_CONTENT}>
                              <ContextMenuItem
                                className={COMPACT_ITEM}
                                onSelect={() =>
                                  requestAddFolder(undefined, group.id)
                                }
                              >
                                添加文件夹到此分类…
                              </ContextMenuItem>
                              <ContextMenuItem
                                className={COMPACT_ITEM}
                                onSelect={() => openCreateGroupDialog()}
                              >
                                新建项目分类…
                              </ContextMenuItem>
                              {isCustomGroup ? (
                                <>
                                  <ContextMenuSeparator className="my-0.5" />
                                  <ContextMenuItem
                                    className={COMPACT_ITEM}
                                    onSelect={() => setGroupEdit(group)}
                                  >
                                    重命名分类
                                  </ContextMenuItem>
                                  <ContextMenuItem
                                    className={COMPACT_ITEM}
                                    onSelect={() =>
                                      updateOrganization((prev) =>
                                        dissolveWorkspaceGroup(prev, group.id),
                                      )
                                    }
                                  >
                                    解散分类（保留文件夹）
                                  </ContextMenuItem>
                                </>
                              ) : null}
                            </ContextMenuContent>
                          </ContextMenu>
                          {groupOpen ? (
                            <div className="min-w-0">
                              {groupRoots.length === 0 ? (
                                <div
                                  data-workspace-group-empty={group.id}
                                  className={`border-b border-border/40 px-3 py-2 text-[11px] transition-colors ${
                                    isGroupDropHighlight
                                      ? "bg-primary/10 text-primary"
                                      : "text-muted-foreground/70"
                                  }`}
                                >
                                  暂无目录，可将根目录卡片拖入此分类
                                </div>
                              ) : (
                                <>
                                  {groupRoots.map((root, index) =>
                                    renderRootSection(
                                      root,
                                      group.id,
                                      index,
                                      groupRoots,
                                    ),
                                  )}
                                  {showRootGap(
                                    group.id,
                                    groupRoots.length,
                                    groupRoots,
                                  ) && (
                                    <div className="relative h-0">
                                      <span className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 bg-[#7894b0]" />
                                    </div>
                                  )}
                                </>
                              )}
                            </div>
                          ) : null}
                          </section>
                        );
                      })}
                      {showGroupGap(visibleGroups.length) && (
                        <div className="relative h-0">
                          <span className="pointer-events-none absolute inset-x-0 bottom-0 z-20 h-0.5 bg-[#7894b0]" />
                        </div>
                      )}
                    </>
                  )}
                </div>
              </ScrollArea>
            </div>
          </EmptyExplorerContextMenu>
        )}
        {rootReorder.position ? (
          <div
            className="pointer-events-none fixed z-50 flex items-center gap-1.5 rounded-md border border-border bg-popover/95 px-2 py-1 text-xs font-medium text-popover-foreground shadow-md backdrop-blur-xs"
            style={{
              left: rootReorder.position.clientX + 12,
              top: rootReorder.position.clientY + 8,
            }}
          >
            <img
              src={folderIconUrl(
                basename(rootReorder.position.source),
                false,
                rootColor(rootReorder.position.source, orderedDisplayRoots),
              )}
              alt=""
              height={13}
              width={13}
              className="shrink-0"
            />
            <span className="max-w-44 truncate">
              {basename(rootReorder.position.source) ||
                rootReorder.position.source}
            </span>
            {draggedTargetGroupName ? (
              <span className="text-[11px] text-primary">
                → {draggedTargetGroupName}
              </span>
            ) : null}
          </div>
        ) : null}
        <Dialog
          open={!!groupEdit}
          onOpenChange={(open) => {
            if (!open) setGroupEdit(null);
          }}
        >
          <DialogContent showCloseButton={false}>
            <DialogTitle>
              {organization.groups.some((group) => group.id === groupEdit?.id)
                ? "重命名项目分类"
                : "新建项目分类"}
            </DialogTitle>
            <DialogDescription>
              将工作区根目录按项目或业务分类整理，支持跨分类拖拽与排序。
            </DialogDescription>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (!groupEdit?.name.trim()) return;
                const trimmedName = groupEdit.name.trim();
                const exists = organization.groups.some(
                  (group) => group.id === groupEdit.id,
                );
                updateOrganization((prev) => {
                  if (exists) {
                    return renameWorkspaceGroup(
                      prev,
                      groupEdit.id,
                      trimmedName,
                    );
                  }
                  const created = createWorkspaceGroup(
                    prev,
                    trimmedName,
                    groupEdit.id,
                  );
                  let next = created.organization;
                  if (groupEdit.initialAssignRoot && created.group) {
                    next = assignRootToGroup(
                      next,
                      groupEdit.initialAssignRoot,
                      created.group.id,
                      true,
                    );
                  }
                  return next;
                });
                setGroupEdit(null);
              }}
            >
              <Input
                autoFocus
                aria-label="分类名称"
                placeholder="输入项目分类名称"
                value={groupEdit?.name ?? ""}
                onChange={(event) =>
                  setGroupEdit((current) =>
                    current
                      ? { ...current, name: event.target.value }
                      : current,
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
        <ExplorerStatusBar
          transfer={transfer.event}
          selectedMeta={selectedMeta}
          clipboard={
            clipboard
              ? { mode: clipboard.mode, count: clipboard.paths.length }
              : null
          }
          onCancel={() => void transfer.cancel()}
          onUndo={() => void transfer.undo()}
          onClear={transfer.clear}
        />
        <ExplorerPropertiesDialog
          path={propertiesPath}
          onClose={() => setPropertiesPath(null)}
        />
      </div>
    );
  }),
);
