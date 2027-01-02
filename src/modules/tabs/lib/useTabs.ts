import {
  disposeTerminalLeaf,
  findLeafCwd,
  hasLeaf,
  leafIds,
  nextLeafId,
  type PaneBounds,
  type PaneDirection,
  removeLeaf,
  type SplitDir,
  setLeafCwd as setLeafCwdInTree,
  siblingLeafOf,
  splitLeaf,
  swapLeafInDirection,
} from "@/shared/terminal-panes";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { normalizeWebUrl, webTabTitle } from "@/shared/web-url";
import {
  applyCloseTabsPlan,
  type CloseTabsPlan,
  coldTerminalTab,
  DEFAULT_SPACE_ID,
  type EditorTab,
  type GitDiffTab,
  type GitHistoryTab,
  type HtmlViewMode,
  type MarkdownViewMode,
  MAX_PANES_PER_TAB,
  nextActiveInSpace,
  type OpenFileTabOptions,
  pickTabBySpaceIndex,
  planFileTabOpen,
  planHtmlTabOpen,
  planMarkdownTabOpen,
  planSpaceRemoval,
  planWebTabOpen,
  rebaseTabPaths,
  reorderTabsByGap,
  reorderTabsByGroup,
  type Tab,
  type TabPatch,
  type TerminalTab,
} from "./tabPlanner";

export * from "./tabPlanner";

type OpenMarkdownTabOptions = OpenFileTabOptions & {
  viewMode?: MarkdownViewMode;
};

