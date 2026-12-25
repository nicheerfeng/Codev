import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  countNeedsYou,
  subscribeBotStorageSync,
  useAgentStore,
  useBotStore,
} from "@/modules/agent";
import { useForgeStore } from "@/modules/forge";
import { useTheme } from "@/modules/theme";
import { useVcsStore } from "@/modules/vcs";
import { getWebRemoteTransport } from "@/shared/transport";
import ArrowLeftRightIcon from "@hugeicons/core-free-icons/ArrowLeftRightIcon";
import ComputerIcon from "@hugeicons/core-free-icons/ComputerIcon";
import Moon02Icon from "@hugeicons/core-free-icons/Moon02Icon";
import SidebarLeftIcon from "@hugeicons/core-free-icons/SidebarLeftIcon";
import SidebarRightIcon from "@hugeicons/core-free-icons/SidebarRightIcon";
import Sun01Icon from "@hugeicons/core-free-icons/Sun01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { REMOTE_PANELS, type RemotePanelId } from "./remotePanelRegistry";
import { RemoteWorkbench } from "./RemoteWorkbench";
import { useRemoteLayout } from "./useRemoteLayout";

const RemoteDirectoryPickerModal = lazy(() =>
  import("@/modules/explorer").then((m) => ({
    default: m.RemoteDirectoryPickerModal,
  })),
);

