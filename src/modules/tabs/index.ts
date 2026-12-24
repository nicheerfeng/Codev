export { labelFor } from "./lib/tabLabel";
export {
  type CloseTabsPlan,
  DEFAULT_SPACE_ID,
  type EditorTab,
  type GitDiffTab,
  type GitHistoryTab,
  type HtmlTab,
  type HtmlViewMode,
  MAX_PANES_PER_TAB,
  type MarkdownTab,
  type MarkdownViewMode,
  nextActiveInSpace,
  planCloseAllTabs,
  planCloseOtherTabs,
  planCloseTabsToLeft,
  planCloseTabsToRight,
  type Tab,
  type TerminalTab,
  useTabs,
  type WebTab,
} from "./lib/useTabs";
export { useTabSwitcher } from "./lib/useTabSwitcher";
export { useWindowTitle } from "./lib/useWindowTitle";
export { useWorkspaceCwd } from "./lib/useWorkspaceCwd";
export { useWorkspaceRoots } from "./lib/useWorkspaceRoots";
export {
  canCloseTabWhenLastInSpace,
  canReplaceInTab,
  canSplitTab,
  type EditableDocumentTab,
  type EditorGroupTab,
  type FileBackedTab,
  getTabDescriptor,
  getTabSubtitle,
  getTabSurfaceFlags,
  getTabTooltip,
  hasTabUnsavedChanges,
  isActiveWebTab,
  isEditableDocumentTab,
  isEditorGroupTab,
  isFileBackedTab,
  isGitDiffTab,
  isGitHistoryTab,
  isSerializableTabKind,
  isTerminalTab,
  matchesDocumentPath,
  needsTabUnsavedConfirm,
  TAB_REGISTRY,
  type TabCategory,
  type TabKind,
  type TabSurfaceFlags,
  type TabTypeDescriptor,
} from "./tabRegistry";
export { TabBar, TabIcon } from "./TabBar";
export { TabSwitcherHud } from "./TabSwitcherHud";
