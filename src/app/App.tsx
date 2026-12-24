import { GlobalTitleTooltip } from "@/components/GlobalTitleTooltip";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { confirmDialog } from "@/lib/confirmDialog";
import { getLaunchDir } from "@/lib/launchDir";
import { USE_CUSTOM_WINDOW_CONTROLS } from "@/lib/platform";
import {
  composeExplorerPathDropTargets,
  createAgentComposerPathDropTarget,
  subscribeDesktopWindowFocus,
  useAgentReminderPreferences,
  useAgentStore,
  useDesktopBotFloatLifecycle,
  useTaskbarUnreadBadge,
} from "@/modules/agent";
import { CommandPalette } from "@/modules/command-palette";
import {
  NewEditorDialog,
  useApplyEditorFontSize,
  useEditorFileSync,
} from "@/modules/editor";
import type { FileExplorerHandle } from "@/modules/explorer";
import { Header, type SearchInlineHandle } from "@/modules/header";
import { NotepadPopover } from "@/modules/notepad";
import { NOTEPAD_PLUGIN_ID, usePluginStore } from "@/modules/plugins";
import { ImageLightbox } from "@/modules/reader";
import { openSettingsWindow, usePreferencesStore } from "@/modules/settings";
import { useSidebarPanel } from "@/modules/sidebar";
import {
  useSpacePersistence,
  useSpaces,
  useSpacesBoot,
} from "@/modules/spaces";
import {
  DEFAULT_SPACE_ID,
  hasTabUnsavedChanges,
  TabSwitcherHud,
  useTabs,
  useWindowTitle,
  useWorkspaceCwd,
  useWorkspaceRoots,
} from "@/modules/tabs";
import { leafHasForegroundProcess, leafIds, useTerminalFileDrop } from "@/modules/terminal";
import { ThemeProvider, useThemeFileEditing } from "@/modules/theme";
import { useUpdaterScheduler } from "@/modules/updater";
import { VcsModal } from "@/modules/vcs";
import { useWorkspaceEnvStore } from "@/modules/workspace";
import { agentClient, isBusy, HOST_OPS } from "@/shared/host-rpc";
import { codevInstallStamp } from "@/shared/ipc";
import { useOverlayLock } from "@/shared/overlay-lock";
import { onAction } from "@tauri-apps/plugin-notification";
import {
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Layout, LayoutChangedMeta } from "react-resizable-panels";
import { AppDockPane } from "./components/AppDockPane";
import { AppSidebarPane } from "./components/AppSidebarPane";
import {
  AppWelcomeOverlay,
  WindowResizeEdges,
} from "./components/AppWindowChrome";
import { CloseDialogs } from "./components/CloseDialogs";
import { WorkspaceSurface } from "./components/WorkspaceSurface";
import { useAppCloseGuard } from "./hooks/useAppCloseGuard";
import { useAppDockController } from "./hooks/useAppDockController";
import { useAppEditorTabs } from "./hooks/useAppEditorTabs";
import { useAppPaneHandles } from "./hooks/useAppPaneHandles";
import { useAppShortcuts } from "./hooks/useAppShortcuts";
import { useTabCloseGuards } from "./hooks/useTabCloseGuards";
import { useWorkspaceSwitcher } from "./hooks/useWorkspaceSwitcher";
import {
  completeWelcome,
  firstLayoutSizes,
  needsFirstLayout,
  shouldShowWelcome,
} from "./lib/firstWorkspaceLayout";
import { resolveSidePanels } from "./lib/sidePanelLayout";
import { showMainWindow } from "./lib/hideToTray";
import {
  isEditableDocumentTab,
  isTerminalTab as isTerminalTabKind,
} from "./registries";

