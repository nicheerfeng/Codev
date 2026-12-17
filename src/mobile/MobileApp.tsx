import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  readString,
  removeKey,
  STORAGE_KEYS,
  writeString,
} from "@/lib/clientStorage";
import { AgentPane, useAgentStore } from "@/modules/agent";
import { RemoteDirectoryPickerModal } from "@/modules/explorer";
import { ForgeInboxPanel, useForgeStore } from "@/modules/forge";
import { useTheme } from "@/modules/theme";
import {
  type OpenVcsDiffInput,
  useVcsStore,
  type VcsCommit,
  VcsDiffView,
  VcsHistoryView,
  VcsPanel,
} from "@/modules/vcs";
import { agentClient } from "@/shared/host-rpc";
import { getWebRemoteTransport } from "@/shared/transport";
import ComputerIcon from "@hugeicons/core-free-icons/ComputerIcon";
import Moon02Icon from "@hugeicons/core-free-icons/Moon02Icon";
import Sun01Icon from "@hugeicons/core-free-icons/Sun01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { RemoteFilesWorkspace } from "./RemoteFilesWorkspace";
import { RemoteTerminalWorkspace } from "./RemoteTerminalWorkspace";

const TOKEN_KEY = STORAGE_KEYS.agentDeviceToken;
const nonceFromLink = () =>
  new URLSearchParams(window.location.hash.slice(1)).get("nonce") ?? "";
const defaultDeviceName = () =>
  typeof navigator !== "undefined" &&
  /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
    ? "我的手机"
    : "我的电脑";
const getToken = () => readString(TOKEN_KEY);
const randomSecret = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");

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

const MOBILE_TABS = [
  ["agent", "Agent"],
  ["files", "文件"],
  ["terminal", "终端"],
  ["vcs", "Git"],
  ["forge", "Forge"],
] as const;

