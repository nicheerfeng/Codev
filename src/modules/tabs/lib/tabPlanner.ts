import { leafIds, type PaneNode } from "@/shared/terminal-panes";
import { replacePathPrefix } from "@/lib/pathPrefix";
import { normalizeWebUrl, webTabTitle } from "@/shared/web-url";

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
  commits: import("@/shared/host-rpc").VcsCommit[];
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

export function coldTerminalTab(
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