export default function App() {
  const reminderPrefs = useAgentReminderPreferences();
  useEffect(() => subscribeDesktopWindowFocus(), []);
  const [installStamp, setInstallStamp] = useState<string | null>(null);
  const [vcsModalOpen, setVcsModalOpen] = useState(false);
  const [vcsModalVisited, setVcsModalVisited] = useState(false);
  const [vcsModalRoot, setVcsModalRoot] = useState<string | null>(null);
  useEffect(() => {
    if (vcsModalOpen) setVcsModalVisited(true);
  }, [vcsModalOpen]);

  const notepadEnabled = usePluginStore(
    (state) => state.enabled[NOTEPAD_PLUGIN_ID],
  );
  const gitUiEnabled = usePreferencesStore((state) => state.gitUiEnabled);
  useEffect(() => {
    void useAgentStore
      .getState()
      .initDesktop()
      .catch(() => undefined);
  }, []);
  const prefsHydrated = usePreferencesStore((state) => state.hydrated);
  const autoCheckUpdates = usePreferencesStore((state) => state.autoCheckUpdates);
  const autoDownloadUpdates = usePreferencesStore(
    (state) => state.autoDownloadUpdates,
  );
  const updateCheckHours = usePreferencesStore((state) => state.updateCheckHours);
  const agentConnected = useAgentStore(
    (state) => state.connection === "connected",
  );
  useEffect(() => {
    if (!prefsHydrated || !agentConnected) return;
    void agentClient
      .request(HOST_OPS.hostPolicySet, { gitUiEnabled })
      .catch(() => undefined);
  }, [prefsHydrated, agentConnected, gitUiEnabled]);

  const [showWelcome, setShowWelcome] = useState(() => shouldShowWelcome(null));
  const [needsInitialLayout] = useState(() => needsFirstLayout());
  const [initialFirstSizes] = useState(() =>
    firstLayoutSizes(typeof window === "undefined" ? 1200 : window.innerWidth),
  );
  const firstLayoutPending = useRef(needsInitialLayout);
  const seededFirstLayout = useRef(false);

  const {
    tabs,
    activeId,
    setActiveId,
    allocId,
    booted,
    replaceTabs,
    reorderTabByGroup,
    markBooted,
    setActiveSpaceForNewTabs,
    newTab,
    openFileTab,
    openGitDiffTab: createGitDiffTab,
    openGitHistoryTab,
    pinTab,
    newMarkdownTab,
    newHtmlTab,
    openWebTab,
    setMarkdownView,
    setHtmlView,
    setOverrideLanguage,
    closeTab,
    closeTabs,
    updateTab,
    rebasePaths,
    selectByIndex,
    setLeafCwd,
    focusPane,
    showTerminals,
    focusNextPaneInTab,
    splitActivePane,
    closeActivePane,
    closePaneByLeaf,
    resetWorkspace,
  } = useTabs(getLaunchDir() ? { cwd: getLaunchDir() } : undefined);

  const tabsRef = useRef(tabs);
  const confirmInstall = useCallback(async (version: string) => {
    await showMainWindow();
    const leaves = tabsRef.current.filter(isTerminalTabKind).flatMap((tab) => leafIds(tab.paneTree));
    const terminals = await Promise.all(leaves.map(leafHasForegroundProcess));
    if (tabsRef.current.some(hasTabUnsavedChanges)) {
      throw new Error("请先保存未保存的文件，再安装更新。");
    }
    const { sessions, views } = useAgentStore.getState();
    const running = terminals.some(Boolean) ||
      Object.values(sessions).some((session) => isBusy(views[session.id] ?? session));
    return confirmDialog(
      `${running ? "正在运行的 Agent 或终端任务会中断。\n" : ""}确认退出 Codev 并安装 v${version}？`,
      {
        title: "安装更新",
        kind: running ? "warning" : "info",
        okLabel: "安装并重启",
        cancelLabel: "取消",
      },
    );
  }, []);
  useUpdaterScheduler({
    hydrated: prefsHydrated,
    enabled: autoCheckUpdates,
    autoDownload: autoDownloadUpdates,
    hours: updateCheckHours,
    confirmInstall,
  });
  const activeIdRef = useRef(activeId);
  const activeTab = tabs.find((t) => t.id === activeId);
  const terminalTabs = useMemo(() => tabs.filter(isTerminalTabKind), [tabs]);
  const activeTerminalTab = isTerminalTabKind(activeTab) ? activeTab : null;
  const activeLeafId = activeTerminalTab?.activeLeafId ?? null;

  const searchInlineRef = useRef<SearchInlineHandle | null>(null);
  const terminalPathDropTarget = useTerminalFileDrop();
  const agentComposerPathDropTarget = useMemo(
    createAgentComposerPathDropTarget,
    [],
  );
  const explorerPathDropTarget = useMemo(
    () =>
      composeExplorerPathDropTargets(
        agentComposerPathDropTarget,
        terminalPathDropTarget,
      ),
    [agentComposerPathDropTarget, terminalPathDropTarget],
  );
  const explorerRef = useRef<FileExplorerHandle>(null);

  const paneHandles = useAppPaneHandles({
    tabs,
    tabsRef,
    activeId,
    activeLeafId,
    setActiveId,
    closeTab,
    closeTabs,
    updateTab,
    setLeafCwd,
    focusPane,
    closePaneByLeaf,
  });

  useApplyEditorFontSize();

  const workspaceEnv = useWorkspaceEnvStore((s) => s.env);
  const setWorkspaceEnv = useWorkspaceEnvStore((s) => s.setEnv);
  const { home, launchCwd, launchCwdResolved, adoptWorkspaceEnv } =
    useWorkspaceSwitcher({
      tabsRef,
      workspaceEnv,
      setWorkspaceEnv,
      resetWorkspace,
      clearWorkspaceState: paneHandles.clearWorkspaceState,
    });

  const activeSpaceId = useSpaces((s) => s.activeId);
  const spacesHydrated = useSpaces((s) => s.hydrated);
  const activeSpaceIdRef = useRef(activeSpaceId);
  useLayoutEffect(() => {
    tabsRef.current = tabs;
    activeIdRef.current = activeId;
    activeSpaceIdRef.current = activeSpaceId;
  }, [tabs, activeId, activeSpaceId]);

  useSpacesBoot({
    ready: launchCwdResolved,
    launchCwd,
    home,
    allocId,
    replaceTabs,
    markBooted,
    setActiveSpaceForNewTabs,
    adoptWorkspaceEnv,
  });

  useSpacePersistence({
    tabs,
    activeId,
    activeSpaceId: activeSpaceId ?? DEFAULT_SPACE_ID,
    enabled: spacesHydrated,
  });

  const prevSpaceRef = useRef(activeSpaceId);
  useEffect(() => {
    if (!spacesHydrated || !activeSpaceId) return;
    setActiveSpaceForNewTabs(activeSpaceId);
    const prev = prevSpaceRef.current;
    prevSpaceRef.current = activeSpaceId;
    if (prev === null || prev === activeSpaceId) return;
    const meta = useSpaces
      .getState()
      .spaces.find((s) => s.id === activeSpaceId);
    if (meta) void adoptWorkspaceEnv(meta.env);
    const inSpace = tabsRef.current.filter((t) => t.spaceId === activeSpaceId);
    if (inSpace.length === 0) return;
    if (inSpace.some((t) => t.id === activeId)) return;
    setActiveId(inSpace[inSpace.length - 1].id);
  }, [
    activeSpaceId,
    activeId,
    spacesHydrated,
    setActiveSpaceForNewTabs,
    setActiveId,
    adoptWorkspaceEnv,
  ]);

  const panelGroupElementRef = useRef<HTMLDivElement | null>(null);
  const hasMeasurablePanelLayout = useCallback(() => {
    const element = panelGroupElementRef.current;
    return (
      !document.hidden &&
      !!element &&
      element.clientWidth > 0 &&
      element.clientHeight > 0
    );
  }, []);

  const {
    sidebarRef,
    sidebarWidthRef,
    initialSidebarCollapsed,
    persistSidebarCollapsed,
    toggleSidebar,
    expandSidebar,
    persistSidebarWidth,
    toggleExplorerFocus,
  } = useSidebarPanel(explorerRef);

  const [newEditorOpen, setNewEditorOpen] = useState(false);
  const [newEditorVisited, setNewEditorVisited] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [commandPaletteVisited, setCommandPaletteVisited] = useState(false);
  useEffect(() => {
    if (newEditorOpen) setNewEditorVisited(true);
  }, [newEditorOpen]);
  useEffect(() => {
    if (commandPaletteOpen) setCommandPaletteVisited(true);
  }, [commandPaletteOpen]);

  const [paletteInitialMode, setPaletteInitialMode] = useState<
    "commands" | "content"
  >("commands");
  const openCommandPalette = useCallback(
    (mode: "commands" | "content" = "commands") => {
      setPaletteInitialMode(mode);
      setCommandPaletteOpen(true);
    },
    [],
  );

  const [zenMode, setZenMode] = useState(false);
  useOverlayLock(showWelcome, "welcome");

  useEffect(() => {
    void codevInstallStamp()
      .then((stamp) => {
        setInstallStamp(stamp);
        setShowWelcome(shouldShowWelcome(stamp));
      })
      .catch(() => {
        setShowWelcome(shouldShowWelcome(null));
      });
  }, []);

  useEditorFileSync({ tabs, tabsRef, editorRefs: paneHandles.editorRefs });
  useThemeFileEditing({ tabsRef, openFileTab });

  const {
    roots: workspaceRoots,
    activeRoot,
    addRoot,
    removeRoot,
    renameRoot: renameWorkspaceRoot,
    reorderRoot,
    setActiveRoot,
  } = useWorkspaceRoots();

  const handleAddWorkspaceRootFromTool = useCallback(
    (path: string) => {
      expandSidebar();
      void addRoot(path).then(() => {
        explorerRef.current?.revealRoot(path);
      });
    },
    [addRoot, expandSidebar],
  );

  const { explorerRoot, inheritedCwdForNewTab } = useWorkspaceCwd(
    activeTab,
    tabs,
    launchCwd ?? home,
    activeRoot ?? workspaceRoots[0] ?? null,
  );

  useWindowTitle(activeTab, explorerRoot);

  const agentUnreadCount = useAgentStore((state) => state.unread.length);
  const dock = useAppDockController({
    terminalTabCount: terminalTabs.length,
    firstLayoutPendingRef: firstLayoutPending,
    needsInitialLayout,
    initialTerminalWidth: initialFirstSizes.terminal,
    seededFirstLayoutRef: seededFirstLayout,
    seedSidebarWidth: () => {
      sidebarWidthRef.current = initialFirstSizes.sidebar;
    },
  });
  useTaskbarUnreadBadge(dock.agentPluginEnabled && reminderPrefs.badge);

  const editorTabs = useAppEditorTabs({
    tabs,
    tabsRef,
    activeId,
    booted,
    zenMode,
    setActiveId,
    reorderTabByGroup,
    newTab,
    openFileTab,
    createGitDiffTab,
    newMarkdownTab,
    newHtmlTab,
    openWebTab,
    disposeWebTab: paneHandles.disposeTab,
    updateTab,
    inheritedCwdForNewTab,
    selectDockTab: dock.selectDockTab,
    expandTerminalPanel: dock.expandTerminalPanel,
    terminalRefs: paneHandles.terminalRefs,
    addRoot,
  });

  useDesktopBotFloatLifecycle({
    onOpenFile: editorTabs.handleOpenFile,
    onFocusAgentDock: () => {
      if (dock.agentPluginEnabled) {
        dock.selectDockTab("agent");
      }
    },
  });

  const closeGuards = useTabCloseGuards({
    tabs,
    activeId,
    disposeTab: paneHandles.disposeTab,
    disposeTabs: paneHandles.disposeTabs,
    saveTab: paneHandles.saveTab,
  });
  const { pendingAppClose, confirmAppClose, cancelAppClose } =
    useAppCloseGuard(tabsRef);

  useEffect(() => {
    let stop: (() => void) | undefined;
    void onAction(() => {
      void showMainWindow();
    })
      .then((listener) => {
        stop = () => {
          void listener.unregister();
        };
      })
      .catch(() => undefined);
    return () => stop?.();
  }, []);

  const handlePathRenamed = useCallback(
    (from: string, to: string) => {
      rebasePaths(from, to);
    },
    [rebasePaths],
  );
  const explorerActiveFilePath = isEditableDocumentTab(activeTab)
    ? activeTab.path
    : null;

  const { searchTarget, commandPaletteItems, openContentHit, insertHistoryCommand } =
    useAppShortcuts({
      tabs,
      tabsRef,
      activeId,
      activeTab,
      activeLeafId,
      isTerminalTab: editorTabs.isTerminalTab,
      isSearchableDocumentTab: editorTabs.isSearchableDocumentTab,
      activeSearchAddon: paneHandles.activeSearchAddon,
      activeEditorHandle: paneHandles.activeEditorHandle,
      searchInlineRef,
      terminalRefs: paneHandles.terminalRefs,
      editorRefs: paneHandles.editorRefs,
      pendingEditorNavigation: paneHandles.pendingEditorNavigation,
      explorerRef,
      explorerRoot,
      home,
      commandPaletteOpen,
      openCommandPalette,
      setNewEditorOpen,
      setZenMode,
      openNewTab: editorTabs.openNewTab,
      handleClose: closeGuards.handleClose,
      stepSwitcher: editorTabs.stepSwitcher,
      selectByIndex,
      splitActivePane,
      closeActivePane,
      focusNextPaneInTab,
      toggleSidebar,
      toggleExplorerFocus,
      handleOpenFile: editorTabs.handleOpenFile,
    });

  const handleEnterWorkspace = useCallback(() => {
    const sizes = completeWelcome(installStamp, window.innerWidth);
    persistSidebarCollapsed(false);
    dock.persistTerminalCollapsed(false);
    sidebarWidthRef.current = sizes.sidebar;
    dock.terminalWidthRef.current = sizes.terminal;
    firstLayoutPending.current = true;
    dock.setRightDockView("terminal");
    if (terminalTabs.length === 0) editorTabs.openNewTab();
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        sidebarRef.current?.resize(`${sizes.sidebar}px`);
        dock.terminalPanelRef.current?.resize(`${sizes.terminal}px`);
        firstLayoutPending.current = false;
      });
    });
    setShowWelcome(false);
  }, [
    dock,
    editorTabs,
    installStamp,
    persistSidebarCollapsed,
    sidebarRef,
    sidebarWidthRef,
    terminalTabs.length,
  ]);

  const openWorkspaceGit = gitUiEnabled
    ? (root: string) => {
        if (workspaceRoots.includes(root)) void setActiveRoot(root);
        setVcsModalRoot(root);
        setVcsModalOpen(true);
      }
    : undefined;

  const sidebarPanel = (
    <AppSidebarPane
      sidebarRef={sidebarRef}
      explorerRef={explorerRef}
      needsInitialLayout={needsInitialLayout}
      initialSidebarSize={initialFirstSizes.sidebar}
      initialSidebarCollapsed={initialSidebarCollapsed}
      sidebarWidth={sidebarWidthRef.current}
      hasMeasurablePanelLayout={hasMeasurablePanelLayout}
      persistSidebarCollapsed={persistSidebarCollapsed}
      dockSide={dock.dockSide}
      workspaceRoots={workspaceRoots}
      activeRoot={activeRoot}
      addRoot={addRoot}
      removeRoot={removeRoot}
      renameWorkspaceRoot={renameWorkspaceRoot}
      reorderRoot={reorderRoot}
      setActiveRoot={setActiveRoot}
      onOpenGit={openWorkspaceGit}
      onOpenGitDiff={(input) => editorTabs.openGitDiffTab(input)}
      activeFilePath={explorerActiveFilePath}
      onOpenFile={editorTabs.handleOpenFile}
      onOpenFileToSide={editorTabs.handleOpenFileToSide}
      onPathRenamed={handlePathRenamed}
      onPathDeleted={closeGuards.handlePathDeleted}
      onRevealInTerminal={editorTabs.cdInNewTab}
      pathDropTarget={explorerPathDropTarget}
    />
  );

  const mainPanel = (
    <ResizablePanel key="main-content" id="main-content" minSize="60px">
      <WorkspaceSurface
        primaryTabs={editorTabs.primaryEditorTabs}
        primaryActiveId={editorTabs.primaryActiveId}
        secondaryTabs={editorTabs.secondaryEditorTabs}
        secondaryActiveId={editorTabs.secondaryActiveId}
        workspaceRoots={workspaceRoots}
        onSelectPrimary={editorTabs.selectPrimaryEditor}
        onSelectSecondary={editorTabs.selectSecondaryEditor}
        onClose={closeGuards.handleClose}
        onCloseTabsToLeft={closeGuards.handleCloseTabsToLeftInGroup}
        onCloseTabsToRight={closeGuards.handleCloseTabsToRightInGroup}
        onCloseAllTabs={closeGuards.handleCloseAllTabsInGroup}
        onPin={pinTab}
        onRename={paneHandles.handleRenameTab}
        onReorderPrimary={editorTabs.reorderPrimaryEditors}
        onReorderSecondary={editorTabs.reorderSecondaryEditors}
        onOverrideLanguage={setOverrideLanguage}
        onMoveToGroup={editorTabs.moveEditorToGroup}
        registerEditorHandle={paneHandles.registerEditorHandle}
        onEditorDirtyChange={paneHandles.handleEditorDirty}
        onSetMarkdownView={setMarkdownView}
        onSetHtmlView={setHtmlView}
        onNavigateWebTab={editorTabs.handleNavigateWebTab}
        onFocusSearch={() => searchInlineRef.current?.focus()}
        onFocusEditor={editorTabs.focusEditor}
        onOpenGitDiff={(input) => editorTabs.openGitDiffTab(input)}
      />
    </ResizablePanel>
  );

  const dockPanel = (
    <AppDockPane
      terminalPanelRef={dock.terminalPanelRef}
      needsInitialLayout={needsInitialLayout}
      initialTerminalSize={initialFirstSizes.terminal}
      initialTerminalCollapsed={dock.initialTerminalCollapsed}
      terminalTabs={terminalTabs}
      terminalWidth={dock.terminalWidthRef.current}
      terminalPanelCollapsed={dock.terminalPanelCollapsed}
      hasMeasurablePanelLayout={hasMeasurablePanelLayout}
      persistTerminalCollapsed={dock.persistTerminalCollapsed}
      dockSide={dock.dockSide}
      setDockSide={dock.setDockSide}
      pluginEnabled={dock.pluginEnabled}
      dockTabs={dock.dockTabs}
      dockReorder={dock.dockReorder}
      rightDockView={dock.rightDockView}
      toolView={dock.toolView}
      selectDockTab={dock.selectDockTab}
      agentUnreadCount={agentUnreadCount}
      totalForgeUnread={dock.totalForgeUnread}
      terminalActiveId={editorTabs.terminalActiveId}
      setActiveId={setActiveId}
      handleClose={closeGuards.handleClose}
      openNewTab={editorTabs.openNewTab}
      newTab={newTab}
      showTerminals={showTerminals}
      handleRenameTab={paneHandles.handleRenameTab}
      reorderTerminals={editorTabs.reorderTerminals}
      registerTerminalHandle={paneHandles.registerTerminalHandle}
      handleSearchReady={paneHandles.handleSearchReady}
      handleTerminalCwd={paneHandles.handleTerminalCwd}
      handleLeafExit={paneHandles.handleLeafExit}
      handleFocusLeaf={paneHandles.handleFocusLeaf}
      handleOpenFile={editorTabs.handleOpenFile}
      openGitDiffTab={editorTabs.openGitDiffTab}
      workspaceRoots={workspaceRoots}
      activeRoot={activeRoot}
      onAddWorkspaceRoot={handleAddWorkspaceRootFromTool}
      onOpenTerminal={editorTabs.cdInNewTab}
      onOpenGit={openWorkspaceGit}
    />
  );

  const sidePanels = resolveSidePanels(
    dock.dockSide,
    {
      panel: sidebarPanel,
      toggle: {
        kind: "workspace",
        onToggle: toggleSidebar,
      },
    },
    {
      panel: dockPanel,
      toggle: {
        kind: "dock",
        collapsed: dock.terminalPanelCollapsed,
        onToggle: () => {
          if (terminalTabs.length === 0) editorTabs.openNewTab();
          else if (dock.terminalPanelCollapsed) {
            dock.expandTerminalPanel();
          } else dock.terminalPanelRef.current?.collapse();
        },
      },
    },
  );

  return (
    <ThemeProvider>
      {showWelcome && (
        <AppWelcomeOverlay onEnterWorkspace={handleEnterWorkspace} />
      )}
      <TooltipProvider>
        <div className="relative flex h-screen flex-col overflow-hidden bg-background text-foreground">
          {USE_CUSTOM_WINDOW_CONTROLS && <WindowResizeEdges />}

          {!zenMode && (
            <Header
              leftPanelToggle={sidePanels.left.toggle}
              rightPanelToggle={sidePanels.right.toggle}
              dockNotepad={notepadEnabled}
              onOpenSettings={() => void openSettingsWindow()}
              searchTarget={searchTarget}
              searchRef={searchInlineRef}
              openFileTabs={editorTabs.fileTabs}
              activeFileId={editorTabs.isTerminalTab ? null : activeId}
              onSelectFile={editorTabs.focusEditor}
              onOpenWebUrl={editorTabs.handleOpenWebUrl}
            />
          )}

          <main className="zoom-content flex min-h-0 flex-1 flex-col">
            <ResizablePanelGroup
              key={dock.dockSide}
              elementRef={panelGroupElementRef}
              orientation="horizontal"
              className="min-h-0 flex-1"
              onLayoutChanged={(
                _: Layout,
                { isUserInteraction }: LayoutChangedMeta,
              ) => {
                if (!hasMeasurablePanelLayout()) return;
                const width = sidebarRef.current?.getSize().inPixels ?? 0;
                persistSidebarWidth(width, isUserInteraction);
                const terminalWidth =
                  dock.terminalPanelRef.current?.getSize().inPixels ?? 0;
                dock.persistTerminalWidth(terminalWidth, isUserInteraction);
              }}
            >
              {sidePanels.left.panel}
              <ResizableHandle withHandle />
              {mainPanel}
              <ResizableHandle withHandle />
              {sidePanels.right.panel}
            </ResizablePanelGroup>
          </main>

          <Toaster position="bottom-right" />

          {editorTabs.switcherState && (
            <TabSwitcherHud tabs={tabs} state={editorTabs.switcherState} />
          )}

          {(commandPaletteVisited || commandPaletteOpen) && (
            <Suspense fallback={null}>
              <CommandPalette
                open={commandPaletteOpen}
                onOpenChange={setCommandPaletteOpen}
                initialMode={paletteInitialMode}
                commandItems={commandPaletteItems}
                workspaceRoots={workspaceRoots}
                onOpenContentHit={openContentHit}
                insertCommand={insertHistoryCommand}
              />
            </Suspense>
          )}

          {(newEditorVisited || newEditorOpen) && (
            <Suspense fallback={null}>
              <NewEditorDialog
                open={newEditorOpen}
                onOpenChange={setNewEditorOpen}
                rootPath={explorerRoot ?? home}
                onCreated={(path) => editorTabs.handleOpenFile(path)}
              />
            </Suspense>
          )}

          {gitUiEnabled && (vcsModalVisited || vcsModalOpen) && (
            <Suspense fallback={null}>
              <VcsModal
                open={vcsModalOpen}
                onOpenChange={setVcsModalOpen}
                workspaceRoots={workspaceRoots}
                initialRoot={vcsModalRoot ?? activeRoot}
                onOpenDiff={(input) => editorTabs.openGitDiffTab(input)}
                onOpenHistory={({ repoRoot, commits }) =>
                  openGitHistoryTab({ repoRoot, commits })
                }
                onSwitchWorkspaceRoot={(cwd) => {
                  void addRoot(cwd);
                  void setActiveRoot(cwd);
                }}
              />
            </Suspense>
          )}

          {notepadEnabled && <NotepadPopover />}
          <GlobalTitleTooltip />
          <ImageLightbox />
          <CloseDialogs
            tabs={tabs}
            pendingTerminalCloseTab={closeGuards.pendingTerminalCloseTab}
            onCancelTerminalClose={closeGuards.cancelTerminalClose}
            onConfirmTerminalClose={closeGuards.confirmTerminalClose}
            pendingDeleteTabs={closeGuards.pendingDeleteTabs}
            onCancelDeleteClose={closeGuards.cancelDeleteClose}
            onConfirmDeleteClose={closeGuards.confirmDeleteClose}
            pendingCloseMany={closeGuards.pendingCloseMany}
            closeManyConfirming={closeGuards.closeManyConfirming}
            onCancelCloseMany={closeGuards.cancelCloseMany}
            onConfirmCloseMany={closeGuards.confirmCloseMany}
            pendingAppClose={pendingAppClose}
            onCancelAppClose={cancelAppClose}
            onConfirmAppClose={confirmAppClose}
          />
        </div>
      </TooltipProvider>
    </ThemeProvider>
  );
}