export function useTabs(initial?: Partial<TerminalTab>) {
  const [tabs, setTabs] = useState<Tab[]>(() => {
    const tabId = 1;
    const leafId = 2;
    return [
      {
        id: tabId,
        kind: "terminal",
        spaceId: DEFAULT_SPACE_ID,
        cold: true,
        title: initial?.title ?? "shell",
        cwd: initial?.cwd,
        paneTree: { kind: "leaf", id: leafId, cwd: initial?.cwd },
        activeLeafId: leafId,
      },
    ];
  });
  const [activeId, setActiveId] = useState(1);
  // Gates warming until boot resolves the restore, so no shell spawns before it.
  const [booted, setBooted] = useState(false);
  const nextIdRef = useRef(3);
  const activeSpaceIdRef = useRef(DEFAULT_SPACE_ID);
  const tabsRef = useRef(tabs);
  const activeIdRef = useRef(activeId);

  useLayoutEffect(() => {
    tabsRef.current = tabs;
  }, [tabs]);

  useLayoutEffect(() => {
    activeIdRef.current = activeId;
  }, [activeId]);

  // Activating a cold tab warms it: one choke point for every activation path.
  useEffect(() => {
    if (!booted) return;
    setTabs((curr) => {
      const t = curr.find((x) => x.id === activeId);
      if (!t?.cold) return curr;
      return curr.map((x) => (x.id === activeId ? { ...x, cold: false } : x));
    });
  }, [activeId, booted]);

  const allocId = useCallback(() => nextIdRef.current++, []);

  /** 只唤醒当前并行组里的终端，不改变焦点或启动其他恢复标签。 */
  const showTerminals = useCallback((ids: number[]) => {
    setTabs((current) => {
      if (
        !current.some(
          (tab) => tab.kind === "terminal" && tab.cold && ids.includes(tab.id),
        )
      )
        return current;
      return current.map((tab) =>
        tab.kind === "terminal" && tab.cold && ids.includes(tab.id)
          ? { ...tab, cold: false }
          : tab,
      );
    });
  }, []);

  const markBooted = useCallback(() => setBooted(true), []);

  const setActiveSpaceForNewTabs = useCallback((spaceId: string) => {
    activeSpaceIdRef.current = spaceId;
  }, []);

  const replaceTabs = useCallback((next: Tab[], nextActiveId: number) => {
    if (next.length === 0) return;
    tabsRef.current = next;
    activeIdRef.current = nextActiveId;
    setTabs(next);
    setActiveId(nextActiveId);
  }, []);

  // Appends a cold terminal tab to a space without stealing focus, so the
  // overview can populate a space in place; it spawns when first opened.
  const newTabInSpace = useCallback((spaceId: string, cwd?: string) => {
    const tabId = nextIdRef.current++;
    const leafId = nextIdRef.current++;
    setTabs((curr) => [...curr, coldTerminalTab(tabId, leafId, spaceId, cwd)]);
    return tabId;
  }, []);

  // Reassigns a tab to another space. Returns true when the moved tab was active
  // and emptied its source space, so the caller should follow it into the target.
  const moveTabToSpace = useCallback(
    (tabId: number, targetSpaceId: string): boolean => {
      const curr = tabsRef.current;
      const tab = curr.find((t) => t.id === tabId);
      if (!tab || tab.spaceId === targetSpaceId) return false;
      setTabs((prev) =>
        prev.map((t) =>
          t.id === tabId ? ({ ...t, spaceId: targetSpaceId } as Tab) : t,
        ),
      );
      if (activeIdRef.current !== tabId) return false;
      const fallback = nextActiveInSpace(curr, tabId);
      if (fallback !== null) {
        setActiveId(fallback);
        return false;
      }
      return true;
    },
    [],
  );

  // Positions a tab next to a target tab, inheriting the target's space. Returns
  // true when the active tab crossed into the target space and emptied its
  // source, so the caller should follow it.
  const reorderTab = useCallback(
    (tabId: number, targetTabId: number, edge: "top" | "bottom"): boolean => {
      if (tabId === targetTabId) return false;
      const curr = tabsRef.current;
      const moved = curr.find((t) => t.id === tabId);
      const target = curr.find((t) => t.id === targetTabId);
      if (!moved || !target) return false;
      const crossSpace = moved.spaceId !== target.spaceId;
      setTabs((prev) => {
        const without = prev.filter((t) => t.id !== tabId);
        let idx = without.findIndex((t) => t.id === targetTabId);
        if (idx < 0) return prev;
        if (edge === "bottom") idx += 1;
        const next: Tab = crossSpace
          ? ({ ...moved, spaceId: target.spaceId } as Tab)
          : moved;
        without.splice(idx, 0, next);
        return without;
      });
      if (!crossSpace || activeIdRef.current !== tabId) return false;
      const fallback = nextActiveInSpace(curr, tabId);
      if (fallback !== null) {
        setActiveId(fallback);
        return false;
      }
      return true;
    },
    [],
  );

  const removeTabsForSpace = useCallback(
    (spaceId: string, fallbackSpaceId: string, fallbackCwd?: string) => {
      let toDispose: number[] = [];
      setTabs((curr) => {
        const plan = planSpaceRemoval(
          curr,
          activeIdRef.current,
          spaceId,
          fallbackSpaceId,
          fallbackCwd,
          () => nextIdRef.current++,
        );
        if (!plan) return curr;
        toDispose = plan.disposeLeafIds;
        setActiveId(plan.activeId);
        return plan.tabs;
      });
      for (const lid of toDispose) disposeTerminalLeaf(lid);
    },
    [],
  );

  const newTab = useCallback((cwd?: string) => {
    const tabId = nextIdRef.current++;
    const leafId = nextIdRef.current++;
    setTabs((t) => [
      ...t,
      {
        id: tabId,
        kind: "terminal",
        spaceId: activeSpaceIdRef.current,
        title: "shell",
        cwd,
        paneTree: { kind: "leaf", id: leafId, cwd },
        activeLeafId: leafId,
      },
    ]);
    setActiveId(tabId);
    return tabId;
  }, []);

  /**
   * Opens a file in an editor tab.
   *
   * - `pin = true` (default) — opens or activates a **persistent** tab.
   *   If the path is currently in the preview slot it is promoted in-place.
   *   Use this for programmatic opens (AI diff, New File dialog, etc.).
   * - `pin = false` — VSCode-style **preview** tab. A single shared slot is
   *   reused: if a persistent tab for the path already exists it is activated;
   *   otherwise the current preview slot is replaced with the new path.
   */
  const openGitHistoryTab = useCallback(
    (input: { repoRoot: string; commits: GitHistoryTab["commits"] }) => {
      const existing = tabsRef.current.find(
        (tab) => tab.kind === "git-history" && tab.repoRoot === input.repoRoot,
      );
      if (existing?.kind === "git-history") {
        const next = tabsRef.current.map((tab) =>
          tab.id === existing.id
            ? { ...existing, commits: input.commits }
            : tab,
        );
        tabsRef.current = next;
        setTabs(next);
        setActiveId(existing.id);
        return existing.id;
      }
      const id = nextIdRef.current++;
      const tab: GitHistoryTab = {
        id,
        kind: "git-history",
        spaceId: activeSpaceIdRef.current,
        title: "Commit Graph",
        repoRoot: input.repoRoot,
        commits: input.commits,
      };
      const next = [...tabsRef.current, tab];
      tabsRef.current = next;
      setTabs(next);
      setActiveId(id);
      return id;
    },
    [],
  );

  const openGitDiffTab = useCallback(
    (input: {
      repoRoot: string;
      path: string;
      diff?: string;
      staged?: boolean;
      conflict?: boolean;
      commitHash?: string;
      activate?: boolean;
    }) => {
      const diffText = input.diff ?? "";
      const shouldActivate = input.activate !== false;
      const title = input.path.split(/[\\/]/).pop() || input.path;
      const existing = tabsRef.current.find(
        (tab) =>
          tab.kind === "git-diff" &&
          tab.repoRoot === input.repoRoot &&
          tab.path === input.path &&
          !!tab.staged === !!input.staged &&
          !!tab.conflict === !!input.conflict &&
          tab.commitHash === input.commitHash,
      );
      if (existing?.kind === "git-diff") {
        const tabs = tabsRef.current.map((tab) =>
          tab.id === existing.id
            ? {
                ...existing,
                diff: diffText,
                staged: input.staged,
                conflict: input.conflict,
                commitHash: input.commitHash,
              }
            : tab,
        );
        tabsRef.current = tabs;
        setTabs(tabs);
        if (shouldActivate) setActiveId(existing.id);
        return existing.id;
      }
      const id = nextIdRef.current++;
      const tab: GitDiffTab = {
        id,
        kind: "git-diff",
        spaceId: activeSpaceIdRef.current,
        title,
        path: input.path,
        repoRoot: input.repoRoot,
        diff: diffText,
        staged: input.staged,
        conflict: input.conflict,
        commitHash: input.commitHash,
      };
      const tabs = [...tabsRef.current, tab];
      tabsRef.current = tabs;
      setTabs(tabs);
      if (shouldActivate) setActiveId(id);
      return id;
    },
    [],
  );

  const openFileTab = useCallback(
    (path: string, pin = true, options: OpenFileTabOptions = {}) => {
      const targetSpaceId = options.spaceId ?? activeSpaceIdRef.current;
      const activate = options.activate ?? true;
      const plan = planFileTabOpen(
        tabsRef.current,
        path,
        pin,
        targetSpaceId,
        () => nextIdRef.current++,
        options.allowDuplicate ?? false,
      );
      tabsRef.current = plan.tabs;
      setTabs(plan.tabs);
      if (activate) setActiveId(plan.tabId);
      return plan.tabId;
    },
    [],
  );

  /**
   * Promotes a preview tab to a persistent one. Called on double-click of the
   * tab title in the tab bar. Dirty editor tabs also auto-promote.
   */
  const pinTab = useCallback((id: number) => {
    setTabs((curr) =>
      curr.map((t) => {
        if (t.id !== id) return t;
        if (t.kind === "editor" && t.preview) {
          return { ...t, preview: false };
        }
        return t;
      }),
    );
  }, []);

  /** 创建 Markdown 标签，并按调用方要求决定视图、激活和侧边重复。 */
  const newMarkdownTab = useCallback(
    (path: string, options: OpenMarkdownTabOptions = {}) => {
      const curr = tabsRef.current;
      const plan = planMarkdownTabOpen(
        curr,
        path,
        options.spaceId ?? activeSpaceIdRef.current,
        () => nextIdRef.current++,
        options.viewMode ?? "rendered",
        options.allowDuplicate ?? false,
      );
      if (plan.tabs !== curr) {
        tabsRef.current = plan.tabs;
        setTabs(plan.tabs);
      }
      if (options.activate ?? true) setActiveId(plan.tabId);
      return plan.tabId;
    },
    [],
  );

  /** 打开 HTML 标签，并按调用方要求决定激活与重复标签行为。 */
  const newHtmlTab = useCallback(
    (path: string, options: OpenFileTabOptions = {}) => {
      const curr = tabsRef.current;
      const plan = planHtmlTabOpen(
        curr,
        path,
        options.spaceId ?? activeSpaceIdRef.current,
        () => nextIdRef.current++,
        options.allowDuplicate ?? false,
      );
      if (plan.tabs !== curr) {
        tabsRef.current = plan.tabs;
        setTabs(plan.tabs);
      }
      if (options.activate ?? true) setActiveId(plan.tabId);
      return plan.tabId;
    },
    [],
  );

  /** 打开内嵌网页标签（用于本地或远端任意 Web 页面）。 */
  const openWebTab = useCallback(
    (url: string, options: OpenFileTabOptions = {}): number | null => {
      const curr = tabsRef.current;
      const plan = planWebTabOpen(
        curr,
        url,
        options.spaceId ?? activeSpaceIdRef.current,
        () => nextIdRef.current++,
        options.allowDuplicate ?? false,
      );
      if (!plan) return null;
      if (plan.tabs !== curr) {
        tabsRef.current = plan.tabs;
        setTabs(plan.tabs);
      }
      if (options.activate ?? true) setActiveId(plan.tabId);
      return plan.tabId;
    },
    [],
  );

  const setOverrideLanguage = useCallback((id: number, lang: string | null) => {
    setTabs((curr) =>
      curr.map((t) => {
        if (t.id !== id || t.kind !== "editor") return t;
        return {
          ...t,
          overrideLanguage: lang,
        };
      }),
    );
  }, []);

  const setRenderedViewMode = useCallback(
    (id: number, kind: "markdown" | "html", mode: MarkdownViewMode | HtmlViewMode) => {
      const curr = tabsRef.current;
      let changed = false;
      const next = curr.map((t) => {
        if (t.id !== id || t.kind !== kind) return t;
        if (mode === "rendered" && t.dirty) return t;
        if (t.viewMode === mode) return t;
        changed = true;
        return { ...t, viewMode: mode };
      });
      if (!changed) return;
      tabsRef.current = next;
      setTabs(next);
    },
    [],
  );

  const setMarkdownView = useCallback(
    (id: number, mode: MarkdownViewMode) => {
      setRenderedViewMode(id, "markdown", mode);
    },
    [setRenderedViewMode],
  );

  /** 切换 HTML 原始渲染或源码模式，并阻止未保存内容被卸载。 */
  const setHtmlView = useCallback(
    (id: number, mode: HtmlViewMode) => {
      setRenderedViewMode(id, "html", mode);
    },
    [setRenderedViewMode],
  );

  const closeTab = useCallback((id: number) => {
    let toDispose: number[] = [];
    setTabs((curr) => {
      const fallback = nextActiveInSpace(curr, id);
      const target = curr.find((t) => t.id === id);
      if (
        fallback === null &&
        target?.kind !== "editor" &&
        target?.kind !== "markdown" &&
        target?.kind !== "html" &&
        target?.kind !== "web"
      )
        return curr;
      if (target?.kind === "terminal") {
        toDispose = leafIds(target.paneTree);
      }
      const next = curr.filter((t) => t.id !== id);
      const nextId =
        fallback ??
        next.find((tab) => tab.spaceId === target?.spaceId)?.id ??
        next[0]?.id ??
        -1;
      setActiveId((active) => (id === active ? nextId : active));
      return next;
    });
    for (const lid of toDispose) disposeTerminalLeaf(lid);
  }, []);

  const closeTabs = useCallback(
    (anchorId: number, plan: CloseTabsPlan): number[] => {
      const result = applyCloseTabsPlan(tabsRef.current, anchorId, plan);
      if (!result) return [];
      tabsRef.current = result.tabs;
      activeIdRef.current = result.nextActiveId;
      setTabs(result.tabs);
      setActiveId(result.nextActiveId);
      for (const leafId of result.disposeLeafIds) disposeTerminalLeaf(leafId);
      return result.closeIds;
    },
    [],
  );

  const updateTab = useCallback((id: number, patch: TabPatch) => {
    setTabs((t) =>
      t.map((x) => {
        if (x.id !== id) return x;
        if (x.kind === "terminal") {
          return {
            ...x,
            ...(patch.title !== undefined && { title: patch.title }),
            ...(patch.cwd !== undefined && { cwd: patch.cwd }),
            ...(patch.customTitle !== undefined && {
              customTitle:
                patch.customTitle === "" ? undefined : patch.customTitle,
            }),
          };
        }
        if (x.kind === "markdown") {
          return {
            ...x,
            ...(patch.title !== undefined && { title: patch.title }),
            ...(patch.dirty !== undefined && { dirty: patch.dirty }),
            ...(patch.overrideLanguage !== undefined && {
              overrideLanguage: patch.overrideLanguage,
            }),
          };
        }
        if (x.kind === "html") {
          return {
            ...x,
            ...(patch.title !== undefined && { title: patch.title }),
            ...(patch.dirty !== undefined && { dirty: patch.dirty }),
          };
        }
        if (x.kind === "web") {
          const nextUrl =
            patch.url !== undefined ? (normalizeWebUrl(patch.url) ?? x.url) : x.url;
          return {
            ...x,
            url: nextUrl,
            title:
              patch.title !== undefined
                ? patch.title
                : patch.url !== undefined
                  ? webTabTitle(nextUrl)
                  : x.title,
          };
        }
        // editor tab: auto-promote from preview the moment the file becomes dirty.
        const autoPin =
          patch.dirty === true && (x as EditorTab).preview
            ? { preview: false }
            : {};
        return {
          ...x,
          ...autoPin,
          ...(patch.title !== undefined && { title: patch.title }),
          ...(patch.dirty !== undefined && { dirty: patch.dirty }),
          ...(patch.path !== undefined && { path: patch.path }),
          ...(patch.overrideLanguage !== undefined && {
            overrideLanguage: patch.overrideLanguage,
          }),
        };
      }),
    );
  }, []);

  /** 原子同步目录重命名影响的全部标签路径。 */
  const rebasePaths = useCallback((from: string, to: string) => {
    const current = tabsRef.current;
    const next = rebaseTabPaths(current, from, to);
    if (next === current) return;
    tabsRef.current = next;
    setTabs(next);
  }, []);

  const selectByIndex = useCallback(
    (idx: number, spaceId?: string) => {
      const t = spaceId ? pickTabBySpaceIndex(tabs, idx, spaceId) : tabs[idx];
      if (t) setActiveId(t.id);
    },
    [tabs],
  );

  /** Update a leaf's cwd; mirror to the tab's `cwd` when the leaf is active.
   * Bails out without setTabs when nothing actually changed — shell integration
   * re-emits OSC 7 on every prompt, including empty Enters, so this fires at
   * keystroke rate. Always-setTabs there cascades a paneTree re-render across
   * every open tab. */
  const setLeafCwd = useCallback((leafId: number, cwd: string) => {
    setTabs((curr) => {
      let changed = false;
      const next = curr.map((t) => {
        if (t.kind !== "terminal" || !hasLeaf(t.paneTree, leafId)) return t;
        const paneTree = setLeafCwdInTree(t.paneTree, leafId, cwd);
        const isActive = t.activeLeafId === leafId;
        const cwdChanged = isActive && t.cwd !== cwd;
        if (paneTree === t.paneTree && !cwdChanged) return t;
        changed = true;
        return { ...t, paneTree, ...(cwdChanged && { cwd }) };
      });
      return changed ? next : curr;
    });
  }, []);

  const focusPane = useCallback((tabId: number, leafId: number) => {
    setTabs((curr) =>
      curr.map((t) => {
        if (t.id !== tabId || t.kind !== "terminal") return t;
        if (!hasLeaf(t.paneTree, leafId)) return t;
        if (t.activeLeafId === leafId) return t;
        const cwd = findLeafCwd(t.paneTree, leafId);
        return {
          ...t,
          activeLeafId: leafId,
          ...(cwd !== undefined && { cwd }),
        };
      }),
    );
  }, []);

  const focusNextPaneInTab = useCallback((tabId: number, delta: 1 | -1) => {
    setTabs((curr) =>
      curr.map((t) => {
        if (t.id !== tabId || t.kind !== "terminal") return t;
        const next = nextLeafId(t.paneTree, t.activeLeafId, delta);
        if (next === t.activeLeafId) return t;
        const cwd = findLeafCwd(t.paneTree, next);
        return { ...t, activeLeafId: next, ...(cwd !== undefined && { cwd }) };
      }),
    );
  }, []);

  const swapActivePaneInDirection = useCallback(
    (tabId: number, direction: PaneDirection, bounds?: PaneBounds[]) => {
      setTabs((curr) =>
        curr.map((t) => {
          if (t.id !== tabId || t.kind !== "terminal") return t;
          const paneTree = swapLeafInDirection(
            t.paneTree,
            t.activeLeafId,
            direction,
            bounds,
          );
          return paneTree === t.paneTree ? t : { ...t, paneTree };
        }),
      );
    },
    [],
  );

  /** Split the active leaf of `tabId` along `dir`. Returns the new leaf id. */
  const splitActivePane = useCallback(
    (tabId: number, dir: SplitDir): number | null => {
      let newLeafId: number | null = null;
      setTabs((curr) =>
        curr.map((t) => {
          if (t.id !== tabId || t.kind !== "terminal") return t;
          if (leafIds(t.paneTree).length >= MAX_PANES_PER_TAB) return t;
          const splitId = nextIdRef.current++;
          const leafId = nextIdRef.current++;
          newLeafId = leafId;
          const paneTree = splitLeaf(
            t.paneTree,
            t.activeLeafId,
            splitId,
            leafId,
            dir,
            t.cwd,
          );
          return { ...t, paneTree, activeLeafId: leafId };
        }),
      );
      return newLeafId;
    },
    [],
  );

  const closePaneByLeaf = useCallback((leafId: number): void => {
    let didRemove = false;
    setTabs((curr) => {
      const tab = curr.find(
        (t) => t.kind === "terminal" && hasLeaf(t.paneTree, leafId),
      );
      if (tab?.kind !== "terminal") return curr;
      const newTree = removeLeaf(tab.paneTree, leafId);
      if (newTree === null) {
        const fallback = nextActiveInSpace(curr, tab.id);
        if (fallback === null) return curr;
        const next = curr.filter((x) => x.id !== tab.id);
        setActiveId((active) => (active === tab.id ? fallback : active));
        didRemove = true;
        return next;
      }
      const remaining = leafIds(newTree);
      let newActive = tab.activeLeafId;
      if (tab.activeLeafId === leafId) {
        const sib = siblingLeafOf(tab.paneTree, leafId);
        newActive = sib && remaining.includes(sib) ? sib : remaining[0];
      }
      didRemove = true;
      return curr.map((x) =>
        x.id === tab.id
          ? { ...x, paneTree: newTree, activeLeafId: newActive }
          : x,
      );
    });
    if (didRemove) disposeTerminalLeaf(leafId);
  }, []);

  const closeActivePane = useCallback((tabId: number): boolean => {
    let closedTab = false;
    let removedLeaf: number | null = null;
    setTabs((curr) => {
      const t = curr.find((x) => x.id === tabId);
      if (t?.kind !== "terminal") return curr;
      const target = t.activeLeafId;
      const newTree = removeLeaf(t.paneTree, target);
      if (newTree === null) {
        const fallback = nextActiveInSpace(curr, tabId);
        if (fallback === null) return curr;
        const next = curr.filter((x) => x.id !== tabId);
        setActiveId((active) => (active === tabId ? fallback : active));
        closedTab = true;
        removedLeaf = target;
        return next;
      }
      const remaining = leafIds(newTree);
      const sib = siblingLeafOf(t.paneTree, target);
      const newActive = sib && remaining.includes(sib) ? sib : remaining[0];
      removedLeaf = target;
      return curr.map((x) =>
        x.id === tabId
          ? { ...x, paneTree: newTree, activeLeafId: newActive }
          : x,
      );
    });
    if (removedLeaf !== null) disposeTerminalLeaf(removedLeaf);
    return closedTab;
  }, []);

  const resetWorkspace = useCallback((cwd?: string) => {
    const tabId = nextIdRef.current++;
    const leafId = nextIdRef.current++;
    let toDispose: number[] = [];
    setTabs((curr) => {
      toDispose = curr.flatMap((t) =>
        t.kind === "terminal" ? leafIds(t.paneTree) : [],
      );
      return [
        {
          id: tabId,
          kind: "terminal",
          spaceId: activeSpaceIdRef.current,
          title: "shell",
          cwd,
          paneTree: { kind: "leaf", id: leafId, cwd },
          activeLeafId: leafId,
        },
      ];
    });
    setActiveId(tabId);
    for (const lid of toDispose) disposeTerminalLeaf(lid);
  }, []);

  const reorderTabByGap = useCallback((fromId: number, toGapIndex: number) => {
    setTabs((prev) => reorderTabsByGap(prev, fromId, toGapIndex));
  }, []);

  const reorderTabByGroup = useCallback(
    (groupIds: number[], fromId: number, toGapIndex: number) => {
      setTabs((prev) => reorderTabsByGroup(prev, groupIds, fromId, toGapIndex));
    },
    [],
  );

  return {
    tabs,
    activeId,
    setActiveId,
    allocId,
    booted,
    replaceTabs,
    moveTabToSpace,
    reorderTab,
    reorderTabByGap,
    reorderTabByGroup,
    newTabInSpace,
    removeTabsForSpace,
    markBooted,
    setActiveSpaceForNewTabs,
    setOverrideLanguage,
    newTab,
    openFileTab,
    openGitDiffTab,
    openGitHistoryTab,
    pinTab,
    newMarkdownTab,
    newHtmlTab,
    openWebTab,
    setMarkdownView,
    setHtmlView,
    closeTab,
    closeTabs,
    updateTab,
    rebasePaths,
    selectByIndex,
    setLeafCwd,
    focusPane,
    showTerminals,
    focusNextPaneInTab,
    swapActivePaneInDirection,
    splitActivePane,
    closeActivePane,
    closePaneByLeaf,
    resetWorkspace,
  };
}
