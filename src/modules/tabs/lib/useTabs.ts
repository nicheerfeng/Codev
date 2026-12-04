import {
  findLeafCwd,
  hasLeaf,
  leafIds,
  nextLeafId,
  type PaneBounds,
  type PaneDirection,
  type PaneNode,
  removeLeaf,
  type SplitDir,
  setLeafCwd as setLeafCwdInTree,
  siblingLeafOf,
  splitLeaf,
  swapLeafInDirection,
} from "@/modules/terminal/lib/panes";
import { disposeSession } from "@/modules/terminal/lib/useTerminalSession";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { replacePathPrefix } from "@/lib/pathPrefix";
import { normalizeWebUrl, webTabTitle } from "@/modules/web/url";

// Matches the renderer slot pool size — over this we'd evict an active leaf.
export const MAX_PANES_PER_TAB = 4;

type TabBase = {
  spaceId: string;
  /** Restored from disk, not yet activated: rendered as a placeholder, not mounted. */
  cold?: boolean;
};

export type TerminalTab = TabBase & {
  id: number;
  kind: "terminal";
  title: string;
  cwd?: string;
  paneTree: PaneNode;
  activeLeafId: number;
  /** User-set label that overrides the cwd-derived name. Survives cd. */
  customTitle?: string;
};

export type EditorTab = TabBase & {
  id: number;
  kind: "editor";
  title: string;
  path: string;
  dirty: boolean;
  /**
   * True while the tab is in the transient "preview" state — opened by a
   * single-click in the explorer and not yet pinned by the user. A preview tab
   * is replaced by the next single-click rather than accumulating.
   */
  preview: boolean;
  overrideLanguage?: string | null;
};

export type MarkdownViewMode = "rendered" | "raw";

export type MarkdownTab = TabBase & {
  id: number;
  kind: "markdown";
  title: string;
  path: string;
  viewMode: MarkdownViewMode;
  dirty: boolean;
  overrideLanguage?: string | null;
};

export type HtmlViewMode = "rendered" | "raw";

export type HtmlTab = TabBase & {
  id: number;
  kind: "html";
  title: string;
  path: string;
  viewMode: HtmlViewMode;
  dirty: boolean;
};

export type GitDiffTab = TabBase & {
  id: number;
  kind: "git-diff";
  title: string;
  path: string;
  repoRoot: string;
  diff: string;
  staged?: boolean;
  conflict?: boolean;
  commitHash?: string;
};

export type GitHistoryTab = TabBase & {
  id: number;
  kind: "git-history";
  title: string;
  repoRoot: string;
  commits: import("@/modules/vcs/types").VcsCommit[];
};

export type WebTab = TabBase & {
  id: number;
  kind: "web";
  title: string;
  url: string;
};

export type Tab =
  | TerminalTab
  | EditorTab
  | MarkdownTab
  | HtmlTab
  | GitDiffTab
  | GitHistoryTab
  | WebTab;

/** 递归更新终端分屏树内受目录重命名影响的工作目录。 */
function rebasePaneCwds(node: PaneNode, from: string, to: string): PaneNode {
  if (node.kind === "leaf") {
    if (!node.cwd) return node;
    const cwd = replacePathPrefix(node.cwd, from, to);
    return cwd === node.cwd ? node : { ...node, cwd };
  }
  let changed = false;
  const children = node.children.map((child) => {
    const next = rebasePaneCwds(child, from, to);
    if (next !== child) changed = true;
    return next;
  });
  return changed ? { ...node, children } : node;
}

/** 同步重命名路径下的文件标签和终端工作目录。 */
export function rebaseTabPaths(tabs: Tab[], from: string, to: string): Tab[] {
  let changed = false;
  const next = tabs.map((tab) => {
    if (tab.kind === "git-history" || tab.kind === "web") return tab;
    if (tab.kind === "terminal") {
      const paneTree = rebasePaneCwds(tab.paneTree, from, to);
      const cwd = tab.cwd ? replacePathPrefix(tab.cwd, from, to) : tab.cwd;
      if (paneTree === tab.paneTree && cwd === tab.cwd) return tab;
      changed = true;
      return { ...tab, paneTree, cwd };
    }
    const path = replacePathPrefix(tab.path, from, to);
    if (path === tab.path) return tab;
    changed = true;
    const title = path.slice(path.lastIndexOf("/") + 1);
    return { ...tab, path, title };
  });
  return changed ? next : tabs;
}

