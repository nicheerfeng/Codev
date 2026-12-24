import {
  readNullableString,
  STORAGE_KEYS,
  writeString,
} from "@/lib/clientStorage";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { listen } from "@tauri-apps/api/event";
import {
  closeBotFloatWindow,
  isBotFloatOpen,
  isTauri,
  openBotFloatWindow,
} from "@/shared/ipc";
import { effectiveEntrySize } from "./bot/appearance";
import { BotOrb } from "./bot/BotOrb";
import { BotWorkspaceView } from "./bot/BotWorkspaceView";
import {
  computeBotMood,
  countNeedsYou,
  subscribeBotStorageSync,
  useBotPrototypeStore,
} from "./bot/store";
import { useShallow } from "zustand/react/shallow";
import { HugeiconsIcon } from "@hugeicons/react";
import Settings01Icon from "@hugeicons/core-free-icons/Settings01Icon";
import SidebarRight01Icon from "@hugeicons/core-free-icons/SidebarRight01Icon";
import Maximize01Icon from "@hugeicons/core-free-icons/Maximize01Icon";
import Minimize01Icon from "@hugeicons/core-free-icons/Minimize01Icon";
import Analytics01Icon from "@hugeicons/core-free-icons/Analytics01Icon";
import GridViewIcon from "@hugeicons/core-free-icons/GridViewIcon";
import Search01Icon from "@hugeicons/core-free-icons/Search01Icon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ViewportCount, ViewportSlotActions } from "@/components/ViewportCount";
import { ResizableViewportGrid } from "@/components/ResizableViewportGrid";
import { AgentSidebar } from "./AgentSidebar";
import { AgentTranscript } from "./AgentTranscript";
import { AgentComposer } from "./AgentComposer";
import { AgentSettings } from "./AgentSettings";
import { UsageDialog } from "./UsageDialog";
import {
  focusAgentSession,
  notifyAgent,
  useAgentStore,
} from "./store";
import {
  finishAgentProjectRequest,
  useAgentProjectRequest,
} from "@/shared/workspace-org";
import { useNativeAgentDrop } from "./drop";
import { isBusy, isChatWorkspace, type SessionView } from "./types";
import "./agent.css";

