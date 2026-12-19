import { ResizablePanel } from "@/components/ui/resizable";
import { ToolPanel } from "@/modules/plugins";
import type { TerminalTab } from "@/modules/tabs";
import {
  TERMINAL_MIN_WIDTH,
  TerminalPanel,
  type TerminalPaneHandle,
} from "@/modules/terminal";
import ArrowLeftRightIcon from "@hugeicons/core-free-icons/ArrowLeftRightIcon";
import { HugeiconsIcon } from "@hugeicons/react";
import type { SearchAddon } from "@xterm/addon-search";
import { type Dispatch, Fragment, type RefObject, type SetStateAction } from "react";
import type { PanelImperativeHandle } from "react-resizable-panels";
import type { DockTab } from "../lib/dockTabs";
import { DOCK_DESCRIPTOR_BY_ID, type ToolId } from "../registries";

function normalizeWinPath(raw: string): string {
  return raw.replace(/\\/g, "/").replace(/^\/+([A-Za-z]:\/)/u, "$1");
}

function resolveToolDiffTarget(
  path: string,
  workspaceRoots: string[],
): { repoRoot: string; path: string } {
  const normalized = normalizeWinPath(path);
  const matchedRoot = workspaceRoots.find((root) =>
    normalized.toLowerCase().startsWith(normalizeWinPath(root).toLowerCase()),
  );
  const parent = normalized.replace(/[\\/][^\\/]+$/, "") || normalized;
  const repoRoot = matchedRoot ?? parent;
  const normRepo = normalizeWinPath(repoRoot).replace(/\/+$/, "");
  const relPath = normalized
    .toLowerCase()
    .startsWith(`${normRepo.toLowerCase()}/`)
    ? normalized.slice(normRepo.length + 1)
    : normalized;
  return { repoRoot: normRepo, path: relPath };
}

type DockReorderHandle = {
  headerRef: RefObject<HTMLElement | null>;
  dropIndex: number | null;
  draggingTab: DockTab | null;
  tabProps: (tab: DockTab) => Record<string, unknown>;
};

type AppDockPaneProps = {
  terminalPanelRef: RefObject<PanelImperativeHandle | null>;
  needsInitialLayout: boolean;
  initialTerminalSize: number;
  initialTerminalCollapsed: boolean;
  terminalTabs: TerminalTab[];
  terminalWidth: number;
  terminalPanelCollapsed: boolean;
  hasMeasurablePanelLayout: () => boolean;
  persistTerminalCollapsed: (collapsed: boolean) => void;
  dockSide: "left" | "right";
  setDockSide: Dispatch<SetStateAction<"left" | "right">>;
  pluginEnabled: boolean;
  dockTabs: DockTab[];
  dockReorder: DockReorderHandle;
  rightDockView: "terminal" | "tools";
  toolView: ToolId;
  selectDockTab: (tab: DockTab) => void;
  agentUnreadCount: number;
  totalForgeUnread: number;
  terminalActiveId: number;
  setActiveId: (id: number) => void;
  handleClose: (id: number) => void;
  openNewTab: () => number;
  newTab: (cwd?: string) => number;
  showTerminals: (ids: number[]) => void;
  handleRenameTab: (id: number, title: string) => void;
  reorderTerminals: (fromId: number, toGapIndex: number) => void;
  registerTerminalHandle: (leafId: number, h: TerminalPaneHandle | null) => void;
  handleSearchReady: (leafId: number, addon: SearchAddon) => void;
  handleTerminalCwd: (leafId: number, cwd: string) => void;
  handleLeafExit: (leafId: number, code: number) => void;
  handleFocusLeaf: (tabId: number, leafId: number) => void;
  handleOpenFile: (path: string, pin?: boolean) => void;
  openGitDiffTab: (input: {
    repoRoot: string;
    path: string;
    diff?: string;
    activate?: boolean;
  }) => void;
  workspaceRoots: string[];
  activeRoot: string | null;
  onAddWorkspaceRoot: (path: string) => void;
  onOpenTerminal: (path: string) => void;
  onOpenGit?: (path: string) => void;
};

