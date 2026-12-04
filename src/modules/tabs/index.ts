export { TabBar, TabIcon } from "./TabBar";
export { TabSwitcherHud } from "./TabSwitcherHud";
export { useTabSwitcher } from "./lib/useTabSwitcher";
export { labelFor } from "./lib/tabLabel";
export {
  MAX_PANES_PER_TAB,
  useTabs,
  nextActiveInSpace,
  planCloseTabsToLeft,
  planCloseTabsToRight,
  planCloseOtherTabs,
  planCloseAllTabs,
  type CloseTabsPlan,
  type Tab,
  type EditorTab,
  type HtmlTab,
  type HtmlViewMode,
  type MarkdownTab,
  type MarkdownViewMode,
  type WebTab,
} from "./lib/useTabs";
export { useWorkspaceCwd } from "./lib/useWorkspaceCwd";
export { useWorkspaceRoots } from "./lib/useWorkspaceRoots";
export { useWindowTitle } from "./lib/useWindowTitle";
