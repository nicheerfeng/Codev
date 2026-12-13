import { ScrollArea } from "@/components/ui/scroll-area";
import { usePreferencesStore } from "@/modules/settings";
import { useGlobalShortcuts } from "@/modules/shortcuts";
import { useFileIconsReady } from "@/shared/file-icons";
import {
  assignRootToGroup,
  computeFlatGapForGroupMove,
  DEFAULT_WORKSPACE_GROUP_ID,
  getRootGroupId,
  getVisibleWorkspaceGroups,
  mergeNewCollapsedRoots,
  readFileTreeRootCollapsed,
  readWorkspaceOrganization,
  reorderWorkspaceGroups,
  rootBasename as basename,
  rootCollapseKey,
  type WorkspaceOrganization,
  writeFileTreeRootCollapsed,
  writeWorkspaceOrganization,
} from "@/shared/workspace-org";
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
import {
  ExplorerGroupEditDialog,
  ExplorerGroupSection,
  type GroupEditDraft,
} from "./ExplorerGroupSection";
import { ExplorerPropertiesDialog } from "./ExplorerPropertiesDialog";
import { EmptyExplorerContextMenu, RootSection } from "./ExplorerRootSection";
import { ExplorerSearch, type ExplorerSearchHandle } from "./ExplorerSearch";
import { ExplorerStatusBar } from "./ExplorerStatusBar";
import {
  ExplorerEmptyState,
  ExplorerRootDragGhost,
  ExplorerToolbar,
} from "./ExplorerToolbar";
import { copyToClipboard } from "./lib/contextActions";
import { useExplorerClipboard } from "./lib/useExplorerClipboard";
import { useFileTransfer } from "./lib/useFileTransfer";
import { useGroupReorder } from "./lib/useGroupReorder";
import { useRootActions } from "./lib/useRootActions";
import { useRootReorder } from "./lib/useRootReorder";
import { useSelectedFileMeta } from "./lib/useSelectedFileMeta";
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
    useFileIconsReady();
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
    const [groupEdit, setGroupEdit] = useState<GroupEditDraft | null>(null);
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
    const orderedDisplayRoots = useMemo(() => {
      if (visibleGroups.length === 0) return roots;
      return visibleGroups.flatMap((group) => rootsByGroup.get(group.id) ?? []);
    }, [roots, rootsByGroup, visibleGroups]);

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
    const refreshedTransferIds = useRef<Set<string>>(new Set());
    const { onPathDeleted } = treeProps;

    const {
      clipboard,
      copyPaths,
      cutPaths,
      deletePaths,
      pasteClipboard,
      pasteAvailable,
      handleExplorerKeyDown,
      rebaseClipboardPaths,
    } = useExplorerClipboard({
      roots,
      activeRoot,
      selectedPaths,
      setSelectedPaths,
      treeRefs,
      onPathDeleted,
      transferStart: transfer.start,
      transferClear: transfer.clear,
    });

    const startTransfer = useCallback(
      (sources: string[], toDir: string, copy: boolean) => {
        void transfer.start(sources, toDir, copy ? "copy" : "move");
      },
      [transfer.start],
    );

    const startExternalCopy = useCallback(
      (sources: string[], toDir: string) => {
        startTransfer(sources, toDir, true);
      },
      [startTransfer],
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

    const {
      rootRevealRequest,
      addRootIntoGroup,
      requestAddFolder,
      removeRoot,
      handleTreePathRenamed,
      renameRoot,
      revealRootPath,
      revealSearchDirectory,
      scheduleRevealRoot,
    } = useRootActions({
      roots,
      activeRoot,
      containerRef,
      treeRefs,
      organizationRef,
      updateOrganization,
      knownCollapsedRoots,
      setCollapsedRoots,
      setSelectedPaths,
      rebaseClipboardPaths,
      onAddRoot,
      onRemoveRoot,
      onRenameRoot,
      onSetActiveRoot,
      onPathRenamed: treeProps.onPathRenamed,
    });

    const selectPath = useCallback((path: string, multi: boolean) => {
      setSelectedPaths((paths) => {
        if (!multi) return [path];
        return paths.includes(path)
          ? paths.filter((item) => item !== path)
          : [...paths, path];
      });
    }, []);

    const selectRoot = useCallback(
      (root: string) => {
        setSelectedPaths([root]);
        onSetActiveRoot(root);
      },
      [onSetActiveRoot],
    );

    const getActiveTree = useCallback((): RootTreeHandle | null => {
      if (activeRoot) return treeRefs.current.get(activeRoot) ?? null;
      return null;
    }, [activeRoot]);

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
          onAddAsRoot={(targetPath) => addRootIntoGroup(targetPath, groupId)}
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
        revealRoot: scheduleRevealRoot,
      }),
      [focusActiveSearch, getActiveTree, scheduleRevealRoot],
    );

    return (
      <div
        ref={containerRef}
        className="flex h-full flex-col outline-none"
        tabIndex={0}
        role="tree"
        onKeyDown={handleExplorerKeyDown}
      >
        <ExplorerToolbar
          roots={roots}
          activeRoot={activeRoot}
          organization={organization}
          visibleGroups={visibleGroups}
          rootsByGroup={rootsByGroup}
          pasteAvailable={pasteAvailable}
          activeGitHandler={activeGitHandler}
          onFocusSearch={focusActiveSearch}
          onOpenCreateGroupDialog={openCreateGroupDialog}
          onRequestAddFolder={requestAddFolder}
          onEditGroup={setGroupEdit}
          onUpdateOrganization={updateOrganization}
          onPasteClipboard={pasteClipboard}
          onRemoveRoot={removeRoot}
        />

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
            onAddAsRoot={(targetPath) => {
              const ownerGroupId = searchRoot
                ? getRootGroupId(organizationRef.current, searchRoot)
                : undefined;
              addRootIntoGroup(targetPath, ownerGroupId);
            }}
            onCopyPaths={copyPaths}
            onCutPaths={cutPaths}
            clipboardAvailable={pasteAvailable}
            onPasteTo={(path) => void pasteClipboard(path)}
            selectedPaths={selectedPaths}
            onSelectPath={selectPath}
          />
        ) : null}

        {roots.length === 0 ? (
          <ExplorerEmptyState
            onRequestAddFolder={() => requestAddFolder()}
            onOpenCreateGroupDialog={() => openCreateGroupDialog()}
          />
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
                        const groupOpen =
                          !organization.collapsedGroups.includes(group.id);
                        const isGroupDropHighlight =
                          rootReorder.position?.mode === "header" &&
                          rootReorder.position.groupId === group.id;
                        return (
                          <ExplorerGroupSection
                            key={group.id || "__default__"}
                            group={group}
                            groupRoots={groupRoots}
                            groupOpen={groupOpen}
                            isGroupDropHighlight={isGroupDropHighlight}
                            isGroupDragging={
                              groupReorder.position?.sourceId === group.id
                            }
                            showTopGap={showGroupGap(groupIndex)}
                            showTrailingRootGap={showRootGap(
                              group.id,
                              groupRoots.length,
                              groupRoots,
                            )}
                            headerProps={groupReorder.headerProps(group.id)}
                            onRequestAddFolder={requestAddFolder}
                            onOpenCreateGroupDialog={openCreateGroupDialog}
                            onEditGroup={setGroupEdit}
                            onUpdateOrganization={updateOrganization}
                            renderRoot={renderRootSection}
                          />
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
          <ExplorerRootDragGhost
            source={rootReorder.position.source}
            clientX={rootReorder.position.clientX}
            clientY={rootReorder.position.clientY}
            orderedDisplayRoots={orderedDisplayRoots}
            draggedTargetGroupName={draggedTargetGroupName}
          />
        ) : null}
        <ExplorerGroupEditDialog
          groupEdit={groupEdit}
          organization={organization}
          onChangeGroupEdit={setGroupEdit}
          onUpdateOrganization={updateOrganization}
        />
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
