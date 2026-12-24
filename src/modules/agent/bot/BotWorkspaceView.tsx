import { useEffect, useMemo } from "react";
import { Button } from "@/components/ui/button";
import { isTauri } from "@/shared/ipc";
import { BotAvatar } from "./BotAvatar";
import {
  BotBlackboardPanel,
  BotChatPanel,
  BotInboxPanel,
} from "./BotPanels";
import {
  CHIEF_BOT_ID,
  countNeedsYou,
  subscribeBotStorageSync,
  useBotPrototypeStore,
} from "./store";
import "./bot.css";

interface BotWorkspaceViewProps {
  mode: "in-app" | "float-window";
  onClose: () => void;
  onPopOutFloat?: () => void;
  onDockBackToMain?: () => void;
  onCloseFloatWindow?: () => void;
  onOpenSettings?: () => void;
  onJumpToSession?: (sessionId: string) => void;
}

export function BotWorkspaceView({
  mode,
  onClose,
  onPopOutFloat,
  onDockBackToMain,
  onCloseFloatWindow,
  onOpenSettings,
  onJumpToSession,
}: BotWorkspaceViewProps) {
  const bots = useBotPrototypeStore((s) => s.bots);
  const inbox = useBotPrototypeStore((s) => s.inbox);
  const blackboard = useBotPrototypeStore((s) => s.blackboard);
  const activeBotId = useBotPrototypeStore((s) => s.activeBotId);
  const activeTab = useBotPrototypeStore((s) => s.activeTab);
  const setActiveBotId = useBotPrototypeStore((s) => s.setActiveBotId);
  const setActiveTab = useBotPrototypeStore((s) => s.setActiveTab);

  useEffect(() => subscribeBotStorageSync(), []);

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

  return (
    <div
      className={`bot-workspace ${mode === "float-window" ? "is-float" : ""}`}
      data-bot-workspace={mode}
    >
      <header
        className="bot-ws-header"
        {...(mode === "float-window" ? { "data-tauri-drag-region": "" } : {})}
      >
        <BotAvatar avatar={activeBot?.avatar ?? "orbit"} size={20} />
        <div
          className="min-w-0 flex-1 truncate text-[12.5px] font-medium"
          {...(mode === "float-window" ? { "data-tauri-drag-region": "" } : {})}
        >
          Bot 管家工作台
          <span className="ml-1.5 rounded bg-muted px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
            Stage 0
          </span>
        </div>
        {mode === "in-app" ? (
          <div className="flex shrink-0 items-center gap-1">
            {onOpenSettings && (
              <Button variant="ghost" size="xs" onClick={onOpenSettings}>
                设置
              </Button>
            )}
            {isTauri() && onPopOutFloat && (
              <Button variant="outline" size="xs" onClick={onPopOutFloat}>
                弹出桌面球
              </Button>
            )}
            <Button variant="ghost" size="xs" onClick={onClose}>
              返回 Agent
            </Button>
          </div>
        ) : (
          <div className="flex shrink-0 items-center gap-1">
            {onOpenSettings && (
              <Button variant="ghost" size="xs" onClick={onOpenSettings}>
                设置
              </Button>
            )}
            <Button variant="ghost" size="xs" onClick={onClose}>
              收起为球
            </Button>
            {onDockBackToMain && (
              <Button variant="outline" size="xs" onClick={onDockBackToMain}>
                回主窗口
              </Button>
            )}
            {onCloseFloatWindow && (
              <Button variant="ghost" size="xs" onClick={onCloseFloatWindow}>
                关闭
              </Button>
            )}
          </div>
        )}
      </header>

      <div className="bot-ws-body">
        <aside className="bot-ws-sidebar">
          <div className="reader-scrollbar min-h-0 flex-1 space-y-3 overflow-y-auto p-2">
            <div>
              <div className="mb-1 px-2 text-[10px] font-medium text-muted-foreground">
                全局唯一总管家
              </div>
              <button
                type="button"
                className={`bot-ws-nav-item ${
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
                <span className="min-w-0 flex-1 truncate">
                  {chief?.displayName ?? "总管家（未绑定）"}
                </span>
                {needsYou > 0 && (
                  <span className="rounded-full bg-rose-500 px-1.5 text-[9px] font-semibold leading-4 text-white">
                    {needsYou}
                  </span>
                )}
              </button>
            </div>

            <div>
              <div className="mb-1 px-2 text-[10px] font-medium text-muted-foreground">
                项目 Bot（{projectBots.length}）
              </div>
              {projectBots.length > 0 ? (
                <div className="space-y-0.5">
                  {projectBots.map((bot) => (
                    <button
                      key={bot.id}
                      type="button"
                      className={`bot-ws-nav-item ${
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
                      <span className="min-w-0 flex-1 truncate">
                        {bot.displayName}
                      </span>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="px-2 py-1.5 text-[10.5px] leading-relaxed text-muted-foreground">
                  在 Agent 侧栏右键任意项目线程，点击「绑定为项目 Bot」即可在此出现。
                </p>
              )}
            </div>
          </div>

          <nav className="space-y-0.5 border-t border-border p-2">
            <button
              type="button"
              className={`bot-ws-nav-item ${activeTab === "chat" ? "is-active" : ""}`}
              onClick={() => setActiveTab("chat")}
            >
              <span className="flex-1">多 @ 对话</span>
            </button>
            <button
              type="button"
              className={`bot-ws-nav-item ${activeTab === "inbox" ? "is-active" : ""}`}
              onClick={() => setActiveTab("inbox")}
            >
              <span className="flex-1">Freedom 信息箱</span>
              {needsYou > 0 && (
                <span className="rounded-full bg-amber-500/20 px-1.5 text-[10px] font-semibold text-amber-600 dark:text-amber-300">
                  {needsYou}
                </span>
              )}
            </button>
            <button
              type="button"
              className={`bot-ws-nav-item ${activeTab === "board" ? "is-active" : ""}`}
              onClick={() => setActiveTab("board")}
            >
              <span className="flex-1">共享信息白板</span>
              {flaggedCount > 0 && (
                <span className="rounded-full bg-amber-500/20 px-1.5 text-[10px] font-semibold text-amber-600 dark:text-amber-300">
                  {flaggedCount}
                </span>
              )}
            </button>
          </nav>
        </aside>

        <section className="bot-ws-main">
          {activeTab === "chat" && (
            <BotChatPanel
              activeBot={activeBot}
              allBots={allBots}
              onJumpToSession={onJumpToSession}
              onOpenBoard={() => setActiveTab("board")}
            />
          )}
          {activeTab === "inbox" && <BotInboxPanel />}
          {activeTab === "board" && <BotBlackboardPanel activeBot={activeBot} />}
        </section>
      </div>
    </div>
  );
}
