import { PanelErrorBoundary } from "@/components/PanelErrorBoundary";
import { AgentPane } from "@/modules/agent";
import { ForgeInboxPanel } from "@/modules/forge";
import { lazy, type ReactNode, Suspense, useEffect, useState } from "react";
import { TOOL_PANEL_DESCRIPTORS, type ToolId } from "./dockRegistry";
import { AGENT_HOST_PLUGIN_ID, usePluginStore } from "./store";

const JsonFormatterPane = lazy(() =>
  import("./json-formatter/JsonFormatterPane").then((module) => ({
    default: module.JsonFormatterPane,
  })),
);
const TextDiffPane = lazy(() =>
  import("./text-diff/TextDiffPane").then((module) => ({
    default: module.TextDiffPane,
  })),
);

function JsonFormatterTool() {
  const [ids, setIds] = useState([1]);
  return (
    <div className="flex h-full min-h-0 min-w-0 overflow-hidden bg-card">
      <div className="flex min-h-0 min-w-0 flex-1 gap-px overflow-hidden">
        {ids.map((id) => (
          <JsonFormatterPane
            key={id}
            onAdd={
              ids.length === 1
                ? () => setIds((ids) => [...ids, Math.max(...ids) + 1])
                : undefined
            }
            onClose={
              ids.length === 2
                ? () => setIds((ids) => ids.filter((i) => i !== id))
                : undefined
            }
          />
        ))}
      </div>
    </div>
  );
}

type ToolRenderContext = {
  active: boolean;
  dockSide: "left" | "right";
  agentEnabled: boolean;
  onOpenFile?: (path: string) => void;
  onOpenDiff?: (
    path: string,
    diff: string,
    options?: { activate?: boolean },
  ) => void;
  workspaceRoots: string[];
  activeRoot?: string | null;
  onAddWorkspaceRoot?: (path: string) => void;
  onOpenTerminal?: (path: string) => void;
  onOpenGit?: (path: string) => void;
};

const TOOL_PANEL_RENDERERS: Record<
  ToolId,
  (ctx: ToolRenderContext) => ReactNode
> = {
  json: () => <JsonFormatterTool />,
  diff: () => <TextDiffPane />,
  "git-inbox": (ctx) => (
    <ForgeInboxPanel
      workspaceRoots={ctx.workspaceRoots}
      activeRoot={ctx.activeRoot}
    />
  ),
  agent: (ctx) =>
    ctx.agentEnabled ? (
      <AgentPane
        active={ctx.active}
        dockSide={ctx.dockSide}
        onOpenFile={ctx.onOpenFile}
        onOpenDiff={ctx.onOpenDiff}
        workspaceRoots={ctx.workspaceRoots}
        onAddWorkspaceRoot={ctx.onAddWorkspaceRoot}
        onOpenTerminal={ctx.onOpenTerminal}
        onOpenGit={ctx.onOpenGit}
      />
    ) : null,
};

export function ToolPanel({
  tool = "agent",
  active = true,
  dockSide = "right",
  onOpenFile,
  onOpenDiff,
  workspaceRoots = [],
  activeRoot,
  onAddWorkspaceRoot,
  onOpenTerminal,
  onOpenGit,
}: {
  tool?: ToolId;
  active?: boolean;
  dockSide?: "left" | "right";
  onOpenFile?: (path: string) => void;
  onOpenDiff?: (
    path: string,
    diff: string,
    options?: { activate?: boolean },
  ) => void;
  workspaceRoots?: string[];
  activeRoot?: string | null;
  onAddWorkspaceRoot?: (path: string) => void;
  onOpenTerminal?: (path: string) => void;
  onOpenGit?: (path: string) => void;
}) {
  const agentEnabled = usePluginStore((s) => s.enabled[AGENT_HOST_PLUGIN_ID]);
  const [visited, setVisited] = useState<Record<ToolId, boolean>>(() =>
    Object.fromEntries(
      TOOL_PANEL_DESCRIPTORS.map((descriptor) => [
        descriptor.id,
        active && tool === descriptor.id,
      ]),
    ) as Record<ToolId, boolean>,
  );

  useEffect(() => {
    if (!active) return;
    setVisited((current) =>
      current[tool] ? current : { ...current, [tool]: true },
    );
  }, [active, tool]);

  return (
    <div className="relative h-full min-h-0 min-w-0 overflow-hidden bg-card">
      {TOOL_PANEL_DESCRIPTORS.map((descriptor) => {
        const isCurrent = tool === descriptor.id;
        const shouldMount = visited[descriptor.id] || (active && isCurrent);
        if (descriptor.id === "agent" && shouldMount && !agentEnabled) {
          return (
            <div
              key={descriptor.id}
              className={
                isCurrent ? "absolute inset-0" : "hidden absolute inset-0"
              }
            />
          );
        }
        const fallback = descriptor.loadingText ? (
          <div className="p-4 text-xs text-muted-foreground">
            {descriptor.loadingText}
          </div>
        ) : null;
        const content = shouldMount ? (
          <Suspense fallback={fallback}>
            {TOOL_PANEL_RENDERERS[descriptor.id]({
              active: active && isCurrent,
              dockSide,
              agentEnabled,
              onOpenFile,
              onOpenDiff,
              workspaceRoots,
              activeRoot,
              onAddWorkspaceRoot,
              onOpenTerminal,
              onOpenGit,
            })}
          </Suspense>
        ) : null;

        return (
          <div
            key={descriptor.id}
            className={
              isCurrent ? "absolute inset-0" : "hidden absolute inset-0"
            }
          >
            {descriptor.errorBoundaryTitle && content ? (
              <PanelErrorBoundary title={descriptor.errorBoundaryTitle}>
                {content}
              </PanelErrorBoundary>
            ) : (
              content
            )}
          </div>
        );
      })}
    </div>
  );
}