export type TabPatch = Partial<{
  title: string;
  cwd: string;
  path: string;
  url: string;
  dirty: boolean;
  /** Empty string resets a terminal tab to its cwd-derived name. */
  customTitle: string;
  overrideLanguage: string | null;
}>;

export type OpenFileTabOptions = {
  spaceId?: string;
  activate?: boolean;
  allowDuplicate?: boolean;
};

type OpenMarkdownTabOptions = OpenFileTabOptions & {
  viewMode?: MarkdownViewMode;
};

export type CloseTabsPlan = {
  closeIds: number[];
  nextActiveId: number;
  scopeIds?: number[];
};

type CloseTabsPlanResult = {
  tabs: Tab[];
  closeIds: number[];
  disposeLeafIds: number[];
  nextActiveId: number;
};

/** 规划 Markdown 标签并应用新文件默认视图及双阅览器重复策略。 */
export function planMarkdownTabOpen(
  tabs: Tab[],
  path: string,
  spaceId: string,
  allocId: () => number,
  viewMode: MarkdownViewMode = "rendered",
  allowDuplicate = false,
): { tabs: Tab[]; tabId: number } {
  const pathKey = path.replace(/\\/g, "/");
  if (!allowDuplicate) {
    const existing = tabs.find(
      (tab) =>
        tab.kind === "markdown" &&
        tab.spaceId === spaceId &&
        tab.path.replace(/\\/g, "/") === pathKey,
    );
    if (existing) return { tabs, tabId: existing.id };
  }

  const tabId = allocId();
  return {
    tabs: [
      ...tabs,
      {
        id: tabId,
        kind: "markdown",
        spaceId,
        title: basename(path),
        path,
        viewMode,
        dirty: false,
      },
    ],
    tabId,
  };
}

/** 规划 HTML 文件标签，默认进入原始交互渲染视图。 */
export function planHtmlTabOpen(
  tabs: Tab[],
  path: string,
  spaceId: string,
  allocId: () => number,
  allowDuplicate = false,
): { tabs: Tab[]; tabId: number } {
  const pathKey = path.replace(/\\/g, "/");
  if (!allowDuplicate) {
    const existing = tabs.find(
      (tab) =>
        tab.kind === "html" &&
        tab.spaceId === spaceId &&
        tab.path.replace(/\\/g, "/") === pathKey,
    );
    if (existing) return { tabs, tabId: existing.id };
  }

  const tabId = allocId();
  return {
    tabs: [
      ...tabs,
      {
        id: tabId,
        kind: "html",
        spaceId,
        title: basename(path),
        path,
        viewMode: "rendered",
        dirty: false,
      },
    ],
    tabId,
  };
}

/** 规划内嵌网页标签，自动补全 URL 并支持按当前空间去重激活。 */
export function planWebTabOpen(
  tabs: Tab[],
  rawUrl: string,
  spaceId: string,
  allocId: () => number,
  allowDuplicate = false,
): { tabs: Tab[]; tabId: number } | null {
  const url = normalizeWebUrl(rawUrl);
  if (!url) return null;
  if (!allowDuplicate) {
    const existing = tabs.find(
      (tab) => tab.kind === "web" && tab.spaceId === spaceId && tab.url === url,
    );
    if (existing) return { tabs, tabId: existing.id };
  }

  const tabId = allocId();
  return {
    tabs: [
      ...tabs,
      {
        id: tabId,
        kind: "web",
        spaceId,
        title: webTabTitle(url),
        url,
      },
    ],
    tabId,
  };
}

export function planFileTabOpen(
  tabs: Tab[],
  path: string,
  pin: boolean,
  spaceId: string,
  allocId: () => number,
  allowDuplicate = false,
): { tabs: Tab[]; tabId: number } {
  if (pin) {
    if (!allowDuplicate) {
      const existing = tabs.find(
        (tab) =>
          tab.kind === "editor" && tab.spaceId === spaceId && tab.path === path,
      );
      if (existing?.kind === "editor") {
        return {
          tabs: existing.preview
            ? tabs.map((tab) =>
                tab.id === existing.id ? { ...tab, preview: false } : tab,
              )
            : tabs,
          tabId: existing.id,
        };
      }
    }

    const tabId = allocId();
    return {
      tabs: [
        ...tabs,
        {
          id: tabId,
          kind: "editor",
          spaceId,
          title: basename(path),
          path,
          dirty: false,
          preview: false,
        },
      ],
      tabId,
    };
  }

  const persistent = tabs.find(
    (tab) =>
      tab.kind === "editor" &&
      tab.spaceId === spaceId &&
      tab.path === path &&
      !tab.preview,
  );
  if (persistent) return { tabs, tabId: persistent.id };

  const existingPreview = tabs.find(
    (tab) =>
      tab.kind === "editor" &&
      tab.spaceId === spaceId &&
      tab.path === path &&
      tab.preview,
  );
  if (existingPreview) return { tabs, tabId: existingPreview.id };

  const previewIndex = tabs.findIndex(
    (tab) => tab.kind === "editor" && tab.spaceId === spaceId && tab.preview,
  );
  const tabId = allocId();
  const tab: EditorTab = {
    id: tabId,
    kind: "editor",
    spaceId,
    title: basename(path),
    path,
    dirty: false,
    preview: true,
  };
  if (previewIndex === -1) return { tabs: [...tabs, tab], tabId };

  const next = [...tabs];
  next[previewIndex] = tab;
  return { tabs: next, tabId };
}

