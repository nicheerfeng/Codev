import { useAgentProjectRequest } from "@/modules/agent/agentProjectRequest";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import type { Layout, LayoutChangedMeta } from "react-resizable-panels";
import { HugeiconsIcon } from "@hugeicons/react";
import ArrowLeftRightIcon from "@hugeicons/core-free-icons/ArrowLeftRightIcon";
import { GlobalTitleTooltip } from "@/components/GlobalTitleTooltip";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  consumeLaunchFiles,
  consumePendingOpenTargets,
  getExplicitLaunchDir,
  getLaunchDir,
  type OpenTargetPayload,
} from "@/lib/launchDir";
import { isHtmlPath, isMarkdownPath } from "@/lib/utils";
import { useZoom } from "@/lib/useZoom";
import { ImageLightbox } from "@/modules/reader/ImageLightbox";
import { quoteShellArg } from "@/lib/shellQuote";
import { createCommandItems } from "@/modules/command-palette/commands";
import {
  type EditorPaneHandle,
  type ReaderFileDropKind,
  useReaderFileDrop,
  useApplyEditorFontSize,
  useEditorFileSync,
} from "@/modules/editor";
import { PanelErrorBoundary } from "@/components/PanelErrorBoundary";
import { FileExplorer, type FileExplorerHandle } from "@/modules/explorer";
import { useForgeStore } from "@/modules/forge/store";
import { agentClient } from "@/modules/agent/client";
import { useAgentStore } from "@/modules/agent/store";
import { NotepadPopover } from "@/modules/notepad/NotepadPopover";
import {
  Header,
  type SearchInlineHandle,
  type SearchTarget,
} from "@/modules/header";
import { openSettingsWindow } from "@/modules/settings/openSettingsWindow";
import { usePreferencesStore } from "@/modules/settings/preferences";
import {
  NOTEPAD_PLUGIN_ID,
  ToolPanel,
  usePluginStore,
} from "@/modules/plugins";
import { useAgentReminderPreferences } from "@/modules/agent/reminders/preferences";
import { useTaskbarUnreadBadge } from "@/modules/agent/reminders/useTaskbarUnreadBadge";
import {
  setAgentPanelVisible,
  subscribeDesktopWindowFocus,
} from "@/modules/agent/reminders/visibility";
import {
  composeExplorerPathDropTargets,
  createAgentComposerPathDropTarget,
} from "@/modules/agent/drop";
import {
  isTauriWebRuntime,
  pruneChildWebviews,
  rememberRecentWebUrl,
} from "@/modules/web";
import { invoke } from "@tauri-apps/api/core";
import {
  type ShortcutHandlers,
  type ShortcutId,
  useGlobalShortcuts,
} from "@/modules/shortcuts";
import { SIDEBAR_MIN_WIDTH, useSidebarPanel } from "@/modules/sidebar";
import {
  useSpacePersistence,
  useSpaces,
  useSpacesBoot,
} from "@/modules/spaces";
import {
  TabSwitcherHud,
  type CloseTabsPlan,
  type Tab,
  useTabSwitcher,
  useTabs,
  useWindowTitle,
  useWorkspaceCwd,
  useWorkspaceRoots,
} from "@/modules/tabs";
import { DEFAULT_SPACE_ID } from "@/modules/tabs/lib/useTabs";
import {
  clearFocusedTerminal,
  disposeSession,
  hasLeaf,
  leafIds,
  TerminalPanel,
  type TerminalPaneHandle,
  TERMINAL_MIN_WIDTH,
  useTerminalPanelLayout,
  useTerminalFileDrop,
  writeToSession,
} from "@/modules/terminal";
import { ThemeProvider, useThemeFileEditing } from "@/modules/theme";
import { useWorkspaceEnvStore } from "@/modules/workspace";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { USE_CUSTOM_WINDOW_CONTROLS } from "@/lib/platform";
import type { SearchAddon } from "@xterm/addon-search";
import {
  Fragment,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

const CommandPalette = lazy(() =>
  import("@/modules/command-palette/CommandPalette").then((m) => ({
    default: m.CommandPalette,
  })),
);
const NewEditorDialog = lazy(() =>
  import("@/modules/editor/NewEditorDialog").then((m) => ({
    default: m.NewEditorDialog,
  })),
);
const VcsModal = lazy(() =>
  import("@/modules/vcs/VcsModal").then((m) => ({
    default: m.VcsModal,
  })),
);
import { CloseDialogs } from "./components/CloseDialogs";
import { WorkspaceSurface } from "./components/WorkspaceSurface";
import { showMainWindow } from "./lib/hideToTray";
import { useAppCloseGuard } from "./hooks/useAppCloseGuard";
import { onAction } from "@tauri-apps/plugin-notification";
import { useDockTabReorder } from "./hooks/useDockTabReorder";
import { useTabCloseGuards } from "./hooks/useTabCloseGuards";
import { useWorkspaceSwitcher } from "./hooks/useWorkspaceSwitcher";
import { normalizeDockOrder, type DockTab } from "./lib/dockTabs";
import { uiState } from "@/lib/uiState";
import {
  completeWelcome,
  firstLayoutSizes,
  needsFirstLayout,
  shouldShowWelcome,
} from "./lib/firstWorkspaceLayout";
const codevInstallStamp = () => invoke<string | null>("codev_install_stamp");

/** 判断文件标签是否对应同一个规范化路径。 */
function tabPathMatches(tab: Tab, path: string): boolean {
  if (tab.kind !== "editor" && tab.kind !== "markdown" && tab.kind !== "html")
    return false;
  return tab.path.replace(/\\/g, "/") === path.replace(/\\/g, "/");
}

export default function App() {
  const agentPluginEnabled = usePluginStore(
    (state) => state.enabled["agent-host"],
  );
  const reminderPrefs = useAgentReminderPreferences();
  useTaskbarUnreadBadge(agentPluginEnabled && reminderPrefs.badge);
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
  const gitInboxEnabled = usePreferencesStore((state) => state.gitInboxEnabled);
  useEffect(() => {
    void useAgentStore
      .getState()
      .initDesktop()
      .catch(() => undefined);
  }, []);
  const prefsHydrated = usePreferencesStore((state) => state.hydrated);
  const agentConnected = useAgentStore(
    (state) => state.connection === "connected",
  );
  useEffect(() => {
    if (!prefsHydrated || !agentConnected) return;
    void agentClient
      .request("host.policy.set", { gitUiEnabled })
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

  // Mirror `tabs` into a ref so callbacks scheduled with `setTimeout`
  // (e.g. cdInNewTab) read the latest pane state instead of a stale closure.
  const tabsRef = useRef(tabs);
  const activeIdRef = useRef(activeId);

  const activeTerminalTab = useMemo(() => {
    const t = tabs.find((x) => x.id === activeId);
    return t && t.kind === "terminal" ? t : null;
  }, [tabs, activeId]);
  const activeLeafId = activeTerminalTab?.activeLeafId ?? null;

  const searchAddons = useRef<Map<number, SearchAddon>>(new Map());
  const [activeSearchAddon, setActiveSearchAddon] =
    useState<SearchAddon | null>(null);
  const searchInlineRef = useRef<SearchInlineHandle | null>(null);
  const terminalRefs = useRef<Map<number, TerminalPaneHandle>>(new Map());
  const editorRefs = useRef<Map<number, EditorPaneHandle>>(new Map());
  const editorHandleOwners = useRef<
    Map<number, "editor" | "markdown" | "html">
  >(new Map());
  const [activeEditorHandle, setActiveEditorHandle] =
    useState<EditorPaneHandle | null>(null);
  const [primaryEditorActiveId, setPrimaryEditorActiveId] = useState<
    number | null
  >(null);
  const [secondaryEditorIds, setSecondaryEditorIds] = useState<number[]>([]);
  const [secondaryEditorActiveId, setSecondaryEditorActiveId] = useState<
    number | null
  >(null);
  const { zoomIn, zoomOut, zoomReset } = useZoom();
  useApplyEditorFontSize();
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
  const markdownDefaultView = usePreferencesStore(
    (state) => state.markdownDefaultView,
  );
  const pluginEnabled = usePluginStore(
    (state) =>
      state.enabled["json-formatter"] ||
      state.enabled["text-diff"] ||
      state.enabled["agent-host"] ||
      gitInboxEnabled,
  );
  const jsonFormatterEnabled = usePluginStore(
    (state) => state.enabled["json-formatter"],
  );
  const textDiffEnabled = usePluginStore((state) => state.enabled["text-diff"]);
  const agentEnabled = usePluginStore((state) => state.enabled["agent-host"]);
  const initPlugins = usePluginStore((state) => state.init);
  const [rightDockView, setRightDockView] = useState<"terminal" | "tools">(
    "terminal",
  );
  const [toolView, setToolView] = useState<
    "json" | "diff" | "agent" | "git-inbox"
  >("agent");
  const [dockOrder, setDockOrder] = useState<DockTab[]>(() => {
    try {
      return normalizeDockOrder(
        JSON.parse(uiState.getItem("codev.dock.order") ?? "null"),
      );
    } catch {
      return normalizeDockOrder(null);
    }
  });
  useEffect(() => {
    uiState.setItem("codev.dock.order", JSON.stringify(dockOrder));
  }, [dockOrder]);
  const [dockSide, setDockSide] = useState<"left" | "right">(() =>
    uiState.getItem("codev.dock.side") === "left" ? "left" : "right",
  );
  useEffect(() => {
    uiState.setItem("codev.dock.side", dockSide);
  }, [dockSide]);

  const totalForgeUnread = useForgeStore((state) => state.totalForgeUnread);
  const agentUnreadCount = useAgentStore((state) => state.unread.length);
  const availableDockTabs = useMemo<DockTab[]>(
    () => [
      "terminal",
      ...(jsonFormatterEnabled ? ["json" as const] : []),
      ...(textDiffEnabled ? ["diff" as const] : []),
      ...(agentEnabled ? ["agent" as const] : []),
      ...(gitInboxEnabled ? ["git-inbox" as const] : []),
    ],
    [jsonFormatterEnabled, agentEnabled, textDiffEnabled, gitInboxEnabled],
  );
  const dockTabs = useMemo(
    () => dockOrder.filter((tab) => availableDockTabs.includes(tab)),
    [availableDockTabs, dockOrder],
  );
  const dockReorder = useDockTabReorder(dockTabs, setDockOrder);

  /** 处理右侧 dock 标签选择，插件标签共享同一内容面板。 */
  const selectDockTab = useCallback((tab: DockTab) => {
    if (tab === "terminal") setRightDockView("terminal");
    else {
      setToolView(tab);
      setRightDockView("tools");
    }
  }, []);

  const agentProjectRequest = useAgentProjectRequest((state) => state.request);
  useEffect(() => {
    if (agentProjectRequest) selectDockTab(agentProjectRequest.target);
  }, [agentProjectRequest, selectDockTab]);

  useEffect(() => {
    void initPlugins();
  }, [initPlugins]);

  useEffect(() => {
    if (!pluginEnabled) setRightDockView("terminal");
  }, [pluginEnabled]);

  useEffect(() => {
    if (toolView === "json" && !jsonFormatterEnabled && textDiffEnabled) {
      setToolView("diff");
    }
    if (toolView === "diff" && !textDiffEnabled && jsonFormatterEnabled) {
      setToolView("json");
    }
    if (toolView === "agent" && !agentEnabled) {
      setRightDockView("terminal");
    }
    if (toolView === "git-inbox" && !gitInboxEnabled) {
      setRightDockView("terminal");
    }
  }, [
    jsonFormatterEnabled,
    agentEnabled,
    textDiffEnabled,
    gitInboxEnabled,
    toolView,
  ]);

  // Drives session disposal off the pane tree, not React lifecycles —
  // split/unsplit re-mount components but the leaf is still live.
  const liveLeavesRef = useRef<Set<number>>(new Set());

  const clearWorkspaceState = useCallback(() => {
    for (const id of liveLeavesRef.current) disposeSession(id);
    searchAddons.current.clear();
    terminalRefs.current.clear();
    editorRefs.current.clear();
    editorHandleOwners.current.clear();
    setActiveSearchAddon(null);
    setActiveEditorHandle(null);
  }, []);

  const workspaceEnv = useWorkspaceEnvStore((s) => s.env);
  const setWorkspaceEnv = useWorkspaceEnvStore((s) => s.setEnv);
  const { home, launchCwd, launchCwdResolved, adoptWorkspaceEnv } =
    useWorkspaceSwitcher({
      tabsRef,
      workspaceEnv,
      setWorkspaceEnv,
      resetWorkspace,
      clearWorkspaceState,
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
    // Keep the active tab if it already belongs to the newly active space (a
    // cross-space jump set it explicitly); else fall to the space's last tab.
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

  const workspaceTabs = tabs;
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

  const activeTab = tabs.find((t) => t.id === activeId);
  // Terminal tabs live in the right-side dock panel; file tabs are assigned to
  // one of the two fixed editor groups in the central workspace.
  const fileTabs = useMemo(
    () => workspaceTabs.filter((t) => t.kind !== "terminal"),
    [workspaceTabs],
  );
  const terminalTabs = useMemo(
    () => workspaceTabs.filter((t) => t.kind === "terminal"),
    [workspaceTabs],
  );
  const lastTerminalTabIdRef = useRef<number | null>(null);
  useEffect(() => {
    if (activeTab?.kind === "terminal") {
      lastTerminalTabIdRef.current = activeId;
    }
  }, [activeTab, activeId]);
  const terminalActiveId =
    activeTab?.kind === "terminal"
      ? activeId
      : (lastTerminalTabIdRef.current ??
        terminalTabs[terminalTabs.length - 1]?.id ??
        -1);

  const secondaryEditorIdSet = useMemo(
    () => new Set(secondaryEditorIds),
    [secondaryEditorIds],
  );
  const primaryEditorTabs = useMemo(
    () => fileTabs.filter((tab) => !secondaryEditorIdSet.has(tab.id)),
    [fileTabs, secondaryEditorIdSet],
  );
  const secondaryEditorTabs = useMemo(
    () => fileTabs.filter((tab) => secondaryEditorIdSet.has(tab.id)),
    [fileTabs, secondaryEditorIdSet],
  );
  const primaryActiveId = primaryEditorTabs.some(
    (tab) => tab.id === primaryEditorActiveId,
  )
    ? (primaryEditorActiveId ?? -1)
    : (primaryEditorTabs[primaryEditorTabs.length - 1]?.id ?? -1);
  const secondaryActiveId = secondaryEditorTabs.some(
    (tab) => tab.id === secondaryEditorActiveId,
  )
    ? (secondaryEditorActiveId ?? -1)
    : (secondaryEditorTabs[secondaryEditorTabs.length - 1]?.id ?? -1);

  // 仅当原生嵌入网页视口处于可见状态时，把记事本入口收靠到顶栏文件树图标旁，避免与网页视图冲突。
  const [headerNotepadHost, setHeaderNotepadHost] =
    useState<HTMLDivElement | null>(null);
  const [zenMode, setZenMode] = useState(false);
  const hasActiveWebTab =
    !zenMode &&
    isTauriWebRuntime() &&
    [primaryActiveId, secondaryActiveId].some((id) =>
      fileTabs.some((tab) => tab.id === id && tab.kind === "web" && !tab.cold),
    );

  useEffect(() => {
    const live = new Set(fileTabs.map((tab) => tab.id));
    setSecondaryEditorIds((ids) => {
      const next = ids.filter((id) => live.has(id));
      return next.length === ids.length ? ids : next;
    });
  }, [fileTabs]);

  const selectPrimaryEditor = useCallback(
    (id: number) => {
      setPrimaryEditorActiveId(id);
      setActiveId(id);
    },
    [setActiveId],
  );

  const selectSecondaryEditor = useCallback(
    (id: number) => {
      setSecondaryEditorActiveId(id);
      setActiveId(id);
    },
    [setActiveId],
  );

  const focusEditor = useCallback(
    (id: number) => {
      if (secondaryEditorIdSet.has(id)) selectSecondaryEditor(id);
      else selectPrimaryEditor(id);
    },
    [secondaryEditorIdSet, selectPrimaryEditor, selectSecondaryEditor],
  );

  const openGitDiffTab = useCallback((input: Parameters<typeof createGitDiffTab>[0]) => {
    const id = createGitDiffTab(input);
    if (input.activate !== false) focusEditor(id);
    return id;
  }, [createGitDiffTab, focusEditor]);

  const moveEditorToGroup = useCallback(
    (id: number, group: "primary" | "secondary") => {
      if (group === "secondary") {
        setSecondaryEditorIds((ids) => (ids.includes(id) ? ids : [...ids, id]));
        setSecondaryEditorActiveId(id);
        setActiveId(id);
        return;
      }
      setSecondaryEditorIds((ids) => ids.filter((item) => item !== id));
      setPrimaryEditorActiveId(id);
      setActiveId(id);
    },
    [setActiveId],
  );

  const reorderPrimaryEditors = useCallback(
    (fromId: number, toGapIndex: number) => {
      reorderTabByGroup(
        primaryEditorTabs.map((tab) => tab.id),
        fromId,
        toGapIndex,
      );
    },
    [primaryEditorTabs, reorderTabByGroup],
  );

  const reorderSecondaryEditors = useCallback(
    (fromId: number, toGapIndex: number) => {
      reorderTabByGroup(
        secondaryEditorTabs.map((tab) => tab.id),
        fromId,
        toGapIndex,
      );
    },
    [reorderTabByGroup, secondaryEditorTabs],
  );

  /** 在终端导航分组内按目标间隙持久重排终端标签。 */
  const reorderTerminals = useCallback(
    (fromId: number, toGapIndex: number) => {
      reorderTabByGroup(
        terminalTabs.map((tab) => tab.id),
        fromId,
        toGapIndex,
      );
    },
    [reorderTabByGroup, terminalTabs],
  );

  const {
    terminalPanelRef,
    terminalWidthRef,
    initialTerminalCollapsed,
    terminalPanelCollapsed,
    persistTerminalCollapsed,
    persistTerminalWidth,
    expandTerminalPanel,
  } = useTerminalPanelLayout();
  useEffect(() => {
    if (agentProjectRequest) expandTerminalPanel();
  }, [agentProjectRequest, expandTerminalPanel]);
  useEffect(() => {
    setAgentPanelVisible(
      agentEnabled &&
        !terminalPanelCollapsed &&
        rightDockView === "tools" &&
        toolView === "agent",
    );
  }, [agentEnabled, terminalPanelCollapsed, rightDockView, toolView]);

  if (needsInitialLayout && !seededFirstLayout.current) {
    seededFirstLayout.current = true;
    sidebarWidthRef.current = initialFirstSizes.sidebar;
    terminalWidthRef.current = initialFirstSizes.terminal;
  }
  const previousTerminalCountRef = useRef(0);
  useEffect(() => {
    const panel = terminalPanelRef.current;
    if (!panel) return;
    if (terminalTabs.length === 0) {
      if (!firstLayoutPending.current) panel.collapse();
      previousTerminalCountRef.current = 0;
      return;
    }
    if (
      previousTerminalCountRef.current === 0 ||
      terminalTabs.length > previousTerminalCountRef.current
    ) {
      expandTerminalPanel();
    }
    previousTerminalCountRef.current = terminalTabs.length;
  }, [expandTerminalPanel, terminalTabs.length]);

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
  const isTerminalTab = activeTab?.kind === "terminal";
  const isSearchableDocumentTab =
    activeTab?.kind === "editor" ||
    activeTab?.kind === "markdown" ||
    activeTab?.kind === "html";

  useEditorFileSync({ tabs, tabsRef, editorRefs });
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

  useEffect(() => {
    setActiveSearchAddon(
      activeLeafId !== null
        ? (searchAddons.current.get(activeLeafId) ?? null)
        : null,
    );
    setActiveEditorHandle(editorRefs.current.get(activeId) ?? null);
  }, [activeId, activeLeafId]);

  const handleSearchReady = useCallback(
    (leafId: number, addon: SearchAddon) => {
      searchAddons.current.set(leafId, addon);
      if (leafId === activeLeafId) setActiveSearchAddon(addon);
    },
    [activeLeafId],
  );

  const disposeTab = useCallback(
    (id: number) => {
      // Terminal-leaf-keyed maps (terminalRefs/searchAddons) are pruned by
      // the effect below as the pane tree changes; only the tab-id-keyed
      // handles need explicit cleanup here.
      editorRefs.current.delete(id);
      editorHandleOwners.current.delete(id);
      closeTab(id);
    },
    [closeTab],
  );

  /** 从编辑器句柄保存指定文件，为关闭流程提供统一入口。 */
  const saveTab = useCallback(async (id: number): Promise<boolean> => {
    const handle = editorRefs.current.get(id);
    if (!handle) return false;
    return handle.save();
  }, []);

  const disposeTabs = useCallback(
    (anchorId: number, plan: CloseTabsPlan) => {
      const closedIds = closeTabs(anchorId, plan);
      for (const id of closedIds) {
        editorRefs.current.delete(id);
        editorHandleOwners.current.delete(id);
      }
    },
    [closeTabs],
  );

  const {
    pendingTerminalCloseTab,
    pendingDeleteTabs,
    pendingCloseMany,
    closeManyConfirming,
    handleClose,
    handleCloseTabsToLeftInGroup,
    handleCloseTabsToRightInGroup,
    handleCloseAllTabsInGroup,
    confirmTerminalClose,
    cancelTerminalClose,
    confirmDeleteClose,
    cancelDeleteClose,
    confirmCloseMany,
    cancelCloseMany,
    handlePathDeleted,
  } = useTabCloseGuards({
    tabs,
    activeId,
    disposeTab,
    disposeTabs,
    saveTab,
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

  useEffect(() => {
    const live = new Set<number>();
    for (const t of tabs) {
      if (t.kind === "terminal") {
        for (const id of leafIds(t.paneTree)) live.add(id);
      }
    }
    for (const id of liveLeavesRef.current) {
      if (!live.has(id)) disposeSession(id);
    }
    liveLeavesRef.current = live;
    for (const k of [...terminalRefs.current.keys()])
      if (!live.has(k)) terminalRefs.current.delete(k);
    for (const k of [...searchAddons.current.keys()])
      if (!live.has(k)) searchAddons.current.delete(k);
  }, [tabs]);

  const liveWebIdsKey = tabs
    .filter((t) => t.kind === "web" && !t.cold)
    .map((t) => t.id)
    .sort((a, b) => a - b)
    .join(",");
  useEffect(() => {
    const liveIds = liveWebIdsKey ? liveWebIdsKey.split(",").map(Number) : [];
    void pruneChildWebviews(liveIds).catch(() => {});
  }, [liveWebIdsKey]);

  // Most-recently-used tab ids, most recent first, pruned to live tabs. Drives
  // the Ctrl+Tab quick switcher so it cycles by recency, not strip order.
  const mruRef = useRef<number[]>([activeId]);
  useEffect(() => {
    mruRef.current = [
      activeId,
      ...mruRef.current.filter((id) => id !== activeId),
    ];
  }, [activeId]);
  useEffect(() => {
    const live = new Set(tabs.map((t) => t.id));
    mruRef.current = mruRef.current.filter((id) => live.has(id));
  }, [tabs]);

  const getSwitcherOrder = useCallback(() => {
    const inSpace = tabsRef.current.map((t) => t.id);
    const present = new Set(inSpace);
    const ordered = mruRef.current.filter((id) => present.has(id));
    for (const id of inSpace) if (!ordered.includes(id)) ordered.push(id);
    return [activeId, ...ordered.filter((id) => id !== activeId)];
  }, [activeId]);

  const { state: switcherState, step: stepSwitcher } = useTabSwitcher({
    getOrder: getSwitcherOrder,
    onCommit: (id) => {
      if (tabsRef.current.some((t) => t.id === id)) setActiveId(id);
    },
  });

  const openNewTab = useCallback(() => {
    return newTab(inheritedCwdForNewTab());
  }, [newTab, inheritedCwdForNewTab]);

  const cdInNewTab = useCallback(
    (path: string) => {
      selectDockTab("terminal");
      expandTerminalPanel();
      const tabId = newTab(path);
      setTimeout(() => {
        const tab = tabsRef.current.find((x) => x.id === tabId);
        if (!tab || tab.kind !== "terminal") return;
        const t = terminalRefs.current.get(tab.activeLeafId);
        if (!t) return;
        t.write(`cd ${quoteShellArg(path)}\r`);
        t.focus();
      }, 80);
    },
    [expandTerminalPanel, newTab, selectDockTab],
  );

  const handleOpenFile = useCallback(
    (path: string, pin?: boolean) => {
      // Markdown 使用用户默认视图，HTML 保持渲染视图。
      const id = isMarkdownPath(path)
        ? newMarkdownTab(path, { viewMode: markdownDefaultView })
        : isHtmlPath(path)
          ? newHtmlTab(path)
          : openFileTab(path, pin ?? true);
      if (secondaryEditorIdSet.has(id)) selectSecondaryEditor(id);
      else selectPrimaryEditor(id);
      return id;
    },
    [
      newMarkdownTab,
      markdownDefaultView,
      newHtmlTab,
      openFileTab,
      secondaryEditorIdSet,
      selectPrimaryEditor,
      selectSecondaryEditor,
    ],
  );

  const handleOpenWebUrl = useCallback(
    (url: string) => {
      const id = openWebTab(url);
      if (id === null) return;
      rememberRecentWebUrl(url);
      if (secondaryEditorIdSet.has(id)) selectSecondaryEditor(id);
      else selectPrimaryEditor(id);
    },
    [
      openWebTab,
      secondaryEditorIdSet,
      selectPrimaryEditor,
      selectSecondaryEditor,
    ],
  );

  const handleNavigateWebTab = useCallback(
    (id: number, url: string) => {
      updateTab(id, { url });
      rememberRecentWebUrl(url);
    },
    [updateTab],
  );

  const handleOpenFileToSide = useCallback(
    (path: string) => {
      const existing = secondaryEditorTabs.find((tab) =>
        tabPathMatches(tab, path),
      );
      const id =
        existing?.id ??
        (isMarkdownPath(path)
          ? newMarkdownTab(path, {
              activate: false,
              allowDuplicate: true,
              viewMode: markdownDefaultView,
            })
          : isHtmlPath(path)
            ? newHtmlTab(path, { activate: false, allowDuplicate: true })
            : openFileTab(path, true, {
                activate: false,
                allowDuplicate: true,
              }));
      setSecondaryEditorIds((ids) => (ids.includes(id) ? ids : [...ids, id]));
      setSecondaryEditorActiveId(id);
      setActiveId(id);
      return id;
    },
    [
      markdownDefaultView,
      newHtmlTab,
      newMarkdownTab,
      openFileTab,
      secondaryEditorTabs,
      setActiveId,
    ],
  );

  /** 在指定阅览器中以临时标签打开外部拖入文件。 */
  const openDroppedFile = useCallback(
    (
      path: string,
      group: "primary" | "secondary",
      kind: ReaderFileDropKind,
    ) => {
      if (kind === "dir") {
        void addRoot(path);
        return;
      }
      const id = isMarkdownPath(path)
        ? newMarkdownTab(path, {
            activate: group === "primary",
            allowDuplicate: group === "secondary",
            viewMode: markdownDefaultView,
          })
        : isHtmlPath(path)
          ? newHtmlTab(path, { activate: group === "primary" })
          : openFileTab(path, false, {
              activate: group === "primary",
            });
      if (group === "secondary") {
        setSecondaryEditorIds((ids) => (ids.includes(id) ? ids : [...ids, id]));
        setSecondaryEditorActiveId(id);
      } else {
        setPrimaryEditorActiveId(id);
      }
      setActiveId(id);
    },
    [
      addRoot,
      markdownDefaultView,
      newHtmlTab,
      newMarkdownTab,
      openFileTab,
      setActiveId,
    ],
  );

  useReaderFileDrop({ onOpen: openDroppedFile });

  const openLaunchFiles = useCallback(
    (paths: string[]) => {
      for (const path of paths) handleOpenFile(path, true);
    },
    [handleOpenFile],
  );

  /** 将外部目录加入当前工作区，并打开同次传入的文件。 */
  const applyOpenTarget = useCallback(
    async (target: OpenTargetPayload) => {
      if (target.dir) await addRoot(target.dir.replace(/\\/g, "/"));
      for (const path of target.files) handleOpenFile(path, true);
    },
    [addRoot, handleOpenFile],
  );

  const launchRootAppliedRef = useRef(false);
  useEffect(() => {
    const dir = getExplicitLaunchDir();
    if (!booted || launchRootAppliedRef.current || !dir) return;
    launchRootAppliedRef.current = true;
    void addRoot(dir);
  }, [addRoot, booted]);

  useEffect(() => {
    if (!booted) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;

    const drainPendingTargets = async () => {
      const targets = await consumePendingOpenTargets();
      if (disposed) return;
      for (const target of targets) await applyOpenTarget(target);
    };

    void listen("codev:open-target", () => {
      void drainPendingTargets();
    }).then((off) => {
      if (disposed) off();
      else {
        unlisten = off;
        void drainPendingTargets();
      }
    });
    void drainPendingTargets();

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [applyOpenTarget, booted]);

  // Warm start: the backend emits once the window already exists. Attach on
  // mount so an "Open With" that lands mid-restore isn't dropped — the backend
  // also seeds the drain-once state, so the boot drain below is the safety net.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    (async () => {
      const off = await listen<string[]>("codev:open-file", (e) => {
        openLaunchFiles(e.payload);
      });
      if (disposed) off();
      else unlisten = off;
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [openLaunchFiles]);

  // Cold start: files arrive as CLI args (Linux/Windows) or the macOS open-files
  // event, and get_launch_files drains them once. Wait for `booted` — the spaces
  // restore ends in replaceTabs(), which overwrites the whole tab list and would
  // discard a launch tab opened before it, making the file flash open and vanish.
  // Booting first also lands the tab in the restored active space, and lets
  // openFileTab dedupe against a session that already had the file open.
  useEffect(() => {
    if (!booted) return;
    void (async () => {
      openLaunchFiles(await consumeLaunchFiles());
    })();
  }, [booted, openLaunchFiles]);

  const handlePathRenamed = useCallback(
    (from: string, to: string) => {
      rebasePaths(from, to);
    },
    [rebasePaths],
  );

  const explorerActiveFilePath =
    activeTab?.kind === "editor" ||
    activeTab?.kind === "markdown" ||
    activeTab?.kind === "html"
      ? activeTab.path
      : null;

  const splitActivePaneInActiveTab = useCallback(
    (dir: "row" | "col") => {
      const t = tabsRef.current.find((x) => x.id === activeId);
      if (!t || t.kind !== "terminal") return;
      splitActivePane(activeId, dir);
    },
    [activeId, splitActivePane],
  );

  const handleCloseTabOrPane = useCallback(() => {
    const t = tabsRef.current.find((x) => x.id === activeId);
    if (t?.kind === "terminal" && leafIds(t.paneTree).length > 1) {
      closeActivePane(activeId);
      return;
    }
    void handleClose(activeId);
  }, [activeId, closeActivePane, handleClose]);

  const shortcutHandlers = useMemo<ShortcutHandlers>(
    () => ({
      "commandPalette.open": () => openCommandPalette("commands"),
      "commandPalette.content": () => openCommandPalette("content"),
      "tab.new": openNewTab,
      "tab.newEditor": () => setNewEditorOpen(true),
      "tab.close": handleCloseTabOrPane,
      "tab.next": () => stepSwitcher(1),
      "tab.prev": () => stepSwitcher(-1),
      "tab.selectByIndex": (e) => selectByIndex(parseInt(e.key, 10) - 1),
      "pane.splitRight": () => splitActivePaneInActiveTab("row"),
      "pane.splitDown": () => splitActivePaneInActiveTab("col"),
      "pane.focusNext": () => focusNextPaneInTab(activeId, 1),
      "pane.focusPrev": () => focusNextPaneInTab(activeId, -1),
      "terminal.clear": () => {
        clearFocusedTerminal();
      },
      "search.focus": () => searchInlineRef.current?.focus(),
      "settings.open": () => void openSettingsWindow(),
      "sidebar.toggle": toggleSidebar,
      "explorer.focus": toggleExplorerFocus,
      "view.zoomIn": zoomIn,
      "view.zoomOut": zoomOut,
      "view.zoomReset": zoomReset,
      "view.zenMode": () => setZenMode((v) => !v),
    }),
    [
      activeId,
      openCommandPalette,
      stepSwitcher,
      handleCloseTabOrPane,
      openNewTab,
      selectByIndex,
      splitActivePaneInActiveTab,
      focusNextPaneInTab,
      toggleSidebar,
      toggleExplorerFocus,
      zoomIn,
      zoomOut,
      zoomReset,
    ],
  );

  const shortcutsDisabled = useCallback(
    (id: ShortcutId, e: KeyboardEvent) => {
      if (id === "terminal.clear") {
        // Only intercept ⌘K while a terminal is focused; elsewhere let the key
        // fall through (we never preventDefault when disabled).
        const target =
          (e.target as HTMLElement | null) ?? document.activeElement;
        return !(target as HTMLElement | null)?.closest?.(".xterm");
      }
      if (id === "sidebar.toggle") {
        // Ctrl+B is also Claude Code's "run in background" key. While a terminal
        // is focused, let Ctrl+B reach the shell/Claude instead of toggling the
        // sidebar. Ctrl+Shift+B (second binding) still toggles it from anywhere.
        const target =
          (e.target as HTMLElement | null) ?? document.activeElement;
        const inTerminal = !!(target as HTMLElement | null)?.closest?.(
          ".xterm",
        );
        // Only defer the plain (no-shift) Ctrl/⌘+B binding; the Shift variant
        // is the always-on toggle and is never claimed by the terminal.
        return inTerminal && !e.shiftKey;
      }
      return false;
    },
    [activeTab],
  );

  useGlobalShortcuts(shortcutHandlers, { isDisabled: shortcutsDisabled });

  useEffect(() => {
    const focusSearch = () => searchInlineRef.current?.focus();
    window.addEventListener("codev-search-focus", focusSearch);
    return () => window.removeEventListener("codev-search-focus", focusSearch);
  }, []);

  const registerTerminalHandle = useCallback(
    (leafId: number, h: TerminalPaneHandle | null) => {
      if (h) terminalRefs.current.set(leafId, h);
      else terminalRefs.current.delete(leafId);
    },
    [],
  );

  const registerEditorHandle = useCallback(
    (
      id: number,
      h: EditorPaneHandle | null,
      owner: "editor" | "markdown" | "html",
    ) => {
      if (h) {
        editorRefs.current.set(id, h);
        editorHandleOwners.current.set(id, owner);
        const pending = pendingEditorNavigation.current.get(id);
        if (pending != null) {
          pendingEditorNavigation.current.delete(id);
          if (pending.line === undefined) h.focus();
          else h.gotoLine(pending.line, { focus: pending.focus });
        }
        if (id === activeId) setActiveEditorHandle(h);
      } else if (editorHandleOwners.current.get(id) === owner) {
        editorRefs.current.delete(id);
        editorHandleOwners.current.delete(id);
        if (id === activeId) setActiveEditorHandle(null);
      }
    },
    [activeId],
  );

  const handleTerminalCwd = useCallback(
    (leafId: number, cwd: string) => setLeafCwd(leafId, cwd),
    [setLeafCwd],
  );

  /** 多视口点击同时切换终端标签与子面板，确保输入和搜索指向同一会话。 */
  const handleFocusLeaf = useCallback(
    (tabId: number, leafId: number) => {
      setActiveId(tabId);
      focusPane(tabId, leafId);
    },
    [focusPane, setActiveId],
  );

  const handleLeafExit = useCallback(
    (leafId: number, _code: number) => {
      const all = tabsRef.current;
      const tab = all.find(
        (t) => t.kind === "terminal" && hasLeaf(t.paneTree, leafId),
      );
      if (!tab || tab.kind !== "terminal") return;
      // Last pane of the last tab: quit instead of respawning a shell.
      if (leafIds(tab.paneTree).length === 1 && all.length === 1) {
        void getCurrentWindow().close();
      } else {
        closePaneByLeaf(leafId);
      }
    },
    [closePaneByLeaf],
  );

  const handleEditorDirty = useCallback(
    (id: number, dirty: boolean) => updateTab(id, { dirty }),
    [updateTab],
  );

  const handleRenameTab = useCallback(
    (id: number, title: string) => updateTab(id, { customTitle: title.trim() }),
    [updateTab],
  );

  const activeDocumentCanReplace =
    (activeTab?.kind !== "html" || activeTab.viewMode === "raw") &&
    !(
      activeTab?.kind === "editor" &&
      (activeTab.path.toLowerCase().endsWith(".pdf") ||
        activeTab.path.toLowerCase().endsWith(".parquet"))
    );

  const searchTarget = useMemo<SearchTarget>(() => {
    if (isTerminalTab && activeLeafId !== null && activeSearchAddon)
      return {
        kind: "terminal",
        addon: activeSearchAddon,
        focus: () => terminalRefs.current.get(activeLeafId)?.focus(),
      };
    if (isSearchableDocumentTab && activeEditorHandle)
      return {
        kind: "editor",
        handle: activeEditorHandle,
        focus: () => activeEditorHandle.focus(),
        canReplace: activeDocumentCanReplace,
      };
    return null;
  }, [
    isTerminalTab,
    isSearchableDocumentTab,
    activeLeafId,
    activeSearchAddon,
    activeEditorHandle,
    activeDocumentCanReplace,
  ]);

  const commandPaletteItems = useMemo(
    () =>
      commandPaletteOpen
        ? createCommandItems({
            tabs,
            activeId,
            searchTarget,
            explorerRoot,
            home,
            openNewTab,
            openNewEditor: () => setNewEditorOpen(true),
            closeActiveTabOrPane: handleCloseTabOrPane,
            splitPaneRight: () => splitActivePaneInActiveTab("row"),
            splitPaneDown: () => splitActivePaneInActiveTab("col"),
            focusSearch: () => searchInlineRef.current?.focus(),
            focusExplorerSearch: () => explorerRef.current?.focusSearch(),
            toggleSidebar,
            openSettings: () => void openSettingsWindow(),
          })
        : [],
    [
      commandPaletteOpen,
      tabs,
      activeId,
      searchTarget,
      explorerRoot,
      home,
      openNewTab,
      handleCloseTabOrPane,
      splitActivePaneInActiveTab,
      toggleSidebar,
    ],
  );

  const pendingEditorNavigation = useRef<
    Map<number, { line?: number; focus: boolean }>
  >(new Map());
  const openContentHit = useCallback(
    (path: string, line: number) => {
      const id = handleOpenFile(path, true);
      if (id == null) return;
      const h = editorRefs.current.get(id);
      if (h) h.gotoLine(line);
      else pendingEditorNavigation.current.set(id, { line, focus: true });
    },
    [handleOpenFile],
  );

  const insertHistoryCommand = useMemo(
    () =>
      isTerminalTab && activeLeafId !== null
        ? (cmd: string) => {
            writeToSession(activeLeafId, cmd);
            terminalRefs.current.get(activeLeafId)?.focus();
          }
        : null,
    [isTerminalTab, activeLeafId],
  );

  const shell = (
    <ThemeProvider>
      {showWelcome && (
        <div
          data-web-overlay="true"
          className="fixed inset-0 z-[100] flex items-center justify-center bg-background"
        >
          <div className="w-[min(640px,90vw)] rounded-2xl border bg-card p-10 text-center shadow-2xl">
            <h1 className="mb-5 text-3xl font-semibold tracking-tight">
              欢迎使用 Codev
            </h1>
            <p className="mb-3 text-[15px] leading-7 text-foreground/85">
              Codev 遵循
              <span className="font-medium text-foreground">
                人类注意力优先
              </span>
              的原则设计，致力于搭建和适配面向下一代 agentic
              业务生产的高效桌面工作台。
            </p>
            <p className="mb-8 text-sm leading-6 text-muted-foreground">
              支持文件树、阅读器、终端，以及统一多代理 Agent 工作区。
            </p>
            <button
              type="button"
              className="rounded-lg bg-primary px-6 py-2 text-primary-foreground"
              onClick={() => {
                const sizes = completeWelcome(installStamp, window.innerWidth);
                persistSidebarCollapsed(false);
                persistTerminalCollapsed(false);
                sidebarWidthRef.current = sizes.sidebar;
                terminalWidthRef.current = sizes.terminal;
                firstLayoutPending.current = true;
                setRightDockView("terminal");
                if (terminalTabs.length === 0) openNewTab();
                requestAnimationFrame(() => {
                  requestAnimationFrame(() => {
                    sidebarRef.current?.resize(`${sizes.sidebar}px`);
                    terminalPanelRef.current?.resize(`${sizes.terminal}px`);
                    firstLayoutPending.current = false;
                  });
                });
                setShowWelcome(false);
              }}
            >
              进入工作区
            </button>
          </div>
        </div>
      )}
      <TooltipProvider>
        <div className="relative flex h-screen flex-col overflow-hidden bg-background text-foreground">
          {USE_CUSTOM_WINDOW_CONTROLS && <WindowResizeEdges />}

          {!zenMode && (
            <Header
              onToggleSidebar={toggleSidebar}
              notepadSlotRef={setHeaderNotepadHost}
              onOpenSettings={() => void openSettingsWindow()}
              terminalPanelCollapsed={terminalPanelCollapsed}
              onToggleTerminalPanel={() => {
                if (terminalTabs.length === 0) openNewTab();
                else if (terminalPanelCollapsed) expandTerminalPanel();
                else terminalPanelRef.current?.collapse();
              }}
              searchTarget={searchTarget}
              searchRef={searchInlineRef}
              openFileTabs={fileTabs}
              activeFileId={isTerminalTab ? null : activeId}
              onSelectFile={focusEditor}
              onOpenWebUrl={handleOpenWebUrl}
            />
          )}

          <main className="zoom-content flex min-h-0 flex-1 flex-col">
            {(() => {
              const sidebarPanel = (
                <ResizablePanel
                  key="sidebar"
                  id="sidebar"
                  panelRef={sidebarRef}
                  defaultSize={
                    needsInitialLayout
                      ? `${initialFirstSizes.sidebar}px`
                      : initialSidebarCollapsed
                        ? "0px"
                        : `${sidebarWidthRef.current}px`
                  }
                  minSize={`${SIDEBAR_MIN_WIDTH}px`}
                  collapsible
                  collapsedSize={0}
                  onResize={(size) => {
                    if (!hasMeasurablePanelLayout()) return;
                    persistSidebarCollapsed(size.inPixels <= 0);
                  }}
                >
                  <div
                    className={`flex h-full min-h-0 flex-col bg-card ${
                      dockSide === "left"
                        ? "border-l border-border/60"
                        : "border-r border-border/60"
                    }`}
                  >
                    <div className="min-h-0 flex-1 codev-panel-in">
                      <PanelErrorBoundary title="文件树">
                        <FileExplorer
                          ref={explorerRef}
                          roots={workspaceRoots}
                          activeRoot={activeRoot}
                          onAddRoot={(p) => void addRoot(p)}
                          onRemoveRoot={(p) => void removeRoot(p)}
                          onRenameRoot={renameWorkspaceRoot}
                          onReorderRoot={reorderRoot}
                          onSetActiveRoot={(p) => void setActiveRoot(p)}
                          onOpenGit={
                            gitUiEnabled
                              ? (root) => {
                                  void setActiveRoot(root);
                                  setVcsModalRoot(root);
                                  setVcsModalOpen(true);
                                }
                              : undefined
                          }
                          onOpenGitDiff={(input) => openGitDiffTab(input)}
                          activeFilePath={explorerActiveFilePath}
                          onOpenFile={handleOpenFile}
                          onOpenFileToSide={handleOpenFileToSide}
                          onPathRenamed={handlePathRenamed}
                          onPathDeleted={handlePathDeleted}
                          onRevealInTerminal={cdInNewTab}
                          pathDropTarget={explorerPathDropTarget}
                        />
                      </PanelErrorBoundary>
                    </div>
                  </div>
                </ResizablePanel>
              );

              const mainPanel = (
                <ResizablePanel
                  key="main-content"
                  id="main-content"
                  minSize="60px"
                >
                  <WorkspaceSurface
                    primaryTabs={primaryEditorTabs}
                    primaryActiveId={primaryActiveId}
                    secondaryTabs={secondaryEditorTabs}
                    secondaryActiveId={secondaryActiveId}
                    workspaceRoots={workspaceRoots}
                    onSelectPrimary={selectPrimaryEditor}
                    onSelectSecondary={selectSecondaryEditor}
                    onClose={handleClose}
                    onCloseTabsToLeft={handleCloseTabsToLeftInGroup}
                    onCloseTabsToRight={handleCloseTabsToRightInGroup}
                    onCloseAllTabs={handleCloseAllTabsInGroup}
                    onPin={pinTab}
                    onRename={handleRenameTab}
                    onReorderPrimary={reorderPrimaryEditors}
                    onReorderSecondary={reorderSecondaryEditors}
                    onOverrideLanguage={setOverrideLanguage}
                    onMoveToGroup={moveEditorToGroup}
                    registerEditorHandle={registerEditorHandle}
                    onEditorDirtyChange={handleEditorDirty}
                    onSetMarkdownView={setMarkdownView}
                    onSetHtmlView={setHtmlView}
                    onNavigateWebTab={handleNavigateWebTab}
                    onFocusSearch={() => searchInlineRef.current?.focus()}
                    onFocusEditor={focusEditor}
                    onOpenGitDiff={(input) => openGitDiffTab(input)}
                  />
                </ResizablePanel>
              );

              const dockPanel = (
                <ResizablePanel
                  key="terminal-panel"
                  id="terminal-panel"
                  panelRef={terminalPanelRef}
                  defaultSize={
                    needsInitialLayout
                      ? `${initialFirstSizes.terminal}px`
                      : initialTerminalCollapsed || terminalTabs.length === 0
                        ? "0px"
                        : `${terminalWidthRef.current}px`
                  }
                  minSize={`${TERMINAL_MIN_WIDTH}px`}
                  collapsible
                  collapsedSize={0}
                  onResize={(size) => {
                    if (!hasMeasurablePanelLayout()) return;
                    persistTerminalCollapsed(size.inPixels <= 1);
                  }}
                >
                  <div
                    className={`flex h-full min-h-0 flex-col bg-card ${
                      dockSide === "left" ? "border-r border-border/60" : ""
                    }`}
                  >
                    {pluginEnabled && (
                      <header
                        ref={dockReorder.headerRef}
                        className="flex h-8 shrink-0 items-center gap-1 border-b border-border/60 px-2"
                      >
                        {dockTabs.map((tab, index) => {
                          const active =
                            tab === "terminal"
                              ? rightDockView === "terminal"
                              : rightDockView === "tools" && toolView === tab;
                          const label =
                            tab === "terminal"
                              ? "终端"
                              : tab === "json"
                                ? "JSON格式化"
                                : tab === "diff"
                                  ? "文本对照"
                                  : tab === "git-inbox"
                                    ? "Git 收件箱"
                                    : "Agent";
                          return (
                            <Fragment key={tab}>
                              {dockReorder.dropIndex === index && (
                                <span
                                  aria-hidden="true"
                                  className="h-5 w-0.5 shrink-0 rounded-full bg-accent"
                                />
                              )}
                              <button
                                type="button"
                                className={`flex h-6 cursor-grab items-center gap-1 rounded-sm px-2 text-[11px] active:cursor-grabbing ${
                                  active
                                    ? "bg-accent text-foreground"
                                    : "text-muted-foreground hover:bg-muted"
                                } ${dockReorder.draggingTab === tab ? "opacity-50" : ""}`}
                                onClick={() => selectDockTab(tab)}
                                {...dockReorder.tabProps(tab)}
                              >
                                <span>{label}</span>
                                {tab === "agent" && agentUnreadCount > 0 && (
                                  <span className="rounded-full bg-primary/20 px-1 text-[9.5px] font-semibold text-primary">
                                    {agentUnreadCount > 9
                                      ? "9+"
                                      : agentUnreadCount}
                                  </span>
                                )}
                                {tab === "git-inbox" &&
                                  totalForgeUnread > 0 && (
                                    <span className="rounded-full bg-primary/20 px-1 text-[9.5px] font-semibold text-primary">
                                      {totalForgeUnread}
                                    </span>
                                  )}
                              </button>
                            </Fragment>
                          );
                        })}
                        {dockReorder.dropIndex === dockTabs.length && (
                          <span
                            aria-hidden="true"
                            className="h-5 w-0.5 shrink-0 rounded-full bg-accent"
                          />
                        )}
                        <div className="flex-1" />
                        <button
                          type="button"
                          title={
                            dockSide === "right"
                              ? "左右切换 Agent 与文件树位置（当前：Agent 在右）"
                              : "左右切换 Agent 与文件树位置（当前：Agent 在左）"
                          }
                          aria-label="左右切换文件树与 Agent 面板位置"
                          className="flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                          onClick={() =>
                            setDockSide((prev) =>
                              prev === "right" ? "left" : "right",
                            )
                          }
                        >
                          <HugeiconsIcon icon={ArrowLeftRightIcon} size={13} />
                        </button>
                      </header>
                    )}
                    <div className="relative min-h-0 flex-1">
                      <div
                        className={
                          rightDockView === "terminal"
                            ? "absolute inset-0"
                            : "hidden absolute inset-0"
                        }
                      >
                        <TerminalPanel
                          tabs={terminalTabs}
                          showHeader={!pluginEnabled}
                          visible={
                            rightDockView === "terminal" &&
                            !terminalPanelCollapsed
                          }
                          activeId={terminalActiveId}
                          onSelect={setActiveId}
                          onClose={handleClose}
                          onNew={openNewTab}
                          onDuplicate={newTab}
                          onShowTerminals={showTerminals}
                          onRename={handleRenameTab}
                          onReorder={reorderTerminals}
                          registerHandle={registerTerminalHandle}
                          onSearchReady={handleSearchReady}
                          onCwd={handleTerminalCwd}
                          onExit={handleLeafExit}
                          onFocusLeaf={handleFocusLeaf}
                        />
                      </div>
                      {pluginEnabled && (
                        <div
                          className={
                            rightDockView === "tools"
                              ? "absolute inset-0"
                              : "hidden absolute inset-0"
                          }
                        >
                          <ToolPanel
                            tool={toolView}
                            active={rightDockView === "tools"}
                            dockSide={dockSide}
                            onOpenFile={(path) => handleOpenFile(path, false)}
                            onOpenDiff={(path, diff, options) => {
                              const normalized = path
                                .replace(/\\/g, "/")
                                .replace(/^\/+([A-Za-z]:\/)/u, "$1");
                              const matchedRoot = workspaceRoots.find((root) =>
                                normalized.toLowerCase().startsWith(
                                  root
                                    .replace(/\\/g, "/")
                                    .replace(/^\/+([A-Za-z]:\/)/u, "$1")
                                    .toLowerCase(),
                                ),
                              );
                              const parent =
                                normalized.replace(/[\\/][^\\/]+$/, "") ||
                                normalized;
                              const repoRoot = matchedRoot ?? parent;
                              const normRepo = repoRoot
                                .replace(/\\/g, "/")
                                .replace(/^\/+([A-Za-z]:\/)/u, "$1")
                                .replace(/\/+$/, "");
                              const relPath = normalized
                                .toLowerCase()
                                .startsWith(`${normRepo.toLowerCase()}/`)
                                ? normalized.slice(normRepo.length + 1)
                                : normalized;
                              openGitDiffTab({
                                repoRoot: normRepo,
                                path: relPath,
                                diff,
                                activate: options?.activate,
                              });
                            }}
                            workspaceRoots={workspaceRoots}
                            activeRoot={activeRoot}
                            onAddWorkspaceRoot={handleAddWorkspaceRootFromTool}
                          />
                        </div>
                      )}
                    </div>
                  </div>
                </ResizablePanel>
              );

              return (
                <ResizablePanelGroup
                  key={dockSide}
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
                      terminalPanelRef.current?.getSize().inPixels ?? 0;
                    persistTerminalWidth(terminalWidth, isUserInteraction);
                  }}
                >
                  {dockSide === "left" ? (
                    <>
                      {dockPanel}
                      <ResizableHandle withHandle />
                      {mainPanel}
                      <ResizableHandle withHandle />
                      {sidebarPanel}
                    </>
                  ) : (
                    <>
                      {sidebarPanel}
                      <ResizableHandle withHandle />
                      {mainPanel}
                      <ResizableHandle withHandle />
                      {dockPanel}
                    </>
                  )}
                </ResizablePanelGroup>
              );
            })()}
          </main>

          <Toaster position="bottom-right" />

          {switcherState && (
            <TabSwitcherHud tabs={tabs} state={switcherState} />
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
                onCreated={(path) => handleOpenFile(path)}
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
                onOpenDiff={(input) => openGitDiffTab(input)}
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

          {notepadEnabled && (
            <NotepadPopover
              dockHost={hasActiveWebTab ? headerNotepadHost : null}
            />
          )}
          <GlobalTitleTooltip />
          <ImageLightbox />
          <CloseDialogs
            tabs={tabs}
            pendingTerminalCloseTab={pendingTerminalCloseTab}
            onCancelTerminalClose={cancelTerminalClose}
            onConfirmTerminalClose={confirmTerminalClose}
            pendingDeleteTabs={pendingDeleteTabs}
            onCancelDeleteClose={cancelDeleteClose}
            onConfirmDeleteClose={confirmDeleteClose}
            pendingCloseMany={pendingCloseMany}
            closeManyConfirming={closeManyConfirming}
            onCancelCloseMany={cancelCloseMany}
            onConfirmCloseMany={confirmCloseMany}
            pendingAppClose={pendingAppClose}
            onCancelAppClose={cancelAppClose}
            onConfirmAppClose={confirmAppClose}
          />
        </div>
      </TooltipProvider>
    </ThemeProvider>
  );

  return shell;
}

const RESIZE_EDGES = [
  ["North", "inset-x-2 top-0 h-1.5 cursor-ns-resize"],
  ["South", "inset-x-2 bottom-0 h-1.5 cursor-ns-resize"],
  ["West", "inset-y-2 left-0 w-1.5 cursor-ew-resize"],
  ["East", "inset-y-2 right-0 w-1.5 cursor-ew-resize"],
  ["NorthWest", "top-0 left-0 size-2 cursor-nwse-resize"],
  ["NorthEast", "top-0 right-0 size-2 cursor-nesw-resize"],
  ["SouthWest", "bottom-0 left-0 size-2 cursor-nesw-resize"],
  ["SouthEast", "bottom-0 right-0 size-2 cursor-nwse-resize"],
] as const;

/** 无边框窗口没有系统边框，四周用窄条交给系统拉伸。 */
function WindowResizeEdges() {
  return (
    <>
      {RESIZE_EDGES.map(([direction, className]) => (
        <div
          key={direction}
          className={`absolute z-50 ${className}`}
          onMouseDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            void getCurrentWindow()
              .startResizeDragging(direction)
              .catch(() => {});
          }}
        />
      ))}
    </>
  );
}
