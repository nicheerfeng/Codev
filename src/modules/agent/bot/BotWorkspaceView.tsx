import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import BubbleChatIcon from "@hugeicons/core-free-icons/BubbleChatIcon";
import ClipboardListIcon from "@hugeicons/core-free-icons/ClipboardListIcon";
import EyeOffIcon from "@hugeicons/core-free-icons/EyeOffIcon";
import InboxIcon from "@hugeicons/core-free-icons/InboxIcon";
import MinimizeScreenIcon from "@hugeicons/core-free-icons/MinimizeScreenIcon";
import PinIcon from "@hugeicons/core-free-icons/PinIcon";
import Settings01Icon from "@hugeicons/core-free-icons/Settings01Icon";
import SidebarLeft01Icon from "@hugeicons/core-free-icons/SidebarLeft01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { BotAvatar } from "./BotAvatar";
import { BotBlackboardPanel } from "./BotBlackboardPanel";
import { BotChatPanel } from "./BotChatPanel";
import { BotInboxPanel } from "./BotInboxPanel";
import type { BotBinding } from "./types";
import {
  CHIEF_BOT_ID,
  countNeedsYou,
  subscribeBotStorageSync,
  useBotPrototypeStore,
} from "./store";
import "./bot.css";

const SIDEBAR_STORAGE_KEY = "codev.bot.sidebar.v1";
const SIDEBAR_DEFAULT_WIDTH = 196;
const SIDEBAR_MIN_WIDTH = 140;
const SIDEBAR_MAX_WIDTH = 300;
const SIDEBAR_COLLAPSED_WIDTH = 48;
const SIDEBAR_COLLAPSE_THRESHOLD = 104;

interface SidebarLayout {
  collapsed: boolean;
  width: number;
}

export function resolveSidebarDrag(
  rawWidth: number,
  prevExpandedWidth: number,
): SidebarLayout {
  if (!Number.isFinite(rawWidth) || rawWidth < SIDEBAR_COLLAPSE_THRESHOLD) {
    return { collapsed: true, width: prevExpandedWidth };
  }
  return {
    collapsed: false,
    width: Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, Math.round(rawWidth))),
  };
}

function readSidebarLayout(): SidebarLayout {
  try {
    const raw = window.localStorage.getItem(SIDEBAR_STORAGE_KEY);
    if (!raw) return { collapsed: false, width: SIDEBAR_DEFAULT_WIDTH };
    const parsed = JSON.parse(raw) as Partial<SidebarLayout>;
    const width =
      typeof parsed.width === "number" && Number.isFinite(parsed.width)
        ? Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, Math.round(parsed.width)))
        : SIDEBAR_DEFAULT_WIDTH;
    return { collapsed: Boolean(parsed.collapsed), width };
  } catch {
    return { collapsed: false, width: SIDEBAR_DEFAULT_WIDTH };
  }
}