function basename(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : path;
}

export const DEFAULT_SPACE_ID = "default";

// Returns the tab at position `idx` within the given space, or undefined when
// idx is out of range or no matching space tab exists.
export function pickTabBySpaceIndex(
  tabs: Tab[],
  idx: number,
  spaceId: string,
): Tab | undefined {
  const pool = tabs.filter((t) => t.spaceId === spaceId);
  return pool[idx];
}

// Next active after close, scoped to the closing tab's space. null = last tab of
// its space, which callers treat as "refuse to close".
export function nextActiveInSpace(
  tabs: Tab[],
  closingId: number,
): number | null {
  const closing = tabs.find((t) => t.id === closingId);
  if (!closing) return null;
  const sameSpace = tabs.filter((t) => t.spaceId === closing.spaceId);
  if (sameSpace.length <= 1) return null;
  const idx = sameSpace.findIndex((t) => t.id === closingId);
  return (sameSpace[idx - 1] ?? sameSpace[idx + 1]).id;
}

// Gap index is relative to the space's own strip, including the dragged tab.
export function reorderTabsByGap(
  tabs: Tab[],
  fromId: number,
  toGapIndex: number,
): Tab[] {
  const moved = tabs.find((t) => t.id === fromId);
  if (!moved) return tabs;
  const sameSpace = tabs.filter((t) => t.spaceId === moved.spaceId);
  const spaceFrom = sameSpace.findIndex((t) => t.id === fromId);
  let spaceTarget = toGapIndex > spaceFrom ? toGapIndex - 1 : toGapIndex;
  spaceTarget = Math.max(0, Math.min(spaceTarget, sameSpace.length - 1));
  if (spaceTarget === spaceFrom) return tabs;
  const anchor = sameSpace[spaceTarget];
  const next = tabs.filter((t) => t.id !== fromId);
  const anchorIdx = next.findIndex((t) => t.id === anchor.id);
  const insertIdx = spaceTarget > spaceFrom ? anchorIdx + 1 : anchorIdx;
  next.splice(insertIdx, 0, moved);
  return next;
}

/** 在指定编辑器组的标签槽位内重排文件标签。 */
export function reorderTabsByGroup(
  tabs: Tab[],
  groupIds: number[],
  fromId: number,
  toGapIndex: number,
): Tab[] {
  const groupSet = new Set(groupIds);
  const ordered = tabs.filter((tab) => groupSet.has(tab.id));
  const fromIndex = ordered.findIndex((tab) => tab.id === fromId);
  if (fromIndex < 0 || ordered.length < 2) return tabs;
  const target = Math.max(0, Math.min(toGapIndex, ordered.length));
  const [moved] = ordered.splice(fromIndex, 1);
  const insertAt = target > fromIndex ? target - 1 : target;
  ordered.splice(Math.max(0, Math.min(insertAt, ordered.length)), 0, moved);
  if (ordered.every((tab, index) => tab.id === groupIds[index])) return tabs;

  const next = [...tabs];
  let cursor = 0;
  for (let index = 0; index < next.length; index += 1) {
    if (groupSet.has(next[index].id)) next[index] = ordered[cursor++];
  }
  return next;
}

/** 按指定标签栏显示顺序关闭目标右侧全部标签，默认沿用空间范围。 */
export function planCloseTabsToRight(
  tabs: Tab[],
  anchorId: number,
  activeId: number,
  scopeIds?: number[],
): CloseTabsPlan {
  const anchor = tabs.find((t) => t.id === anchorId);
  if (!anchor) return { closeIds: [], nextActiveId: activeId };
  const sameSpace = scopeIds
    ? scopeIds.flatMap((id) => tabs.filter((tab) => tab.id === id))
    : tabs.filter((t) => t.spaceId === anchor.spaceId);
  const idx = sameSpace.findIndex((t) => t.id === anchorId);
  if (idx < 0) return { closeIds: [], nextActiveId: activeId };
  const closeIds = sameSpace.slice(idx + 1).map((t) => t.id);
  if (closeIds.length === 0) return { closeIds, nextActiveId: activeId };
  return {
    closeIds,
    nextActiveId: closeIds.includes(activeId) ? anchorId : activeId,
    ...(scopeIds ? { scopeIds } : {}),
  };
}

