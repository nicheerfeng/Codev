export {
  DOCK_DESCRIPTOR_BY_ID,
  DOCK_PANEL_DESCRIPTORS,
  DOCK_PANEL_IDS,
  type DockPanelDescriptor,
  type DockTabId,
  type DockVisibilityMap,
  getAvailableDockTabs,
  hasAnyToolDockEnabled,
  resolveFallbackDockSelection,
  TOOL_PANEL_DESCRIPTORS,
  type ToolId,
} from "./dockRegistry";
export {
  AGENT_HOST_PLUGIN_ID,
  JSON_FORMATTER_PLUGIN_ID,
  NOTEPAD_PLUGIN_ID,
  setPluginEnabled,
  TEXT_DIFF_PLUGIN_ID,
  useDockVisibility,
  usePluginStore,
} from "./store";
export { ToolPanel } from "./ToolPanel";
