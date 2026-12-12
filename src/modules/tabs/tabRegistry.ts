import { webHostLabel } from "@/shared/web-url";
import type {
  EditorTab,
  GitDiffTab,
  GitHistoryTab,
  HtmlTab,
  MarkdownTab,
  Tab,
  TerminalTab,
  WebTab,
} from "./lib/useTabs";

export type TabKind = Tab["kind"];
export type TabCategory = "terminal" | "document" | "vcs" | "web";
export type FileBackedTab = EditorTab | MarkdownTab | HtmlTab | GitDiffTab;
export type EditableDocumentTab = EditorTab | MarkdownTab | HtmlTab;
export type EditorGroupTab = Exclude<Tab, TerminalTab>;

export type TabSurfaceFlags = {
  editorStack: boolean;
  markdownStack: boolean;
  htmlStack: boolean;
  webStack: boolean;
  gitDiff: boolean;
  gitHistory: boolean;
};

export type TabTypeDescriptor<K extends TabKind = TabKind> = {
  kind: K;
  category: TabCategory;
  /** Whether tabs of this kind live in central editor groups rather than the terminal dock. */
  inEditorGroup: boolean;
  /** Whether tabs of this kind carry a workspace file path (used by TabBar path copy, VCS folder badges, etc.). */
  isFileBacked: boolean;
  /** Whether tabs of this kind represent an editable workspace document with dirty state & text search. */
  isEditableDocument: boolean;
  /** Whether this tab kind is persisted in workspace session serialization. */
  serializable: boolean;
  getSubtitle: (tab: Extract<Tab, { kind: K }>) => string | null;
  getTooltip: (tab: Extract<Tab, { kind: K }>) => string | undefined;
  supportsReplace: (tab: Extract<Tab, { kind: K }>) => boolean;
  surfaceFlags: (tab: Extract<Tab, { kind: K }>) => TabSurfaceFlags;
};

const EMPTY_SURFACES: TabSurfaceFlags = {
  editorStack: false,
  markdownStack: false,
  htmlStack: false,
  webStack: false,
  gitDiff: false,
  gitHistory: false,
};

function parentFolderName(filePath: string): string | null {
  return filePath.split(/[\\/]/).filter(Boolean).slice(-2, -1)[0] ?? null;
}