function RemoteThemeButton() {
  const { mode, resolvedMode, setMode } = useTheme();
  const icon =
    mode === "system"
      ? ComputerIcon
      : resolvedMode === "dark"
        ? Moon02Icon
        : Sun01Icon;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          title="主题"
          aria-label="主题，跟随系统"
        >
          <HugeiconsIcon icon={icon} size={17} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-40">
        <DropdownMenuRadioGroup
          value={mode}
          onValueChange={(value) =>
            setMode(value as "system" | "light" | "dark")
          }
        >
          <DropdownMenuRadioItem value="system">跟随系统</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="light">浅色</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="dark">深色</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function MobileAuthenticatedShell({ token }: { token: string }) {
  const [mobileTab, setMobileTab] = useState<RemotePanelId>("agent");
  const layout = useRemoteLayout();
  const split = mobileTab === "files" || mobileTab === "agent";

  function selectPanel(id: RemotePanelId) {
    setMobileTab(id);
    if (id !== "agent" && id !== "files") return;
    requestAnimationFrame(() => {
      layout.toggle(id === "agent" ? "agent" : "tree", true);
      document.getElementById(`remote-${id}`)?.focus({ preventScroll: true });
    });
  }

  const [wideViewport, setWideViewport] = useState<boolean>(
    () => typeof window !== "undefined" && window.innerWidth >= 960,
  );
  const [dirPickerOpen, setDirPickerOpen] = useState(false);
  const agentConnection = useAgentStore((s) => s.connection);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(min-width: 960px)");
    const onChange = () => setWideViewport(mq.matches);
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    // Issue Plane C HttpOnly session cookie so <img>/<iframe src="/v1/fs/blob"> works seamlessly.
    void getWebRemoteTransport().ensureSessionCookie();
    useAgentStore.getState().connectRemote({
      endpoint: `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/v1/ws`,
      token,
    });
  }, [token]);

  useEffect(() => {
    const resetStore = () => {
      useAgentStore.setState({
        connection: "disconnected",
        views: {},
        sessions: {},
        selected: null,
        slots: [null],
        opened: [],
        serverId: null,
      });
    };
    window.addEventListener("codev:agent-logout", resetStore);
    return () => window.removeEventListener("codev:agent-logout", resetStore);
  }, []);

  const [selectedRoot, setSelectedRoot] = useState<string | null>(null);
  const workspaces = useAgentStore((s) => s.workspaces);
  const activeAgentWorkspaceId = useAgentStore((s) => s.workspaceId);
  const agentAttention = useAgentStore((s) => s.needsAttentionCount);
  const [notifPerm, setNotifPerm] = useState<string>(() =>
    typeof Notification !== "undefined" ? Notification.permission : "unsupported",
  );
  const snapshotsMap = useVcsStore((s) => s.snapshots);
  const totalUnread = useForgeStore((s) => s.totalForgeUnread);
  const botInbox = useBotStore((s) => s.inbox);
  const botNeedsYou = useMemo(() => countNeedsYou(botInbox), [botInbox]);
  useEffect(() => subscribeBotStorageSync(), []);

  const workspaceRoots = useMemo(() => {
    const roots: string[] = [];
    const seen = new Set<string>();
    const add = (cwd?: string | null) => {
      const trimmed = cwd?.trim();
      if (!trimmed) return;
      const key = trimmed.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
      if (!key || seen.has(key)) return;
      seen.add(key);
      roots.push(trimmed);
    };
    for (const ws of workspaces) {
      if (ws.kind !== "chat") add(ws.cwd);
    }
    for (const snap of Object.values(snapshotsMap)) {
      add(snap.worktreeRoot);
    }
    return roots;
  }, [workspaces, snapshotsMap]);

  const activeWorkspaceCwd = useMemo(() => {
    if (selectedRoot && workspaceRoots.includes(selectedRoot)) {
      return selectedRoot;
    }
    const ws = workspaces.find(
      (item) => item.id === activeAgentWorkspaceId && item.kind !== "chat",
    );
    return ws?.cwd ?? workspaceRoots[0] ?? null;
  }, [selectedRoot, workspaceRoots, workspaces, activeAgentWorkspaceId]);

  return (
    <div className="flex h-dvh w-screen flex-col overflow-hidden bg-background">
      {wideViewport ? (
        <nav className="flex h-10 shrink-0 items-center gap-1 border-b border-border/60 bg-card px-2 text-xs">
          {REMOTE_PANELS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              onClick={() => selectPanel(id)}
              className={`rounded-md px-3 py-1.5 font-medium ${mobileTab === id ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent/50"}`}
            >
              {label}
              {id === "agent" && agentAttention > 0 ? ` ${agentAttention}` : ""}
              {id === "forge" && totalUnread > 0 ? ` ${totalUnread}` : ""}
              {id === "bot" && botNeedsYou > 0 ? ` ${botNeedsYou}` : ""}
            </button>
          ))}
          {split && (
            <>
              {(["left", "right"] as const).map((side) => {
                const id = layout.side === side ? "agent" : "tree";
                const title = `${layout.collapsed[id] ? "展开" : "收起"}${id === "agent" ? "Agent" : "文件树"}`;
                return (
                  <Button
                    key={side}
                    size="icon-xs"
                    variant="ghost"
                    title={title}
                    aria-label={title}
                    onClick={() => layout.toggle(id)}
                  >
                    <HugeiconsIcon
                      icon={
                        side === "left" ? SidebarLeftIcon : SidebarRightIcon
                      }
                      size={16}
                    />
                  </Button>
                );
              })}
              <Button
                size="icon-xs"
                variant="ghost"
                title="左右切换文件树与 Agent"
                aria-label="左右切换文件树与 Agent"
                onClick={layout.swap}
              >
                <HugeiconsIcon icon={ArrowLeftRightIcon} size={16} />
              </Button>
            </>
          )}
          <div className="ml-auto flex items-center gap-2">
            {agentConnection !== "connected" && (
              <span className="text-[10px] text-amber-600">重连中…</span>
            )}
            {notifPerm === "default" && (
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  void Notification.requestPermission()
                    .then(setNotifPerm)
                    .catch(() => {});
                }}
              >
                开启通知
              </Button>
            )}
            <RemoteThemeButton />
          </div>
        </nav>
      ) : (
        <header className="shrink-0 border-b border-border/60 bg-card pt-[env(safe-area-inset-top)]">
          <div className="flex items-center gap-1 pr-2">
            <nav
              aria-label="工作区"
              className="grid h-14 min-w-0 flex-1 grid-cols-6"
            >
              {REMOTE_PANELS.map(({ id, label, icon }) => (
                <button
                  key={id}
                  type="button"
                  aria-current={mobileTab === id ? "page" : undefined}
                  onClick={() => setMobileTab(id)}
                  className={`relative flex min-w-0 flex-col items-center justify-center gap-0.5 text-[11px] ${mobileTab === id ? "font-semibold text-primary" : "text-muted-foreground"}`}
                >
                  <HugeiconsIcon icon={icon} size={17} />
                  <span className="max-w-full truncate">{label}</span>
                  {id === "agent" && agentAttention > 0 && (
                    <span className="absolute mb-7 ml-6 rounded-full bg-primary px-1 text-[9px] text-primary-foreground">
                      {agentAttention}
                    </span>
                  )}
                  {id === "forge" && totalUnread > 0 && (
                    <span className="absolute mb-7 ml-6 rounded-full bg-primary px-1 text-[9px] text-primary-foreground">
                      {totalUnread}
                    </span>
                  )}
                  {id === "bot" && botNeedsYou > 0 && (
                    <span className="absolute mb-7 ml-6 rounded-full bg-amber-500 px-1 text-[9px] text-black">
                      {botNeedsYou}
                    </span>
                  )}
                </button>
              ))}
            </nav>
            <RemoteThemeButton />
          </div>
          {agentConnection !== "connected" && (
            <div className="pb-1 text-center text-[10px] text-amber-600">
              重连中…
            </div>
          )}
        </header>
      )}

      <div className="flex min-h-0 flex-1 flex-col">
        <RemoteWorkbench
          connected={agentConnection === "connected"}
          workspaceRoots={workspaceRoots}
          activeRoot={activeWorkspaceCwd}
          onSelectRoot={setSelectedRoot}
          onOpenDirectoryPicker={() => setDirPickerOpen(true)}
          wideViewport={wideViewport}
          tab={mobileTab}
          select={setMobileTab}
          layout={layout}
        />
      </div>

      {dirPickerOpen && (
        <Suspense fallback={null}>
          <RemoteDirectoryPickerModal
            open={dirPickerOpen}
            onOpenChange={setDirPickerOpen}
            onSelect={(cwd) => {
              void useAgentStore
                .getState()
                .addWorkspace(cwd)
                .then(() => setSelectedRoot(cwd))
                .catch(() => {});
            }}
          />
        </Suspense>
      )}
    </div>
  );
}