function writeSidebarLayout(next: SidebarLayout) {
  try {
    window.localStorage.setItem(SIDEBAR_STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
}

interface BotWorkspaceViewProps {
  mode: "float-window" | "mobile";
  alwaysOnTop?: boolean;
  onToggleAlwaysOnTop?: (next: boolean) => void;
  onClose?: () => void;
  onHideOrb?: () => void;
  onOpenSettings?: () => void;
  onJumpToSession?: (sessionId: string) => void;
  onOpenFile?: (path: string) => void;
}

export function BotWorkspaceView({
  mode,
  alwaysOnTop = true,
  onToggleAlwaysOnTop,
  onClose,
  onHideOrb,
  onOpenSettings,
  onJumpToSession,
  onOpenFile,
}: BotWorkspaceViewProps) {
  const bots = useBotPrototypeStore((s) => s.bots);
  const inbox = useBotPrototypeStore((s) => s.inbox);
  const blackboard = useBotPrototypeStore((s) => s.blackboard);
  const activeBotId = useBotPrototypeStore((s) => s.activeBotId);
  const activeTab = useBotPrototypeStore((s) => s.activeTab);
  const setActiveBotId = useBotPrototypeStore((s) => s.setActiveBotId);
  const setActiveTab = useBotPrototypeStore((s) => s.setActiveTab);
  const refreshFromHost = useBotPrototypeStore((s) => s.refreshFromHost);
  const resetBotName = useBotPrototypeStore((s) => s.resetBotName);
  const ensureBotFiles = useBotPrototypeStore((s) => s.ensureBotFiles);

  const [sidebar, setSidebar] = useState<SidebarLayout>(readSidebarLayout);
  const [resizing, setResizing] = useState(false);
  const [renameTrigger, setRenameTrigger] = useState<{ botId: string; nonce: number } | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startWidth: number;
    prevExpandedWidth: number;
  } | null>(null);
  const latestSidebarRef = useRef(sidebar);
  latestSidebarRef.current = sidebar;

  const commitSidebar = (next: SidebarLayout) => {
    latestSidebarRef.current = next;
    setSidebar(next);
    writeSidebarLayout(next);
  };

  useEffect(() => {
    const unsub = subscribeBotStorageSync();
    void refreshFromHost();
    return unsub;
  }, [refreshFromHost]);

  const chief = bots[CHIEF_BOT_ID] ?? null;
  const projectBots = useMemo(
    () =>
      Object.values(bots)
        .filter((b) => b.role === "project")
        .sort((a, b) => a.displayName.localeCompare(b.displayName)),
    [bots],
  );
  const allBots = useMemo(
    () => [...(chief ? [chief] : []), ...projectBots],
    [chief, projectBots],
  );
  const activeBot = activeBotId ? bots[activeBotId] ?? null : chief;
  const needsYou = useMemo(() => countNeedsYou(inbox), [inbox]);
  const flaggedCount = useMemo(
    () => blackboard.filter((e) => e.status === "flagged").length,
    [blackboard],
  );

  // On mobile, prioritize Freedom Inbox automatically when items await human decision.
  useEffect(() => {
    if (mode === "mobile" && needsYou > 0) {
      setActiveTab("inbox");
    }
  }, [mode, needsYou, setActiveTab]);

  const handleResizeDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const cur = latestSidebarRef.current;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: cur.collapsed ? SIDEBAR_COLLAPSED_WIDTH : cur.width,
      prevExpandedWidth: cur.width,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    setResizing(true);
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";
  };

  const handleResizeMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.preventDefault();
    const next = resolveSidebarDrag(
      drag.startWidth + (event.clientX - drag.startX),
      drag.prevExpandedWidth,
    );
    latestSidebarRef.current = next;
    setSidebar(next);
  };

  const endResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setResizing(false);
    document.body.style.userSelect = "";
    document.body.style.cursor = "";
    writeSidebarLayout(latestSidebarRef.current);
  };

  const navItems = [
    { id: "chat" as const, icon: BubbleChatIcon, label: "对话", fullLabel: "对话与多 @", badge: 0 },
    { id: "inbox" as const, icon: InboxIcon, label: "信息箱", fullLabel: "Freedom 信息箱", badge: needsYou },
    { id: "board" as const, icon: ClipboardListIcon, label: "白板", fullLabel: "共享信息白板", badge: flaggedCount },
  ];

  if (mode === "mobile") {
    return (
      <div className="bot-workspace h-full" data-bot-workspace="mobile">
        <div className="flex shrink-0 items-center gap-1 border-b border-border bg-card px-2 py-1.5">
          {navItems.map(({ id, icon, label, badge }) => (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id)}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium ${
                activeTab === id ? "bg-accent text-foreground" : "text-muted-foreground"
              }`}
            >
              <HugeiconsIcon icon={icon} size={13} />
              <span>
                {label}
                {badge > 0 ? ` ${badge}` : ""}
              </span>
            </button>
          ))}
        </div>
        {activeTab === "chat" && allBots.length > 0 && (
          <div className="flex shrink-0 gap-1.5 overflow-x-auto border-b border-border/60 bg-card/40 px-2 py-1.5">
            {allBots.map((bot) => (
              <button
                key={bot.id}
                type="button"
                onClick={() => setActiveBotId(bot.id)}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] ${
                  activeBot?.id === bot.id
                    ? "border-primary/60 bg-accent text-foreground"
                    : "border-border/70 text-muted-foreground"
                }`}
              >
                <BotAvatar avatar={bot.avatar} size={14} />
                <span>{bot.displayName}</span>
              </button>
            ))}
          </div>
        )}
        <section className="bot-ws-main">
          {activeTab === "chat" && (
            <BotChatPanel
              activeBot={activeBot}
              allBots={allBots}
              showAvatar
              onJumpToSession={onJumpToSession}
              onOpenFile={onOpenFile}
            />
          )}
          {activeTab === "inbox" && <BotInboxPanel />}
          {activeTab === "board" && <BotBlackboardPanel activeBot={activeBot} />}
        </section>
      </div>
    );
  }

  const collapsed = sidebar.collapsed;
  const sidebarWidth = collapsed ? SIDEBAR_COLLAPSED_WIDTH : sidebar.width;

  return (
    <div
      className={`bot-workspace ${mode === "float-window" ? "is-float" : ""}`}
      data-bot-workspace={mode}
    >
      <header
        className="bot-ws-header"
        {...(mode === "float-window" ? { "data-tauri-drag-region": "" } : {})}
      >
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={collapsed ? "展开侧边栏" : "折叠侧边栏"}
          title={collapsed ? "展开侧边栏" : "折叠侧边栏（也可左拖边框）"}
          onClick={() => commitSidebar({ ...sidebar, collapsed: !collapsed })}
        >
          <HugeiconsIcon icon={SidebarLeft01Icon} size={15} />
        </Button>
        <div
          className="min-w-0 flex-1 truncate pl-0.5 text-[12.5px] font-medium"
          title="Bot Home"
          {...(mode === "float-window" ? { "data-tauri-drag-region": "" } : {})}
        >
          Bot Home
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {onToggleAlwaysOnTop && (
            <Button
              variant={alwaysOnTop ? "secondary" : "ghost"}
              size="icon-xs"
              aria-pressed={alwaysOnTop}
              aria-label={alwaysOnTop ? "取消始终置顶" : "始终置顶"}
              title={alwaysOnTop ? "已置顶（点击取消）" : "始终置顶"}
              className={alwaysOnTop ? "text-primary" : "text-muted-foreground"}
              onClick={() => onToggleAlwaysOnTop(!alwaysOnTop)}
            >
              <HugeiconsIcon icon={PinIcon} size={14} />
            </Button>
          )}
          {onOpenSettings && (
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Bot 管家设置"
              title="设置"
              className="text-muted-foreground"
              onClick={onOpenSettings}
            >
              <HugeiconsIcon icon={Settings01Icon} size={14} />
            </Button>
          )}
          {onClose && (
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="收起为悬浮球"
              title="收起为悬浮球"
              className="text-muted-foreground"
              onClick={onClose}
            >
              <HugeiconsIcon icon={MinimizeScreenIcon} size={14} />
            </Button>
          )}
          {onHideOrb && (
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="隐藏悬浮入口"
              title="隐藏悬浮入口"
              className="text-muted-foreground"
              onClick={onHideOrb}
            >
              <HugeiconsIcon icon={EyeOffIcon} size={14} />
            </Button>
          )}
        </div>
      </header>

      <div className="bot-ws-body">
        <aside
          className={`bot-ws-sidebar ${resizing ? "is-resizing" : ""}`}
          style={{ width: sidebarWidth }}
          data-sidebar-collapsed={collapsed ? "true" : "false"}
        >
          <div className={`reader-scrollbar min-h-0 flex-1 space-y-2.5 overflow-x-hidden overflow-y-auto ${collapsed ? "p-1.5" : "p-2"}`}>
            <div>
              {!collapsed && (
                <div className="mb-1 px-2 text-[10px] font-medium text-muted-foreground">
                  总管家
                </div>
              )}
              {(() => {
                const wrapBotMenu = (bot: BotBinding | null, trigger: ReactNode) => {
                  if (!bot) return trigger;
                  const openDoc = async (which: "soul" | "memory") => {
                    if (!onOpenFile) return;
                    try {
                      const files = await ensureBotFiles(bot.id);
                      onOpenFile(which === "soul" ? files.soulPath : files.memoryPath);
                    } catch (err) {
                      toast.error(err instanceof Error ? err.message : String(err));
                    }
                  };
                  return (
                    <ContextMenu>
                      <ContextMenuTrigger asChild>{trigger}</ContextMenuTrigger>
                      <ContextMenuContent>
                        <ContextMenuItem
                          onSelect={() => {
                            setActiveBotId(bot.id);
                            setActiveTab("chat");
                            setRenameTrigger({ botId: bot.id, nonce: Date.now() });
                          }}
                        >
                          重命名
                        </ContextMenuItem>
                        {bot.customName && (
                          <ContextMenuItem
                            onSelect={() => {
                              void resetBotName(bot.id).catch((err) =>
                                toast.error(String(err)),
                              );
                            }}
                          >
                            恢复默认名称
                          </ContextMenuItem>
                        )}
                        {(onJumpToSession || onOpenFile) && <ContextMenuSeparator />}
                        {onJumpToSession && (
                          <ContextMenuItem onSelect={() => onJumpToSession(bot.sessionId)}>
                            打开原线程
                          </ContextMenuItem>
                        )}
                        {onOpenFile && (
                          <>
                            <ContextMenuItem onSelect={() => void openDoc("soul")}>
                              打开 SOUL.md
                            </ContextMenuItem>
                            <ContextMenuItem onSelect={() => void openDoc("memory")}>
                              打开 MEMORY.md
                            </ContextMenuItem>
                          </>
                        )}
                      </ContextMenuContent>
                    </ContextMenu>
                  );
                };

                return wrapBotMenu(
                  chief,
                  <button
                    type="button"
                    title={chief?.displayName ?? "总管家（未绑定）"}
                    className={`bot-ws-nav-item ${collapsed ? "is-collapsed" : ""} ${
                      activeTab === "chat" && (activeBotId === CHIEF_BOT_ID || !activeBot)
                        ? "is-active"
                        : ""
                    }`}
                    onClick={() => {
                      setActiveBotId(CHIEF_BOT_ID);
                      setActiveTab("chat");
                    }}
                  >
                    <BotAvatar avatar={chief?.avatar ?? "orbit"} size={18} />
                    {!collapsed && (
                      <span className="min-w-0 flex-1 truncate">
                        {chief?.displayName ?? "未绑定"}
                      </span>
                    )}
                    {needsYou > 0 && (
                      <span
                        className={
                          collapsed
                            ? "bot-ws-corner-badge"
                            : "rounded-full bg-amber-500/20 px-1.5 text-[9px] font-semibold leading-4 text-amber-600 dark:text-amber-300"
                        }
                      >
                        {needsYou > 99 ? "99+" : needsYou}
                      </span>
                    )}
                  </button>,
                );
              })()}
            </div>

            <div>
              {!collapsed && (
                <div className="mb-1 px-2 text-[10px] font-medium text-muted-foreground">
                  项目 ({projectBots.length})
                </div>
              )}
              {projectBots.length > 0 ? (
                <div className="space-y-0.5">
                  {projectBots.map((bot) => (
                    <ContextMenu key={bot.id}>
                      <ContextMenuTrigger asChild>
                        <button
                          type="button"
                          title={bot.displayName}
                          className={`bot-ws-nav-item ${collapsed ? "is-collapsed" : ""} ${
                            activeTab === "chat" && activeBotId === bot.id
                              ? "is-active"
                              : ""
                          }`}
                          onClick={() => {
                            setActiveBotId(bot.id);
                            setActiveTab("chat");
                          }}
                        >
                          <BotAvatar avatar={bot.avatar} size={18} />
                          {!collapsed && (
                            <span className="min-w-0 flex-1 truncate">
                              {bot.displayName}
                            </span>
                          )}
                        </button>
                      </ContextMenuTrigger>
                      <ContextMenuContent>
                        <ContextMenuItem
                          onSelect={() => {
                            setActiveBotId(bot.id);
                            setActiveTab("chat");
                            setRenameTrigger({ botId: bot.id, nonce: Date.now() });
                          }}
                        >
                          重命名
                        </ContextMenuItem>
                        {bot.customName && (
                          <ContextMenuItem
                            onSelect={() => {
                              void resetBotName(bot.id).catch((err) =>
                                toast.error(String(err)),
                              );
                            }}
                          >
                            恢复默认名称
                          </ContextMenuItem>
                        )}
                        {(onJumpToSession || onOpenFile) && <ContextMenuSeparator />}
                        {onJumpToSession && (
                          <ContextMenuItem onSelect={() => onJumpToSession(bot.sessionId)}>
                            打开原线程
                          </ContextMenuItem>
                        )}
                        {onOpenFile && (
                          <>
                            <ContextMenuItem
                              onSelect={() => {
                                void ensureBotFiles(bot.id)
                                  .then((files) => onOpenFile(files.soulPath))
                                  .catch((err) =>
                                    toast.error(
                                      err instanceof Error ? err.message : String(err),
                                    ),
                                  );
                              }}
                            >
                              打开 SOUL.md
                            </ContextMenuItem>
                            <ContextMenuItem
                              onSelect={() => {
                                void ensureBotFiles(bot.id)
                                  .then((files) => onOpenFile(files.memoryPath))
                                  .catch((err) =>
                                    toast.error(
                                      err instanceof Error ? err.message : String(err),
                                    ),
                                  );
                              }}
                            >
                              打开 MEMORY.md
                            </ContextMenuItem>
                          </>
                        )}
                      </ContextMenuContent>
                    </ContextMenu>
                  ))}
                </div>
              ) : !collapsed ? (
                <p className="px-2 py-1 text-[10.5px] leading-relaxed text-muted-foreground">
                  右键项目线程绑定 Bot
                </p>
              ) : null}
            </div>
          </div>

          <nav className={`space-y-0.5 border-t border-border ${collapsed ? "p-1.5" : "p-2"}`}>
            {navItems
              .filter((item) => item.id !== "chat")
              .map(({ id, icon, label, fullLabel, badge }) => (
              <button
                key={id}
                type="button"
                title={fullLabel}
                aria-label={fullLabel}
                className={`bot-ws-nav-item ${collapsed ? "is-collapsed" : ""} ${
                  activeTab === id ? "is-active" : ""
                }`}
                onClick={() => setActiveTab(id)}
              >
                <HugeiconsIcon icon={icon} size={15} className="shrink-0" />
                {!collapsed && <span className="min-w-0 flex-1 truncate">{label}</span>}
                {badge > 0 && (
                  <span
                    className={
                      collapsed
                        ? "bot-ws-corner-badge"
                        : "rounded-full bg-amber-500/20 px-1.5 text-[10px] font-semibold text-amber-600 dark:text-amber-300"
                    }
                  >
                    {badge > 99 ? "99+" : badge}
                  </span>
                )}
              </button>
            ))}
          </nav>

          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="调整侧边栏宽度"
            aria-valuemin={SIDEBAR_COLLAPSED_WIDTH}
            aria-valuemax={SIDEBAR_MAX_WIDTH}
            aria-valuenow={
              sidebar.collapsed ? SIDEBAR_COLLAPSED_WIDTH : sidebar.width
            }
            title="拖动调整宽度，左拖收起为图标栏，双击复位"
            className="bot-ws-resizer"
            onPointerDown={handleResizeDown}
            onPointerMove={handleResizeMove}
            onPointerUp={endResize}
            onPointerCancel={endResize}
            onDoubleClick={() =>
              commitSidebar({ collapsed: false, width: SIDEBAR_DEFAULT_WIDTH })
            }
          />
        </aside>

        <section className="bot-ws-main">
          {activeTab === "chat" && (
            <BotChatPanel
              activeBot={activeBot}
              allBots={allBots}
              showAvatar={false}
              renameTrigger={renameTrigger}
              onJumpToSession={onJumpToSession}
              onOpenFile={onOpenFile}
            />
          )}
          {activeTab === "inbox" && <BotInboxPanel />}
          {activeTab === "board" && <BotBlackboardPanel activeBot={activeBot} />}
        </section>
      </div>
    </div>
  );
}