/**
 * Plans a Chrome-style "close other tabs" within the anchor's space.
 * Returns every other tab's id in the anchor's space plus the id to keep
 * active: the anchor when the active tab is being closed, unchanged otherwise.
 */
export function planCloseOtherTabs(
  tabs: Tab[],
  anchorId: number,
  activeId: number,
): CloseTabsPlan {
  const anchor = tabs.find((t) => t.id === anchorId);
  if (!anchor) return { closeIds: [], nextActiveId: activeId };
  const sameSpace = tabs.filter((t) => t.spaceId === anchor.spaceId);
  const closeIds = sameSpace.filter((t) => t.id !== anchorId).map((t) => t.id);
  if (closeIds.length === 0) return { closeIds, nextActiveId: activeId };
  return {
    closeIds,
    nextActiveId: closeIds.includes(activeId) ? anchorId : activeId,
  };
}

/** 按指定标签栏显示顺序关闭目标左侧全部标签，默认沿用空间范围。 */
export function planCloseTabsToLeft(
  tabs: Tab[],
  anchorId: number,
  activeId: number,
  scopeIds?: number[],
): CloseTabsPlan {
  const anchor = tabs.find((t) => t.id === anchorId);
  if (!anchor) return { closeIds: [], nextActiveId: activeId };
  const sameSpace = scopeIds
    ? scopeIds.flatMap((id) => tabs.filter((tab) => tab.id === id))
    : tabs.filter((t) => t.spaceId === anchor.spaceId);
  const idx = sameSpace.findIndex((t) => t.id === anchorId);
  if (idx <= 0) return { closeIds: [], nextActiveId: activeId };
  const closeIds = sameSpace.slice(0, idx).map((t) => t.id);
  if (closeIds.length === 0) return { closeIds, nextActiveId: activeId };
  return {
    closeIds,
    nextActiveId: closeIds.includes(activeId) ? anchorId : activeId,
    ...(scopeIds ? { scopeIds } : {}),
  };
}

/** 按指定标签栏显示顺序关闭范围内全部可关闭标签（保留仅剩的终端会话）。 */
export function planCloseAllTabs(
  tabs: Tab[],
  anchorId: number,
  activeId: number,
  scopeIds?: number[],
): CloseTabsPlan {
  const anchor = tabs.find((t) => t.id === anchorId);
  if (!anchor) return { closeIds: [], nextActiveId: activeId };
  const sameSpace = scopeIds
    ? scopeIds.flatMap((id) => tabs.filter((tab) => tab.id === id))
    : tabs.filter((t) => t.spaceId === anchor.spaceId);
  const closeIds = sameSpace.map((t) => t.id);
  if (closeIds.length === 0) return { closeIds, nextActiveId: activeId };
  const remaining = tabs.filter((t) => !closeIds.includes(t.id));
  const nextActiveId = closeIds.includes(activeId)
    ? (remaining.find((t) => t.spaceId === anchor.spaceId)?.id ??
      remaining[0]?.id ??
      -1)
    : activeId;
  return {
    closeIds,
    nextActiveId,
    ...(scopeIds ? { scopeIds } : {}),
  };
}

/** 按已确定的标签栏范围批量关闭；未指定范围时保留原空间边界。 */
export function applyCloseTabsPlan(
  tabs: Tab[],
  anchorId: number,
  plan: CloseTabsPlan,
): CloseTabsPlanResult | null {
  const anchor = tabs.find((tab) => tab.id === anchorId);
  if (!anchor) return null;

  const requested = new Set(plan.closeIds);
  const closing = tabs.filter(
    (tab) =>
      (plan.scopeIds
        ? plan.scopeIds.includes(tab.id)
        : tab.spaceId === anchor.spaceId) && requested.has(tab.id),
  );
  if (closing.length === 0) return null;

  const closeIds = closing.map((tab) => tab.id);
  const close = new Set(closeIds);
  const next = tabs.filter((tab) => !close.has(tab.id));
  const nextActiveId = next.some((tab) => tab.id === plan.nextActiveId)
    ? plan.nextActiveId
    : (next.find((tab) => tab.spaceId === anchor.spaceId)?.id ??
      next[0]?.id ??
      -1);
  const disposeLeafIds = closing
    .filter((tab) => tab.kind === "terminal")
    .flatMap((tab) => leafIds(tab.paneTree));

  return { tabs: next, closeIds, disposeLeafIds, nextActiveId };
}