export function MobileApp() {
  const [token, setToken] = useState(getToken);
  const [nonce] = useState(nonceFromLink);
  const [code, setCode] = useState("");
  const [deviceName, setDeviceName] = useState(defaultDeviceName);
  const [serverToken, setServerToken] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [error, setError] = useState("");
  const [waiting, setWaiting] = useState(false);
  const [tailscaleSsoAvailable, setTailscaleSsoAvailable] = useState(false);
  const [ssoBusy, setSsoBusy] = useState(false);
  const [skipAutoSso, setSkipAutoSso] = useState(
    () => readString(STORAGE_KEYS.agentSkipAutoSso) === "1",
  );
  const [request, setRequest] = useState<{
    requestId: string;
    claimSecret: string;
  } | null>(null);
  const [connecting, setConnecting] = useState(Boolean(token));
  const [hostOffline, setHostOffline] = useState(false);
  const [retryTick, setRetryTick] = useState(0);
  const [mobileTab, setMobileTab] = useState<
    "agent" | "files" | "terminal" | "vcs" | "forge"
  >("agent");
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
  const [selectedVcsRoot, setSelectedVcsRoot] = useState<string | null>(null);
  const [activeDiff, setActiveDiff] = useState<OpenVcsDiffInput | null>(null);
  const [activeHistory, setActiveHistory] = useState<{
    repoRoot: string;
    commits: VcsCommit[];
  } | null>(null);
  const workspaces = useAgentStore((s) => s.workspaces);
  const activeAgentWorkspaceId = useAgentStore((s) => s.workspaceId);
  const snapshotsMap = useVcsStore((s) => s.snapshots);
  const totalUnread = useForgeStore((s) => s.totalForgeUnread);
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
    if (selectedVcsRoot && workspaceRoots.includes(selectedVcsRoot)) {
      return selectedVcsRoot;
    }
    const ws = workspaces.find(
      (item) => item.id === activeAgentWorkspaceId && item.kind !== "chat",
    );
    return ws?.cwd ?? workspaceRoots[0] ?? null;
  }, [selectedVcsRoot, workspaceRoots, workspaces, activeAgentWorkspaceId]);
  const save = useCallback((nextToken: string) => {
    writeString(TOKEN_KEY, nextToken);
    removeKey(STORAGE_KEYS.agentSkipAutoSso);
    // Never auto-enroll again if this newly issued credential is rejected.
    setSkipAutoSso(true);
    setConnecting(true);
    setToken(nextToken);
    history.replaceState(null, "", location.pathname);
  }, []);
  const forgetToken = useCallback(() => {
    writeString(STORAGE_KEYS.agentSkipAutoSso, "1");
    setSkipAutoSso(true);
    setConnecting(false);
    removeKey(TOKEN_KEY);
    setToken("");
  }, []);
  const logout = useCallback(() => {
    agentClient.disconnect();
    forgetToken();
    setRequest(null);
    setError("");
    useAgentStore.setState({
      connection: "disconnected",
      views: {},
      sessions: {},
      selected: null,
      slots: [null],
      opened: [],
      serverId: null,
    });
  }, [forgetToken]);
  useEffect(() => {
    window.addEventListener("codev:agent-logout", logout);
    return () => window.removeEventListener("codev:agent-logout", logout);
  }, [logout]);
  useEffect(() => {
    if (!token) return;
    const abort = new AbortController();
    setConnecting(true);
    setHostOffline(false);
    setError("");
    void fetch("/v1/bootstrap", {
      headers: { Authorization: `Bearer ${token}` },
      credentials: "omit",
      signal: abort.signal,
    })
      .then((response) => {
        if (abort.signal.aborted) return;
        if (response.status === 403) {
          forgetToken();
          setError("设备授权已被吊销，请在桌面重新配对。");
          return;
        }
        if (response.status === 401) {
          setConnecting(false);
          removeKey(TOKEN_KEY);
          setToken("");
          setError("设备凭证已失效，请重新连接。");
          return;
        }
        if (!response.ok) {
          throw new Error(`代理主机暂时不可用（HTTP ${response.status}）`);
        }
        // Issue Plane C HttpOnly session cookie so <img>/<iframe src="/v1/fs/blob"> works seamlessly.
        void getWebRemoteTransport().ensureSessionCookie();
        useAgentStore.getState().connectRemote({
          endpoint: `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/v1/ws`,
          token,
        });
      })
      .catch((e: Error) => {
        if (!abort.signal.aborted) {
          setError(String(e.message ?? e));
          setHostOffline(true);
        }
      })
      .finally(() => {
        if (!abort.signal.aborted) setConnecting(false);
      });
    return () => abort.abort();
  }, [token, retryTick, forgetToken]);
  useEffect(() => {
    if (!request) return;
    let stopped = false;
    let inFlight = false;
    const expires = Date.now() + 300000;
    const poll = async () => {
      if (inFlight || stopped) return;
      if (Date.now() > expires) {
        setError("配对已过期，请在桌面重新生成配对码。");
        setRequest(null);
        setWaiting(false);
        return;
      }
      inFlight = true;
      try {
        const response = await fetch("/v1/pair/claim", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(request),
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error ?? "配对失败");
        if (!stopped && data.status === "approved") {
          save(data.token);
          setRequest(null);
          setWaiting(false);
        }
      } catch (error) {
        if (!stopped) {
          setError(error instanceof Error ? error.message : String(error));
          setWaiting(false);
          setRequest(null);
        }
      } finally {
        inFlight = false;
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), 2200);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [request, save]);
  const connectViaTailscaleSso = useCallback(
    async () => {
      setSsoBusy(true);
      setError("");
      try {
        const response = await fetch("/v1/tailscale/sso", {
          method: "POST",
        });
        const data = await response.json();
        if (!response.ok) {
          throw new Error(data.error ?? "Tailscale 同账号验证失败");
        }
        if (data.status === "approved" && typeof data.token === "string") {
          save(data.token);
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setSsoBusy(false);
      }
    },
    [save],
  );
  useEffect(() => {
    if (token) return;
    const abort = new AbortController();
    void fetch("/v1/pair/options", { signal: abort.signal })
      .then(async (response) => {
        if (!response.ok) return null;
        return (await response.json()) as {
          tailscaleSsoAvailable?: boolean;
          allowCodeOnly?: boolean;
        };
      })
      .then((options) => {
        if (!options || abort.signal.aborted) return;
        const available = Boolean(options.tailscaleSsoAvailable);
        setTailscaleSsoAvailable(available);
        if (available && !skipAutoSso && !nonce) {
          void connectViaTailscaleSso();
        }
      })
      .catch(() => {});
    return () => abort.abort();
  }, [token, skipAutoSso, nonce, connectViaTailscaleSso]);
  const pair = async () => {
    setError("");
    setWaiting(true);
    const claimSecret = randomSecret();
    try {
      const response = await fetch("/v1/pair/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nonce, code, deviceName, claimSecret }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "配对失败");
      setRequest({ requestId: data.requestId, claimSecret });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setWaiting(false);
    }
  };
  if (token && !connecting && !hostOffline) {
    return (
      <div className="flex h-dvh w-screen flex-col overflow-hidden bg-background">
        {wideViewport ? (
          <nav className="flex h-10 shrink-0 items-center gap-1 border-b border-border/60 bg-card px-2 text-xs">
            {MOBILE_TABS.map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setMobileTab(id)}
                className={`rounded-md px-3 py-1.5 font-medium ${mobileTab === id ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent/50"}`}
              >
                {label}
                {id === "forge" && totalUnread > 0 ? ` ${totalUnread}` : ""}
              </button>
            ))}
            {mobileTab === "vcs" && workspaceRoots.length > 1 && (
              <select
                aria-label="切换 Git 仓库"
                value={activeWorkspaceCwd ?? ""}
                onChange={(e) => {
                  setSelectedVcsRoot(e.target.value || null);
                  setActiveDiff(null);
                  setActiveHistory(null);
                }}
                className="ml-2 max-w-[35vw] truncate rounded border border-border/60 bg-background px-2 py-1 text-[11px]"
              >
                {workspaceRoots.map((cwd) => (
                  <option key={cwd} value={cwd}>
                    {cwd.replace(/\\/g, "/").split("/").pop() || cwd}
                  </option>
                ))}
              </select>
            )}
            <div className="ml-auto flex items-center gap-2">
              {agentConnection !== "connected" && (
                <span className="text-[10px] text-amber-600">重连中…</span>
              )}
              <RemoteThemeButton />
            </div>
          </nav>
        ) : (
          <header className="flex h-11 shrink-0 items-center border-b border-border/60 bg-card px-3">
            <span className="flex-1 text-sm font-semibold">
              {MOBILE_TABS.find(([id]) => id === mobileTab)?.[1]}
            </span>
            {agentConnection !== "connected" && (
              <span className="mr-2 text-[10px] text-amber-600">重连中…</span>
            )}
            <RemoteThemeButton />
          </header>
        )}

        <div className="flex min-h-0 flex-1 flex-col">
          <div
            className={`relative min-h-0 flex-1 overflow-hidden ${wideViewport && (mobileTab === "agent" || mobileTab === "files") ? "flex" : ""}`}
          >
            <div
              className={mobileTab === "files" || (wideViewport && mobileTab === "agent")
                ? "h-full min-h-0 min-w-0 flex-1" : "hidden"}
            >
              <RemoteFilesWorkspace
                connected={agentConnection === "connected"}
                workspaceRoots={workspaceRoots}
                activeRoot={activeWorkspaceCwd}
                onSelectRoot={setSelectedVcsRoot}
                onOpenDirectoryPicker={() => setDirPickerOpen(true)}
                wideViewport={wideViewport}
              />
            </div>
            {agentConnection === "connected" && (
              <>
                <div
                  className={`${wideViewport ? (mobileTab === "agent" || mobileTab === "files" ? "h-full w-[40%] min-w-0 shrink-0 border-l border-border/60" : "hidden") : mobileTab === "agent" ? "h-full w-full" : "hidden"}`}
                >
                  <Suspense fallback={null}>
                    <AgentPane mobile={!wideViewport} />
                  </Suspense>
                </div>
                <div
                  className={`${mobileTab === "terminal" ? "h-full min-w-0 flex-1" : "hidden"}`}
                >
                  <RemoteTerminalWorkspace activeRoot={activeWorkspaceCwd} />
                </div>
                {mobileTab === "vcs" &&
                  (activeDiff ? (
                    <div className="flex h-full flex-col overflow-hidden">
                      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-border/60 bg-card px-2 text-xs">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-6 px-2 text-[11px]"
                          onClick={() => setActiveDiff(null)}
                        >
                          ← 返回 Git
                        </Button>
                        <span className="truncate font-mono text-[11px] text-muted-foreground">
                          {activeDiff.path}
                        </span>
                      </div>
                      <div className="min-h-0 flex-1 overflow-hidden">
                        <Suspense fallback={null}>
                          <VcsDiffView
                            repoRoot={activeDiff.repoRoot}
                            path={activeDiff.path}
                            diff={activeDiff.diff}
                            staged={activeDiff.staged}
                            conflict={activeDiff.conflict}
                            commitHash={activeDiff.commitHash}
                          />
                        </Suspense>
                      </div>
                    </div>
                  ) : activeHistory ? (
                    <div className="flex h-full flex-col overflow-hidden">
                      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-border/60 bg-card px-2 text-xs">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-6 px-2 text-[11px]"
                          onClick={() => setActiveHistory(null)}
                        >
                          ← 返回 Git
                        </Button>
                        <span className="truncate text-[11px] text-muted-foreground">
                          提交历史
                        </span>
                      </div>
                      <div className="min-h-0 flex-1 overflow-hidden">
                        <Suspense fallback={null}>
                          <VcsHistoryView
                            repoRoot={activeHistory.repoRoot}
                            initialCommits={activeHistory.commits}
                            onOpenDiff={(input) => setActiveDiff(input)}
                          />
                        </Suspense>
                      </div>
                    </div>
                  ) : (
                    <VcsPanel
                      root={activeWorkspaceCwd}
                      hideBackButton
                      onOpenDiff={(input) => setActiveDiff(input)}
                      onOpenHistory={(input) => setActiveHistory(input)}
                      onSwitchWorkspaceRoot={(cwd) => setSelectedVcsRoot(cwd)}
                    />
                  ))}
                {mobileTab === "forge" && (
                  <Suspense fallback={null}>
                    <ForgeInboxPanel
                      workspaceRoots={workspaceRoots}
                      activeRoot={activeWorkspaceCwd}
                    />
                  </Suspense>
                )}
              </>
            )}
          </div>
          {!wideViewport && (
            <nav
              aria-label="工作区"
              className="grid h-[58px] shrink-0 grid-cols-5 border-t border-border/60 bg-card pb-[env(safe-area-inset-bottom)]"
            >
              {MOBILE_TABS.map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setMobileTab(id)}
                  className={`flex min-w-0 flex-col items-center justify-center gap-0.5 text-[11px] ${mobileTab === id ? "font-semibold text-primary" : "text-muted-foreground"}`}
                >
                  <span>
                    {id === "agent"
                      ? "AI"
                      : id === "files"
                        ? "▤"
                        : id === "terminal"
                          ? "›_"
                          : id === "vcs"
                            ? "⑂"
                            : "✦"}
                  </span>
                  <span>{label}</span>
                  {id === "forge" && totalUnread > 0 && (
                    <span className="absolute mb-7 ml-6 rounded-full bg-primary px-1 text-[9px] text-primary-foreground">
                      {totalUnread}
                    </span>
                  )}
                </button>
              ))}
            </nav>
          )}
        </div>

        <RemoteDirectoryPickerModal
          open={dirPickerOpen}
          onOpenChange={setDirPickerOpen}
          onSelect={(cwd) => {
            void useAgentStore
              .getState()
              .addWorkspace(cwd)
              .then(() => setSelectedVcsRoot(cwd))
              .catch(() => {});
          }}
        />
      </div>
    );
  }
  if (token && hostOffline) {
    return (
      <main className="agent-pair-page">
        <div className="agent-pair-form">
          <h1>Codev</h1>
          <p>暂时无法连接到代理主机，已保留本机设备凭证。</p>
          {error && (
            <div role="alert">
              {error}
            </div>
          )}
          <div className="flex gap-2">
            <Button type="button" onClick={() => setRetryTick((v) => v + 1)}>
              重新连接
            </Button>
            <Button type="button" variant="outline" onClick={logout}>
              清除凭证并重新配对
            </Button>
          </div>
        </div>
      </main>
    );
  }
  return (
    <main className="agent-pair-page">
      <form
        className="agent-pair-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (advanced && serverToken.trim()) save(serverToken.trim());
          else if (advanced) setError("请输入访问令牌。");
          else void pair();
        }}
      >
        <h1>Codev</h1>
        <p>
          {connecting
            ? "正在连接代理主机…"
            : ssoBusy
              ? "正在验证 Tailscale 同账号身份…"
              : waiting
                ? "请在电脑的“代理与远程连接设置”中批准这台设备。"
                : "连接电脑上的代理主机，继续阅读、发送任务和处理审批。"}
        </p>
        {!connecting && !ssoBusy && (
          <>
            {tailscaleSsoAvailable && !waiting && (
              <Button
                type="button"
                variant="secondary"
                onClick={() => void connectViaTailscaleSso()}
              >
                使用 Tailscale 同账号一键连接
              </Button>
            )}
            {advanced ? (
              <>
                <label htmlFor="server-token">访问令牌</label>
                <Input
                  id="server-token"
                  type="password"
                  autoComplete="off"
                  required
                  value={serverToken}
                  onChange={(e) => setServerToken(e.target.value)}
                  placeholder="粘贴桌面端颁发的设备令牌或独立服务器令牌"
                />
              </>
            ) : (
              <>
                <label htmlFor="device-name">设备名称</label>
                <Input
                  id="device-name"
                  value={deviceName}
                  onChange={(e) => setDeviceName(e.target.value)}
                  required
                  maxLength={80}
                  disabled={waiting}
                />
                <label htmlFor="pair-code">电脑显示的六位配对码</label>
                <Input
                  id="pair-code"
                  inputMode="numeric"
                  pattern="[0-9]{6}"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                  placeholder="000000"
                  required
                  disabled={waiting}
                />
              </>
            )}
            <Button type="submit" disabled={waiting}>
              {waiting ? "等待桌面批准…" : "连接"}
            </Button>
            {!waiting && (
              <button
                type="button"
                className="text-xs text-muted-foreground"
                onClick={() => setAdvanced(!advanced)}
              >
                {advanced ? "使用 6 位配对码连接" : "使用访问令牌直连"}
              </button>
            )}
          </>
        )}
        {error && (
          <div role="alert">
            {error}
          </div>
        )}
        <small>代理在电脑或服务器上运行，关闭手机页面不会停止任务。</small>
      </form>
    </main>
  );
}