function Conversation({
  id,
  onOpenFile,
  onOpenDiff,
  onFork,
  searchOpen,
  onCloseSearch,
}: {
  id: string;
  onOpenFile?: (path: string) => void;
  onOpenDiff?: (
    path: string,
    diff: string,
    options?: { activate?: boolean },
  ) => void;
  onFork?: (entryId: string) => void;
  searchOpen: boolean;
  onCloseSearch: () => void;
}) {
  const view = useAgentStore((s) => s.views[id]);
  const summary = useAgentStore((s) => s.sessions[id]);
  const selected = useAgentStore((s) => s.selected === id);
  const report = useAgentStore.getState().report;
  if (!view)
    return (
      <div className="agent-empty">
        <p>{summary?.error ?? (selected ? "正在读取会话…" : "会话尚未加载")}</p>
        <Button
          size="sm"
          variant="outline"
          onClick={() => void useAgentStore.getState().select(id).catch(report)}
        >
          {selected ? "重新读取" : "加载会话"}
        </Button>
      </div>
    );
  return (
    <>
      <AgentTranscript
        session={view}
        onOpenFile={onOpenFile}
        onOpenDiff={onOpenDiff}
        onFork={onFork}
        searchOpen={searchOpen}
        onCloseSearch={onCloseSearch}
      />
      <AgentComposer session={view} />
    </>
  );
}
export function AgentPane({
  active = true,
  dockSide = "right",
  workspaceRoots = [],
  onOpenFile,
  onOpenDiff,
  onAddWorkspaceRoot,
  onOpenTerminal,
  onOpenGit,
  onRequestDirectory,
  mobile = false,
}: {
  active?: boolean;
  dockSide?: "left" | "right";
  workspaceRoots?: string[];
  onOpenFile?: (path: string) => void;
  onOpenDiff?: (
    path: string,
    diff: string,
    options?: { activate?: boolean },
  ) => void;
  onAddWorkspaceRoot?: (cwd: string) => void;
  onOpenTerminal?: (cwd: string) => void;
  onOpenGit?: (cwd: string) => void;
  onRequestDirectory?: () => void;
  mobile?: boolean;
}) {
  const state = useAgentStore(
    useShallow((s) => ({
      connection: s.connection,
      error: s.error,
      workspaces: s.workspaces,
      sessions: s.sessions,
      views: s.views,
      harnesses: s.harnesses,
      selected: s.selected,
      workspaceId: s.workspaceId,
      harnessId: s.harnessId,
      slots: s.slots,
      activeViewport: s.activeViewport,
      opened: s.opened,
      inflightPrompts: s.inflightPrompts,
      initDesktop: s.initDesktop,
      select: s.select,
      createSession: s.createSession,
      createChatSession: s.createChatSession,
      addWorkspace: s.addWorkspace,
      setWorkspace: s.setWorkspace,
      setHarness: s.setHarness,
      setSlots: s.setSlots,
      focusViewport: s.focusViewport,
      command: s.command,
      report: s.report,
    })),
  );
  const [sidebar, setSidebar] = useState(!mobile || !state.selected);
  useEffect(() => {
    if (mobile && !state.selected && state.connection === "connected") {
      setSidebar(true);
    }
  }, [mobile, state.selected, state.connection]);
  const [sidebarWidth, setSidebarWidth] = useState(() =>
    Math.max(
      180,
      Math.min(
        420,
        Number(readNullableString(STORAGE_KEYS.agentSidebarWidth)) || 236,
      ),
    ),
  );
  const [settings, setSettings] = useState<"pi" | "pi-rust" | "evolution" | null>(null);
  const [settingsEvolutionTab, setSettingsEvolutionTab] = useState<"remote" | "bot">("remote");
  const [usage, setUsage] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [botMode, setBotMode] = useState(false);
  const [botFloatOpen, setBotFloatOpen] = useState(false);
  const botMap = useBotPrototypeStore((s) => s.bots);
  const botInbox = useBotPrototypeStore((s) => s.inbox);
  const botConfig = useBotPrototypeStore((s) => s.botConfig);
  const appearancePacks = useBotPrototypeStore((s) => s.appearancePacks);
  const refreshAppearancePacks = useBotPrototypeStore((s) => s.refreshAppearancePacks);
  const orbPosition = useBotPrototypeStore((s) => s.orbPosition);
  const setOrbPosition = useBotPrototypeStore((s) => s.setOrbPosition);
  const resetOrbPosition = useBotPrototypeStore((s) => s.resetOrbPosition);
  const updateBotConfig = useBotPrototypeStore((s) => s.updateBotConfig);
  const syncWorkspaceTitles = useBotPrototypeStore((s) => s.syncWorkspaceTitles);
  const activeBotEntrySize = useMemo(
    () =>
      effectiveEntrySize(
        botConfig.appearanceId,
        botConfig.orbSize,
        botConfig.petSize,
        appearancePacks,
      ),
    [botConfig.appearanceId, botConfig.orbSize, botConfig.petSize, appearancePacks],
  );
  const botNeedsYou = useMemo(() => countNeedsYou(botInbox), [botInbox]);
  const botMood = useMemo(
    () =>
      computeBotMood(
        Object.values(botMap),
        state.sessions,
        state.views,
        botInbox,
      ),
    [botMap, state.sessions, state.views, botInbox],
  );
  useEffect(() => {
    if (mobile) return;
    return subscribeBotStorageSync();
  }, [mobile]);
  useEffect(() => {
    if (mobile || !isTauri()) return;
    void refreshAppearancePacks();
  }, [mobile, botConfig.includeCodexPets, refreshAppearancePacks]);
  useEffect(() => {
    if (mobile || !isTauri()) return;
    let alive = true;
    void isBotFloatOpen()
      .then((open) => {
        if (alive) setBotFloatOpen(Boolean(open));
      })
      .catch(() => {});
    const unlistenVis = listen<boolean>("codev:bot-float-visibility", (event) => {
      setBotFloatOpen(Boolean(event.payload));
    });
    const unlistenSettings = listen("codev:open-bot-settings", () => {
      setSettingsEvolutionTab("bot");
      setSettings("evolution");
    });
    return () => {
      alive = false;
      void unlistenVis.then((fn) => fn());
      void unlistenSettings.then((fn) => fn());
    };
  }, [mobile]);
  useEffect(() => {
    if (!botConfig.enabled) {
      setBotMode(false);
      if (isTauri() && botFloatOpen) {
        void closeBotFloatWindow().catch(() => {});
      }
    }
  }, [botConfig.enabled, botFloatOpen]);
  useEffect(() => {
    if (state.workspaces.length === 0) return;
    syncWorkspaceTitles(state.workspaces);
  }, [state.workspaces, syncWorkspaceTitles]);
  const [creating, setCreating] = useState(false);
  const [welcomeDismissed, setWelcomeDismissed] = useState(
    () => readNullableString(STORAGE_KEYS.agentWelcomeDismissed) === "1",
  );
  const [renamingSlot, setRenamingSlot] = useState<string | null>(null);
  const [slotTitle, setSlotTitle] = useState("");
  const [width, setWidth] = useState(800);
  const [maximized, setMaximized] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const drag = useRef<{
    pointer: number;
    from: number;
    x: number;
    y: number;
    moving: boolean;
    target: HTMLButtonElement;
  } | null>(null);
  const suppress = useRef(false);
  const rootsKey = workspaceRoots.join("\n");
  const report = useAgentStore.getState().report;
  const projectRequest = useAgentProjectRequest((s) => s.request);
  const handledRequest = useRef<number | null>(null);
  const initializedWorkspace = useRef(false);
  useEffect(() => {
    if (!projectRequest || mobile || !active) return;
    if (handledRequest.current === projectRequest.id) return;
    handledRequest.current = projectRequest.id;
    setSidebar(true);
    finishAgentProjectRequest(projectRequest.id);
  }, [projectRequest, mobile, active]);
  useEffect(() => {
    if (mobile) return;
    const timer = setTimeout(() => {
      writeString(STORAGE_KEYS.agentSidebarWidth, String(sidebarWidth));
    }, 180);
    return () => clearTimeout(timer);
  }, [sidebarWidth, mobile]);
  useEffect(() => {
    if (!isTauri()) return;
    void state.initDesktop().catch(() => {});
  }, [state.initDesktop]);
  useNativeAgentDrop(isTauri() && active);
  useEffect(() => {
    if (
      !isTauri() ||
      mobile ||
      initializedWorkspace.current ||
      state.connection !== "connected" ||
      !rootsKey
    )
      return;
    const key = (value: string) =>
      value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
    const root = key(rootsKey.split(String.fromCharCode(10))[0] ?? "");
    const match = state.workspaces.find(
      (workspace) => !isChatWorkspace(workspace) && key(workspace.cwd) === root,
    );
    if (match) {
      initializedWorkspace.current = true;
      state.setWorkspace(match.id);
    }
  }, [
    mobile,
    state.connection,
    state.workspaces,
    rootsKey,
    state.setWorkspace,
  ]);
  const finishDrag = useCallback(() => {
    const current = drag.current;
    drag.current = null;
    setHover(null);
    if (current?.target.hasPointerCapture(current.pointer))
      current.target.releasePointerCapture(current.pointer);
  }, []);
  useEffect(() => {
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        finishDrag();
        setMaximized(null);
      }
    };
    window.addEventListener("keydown", onEscape);
    return () => {
      window.removeEventListener("keydown", onEscape);
      finishDrag();
    };
  }, [finishDrag]);
  const startDrag = (
    event: ReactPointerEvent<HTMLButtonElement>,
    from: number,
  ) => {
    if (
      mobile ||
      state.slots.length < 2 ||
      maximized !== null ||
      event.button !== 0
    )
      return;
    suppress.current = false;
    drag.current = {
      pointer: event.pointerId,
      from,
      x: event.clientX,
      y: event.clientY,
      moving: false,
      target: event.currentTarget,
    };
  };
  const moveDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    if (
      !current.moving &&
      Math.hypot(event.clientX - current.x, event.clientY - current.y) < 6
    )
      return;
    if (!current.moving) {
      current.moving = true;
      suppress.current = true;
      current.target.setPointerCapture(event.pointerId);
    }
    const target = document
      .elementFromPoint(event.clientX, event.clientY)
      ?.closest<HTMLElement>("[data-agent-viewport-index]");
    setHover(target ? Number(target.dataset.agentViewportIndex) : null);
  };
  const endDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const current = drag.current;
    if (current?.moving) {
      const target = document
        .elementFromPoint(event.clientX, event.clientY)
        ?.closest<HTMLElement>("[data-agent-viewport-index]");
      const to = target ? Number(target.dataset.agentViewportIndex) : -1;
      const slots = [...useAgentStore.getState().slots];
      if (to >= 0 && to < slots.length && to !== current.from) {
        [slots[current.from], slots[to]] = [slots[to], slots[current.from]];
        state.setSlots(slots);
      }
    }
    finishDrag();
  };
  const addDirectory = async () => {
    if (onRequestDirectory) return onRequestDirectory();
    if (mobile) {
      const raw = window.prompt("输入宿主机工作区完整路径（例如 D:\\projects\\my-app 或 /home/user/repo）：");
      const cwd = raw?.trim();
      if (cwd) {
        await state.addWorkspace(cwd);
        onAddWorkspaceRoot?.(cwd);
      }
      return;
    }
    const { open } = await import("@tauri-apps/plugin-dialog");
    const cwd = await open({
      directory: true,
      multiple: false,
      title: "选择 Agent 工作目录",
    });
    if (typeof cwd === "string") {
      await state.addWorkspace(cwd);
      onAddWorkspaceRoot?.(cwd);
    }
  };
  const create = async () => {
    setCreating(true);
    try {
      await state.createSession();
    } catch (e) {
      report(e);
    } finally {
      setCreating(false);
    }
  };
  const columns =
    mobile || state.slots.length === 1
      ? 1
      : width >= 1200
        ? Math.min(3, state.slots.length)
        : state.slots.length > 4
          ? 3
          : 2;
  const items = useMemo(
    () => [
      ...state.opened,
      ...state.slots
        .map((id, index) => (id ? null : `empty:${index}`))
        .filter((id): id is string => !!id),
    ],
    [state.opened, state.slots],
  );
  const positions = items.map((id) => {
    const index = id.startsWith("empty:")
      ? Number(id.slice(6))
      : state.slots.indexOf(id);
    return index < 0 || (maximized !== null && index !== maximized)
      ? null
      : maximized !== null
        ? { row: 0, column: 0 }
        : { row: Math.floor(index / columns), column: index % columns };
  });
  const current = state.selected ? state.views[state.selected] : undefined;
  const currentSummary = state.selected
    ? state.sessions[state.selected]
    : undefined;
  const activeWorkspace =
    (current?.workspaceId ?? currentSummary?.workspaceId)
      ? state.workspaces.find(
          (w) => w.id === (current?.workspaceId ?? currentSummary?.workspaceId),
        )
      : undefined;
  return (
    <section
      className={`agent-pane ${mobile ? "agent-mobile" : ""}`}
      aria-label="统一 Agent 工作区"
      onKeyDown={(event) => {
        if (
          (event.ctrlKey || event.metaKey) &&
          event.key.toLowerCase() === "f" &&
          state.selected
        ) {
          event.preventDefault();
          event.stopPropagation();
          const input = event.currentTarget.querySelector<HTMLInputElement>(
            'input[aria-label="搜索当前对话"]',
          );
          if (input) {
            input.focus();
            input.select();
          }
          setSearchOpen(true);
        }
      }}
    >
      <header className="agent-header">
        <Button
          variant="ghost"
          size="icon-sm"
          title="搜索当前线程"
          aria-label="搜索当前线程"
          aria-pressed={searchOpen}
          disabled={!state.selected}
          onClick={() => setSearchOpen((open) => !open)}
        >
          <HugeiconsIcon icon={Search01Icon} size={15} />
        </Button>
        <div className="agent-header-current">
          {(() => {
            const activeChatMode = isChatWorkspace(activeWorkspace);
            const scopeLabel = activeChatMode ? "聊天" : activeWorkspace?.title;
            const titleName =
              current?.title ??
              currentSummary?.title ??
              scopeLabel ??
              "Agent 工作区";
            const tooltip = activeChatMode
              ? `${titleName} (聊天)`
              : `${titleName}${state.selected && activeWorkspace ? ` (${activeWorkspace.cwd})` : ""}`;
            return (
              <span className="agent-header-title" title={tooltip}>
                {titleName}
                {state.selected && scopeLabel ? ` (${scopeLabel})` : ""}
              </span>
            );
          })()}
        </div>
        {!isTauri() && (
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-1.5 text-[11px]"
            title="断开此设备的配对会话"
            aria-label="退出设备连接"
            onClick={() =>
              window.dispatchEvent(new Event("codev:agent-logout"))
            }
          >
            退出配对
          </Button>
        )}
        {!mobile && (
          <Button
            variant="ghost"
            size="icon-sm"
            title={state.slots.length > 1 ? "退出多视口" : "多视口"}
            aria-label={state.slots.length > 1 ? "退出多视口" : "多视口"}
            aria-pressed={state.slots.length > 1}
            onClick={() => {
              const currentSlot = state.slots[state.activeViewport] ?? null;
              state.setSlots(
                state.slots.length > 1 ? [currentSlot] : [state.selected, null],
              );
              setMaximized(null);
            }}
          >
            <HugeiconsIcon icon={GridViewIcon} size={16} />
          </Button>
        )}
        {!mobile && state.slots.length > 1 && (
          <ViewportCount
            count={state.slots.length}
            onMinus={() => {
              if (state.slots.length > 1) {
                const next = state.slots.slice(0, -1);
                state.setSlots(next);
                if (next.length === 1) state.focusViewport(0);
                setMaximized(null);
              }
            }}
            onPlus={() => {
              if (state.slots.length < 6) {
                state.setSlots([...state.slots, null]);
              }
            }}
            minusLabel="减少视口"
            plusLabel="增加视口"
          />
        )}
        {!mobile && (
          <Button
            variant="ghost"
            size="icon-sm"
            title="用量统计"
            aria-label="用量统计"
            onClick={() => setUsage(true)}
          >
            <HugeiconsIcon icon={Analytics01Icon} size={16} />
          </Button>
        )}
        {isTauri() && (
          <Button
            variant="ghost"
            size="icon-sm"
            title="代理命令、环境诊断、语音、远程连接与浏览器设置"
            aria-label="代理与手机设置"
            onClick={() => setSettings("pi")}
          >
            <HugeiconsIcon icon={Settings01Icon} size={16} />
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          title="会话侧栏"
          aria-label="会话侧栏"
          onClick={() => setSidebar(!sidebar)}
        >
          <HugeiconsIcon icon={SidebarRight01Icon} size={16} />
        </Button>
      </header>
      {!mobile && <UsageDialog open={usage} onClose={() => setUsage(false)} />}
      {!mobile && !welcomeDismissed && (
        <div className="agent-welcome-tip" role="note">
          <span>
            提示：在项目上选择代理即可新建会话。输入框支持拖放图片/文件与{" "}
            <code>Ctrl+F</code> 搜索。
          </span>
          <button
            type="button"
            onClick={() => {
              setWelcomeDismissed(true);
              writeString(STORAGE_KEYS.agentWelcomeDismissed, "1");
            }}
          >
            知道了
          </button>
        </div>
      )}
      <div
        className={`agent-body ${dockSide === "left" ? "is-dock-left" : ""}`}
      >
        <main className="agent-main relative">
          {!mobile && botMode && botConfig.enabled ? (
            <BotWorkspaceView
              mode="in-app"
              onClose={() => setBotMode(false)}
              onPopOutFloat={() => {
                void openBotFloatWindow(activeBotEntrySize)
                  .then(() => {
                    setBotFloatOpen(true);
                    setBotMode(false);
                  })
                  .catch(report);
              }}
              onOpenSettings={() => {
                setSettingsEvolutionTab("bot");
                setSettings("evolution");
              }}
              onOpenFile={onOpenFile}
              onJumpToSession={(sessionId) => {
                setBotMode(false);
                void useAgentStore.getState().select(sessionId).catch(report);
              }}
            />
          ) : !state.selected &&
          !state.slots.some(Boolean) &&
          state.slots.length === 1 ? (
            <div className="agent-empty">
              <h2>从一个任务开始</h2>
              <p>选择工作目录和代理，在统一工作区中创建或恢复会话。</p>
              {!mobile && (
                <div className="flex flex-wrap justify-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void addDirectory().catch(report)}
                  >
                    选择工作目录
                  </Button>
                </div>
              )}
            </div>
          ) : (
            <ResizableViewportGrid
              columns={maximized !== null ? 1 : columns}
              rows={
                maximized !== null ? 1 : Math.ceil(state.slots.length / columns)
              }
              positions={positions}
              onWidthChange={setWidth}
              className="agent-grid"
            >
              {items.map((id) => {
                const index = id.startsWith("empty:")
                  ? Number(id.slice(6))
                  : state.slots.indexOf(id);
                const summary = state.sessions[id];
                const liveSummary = state.views[id] ?? summary;
                const slotBusy =
                  isBusy(liveSummary) || (state.inflightPrompts[id] ?? 0) > 0;
                const slotWaiting = !!state.views[id]?.pendingRequests?.length;
                const slotTitleText =
                  liveSummary?.title ?? summary?.title ?? "";
                return (
                  <div
                    key={id}
                    data-agent-viewport-index={index >= 0 ? index : undefined}
                    data-agent-session-id={summary?.id}
                    className={`agent-viewport ${state.slots.length > 1 ? "is-multi" : ""} ${!summary && state.slots.length > 1 ? "is-empty" : ""} ${state.activeViewport === index && state.slots.length > 1 ? "is-active" : ""} ${hover === index ? "is-drop-target" : ""}`}
                    inert={
                      index < 0 || (maximized !== null && index !== maximized)
                    }
                    onPointerDownCapture={() => {
                      if (summary && !suppress.current && state.selected !== id)
                        focusAgentSession(id);
                    }}
                    onFocusCapture={() => {
                      if (summary && state.selected !== id)
                        focusAgentSession(id);
                    }}
                  >
                    {liveSummary && state.slots.length > 1 && (
                      <div
                        className={`agent-viewport-heading ${state.selected === id ? "is-active" : ""}`}
                      >
                        {renamingSlot === id ? (
                          <form
                            className="flex min-w-0 flex-1"
                            onSubmit={(e) => {
                              e.preventDefault();
                              e.currentTarget.querySelector("input")?.blur();
                            }}
                          >
                            <Input
                              autoFocus
                              className="h-5 text-[11px]!"
                              value={slotTitle}
                              onChange={(e) => setSlotTitle(e.target.value)}
                              onBlur={() => {
                                const title = slotTitle.trim();
                                setRenamingSlot(null);
                                if (title && title !== summary.title)
                                  void state
                                    .command("session.rename", { title }, id)
                                    .catch(report);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Escape") setRenamingSlot(null);
                              }}
                            />
                          </form>
                        ) : (
                          <button
                            type="button"
                            className={`agent-viewport-title ${slotWaiting ? "is-waiting" : slotBusy ? "is-running" : ""}`}
                            onPointerDown={(e) => startDrag(e, index)}
                            onPointerMove={moveDrag}
                            onPointerUp={endDrag}
                            onPointerCancel={finishDrag}
                            onLostPointerCapture={() => {
                              if (drag.current) finishDrag();
                            }}
                            onDoubleClick={() => {
                              setRenamingSlot(id);
                              setSlotTitle(slotTitleText);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "F2") {
                                e.preventDefault();
                                setRenamingSlot(id);
                                setSlotTitle(slotTitleText);
                              }
                            }}
                            onClick={() => {
                              if (!suppress.current) focusAgentSession(id);
                              suppress.current = false;
                            }}
                            title={`${slotTitleText}${slotWaiting ? " · 等待确认" : slotBusy ? " · 运行中" : ""}（双击或 F2 重命名，拖动标题交换格子）`}
                          >
                            <span className="agent-viewport-pill">
                              <span className="agent-viewport-pill-name">
                                {slotTitleText}
                              </span>
                              {(() => {
                                const ws = state.workspaces.find(
                                  (workspace) =>
                                    workspace.id === liveSummary.workspaceId,
                                );
                                const wsTitle = isChatWorkspace(ws)
                                  ? "聊天"
                                  : ws?.title;
                                return wsTitle ? (
                                  <span className="agent-viewport-pill-ws">
                                    ({wsTitle})
                                  </span>
                                ) : null;
                              })()}
                            </span>
                          </button>
                        )}
                        {!mobile && state.slots.length > 1 && (
                          <button
                            type="button"
                            title={
                              maximized === index ? "还原视口" : "最大化视口"
                            }
                            onClick={() =>
                              setMaximized(maximized === index ? null : index)
                            }
                          >
                            <HugeiconsIcon
                              icon={
                                maximized === index
                                  ? Minimize01Icon
                                  : Maximize01Icon
                              }
                              size={12}
                            />
                          </button>
                        )}
                        <ViewportSlotActions
                          closeDisabled={state.slots.length <= 1}
                          onClear={() => {
                            const next = [...state.slots];
                            next[index] = null;
                            state.setSlots(next);
                            setMaximized(null);
                          }}
                          onClose={() => {
                            const next = state.slots.filter(
                              (_, i) => i !== index,
                            );
                            state.setSlots(next);
                            if (next.length === 1) state.focusViewport(0);
                            setMaximized(null);
                          }}
                        />
                      </div>
                    )}
                    {summary ? (
                      <Conversation
                        id={id}
                        searchOpen={searchOpen && state.selected === id}
                        onCloseSearch={() => setSearchOpen(false)}
                        onOpenFile={onOpenFile}
                        onOpenDiff={onOpenDiff}
                        onFork={(entryId) => {
                          void state
                            .command<SessionView>(
                              "session.fork",
                              { entryId },
                              id,
                            )
                            .then((view) => {
                              useAgentStore.setState((current) => ({
                                sessions: {
                                  ...current.sessions,
                                  [view.id]: view,
                                },
                                views: { ...current.views, [view.id]: view },
                              }));
                              notifyAgent(`已分叉：${view.title}`, "info");
                            })
                            .catch(report);
                        }}
                      />
                    ) : state.slots.length > 1 ? (
                      <>
                        <div className="agent-viewport-heading">
                          <button
                            type="button"
                            className="agent-viewport-title"
                            onPointerDown={(event) => startDrag(event, index)}
                            onPointerMove={moveDrag}
                            onPointerUp={endDrag}
                            onPointerCancel={finishDrag}
                            onLostPointerCapture={() => {
                              if (drag.current) finishDrag();
                            }}
                            onClick={() => {
                              if (!suppress.current) state.focusViewport(index);
                              suppress.current = false;
                            }}
                          >
                            视口 {index + 1}
                          </button>
                          <button
                            type="button"
                            title={
                              maximized === index ? "还原视口" : "最大化视口"
                            }
                            aria-label={
                              maximized === index ? "还原视口" : "最大化视口"
                            }
                            onClick={() =>
                              setMaximized(maximized === index ? null : index)
                            }
                          >
                            <HugeiconsIcon
                              icon={
                                maximized === index
                                  ? Minimize01Icon
                                  : Maximize01Icon
                              }
                              size={12}
                            />
                          </button>
                          <ViewportSlotActions
                            onClear={() => {}}
                            onClose={() => {
                              const next = state.slots.filter(
                                (_, i) => i !== index,
                              );
                              state.setSlots(next);
                              if (next.length === 1) state.focusViewport(0);
                              setMaximized(null);
                            }}
                          />
                        </div>
                        <button
                          type="button"
                          className="agent-empty agent-empty-viewport"
                          onClick={() => state.focusViewport(index)}
                        >
                          从右侧拖入线程
                          <br />
                          或点击此处后在侧栏选择
                        </button>
                      </>
                    ) : (
                      <div className="agent-empty">
                        <p>{mobile ? "欢迎使用手机端 Agent" : "空视口"}</p>
                        <p>
                          {mobile
                            ? "从会话列表选择一个已有对话，或按当前工作区新建任务。"
                            : "从右侧选择会话，或拖动已有视口标题交换内容。"}
                        </p>
                        <div className="flex flex-wrap justify-center gap-2">
                          {mobile && (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => setSidebar(true)}
                            >
                              打开会话列表
                            </Button>
                          )}
                          {mobile && (
                            <Button
                              variant={
                                state.workspaceId ? "outline" : "default"
                              }
                              size="sm"
                              disabled={
                                creating || state.connection !== "connected"
                              }
                              onClick={() => {
                                setCreating(true);
                                void state
                                  .createChatSession()
                                  .catch(report)
                                  .finally(() => setCreating(false));
                              }}
                            >
                              新建聊天
                            </Button>
                          )}
                          {mobile && state.workspaceId && (
                            <Button
                              size="sm"
                              disabled={
                                creating || state.connection !== "connected"
                              }
                              onClick={() => void create()}
                            >
                              新建会话
                            </Button>
                          )}
                          {state.slots.length > 1 && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => {
                                state.setSlots(
                                  state.slots.filter((_, i) => i !== index),
                                );
                                setMaximized(null);
                              }}
                            >
                              关闭空视口
                            </Button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </ResizableViewportGrid>
          )}
          {!mobile &&
            !botMode &&
            botConfig.enabled &&
            botConfig.orbVisible &&
            !botFloatOpen && (
              <BotOrb
                mode="in-app"
                mood={botMood}
                needsYouCount={botNeedsYou}
                orbSize={botConfig.orbSize}
                petSize={botConfig.petSize}
                idleOpacity={botConfig.idleOpacity}
                appearanceId={botConfig.appearanceId}
                appearancePacks={appearancePacks}
                position={orbPosition}
                onPositionChange={setOrbPosition}
                onResetPosition={resetOrbPosition}
                onPopOutFloat={() => {
                  void openBotFloatWindow(activeBotEntrySize)
                    .then(() => setBotFloatOpen(true))
                    .catch(report);
                }}
                onHideOrb={() => updateBotConfig({ orbVisible: false })}
                onOpenSettings={() => {
                  setSettingsEvolutionTab("bot");
                  setSettings("evolution");
                }}
                onSelectAppearance={(appearanceId) =>
                  updateBotConfig({ appearanceId })
                }
                onOpen={() => setBotMode(true)}
              />
            )}
        </main>
        {sidebar && (
          <>
            {!mobile && (
              <button
                type="button"
                className="agent-sidebar-resize"
                aria-label="调整会话侧栏宽度"
                onDoubleClick={() => {
                  setSidebarWidth(236);
                  writeString(STORAGE_KEYS.agentSidebarWidth, "236");
                }}
                onPointerDown={(event) => {
                  event.preventDefault();
                  const start = event.clientX;
                  const original = sidebarWidth;
                  const node = event.currentTarget;
                  node.setPointerCapture(event.pointerId);
                  const move = (e: PointerEvent) => {
                    const delta =
                      dockSide === "left"
                        ? e.clientX - start
                        : start - e.clientX;
                    setSidebarWidth(
                      Math.max(180, Math.min(420, original + delta)),
                    );
                  };
                  const end = () => {
                    node.removeEventListener("pointermove", move);
                    node.removeEventListener("pointerup", end);
                    node.removeEventListener("pointercancel", end);
                  };
                  node.addEventListener("pointermove", move);
                  node.addEventListener("pointerup", end, { once: true });
                  node.addEventListener("pointercancel", end, { once: true });
                }}
              />
            )}
            <div
              className="agent-sidebar-container"
              style={mobile ? undefined : { width: sidebarWidth }}
            >
              <AgentSidebar
                onPiRustSettings={() => setSettings("pi-rust")}
                onAdd={() => void addDirectory().catch(report)}
                onSelect={mobile ? () => setSidebar(false) : undefined}
                onViewportHover={state.slots.length > 1 ? setHover : undefined}
                workspaceRoots={workspaceRoots}
                onAddWorkspaceRoot={!mobile ? onAddWorkspaceRoot : undefined}
                onOpenTerminal={onOpenTerminal}
                onOpenGit={onOpenGit}
              />
            </div>
          </>
        )}
      </div>
      {!mobile && settings && (
        <AgentSettings
          open
          initialPanel={settings}
          initialEvolutionTab={settingsEvolutionTab}
          botFloatOpen={botFloatOpen}
          onClose={() => {
            setSettings(null);
            setSettingsEvolutionTab("remote");
          }}
        />
      )}
    </section>
  );
}
