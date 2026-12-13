import { PanelErrorBoundary } from "@/components/PanelErrorBoundary";
import { ResizablePanel } from "@/components/ui/resizable";
import { FileExplorer, type FileExplorerHandle } from "@/modules/explorer";
import { SIDEBAR_MIN_WIDTH } from "@/modules/sidebar";
import type { ExplorerPathDropTarget } from "@/shared/workspace-org";
import type { RefObject } from "react";
import type { PanelImperativeHandle } from "react-resizable-panels";

type AppSidebarPaneProps = {
  sidebarRef: RefObject<PanelImperativeHandle | null>;
  explorerRef: RefObject<FileExplorerHandle | null>;
  needsInitialLayout: boolean;
  initialSidebarSize: number;
  initialSidebarCollapsed: boolean;
  sidebarWidth: number;
  hasMeasurablePanelLayout: () => boolean;
  persistSidebarCollapsed: (collapsed: boolean) => void;
  dockSide: "left" | "right";
  workspaceRoots: string[];
  activeRoot: string | null;
  addRoot: (path: string) => Promise<void>;
  removeRoot: (path: string) => Promise<void>;
  renameWorkspaceRoot: (from: string, to: string) => Promise<void> | void;
  reorderRoot: (source: string, gap: number) => Promise<void> | void;
  setActiveRoot: (path: string | null) => Promise<void>;
  onOpenGit?: (root: string) => void;
  onOpenGitDiff: (input: {
    repoRoot: string;
    path: string;
    diff?: string;
    activate?: boolean;
  }) => void;
  activeFilePath: string | null;
  onOpenFile: (path: string, pin?: boolean) => void;
  onOpenFileToSide: (path: string) => void;
  onPathRenamed: (from: string, to: string) => void;
  onPathDeleted: (path: string) => void;
  onRevealInTerminal: (path: string) => void;
  pathDropTarget: ExplorerPathDropTarget;
};

/** 渲染包含文件树浏览器与工作区根目录操作的可折叠侧边栏。 */
export function AppSidebarPane({
  sidebarRef,
  explorerRef,
  needsInitialLayout,
  initialSidebarSize,
  initialSidebarCollapsed,
  sidebarWidth,
  hasMeasurablePanelLayout,
  persistSidebarCollapsed,
  dockSide,
  workspaceRoots,
  activeRoot,
  addRoot,
  removeRoot,
  renameWorkspaceRoot,
  reorderRoot,
  setActiveRoot,
  onOpenGit,
  onOpenGitDiff,
  activeFilePath,
  onOpenFile,
  onOpenFileToSide,
  onPathRenamed,
  onPathDeleted,
  onRevealInTerminal,
  pathDropTarget,
}: AppSidebarPaneProps) {
  return (
    <ResizablePanel
      key="sidebar"
      id="sidebar"
      panelRef={sidebarRef}
      defaultSize={
        needsInitialLayout
          ? `${initialSidebarSize}px`
          : initialSidebarCollapsed
            ? "0px"
            : `${sidebarWidth}px`
      }
      minSize={`${SIDEBAR_MIN_WIDTH}px`}
      collapsible
      collapsedSize={0}
      onResize={(size) => {
        if (!hasMeasurablePanelLayout()) return;
        persistSidebarCollapsed(size.inPixels <= 0);
      }}
    >
      <div
        className={`flex h-full min-h-0 flex-col bg-card ${
          dockSide === "left"
            ? "border-l border-border/60"
            : "border-r border-border/60"
        }`}
      >
        <div className="min-h-0 flex-1 codev-panel-in">
          <PanelErrorBoundary title="文件树">
            <FileExplorer
              ref={explorerRef}
              roots={workspaceRoots}
              activeRoot={activeRoot}
              onAddRoot={(p) => void addRoot(p)}
              onRemoveRoot={(p) => void removeRoot(p)}
              onRenameRoot={renameWorkspaceRoot}
              onReorderRoot={reorderRoot}
              onSetActiveRoot={(p) => void setActiveRoot(p)}
              onOpenGit={onOpenGit}
              onOpenGitDiff={onOpenGitDiff}
              activeFilePath={activeFilePath}
              onOpenFile={onOpenFile}
              onOpenFileToSide={onOpenFileToSide}
              onPathRenamed={onPathRenamed}
              onPathDeleted={onPathDeleted}
              onRevealInTerminal={onRevealInTerminal}
              pathDropTarget={pathDropTarget}
            />
          </PanelErrorBoundary>
        </div>
      </div>
    </ResizablePanel>
  );
}
