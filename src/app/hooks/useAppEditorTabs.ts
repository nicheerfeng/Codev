import {
  consumeLaunchFiles,
  consumePendingOpenTargets,
  getExplicitLaunchDir,
  type OpenTargetPayload,
} from "@/lib/launchDir";
import { quoteShellArg } from "@/lib/shellQuote";
import { isHtmlPath, isMarkdownPath } from "@/lib/utils";
import {
  type ReaderFileDropKind,
  useReaderFileDrop,
} from "@/modules/editor";
import { usePreferencesStore } from "@/modules/settings";
import {
  isTerminalTab as isTabTerminal,
  type MarkdownViewMode,
  type Tab,
  useTabSwitcher,
} from "@/modules/tabs";
import type { TerminalPaneHandle } from "@/modules/terminal";
import {
  isTauriWebRuntime,
  pruneChildWebviews,
  rememberRecentWebUrl,
} from "@/modules/web";
import {
  listenBrowserOpen,
  onBrowserTabAction,
  subscribeBrowserTasks,
  updateBrowserView,
  useBrowserView,
} from "@/shared/browser-view";
import {
  type MutableRefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { DockTab } from "../lib/dockTabs";
import {
  isActiveWebTab,
  isEditableDocumentTab,
  isEditorGroupTab,
  isTerminalTab as isTerminalTabKind,
  matchesDocumentPath,
} from "../registries";
import { listenTauriEvent, TAURI_EVENTS } from "@/shared/ipc";

type UseAppEditorTabsOptions = {
  tabs: Tab[];
  tabsRef: MutableRefObject<Tab[]>;
  activeId: number;
  booted: boolean;
  zenMode: boolean;
  setActiveId: (id: number) => void;
  reorderTabByGroup: (
    groupIds: number[],
    fromId: number,
    toGapIndex: number,
  ) => void;
  newTab: (cwd?: string) => number;
  openFileTab: (
    path: string,
    pin?: boolean,
    options?: { activate?: boolean; allowDuplicate?: boolean },
  ) => number;
  createGitDiffTab: (input: {
    repoRoot: string;
    path: string;
    diff?: string;
    activate?: boolean;
  }) => number;
  newMarkdownTab: (
    path: string,
    options?: {
      viewMode?: MarkdownViewMode;
      activate?: boolean;
      allowDuplicate?: boolean;
    },
  ) => number;
  newHtmlTab: (
    path: string,
    options?: { activate?: boolean; allowDuplicate?: boolean },
  ) => number;
  disposeWebTab: (id: number) => void;
  openWebTab: (url: string, options?: { allowDuplicate?: boolean; activate?: boolean }) => number | null;
  updateTab: (id: number, patch: Record<string, unknown>) => void;
  inheritedCwdForNewTab: () => string | undefined;
  selectDockTab: (tab: DockTab) => void;
  expandTerminalPanel: () => void;
  terminalRefs: MutableRefObject<Map<number, TerminalPaneHandle>>;
  addRoot: (path: string) => Promise<void>;
};

/** 协调主/副编辑区标签组、终端 Dock 列表、MRU 快速切换以及外部文件/目录打开入口。 */
export function useAppEditorTabs({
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
  disposeWebTab,
  updateTab,
  inheritedCwdForNewTab,
  selectDockTab,
  expandTerminalPanel,
  terminalRefs,
  addRoot,
}: UseAppEditorTabsOptions) {
  const markdownDefaultView = usePreferencesStore(
    (state) => state.markdownDefaultView,
  );
  const [primaryEditorActiveId, setPrimaryEditorActiveId] = useState<
    number | null
  >(null);
  const [secondaryEditorIds, setSecondaryEditorIds] = useState<number[]>([]);
  const [secondaryEditorActiveId, setSecondaryEditorActiveId] = useState<
    number | null
  >(null);

  const activeTab = tabs.find((t) => t.id === activeId);
  const isTerminalTab = isTerminalTabKind(activeTab);
  const isSearchableDocumentTab = isEditableDocumentTab(activeTab);

  const fileTabs = useMemo(() => tabs.filter(isEditorGroupTab), [tabs]);
  const terminalTabs = useMemo(() => tabs.filter(isTerminalTabKind), [tabs]);

  const lastTerminalTabIdRef = useRef<number | null>(null);
  useEffect(() => {
    if (isTerminalTabKind(activeTab)) {
      lastTerminalTabIdRef.current = activeId;
    }
  }, [activeTab, activeId]);

  const terminalActiveId = isTerminalTabKind(activeTab)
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

  const hasActiveWebTab =
    !zenMode &&
    isTauriWebRuntime() &&
    [primaryActiveId, secondaryActiveId].some((id) =>
      fileTabs.some((tab) => tab.id === id && isActiveWebTab(tab)),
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

  useEffect(() => {
    if (!isTauriWebRuntime()) return;
    let disposed = false;
    const change = (id: number, close: boolean, reopen?: string) => {
      const tab = tabsRef.current.find(t => t.id === id);
      if (reopen && (!isActiveWebTab(tab) || tab.url.split(/[?#]/)[0] !== reopen)) {
        return openWebTab(reopen);
      }
      if (!isActiveWebTab(tab)) return null;
      if (close) disposeWebTab(id);
      else focusEditor(id);
      return id;
    };
    const local = onBrowserTabAction(change);
    const stop = listenBrowserOpen(({ tabId, url, close }) => {
      if (disposed) return;
      if (tabId !== null) return change(tabId, close);
      if (!url) return null;
      // Reuse an existing unoccupied web tab with the same URL instead of opening duplicates.
      const tasks = useBrowserView.getState().tasks;
      const normalize = (u: string) => u.split("#")[0].replace(/\/$/, "");
      const targetUrl = normalize(url);
      const reusable = tabsRef.current.find(
        (t) =>
          isActiveWebTab(t) &&
          normalize(t.url) === targetUrl &&
          !tasks.some((task) => task.tabs.some((p) => p.id === t.id)),
      );
      if (reusable) {
        focusEditor(reusable.id);
        return reusable.id;
      }
      // Open in foreground so the user immediately sees the page and virtual cursor.
      return openWebTab(url, { allowDuplicate: true, activate: true });
    });
    return () => {
      disposed = true;
      local();
      void stop.then((off) => off());
    };
  }, [focusEditor, openWebTab, disposeWebTab, tabsRef]);

  const focusedWeb = isActiveWebTab(activeTab) ? activeId : null;
  useEffect(() => {
    if (isTauriWebRuntime()) return subscribeBrowserTasks();
  }, []);
  useEffect(() => {
    if (isTauriWebRuntime()) updateBrowserView(tabs.filter(isActiveWebTab), focusedWeb);
  }, [tabs, focusedWeb]);

  const openGitDiffTab = useCallback(
    (input: Parameters<typeof createGitDiffTab>[0]) => {
      const id = createGitDiffTab(input);
      if (input.activate !== false) focusEditor(id);
      return id;
    },
    [createGitDiffTab, focusEditor],
  );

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

  const liveWebIdsKey = tabs
    .filter(isActiveWebTab)
    .map((t) => t.id)
    .sort((a, b) => a - b)
    .join(",");
  useEffect(() => {
    const liveIds = liveWebIdsKey ? liveWebIdsKey.split(",").map(Number) : [];
    void pruneChildWebviews(liveIds).catch(() => {});
  }, [liveWebIdsKey]);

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
  }, [activeId, tabsRef]);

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
        if (!isTabTerminal(tab)) return;
        const t = terminalRefs.current.get(tab.activeLeafId);
        if (!t) return;
        t.write(`cd ${quoteShellArg(path)}\r`);
        t.focus();
      }, 80);
    },
    [expandTerminalPanel, newTab, selectDockTab, tabsRef, terminalRefs],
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
        matchesDocumentPath(tab, path),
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

    void listenTauriEvent(TAURI_EVENTS.openTarget, () => {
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

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    (async () => {
      const off = await listenTauriEvent<string[]>(TAURI_EVENTS.openFile, (e) => {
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

  useEffect(() => {
    if (!booted) return;
    void (async () => {
      openLaunchFiles(await consumeLaunchFiles());
    })();
  }, [booted, openLaunchFiles]);

  return {
    activeTab,
    isTerminalTab,
    isSearchableDocumentTab,
    fileTabs,
    terminalTabs,
    terminalActiveId,
    primaryEditorTabs,
    secondaryEditorTabs,
    primaryActiveId,
    secondaryActiveId,
    hasActiveWebTab,
    selectPrimaryEditor,
    selectSecondaryEditor,
    focusEditor,
    openGitDiffTab,
    moveEditorToGroup,
    reorderPrimaryEditors,
    reorderSecondaryEditors,
    reorderTerminals,
    switcherState,
    stepSwitcher,
    openNewTab,
    cdInNewTab,
    handleOpenFile,
    handleOpenWebUrl,
    handleNavigateWebTab,
    handleOpenFileToSide,
  };
}
