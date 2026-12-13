import { uiState } from "@/lib/uiState";
import { setAgentPanelVisible } from "@/modules/agent";
import { useForgeStore } from "@/modules/forge";
import {
  useDockVisibility,
  usePluginStore,
} from "@/modules/plugins";
import { useTerminalPanelLayout } from "@/modules/terminal";
import { useAgentProjectRequest } from "@/shared/workspace-org";
import {
  type MutableRefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { normalizeDockOrder, type DockTab } from "../lib/dockTabs";
import {
  getAvailableDockTabs,
  hasAnyToolDockEnabled,
  resolveFallbackDockSelection,
  type ToolId,
} from "../registries";
import { useDockTabReorder } from "./useDockTabReorder";

type UseAppDockControllerOptions = {
  terminalTabCount: number;
  firstLayoutPendingRef: MutableRefObject<boolean>;
  needsInitialLayout: boolean;
  initialTerminalWidth: number;
  seededFirstLayoutRef: MutableRefObject<boolean>;
  seedSidebarWidth: () => void;
};

/** 管理右侧 Dock 标签、工具切换、左右换位以及面板折叠状态。 */
export function useAppDockController({
  terminalTabCount,
  firstLayoutPendingRef,
  needsInitialLayout,
  initialTerminalWidth,
  seededFirstLayoutRef,
  seedSidebarWidth,
}: UseAppDockControllerOptions) {
  const dockVisibility = useDockVisibility();
  const agentPluginEnabled = dockVisibility.agent;
  const pluginEnabled = useMemo(
    () => hasAnyToolDockEnabled(dockVisibility),
    [dockVisibility],
  );
  const initPlugins = usePluginStore((state) => state.init);

  const [rightDockView, setRightDockView] = useState<"terminal" | "tools">(
    "terminal",
  );
  const [toolView, setToolView] = useState<ToolId>("agent");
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
  const availableDockTabs = useMemo(
    () => getAvailableDockTabs(dockVisibility),
    [dockVisibility],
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
    const resolved = resolveFallbackDockSelection(toolView, dockVisibility);
    if (resolved.nextTool !== toolView) {
      setToolView(resolved.nextTool);
    }
    if (resolved.closeToolsView) {
      setRightDockView("terminal");
    }
  }, [dockVisibility, toolView]);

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
      agentPluginEnabled &&
        !terminalPanelCollapsed &&
        rightDockView === "tools" &&
        toolView === "agent",
    );
  }, [agentPluginEnabled, terminalPanelCollapsed, rightDockView, toolView]);

  if (needsInitialLayout && !seededFirstLayoutRef.current) {
    seededFirstLayoutRef.current = true;
    seedSidebarWidth();
    terminalWidthRef.current = initialTerminalWidth;
  }

  const previousTerminalCountRef = useRef(0);
  useEffect(() => {
    const panel = terminalPanelRef.current;
    if (!panel) return;
    if (terminalTabCount === 0) {
      if (!firstLayoutPendingRef.current) panel.collapse();
      previousTerminalCountRef.current = 0;
      return;
    }
    if (
      previousTerminalCountRef.current === 0 ||
      terminalTabCount > previousTerminalCountRef.current
    ) {
      expandTerminalPanel();
    }
    previousTerminalCountRef.current = terminalTabCount;
  }, [expandTerminalPanel, firstLayoutPendingRef, terminalPanelRef, terminalTabCount]);

  return {
    dockVisibility,
    agentPluginEnabled,
    pluginEnabled,
    rightDockView,
    setRightDockView,
    toolView,
    dockSide,
    setDockSide,
    dockTabs,
    dockReorder,
    selectDockTab,
    totalForgeUnread,
    terminalPanelRef,
    terminalWidthRef,
    initialTerminalCollapsed,
    terminalPanelCollapsed,
    persistTerminalCollapsed,
    persistTerminalWidth,
    expandTerminalPanel,
  };
}
