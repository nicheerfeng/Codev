import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { AgentPane, BotWorkspaceView, useAgentStore } from "@/modules/agent";
import { ForgeInboxPanel } from "@/modules/forge";
import { lazy, Suspense, useEffect, useState } from "react";
import { RemoteFilesWorkspace } from "./RemoteFilesWorkspace";
import type { RemotePanelId } from "./remotePanelRegistry";
import type { useRemoteLayout } from "./useRemoteLayout";
import { useRemoteTabs } from "./useRemoteTabs";

const RemoteTerminalWorkspace = lazy(() =>
  import("./RemoteTerminalWorkspace").then((m) => ({
    default: m.RemoteTerminalWorkspace,
  })),
);
const RemoteNotepad = lazy(() =>
  import("@/modules/notepad").then((m) => ({
    default: m.RemoteNotepad,
  })),
);

type Props = {
  connected: boolean;
  workspaceRoots: string[];
  activeRoot: string | null;
  onSelectRoot: (root: string) => void;
  onOpenDirectoryPicker: () => void;
  wideViewport: boolean;
  tab: RemotePanelId;
  select: (tab: RemotePanelId) => void;
  layout: ReturnType<typeof useRemoteLayout>;
};

export function RemoteWorkbench({
  connected,
  tab,
  select,
  layout,
  ...props
}: Props) {
  // File buffers outlive pane swaps, breakpoint changes and host reconnects.
  const files = useRemoteTabs();
  const [treeOpen, setTreeOpen] = useState(true);
  const [terminalMounted, setTerminalMounted] = useState(tab === "terminal");
  const [notepadMounted, setNotepadMounted] = useState(tab === "notepad");
  useEffect(() => {
    if (tab === "terminal") setTerminalMounted(true);
    if (tab === "notepad") setNotepadMounted(true);
  }, [tab]);
  const { wideViewport: wide, workspaceRoots, activeRoot } = props;
  const split = tab === "files" || tab === "agent";
  const agent = (
    <div
      id="remote-agent"
      tabIndex={-1}
      className="h-full outline-none"
      onPointerDownCapture={() => select("agent")}
    >
      <Suspense fallback={null}>
        <AgentPane
          active={wide ? split && !layout.collapsed.agent : tab === "agent"}
          dockSide={wide ? layout.side : "right"}
          mobile={!wide}
          workspaceRoots={workspaceRoots}
          onRequestDirectory={props.onOpenDirectoryPicker}
          onOpenFile={(path) => {
            files.open(path);
            if (!wide) setTreeOpen(false);
            select("files");
          }}
        />
      </Suspense>
    </div>
  );
  return (
    <div className="relative min-h-0 flex-1 overflow-hidden">
      {connected && (
        <>
          <div
            className={
              split
                ? "h-full"
                : "invisible absolute inset-0 pointer-events-none"
            }
            inert={!split}
          >
            <RemoteFilesWorkspace
              {...props}
              files={files}
              treeOpen={treeOpen}
              setTreeOpen={setTreeOpen}
              layout={(tree, reader) => {
                if (!wide)
                  return (
                    <>
                      <div
                        className={
                          tab === "files" ? "relative flex h-full" : "hidden"
                        }
                      >
                        {treeOpen && (
                          <button
                            type="button"
                            aria-label="收起文件侧边栏"
                            className="absolute inset-0 z-20 bg-transparent sm:hidden"
                            onClick={() => setTreeOpen(false)}
                          />
                        )}
                        {tree}
                        {reader}
                      </div>
                      <div className={tab === "agent" ? "h-full" : "hidden"}>
                        {agent}
                      </div>
                    </>
                  );
                const sidePanel = (id: "agent" | "tree") => (
                  <ResizablePanel
                    key={`${layout.side}-${id}`}
                    id={id}
                    panelRef={layout.refs[id]}
                    defaultSize={id === "tree" ? "240px" : "40%"}
                    minSize={id === "tree" ? "175px" : "300px"}
                    collapsible
                    collapsedSize={0}
                    onResize={(size) => layout.track(id, size.inPixels)}
                  >
                    {id === "agent" ? (
                      agent
                    ) : (
                      <div
                        className="h-full"
                        onPointerDownCapture={() => select("files")}
                      >
                        {tree}
                      </div>
                    )}
                  </ResizablePanel>
                );
                return (
                  <ResizablePanelGroup
                    orientation="horizontal"
                    defaultLayout={layout.sizes}
                    onLayoutChanged={layout.save}
                  >
                    {sidePanel(layout.side === "left" ? "agent" : "tree")}
                    <ResizableHandle withHandle />
                    <ResizablePanel id="reader" minSize="200px">
                      <div
                        id="remote-files"
                        tabIndex={-1}
                        className="h-full outline-none"
                        onPointerDownCapture={() => select("files")}
                      >
                        {reader}
                      </div>
                    </ResizablePanel>
                    <ResizableHandle withHandle />
                    {sidePanel(layout.side === "left" ? "tree" : "agent")}
                  </ResizablePanelGroup>
                );
              }}
            />
          </div>
          {terminalMounted && (
            <div className={tab === "terminal" ? "h-full" : "hidden"}>
              <Suspense
                fallback={
                  <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
                    正在加载…
                  </div>
                }
              >
                <RemoteTerminalWorkspace activeRoot={activeRoot} />
              </Suspense>
            </div>
          )}
          {tab === "bot" && (
            <div className="h-full">
              <BotWorkspaceView
                mode="mobile"
                onOpenFile={(path) => {
                  files.open(path);
                  if (!wide) setTreeOpen(false);
                  select("files");
                }}
                onJumpToSession={(sessionId) => {
                  void useAgentStore.getState().select(sessionId).catch(() => {});
                  select("agent");
                }}
              />
            </div>
          )}
          {tab === "forge" && (
            <Suspense fallback={null}>
              <ForgeInboxPanel
                workspaceRoots={workspaceRoots}
                activeRoot={activeRoot}
              />
            </Suspense>
          )}
        </>
      )}
      {notepadMounted && (
        <div className={tab === "notepad" ? "h-full" : "hidden"}>
          <Suspense
            fallback={
              <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
                正在加载…
              </div>
            }
          >
            <RemoteNotepad active={tab === "notepad"} />
          </Suspense>
        </div>
      )}
    </div>
  );
}