export const TAB_REGISTRY: { [K in TabKind]: TabTypeDescriptor<K> } = {
  terminal: {
    kind: "terminal",
    category: "terminal",
    inEditorGroup: false,
    isFileBacked: false,
    isEditableDocument: false,
    serializable: true,
    getSubtitle: (tab) =>
      tab.cwd
        ? tab.cwd.split(/[\\/]/).filter(Boolean).slice(-2).join("/") || tab.cwd
        : null,
    getTooltip: () => undefined,
    supportsReplace: () => false,
    surfaceFlags: () => EMPTY_SURFACES,
  },
  editor: {
    kind: "editor",
    category: "document",
    inEditorGroup: true,
    isFileBacked: true,
    isEditableDocument: true,
    serializable: true,
    getSubtitle: (tab) => parentFolderName(tab.path),
    getTooltip: () => undefined,
    supportsReplace: (tab) => {
      const lower = tab.path.toLowerCase();
      return !lower.endsWith(".pdf") && !lower.endsWith(".parquet");
    },
    surfaceFlags: () => ({ ...EMPTY_SURFACES, editorStack: true }),
  },
  markdown: {
    kind: "markdown",
    category: "document",
    inEditorGroup: true,
    isFileBacked: true,
    isEditableDocument: true,
    serializable: true,
    getSubtitle: (tab) => parentFolderName(tab.path),
    getTooltip: () => undefined,
    supportsReplace: () => true,
    surfaceFlags: (tab) => ({
      ...EMPTY_SURFACES,
      editorStack: tab.viewMode === "raw",
      markdownStack: tab.viewMode === "rendered",
    }),
  },
  html: {
    kind: "html",
    category: "document",
    inEditorGroup: true,
    isFileBacked: true,
    isEditableDocument: true,
    serializable: true,
    getSubtitle: (tab) => parentFolderName(tab.path),
    getTooltip: () => undefined,
    supportsReplace: (tab) => tab.viewMode === "raw",
    surfaceFlags: (tab) => ({
      ...EMPTY_SURFACES,
      editorStack: tab.viewMode === "raw",
      htmlStack: tab.viewMode === "rendered",
    }),
  },
  "git-diff": {
    kind: "git-diff",
    category: "vcs",
    inEditorGroup: true,
    isFileBacked: true,
    isEditableDocument: false,
    serializable: false,
    getSubtitle: () => null,
    getTooltip: () => undefined,
    supportsReplace: () => false,
    surfaceFlags: () => ({ ...EMPTY_SURFACES, gitDiff: true }),
  },
  "git-history": {
    kind: "git-history",
    category: "vcs",
    inEditorGroup: true,
    isFileBacked: false,
    isEditableDocument: false,
    serializable: false,
    getSubtitle: () => null,
    getTooltip: () => undefined,
    supportsReplace: () => false,
    surfaceFlags: () => ({ ...EMPTY_SURFACES, gitHistory: true }),
  },
  web: {
    kind: "web",
    category: "web",
    inEditorGroup: true,
    isFileBacked: false,
    isEditableDocument: false,
    serializable: true,
    getSubtitle: (tab) => webHostLabel(tab.url),
    getTooltip: (tab) => tab.url,
    supportsReplace: () => false,
    surfaceFlags: () => ({ ...EMPTY_SURFACES, webStack: true }),
  },
};

export function getTabDescriptor<T extends Tab>(
  tab: T,
): TabTypeDescriptor<T["kind"]> {
  return TAB_REGISTRY[tab.kind] as TabTypeDescriptor<T["kind"]>;
}

export function isTerminalTab(tab: Tab | undefined | null): tab is TerminalTab {
  return tab?.kind === "terminal";
}

export function isEditorGroupTab(tab: Tab): tab is EditorGroupTab {
  return TAB_REGISTRY[tab.kind].inEditorGroup;
}

export function isFileBackedTab(tab: Tab): tab is FileBackedTab {
  return TAB_REGISTRY[tab.kind].isFileBacked;
}

export function isEditableDocumentTab(
  tab: Tab | undefined | null,
): tab is EditableDocumentTab {
  return !!tab && TAB_REGISTRY[tab.kind].isEditableDocument;
}

export function isActiveWebTab(tab: Tab | undefined | null): tab is WebTab {
  return !!tab && tab.kind === "web" && !tab.cold;
}

export function isSerializableTabKind(kind: TabKind): boolean {
  return TAB_REGISTRY[kind].serializable;
}

export function hasTabUnsavedChanges(tab: Tab): boolean {
  return isEditableDocumentTab(tab) && tab.dirty;
}

export function canReplaceInTab(tab: Tab | undefined | null): boolean {
  if (!tab) return true;
  return getTabDescriptor(tab).supportsReplace(tab as never);
}

export function getTabSubtitle(tab: Tab): string | null {
  return getTabDescriptor(tab).getSubtitle(tab as never);
}

export function getTabTooltip(tab: Tab): string | undefined {
  return getTabDescriptor(tab).getTooltip(tab as never);
}

export function getTabSurfaceFlags(tab: Tab | undefined | null): TabSurfaceFlags {
  if (!tab) return EMPTY_SURFACES;
  return getTabDescriptor(tab).surfaceFlags(tab as never);
}

export function matchesDocumentPath(tab: Tab, path: string): boolean {
  if (!isEditableDocumentTab(tab)) return false;
  return tab.path.replace(/\\/g, "/") === path.replace(/\\/g, "/");
}

export type { GitHistoryTab };
