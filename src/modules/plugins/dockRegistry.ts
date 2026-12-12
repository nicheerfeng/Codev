import type { PluginId } from "./store";

export type ToolId = "json" | "diff" | "agent" | "git-inbox";
export type DockTabId = "terminal" | ToolId;

export type DockPanelDescriptor = {
  id: DockTabId;
  label: string;
  isTool: boolean;
  alwaysAvailable?: boolean;
  pluginId?: PluginId;
  /** Optional fallback tool when this tool is disabled while active. */
  fallbackTool?: ToolId;
  /** Declarative badge key shown on the dock header tab. */
  badge?: "agentUnread" | "forgeUnread";
  errorBoundaryTitle?: string;
  loadingText?: string;
};

export const DOCK_PANEL_DESCRIPTORS: readonly DockPanelDescriptor[] = [
  {
    id: "terminal",
    label: "终端",
    isTool: false,
    alwaysAvailable: true,
  },
  {
    id: "json",
    label: "JSON格式化",
    isTool: true,
    pluginId: "json-formatter",
    fallbackTool: "diff",
  },
  {
    id: "diff",
    label: "文本对照",
    isTool: true,
    pluginId: "text-diff",
    fallbackTool: "json",
  },
  {
    id: "agent",
    label: "Agent",
    isTool: true,
    pluginId: "agent-host",
    badge: "agentUnread",
    errorBoundaryTitle: "Agent",
    loadingText: "正在连接 Agent 主机…",
  },
  {
    id: "git-inbox",
    label: "Git 收件箱",
    isTool: true,
    badge: "forgeUnread",
    errorBoundaryTitle: "Git 收件箱",
  },
];

export const DOCK_PANEL_IDS: readonly DockTabId[] =
  DOCK_PANEL_DESCRIPTORS.map((descriptor) => descriptor.id);

export const TOOL_PANEL_DESCRIPTORS = DOCK_PANEL_DESCRIPTORS.filter(
  (descriptor): descriptor is DockPanelDescriptor & { id: ToolId } =>
    descriptor.isTool,
);

export const DOCK_DESCRIPTOR_BY_ID: Record<DockTabId, DockPanelDescriptor> =
  Object.fromEntries(
    DOCK_PANEL_DESCRIPTORS.map((descriptor) => [descriptor.id, descriptor]),
  ) as Record<DockTabId, DockPanelDescriptor>;

export type DockVisibilityMap = Record<DockTabId, boolean>;

export function getAvailableDockTabs(visibility: DockVisibilityMap): DockTabId[] {
  return DOCK_PANEL_DESCRIPTORS.filter((descriptor) => visibility[descriptor.id]).map(
    (descriptor) => descriptor.id,
  );
}

export function hasAnyToolDockEnabled(visibility: DockVisibilityMap): boolean {
  return TOOL_PANEL_DESCRIPTORS.some((descriptor) => visibility[descriptor.id]);
}

export function resolveFallbackDockSelection(
  currentTool: ToolId,
  visibility: DockVisibilityMap,
): { nextTool: ToolId; closeToolsView: boolean } {
  if (visibility[currentTool]) {
    return { nextTool: currentTool, closeToolsView: false };
  }
  const fallback = DOCK_DESCRIPTOR_BY_ID[currentTool].fallbackTool;
  if (fallback && visibility[fallback]) {
    return { nextTool: fallback, closeToolsView: false };
  }
  return { nextTool: currentTool, closeToolsView: true };
}