/** 渲染包含终端面板和插件工具面板的可拖拽调宽 Dock 面板。 */
export function AppDockPane({
  terminalPanelRef,
  needsInitialLayout,
  initialTerminalSize,
  initialTerminalCollapsed,
  terminalTabs,
  terminalWidth,
  terminalPanelCollapsed,
  hasMeasurablePanelLayout,
  persistTerminalCollapsed,
  dockSide,
  setDockSide,
  pluginEnabled,
  dockTabs,
  dockReorder,
  rightDockView,
  toolView,
  selectDockTab,
  agentUnreadCount,
  totalForgeUnread,
  terminalActiveId,
  setActiveId,
  handleClose,
  openNewTab,
  newTab,
  showTerminals,
  handleRenameTab,
  reorderTerminals,
  registerTerminalHandle,
  handleSearchReady,
  handleTerminalCwd,
  handleLeafExit,
  handleFocusLeaf,
  handleOpenFile,
  openGitDiffTab,
  workspaceRoots,
  activeRoot,
  onAddWorkspaceRoot,
  onOpenTerminal,
  onOpenGit,
}: AppDockPaneProps) {
  return (
    <ResizablePanel
      key="terminal-panel"
      id="terminal-panel"
      panelRef={terminalPanelRef}
      defaultSize={
        needsInitialLayout
          ? `${initialTerminalSize}px`
          : initialTerminalCollapsed || terminalTabs.length === 0
            ? "0px"
            : `${terminalWidth}px`
      }
      minSize={`${TERMINAL_MIN_WIDTH}px`}
      collapsible
      collapsedSize={0}
      onResize={(size) => {
        if (!hasMeasurablePanelLayout()) return;
        persistTerminalCollapsed(size.inPixels <= 1);
      }}
    >
      <div
        className={`flex h-full min-h-0 flex-col bg-card ${
          dockSide === "left" ? "border-r border-border/60" : ""
        }`}
      >
        {pluginEnabled && (
          <header
            ref={dockReorder.headerRef}
            className="flex h-8 shrink-0 items-center gap-1 border-b border-border/60 px-2"
          >
            {dockTabs.map((tab, index) => {
              const descriptor = DOCK_DESCRIPTOR_BY_ID[tab];
              const active =
                tab === "terminal"
                  ? rightDockView === "terminal"
                  : rightDockView === "tools" && toolView === tab;
              const badgeCount =
                descriptor.badge === "agentUnread"
                  ? agentUnreadCount
                  : descriptor.badge === "forgeUnread"
                    ? totalForgeUnread
                    : 0;
              const badgeDisplay =
                descriptor.badge === "agentUnread" && badgeCount > 9
                  ? "9+"
                  : badgeCount;
              return (
                <Fragment key={tab}>
                  {dockReorder.dropIndex === index && (
                    <span
                      aria-hidden="true"
                      className="h-5 w-0.5 shrink-0 rounded-full bg-accent"
                    />
                  )}
                  <button
                    type="button"
                    className={`flex h-6 cursor-grab items-center gap-1 rounded-sm px-2 text-[11px] active:cursor-grabbing ${
                      active
                        ? "bg-accent text-foreground"
                        : "text-muted-foreground hover:bg-muted"
                    } ${dockReorder.draggingTab === tab ? "opacity-50" : ""}`}
                    onClick={() => selectDockTab(tab)}
                    {...dockReorder.tabProps(tab)}
                  >
                    <span>{descriptor.label}</span>
                    {badgeCount > 0 && (
                      <span className="rounded-full bg-primary/20 px-1 text-[9.5px] font-semibold text-primary">
                        {badgeDisplay}
                      </span>
                    )}
                  </button>
                </Fragment>
              );
            })}
            {dockReorder.dropIndex === dockTabs.length && (
              <span
                aria-hidden="true"
                className="h-5 w-0.5 shrink-0 rounded-full bg-accent"
              />
            )}
            <div className="flex-1" />
            <button
              type="button"
              title={
                dockSide === "right"
                  ? "左右切换 Agent 与文件树位置（当前：Agent 在右）"
                  : "左右切换 Agent 与文件树位置（当前：Agent 在左）"
              }
              aria-label="左右切换文件树与 Agent 面板位置"
              className="flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              onClick={() =>
                setDockSide((prev) => (prev === "right" ? "left" : "right"))
              }
            >
              <HugeiconsIcon icon={ArrowLeftRightIcon} size={13} />
            </button>
          </header>
        )}
        <div className="relative min-h-0 flex-1">
          <div
            className={
              rightDockView === "terminal"
                ? "absolute inset-0"
                : "hidden absolute inset-0"
            }
          >
            <TerminalPanel
              tabs={terminalTabs}
              showHeader={!pluginEnabled}
              visible={rightDockView === "terminal" && !terminalPanelCollapsed}
              activeId={terminalActiveId}
              onSelect={setActiveId}
              onClose={handleClose}
              onNew={openNewTab}
              onDuplicate={newTab}
              onShowTerminals={showTerminals}
              onRename={handleRenameTab}
              onReorder={reorderTerminals}
              registerHandle={registerTerminalHandle}
              onSearchReady={handleSearchReady}
              onCwd={handleTerminalCwd}
              onExit={handleLeafExit}
              onFocusLeaf={handleFocusLeaf}
            />
          </div>
          {pluginEnabled && (
            <div
              className={
                rightDockView === "tools"
                  ? "absolute inset-0"
                  : "hidden absolute inset-0"
              }
            >
              <ToolPanel
                tool={toolView}
                active={rightDockView === "tools"}
                dockSide={dockSide}
                onOpenFile={(path) => handleOpenFile(path, false)}
                onOpenDiff={(path, diff, options) => {
                  const target = resolveToolDiffTarget(path, workspaceRoots);
                  openGitDiffTab({
                    ...target,
                    diff,
                    activate: options?.activate,
                  });
                }}
                workspaceRoots={workspaceRoots}
                activeRoot={activeRoot}
                onAddWorkspaceRoot={onAddWorkspaceRoot}
                onOpenTerminal={onOpenTerminal}
                onOpenGit={onOpenGit}
              />
            </div>
          )}
        </div>
      </div>
    </ResizablePanel>
  );
}