function coldTerminalTab(
  tabId: number,
  leafId: number,
  spaceId: string,
  cwd?: string,
): TerminalTab {
  return {
    id: tabId,
    kind: "terminal",
    spaceId,
    cold: true,
    title: cwd ? basename(cwd) : "shell",
    cwd,
    paneTree: { kind: "leaf", id: leafId, cwd },
    activeLeafId: leafId,
  };
}

// Plans the removal of a deleted space's tabs while keeping the invariant that
// the now-active `fallbackSpaceId` always has at least one tab (a cold one is
// spawned when it would be left empty). Returns null when nothing to remove.
export function planSpaceRemoval(
  tabs: Tab[],
  currentActiveId: number,
  spaceId: string,
  fallbackSpaceId: string,
  fallbackCwd: string | undefined,
  allocId: () => number,
): { tabs: Tab[]; disposeLeafIds: number[]; activeId: number } | null {
  const removed = tabs.filter((t) => t.spaceId === spaceId);
  if (removed.length === 0) return null;
  const disposeLeafIds = removed
    .filter((t) => t.kind === "terminal")
    .flatMap((t) => leafIds((t as TerminalTab).paneTree));
  let next = tabs.filter((t) => t.spaceId !== spaceId);
  let activeId = currentActiveId;
  if (!next.some((t) => t.spaceId === fallbackSpaceId)) {
    const tabId = allocId();
    next = [
      ...next,
      coldTerminalTab(tabId, allocId(), fallbackSpaceId, fallbackCwd),
    ];
    activeId = tabId;
  } else if (!next.some((t) => t.id === currentActiveId)) {
    const inFallback = next.filter((t) => t.spaceId === fallbackSpaceId);
    activeId = inFallback[inFallback.length - 1].id;
  }
  return { tabs: next, disposeLeafIds, activeId };
}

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
    setTabs((curr) => [
      ...curr,
      {
        id: tabId,
        kind: "terminal",
        spaceId,
        cold: true,
        title: cwd ? basename(cwd) : "shell",
        cwd,
        paneTree: { kind: "leaf", id: leafId, cwd },
        activeLeafId: leafId,
      },
    ]);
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
      for (const lid of toDispose) disposeSession(lid);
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

  /** 打开内嵌网页标签（用于 Shiny 等本地或远端 Web 应用）。 */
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

  const setMarkdownView = useCallback((id: number, mode: MarkdownViewMode) => {
    const curr = tabsRef.current;
    let changed = false;
    const next = curr.map((t) => {
      if (t.id !== id || t.kind !== "markdown") return t;
      if (mode === "rendered" && t.dirty) return t;
      if (t.viewMode === mode) return t;
      changed = true;
      return { ...t, viewMode: mode };
    });
    if (!changed) return;
    tabsRef.current = next;
    setTabs(next);
  }, []);

  /** 切换 HTML 原始渲染或源码模式，并阻止未保存内容被卸载。 */
  const setHtmlView = useCallback((id: number, mode: HtmlViewMode) => {
    const curr = tabsRef.current;
    let changed = false;
    const next = curr.map((t) => {
      if (t.id !== id || t.kind !== "html") return t;
      if (mode === "rendered" && t.dirty) return t;
      if (t.viewMode === mode) return t;
      changed = true;
      return { ...t, viewMode: mode };
    });
    if (!changed) return;
    tabsRef.current = next;
    setTabs(next);
  }, []);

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
    for (const lid of toDispose) disposeSession(lid);
  }, []);

  const closeTabs = useCallback(
    (anchorId: number, plan: CloseTabsPlan): number[] => {
      const result = applyCloseTabsPlan(tabsRef.current, anchorId, plan);
      if (!result) return [];
      tabsRef.current = result.tabs;
      activeIdRef.current = result.nextActiveId;
      setTabs(result.tabs);
      setActiveId(result.nextActiveId);
      for (const leafId of result.disposeLeafIds) disposeSession(leafId);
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
    if (didRemove) disposeSession(leafId);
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
    if (removedLeaf !== null) disposeSession(removedLeaf);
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
    for (const lid of toDispose) disposeSession(lid);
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
