import { useEffect, useMemo, useRef, useState } from "react";
import ArrowTurnBackwardIcon from "@hugeicons/core-free-icons/ArrowTurnBackwardIcon";
import File01Icon from "@hugeicons/core-free-icons/File01Icon";
import LinkSquare02Icon from "@hugeicons/core-free-icons/LinkSquare02Icon";
import PencilEdit01Icon from "@hugeicons/core-free-icons/PencilEdit01Icon";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { Streamdown } from "streamdown";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MarkdownLink, MarkdownTable } from "@/modules/markdown";
import { AgentComposer, type ComposerBotOption } from "../AgentComposer";
import { SessionReferences } from "../SessionReferenceChips";
import { useAgentStore } from "../store";
import { splitReferences } from "../sessionReferences";
import { isBusy } from "../types";
import { BotAvatar } from "./BotAvatar";
import { BotFallbackComposer } from "./BotFallbackComposer";
import { FanOutRunCard } from "./BotFanOutRunCard";
import { CHIEF_BOT_ID, parseBotMentions, useBotPrototypeStore } from "./store";
import type { BotBinding } from "./types";

const botMarkdownComponents = { a: MarkdownLink, table: MarkdownTable };
const BOT_STREAMDOWN_CONTROLS = { code: { copy: true, download: false }, table: false } as const;

function formatDisplayHome(path: string): string {
  return path.replace(/\\/g, "/");
}

export function BotChatPanel({
  activeBot,
  allBots,
  onJumpToSession,
  onOpenFile,
}: {
  activeBot: BotBinding | null;
  allBots: BotBinding[];
  onJumpToSession?: (sessionId: string) => void;
  onOpenFile?: (path: string) => void;
}) {
  const renameBot = useBotPrototypeStore((s) => s.renameBot);
  const resetBotName = useBotPrototypeStore((s) => s.resetBotName);
  const rotateBot = useBotPrototypeStore((s) => s.rotateBot);
  const ensureBotFiles = useBotPrototypeStore((s) => s.ensureBotFiles);
  const sendFanOut = useBotPrototypeStore((s) => s.sendFanOut);
  const fanoutRuns = useBotPrototypeStore((s) => s.fanoutRuns);
  const pendingCount = useBotPrototypeStore((s) => s.pendingActions.length);

  const connection = useAgentStore((s) => s.connection);
  const activeView = useAgentStore((s) =>
    activeBot ? s.views[activeBot.sessionId] : undefined,
  );
  const activeSummary = useAgentStore((s) =>
    activeBot ? s.sessions[activeBot.sessionId] : undefined,
  );

  const [editingName, setEditingName] = useState(false);
  const [nameInput, setNameInput] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);

  const threadKey = activeBot?.id ?? CHIEF_BOT_ID;
  const activeBusy = activeView ? isBusy(activeView) : activeSummary ? isBusy(activeSummary) : false;

  useEffect(() => {
    if (!activeBot?.sessionId || connection !== "connected") return;
    if (!useAgentStore.getState().views[activeBot.sessionId]) {
      void useAgentStore
        .getState()
        .command("session.open", {}, activeBot.sessionId)
        .catch(() => {});
    }
  }, [activeBot?.sessionId, connection]);

  const visibleMessages = useMemo(() => {
    const raw = activeView?.messages ?? [];
    return raw
      .filter((m) => m.kind === "message" || (m.kind === "notice" && m.isError))
      .slice(-40);
  }, [activeView?.messages]);

  const threadFanouts = useMemo(
    () => fanoutRuns.filter((r) => r.threadKey === threadKey),
    [fanoutRuns, threadKey],
  );

  const openedTargetsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (connection !== "connected") {
      openedTargetsRef.current.clear();
      return;
    }
    const views = useAgentStore.getState().views;
    for (const run of threadFanouts) {
      for (const target of run.targets) {
        const sid = target.sessionId;
        if (!sid || views[sid] || openedTargetsRef.current.has(sid)) continue;
        openedTargetsRef.current.add(sid);
        void useAgentStore
          .getState()
          .command("session.open", {}, sid)
          .catch(() => {
            openedTargetsRef.current.delete(sid);
          });
      }
    }
  }, [connection, threadFanouts]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [visibleMessages.length, threadFanouts.length, activeView?.messages]);

  const handleOpenBotDoc = async (which: "soul" | "memory") => {
    if (!activeBot || !onOpenFile) return;
    try {
      const files = await ensureBotFiles(activeBot.id);
      onOpenFile(which === "soul" ? files.soulPath : files.memoryPath);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const botMentionOptions = useMemo<ComposerBotOption[]>(
    () =>
      allBots.map((bot) => ({
        id: bot.id,
        label: bot.displayName,
        description: formatDisplayHome(bot.homeDir),
        roleLabel: bot.role === "chief" ? "总管家" : "项目 Bot",
      })),
    [allBots],
  );

  const dispatchFanOut = async (targets: string[], text: string) => {
    await sendFanOut({ threadKey, targets, text });
    for (const tid of targets) {
      const bot = allBots.find((b) => b.id === tid);
      if (bot?.sessionId) {
        void useAgentStore
          .getState()
          .command("session.open", {}, bot.sessionId)
          .catch(() => {});
      }
    }
  };

  const handleInterceptSend = async (rawText: string): Promise<boolean> => {
    const text = rawText.trim();
    if (!text) return false;
    const mentionedIds = parseBotMentions(text, allBots);
    if (
      mentionedIds.length > 1 ||
      (mentionedIds.length === 1 && mentionedIds[0] !== activeBot?.id)
    ) {
      await dispatchFanOut(mentionedIds, text);
      return true;
    }
    return false;
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="space-y-1.5 border-b border-border/70 bg-card/40 px-3 py-2">
        <div className="flex items-center gap-2">
          <BotAvatar avatar={activeBot?.avatar ?? "orbit"} size={20} />
          <div className="min-w-0 flex-1">
            {editingName && activeBot ? (
              <form
                className="flex items-center gap-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  void renameBot(activeBot.id, nameInput).catch((err) =>
                    toast.error(String(err)),
                  );
                  setEditingName(false);
                }}
              >
                <Input
                  autoFocus
                  className="h-6 max-w-44 text-xs!"
                  value={nameInput}
                  onChange={(e) => setNameInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") setEditingName(false);
                  }}
                />
                <Button type="submit" size="xs">
                  保存
                </Button>
              </form>
            ) : (
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="truncate text-[13px] font-medium">
                  {activeBot?.displayName ?? "总管家（未绑定）"}
                </span>
                {activeBot && (
                  <>
                    <span
                      className={`bot-sidebar-badge shrink-0 whitespace-nowrap ${
                        activeBot.role === "chief" ? "is-chief" : ""
                      }`}
                    >
                      {activeBot.role === "chief" ? "总管家" : "项目 Bot"}
                    </span>
                    <span className="shrink-0 whitespace-nowrap rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                      班次 #{activeBot.rotationEpoch}
                    </span>
                  </>
                )}
                {pendingCount > 0 && (
                  <span className="shrink-0 whitespace-nowrap rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-600 dark:text-amber-300">
                    待发 {pendingCount}
                  </span>
                )}
              </div>
            )}
          </div>
          {activeBot && onJumpToSession && (
            <Button
              variant="outline"
              size="xs"
              title="打开绑定原线程"
              className="shrink-0 gap-1 whitespace-nowrap px-2"
              onClick={() => onJumpToSession(activeBot.sessionId)}
            >
              <HugeiconsIcon icon={LinkSquare02Icon} size={12} />
              <span>原线程</span>
            </Button>
          )}
        </div>
        {activeBot && (
          <div className="flex items-center gap-2">
            <div
              className="min-w-0 flex-1 truncate font-mono text-[10px] text-muted-foreground"
              title={formatDisplayHome(activeBot.homeDir)}
            >
              {formatDisplayHome(activeBot.homeDir)}
            </div>
            <div className="flex shrink-0 items-center gap-0.5">
              {onOpenFile && (
                <>
                  <Button variant="ghost" size="xs" title="打开 SOUL.md" className="gap-1 whitespace-nowrap px-1.5 text-[10.5px]" onClick={() => void handleOpenBotDoc("soul")}>
                    <HugeiconsIcon icon={File01Icon} size={11} />
                    <span>SOUL</span>
                  </Button>
                  <Button variant="ghost" size="xs" title="打开 MEMORY.md" className="gap-1 whitespace-nowrap px-1.5 text-[10.5px]" onClick={() => void handleOpenBotDoc("memory")}>
                    <HugeiconsIcon icon={File01Icon} size={11} />
                    <span>MEMORY</span>
                  </Button>
                </>
              )}
              <Button
                variant="ghost"
                size="xs"
                title="开启新班次"
                className="gap-1 whitespace-nowrap px-1.5 text-[10.5px]"
                onClick={() => void rotateBot(activeBot.id).then((next) => toast.success(`已开启新班次 #${next.rotationEpoch}`)).catch((err) => toast.error(String(err)))}
              >
                <HugeiconsIcon icon={Refresh01Icon} size={11} />
                <span>轮换</span>
              </Button>
              {!editingName && (
                <Button variant="ghost" size="icon-xs" aria-label="改名" title="修改 Bot 名称" onClick={() => { setNameInput(activeBot.displayName); setEditingName(true); }}>
                  <HugeiconsIcon icon={PencilEdit01Icon} size={12} />
                </Button>
              )}
              {activeBot.customName && (
                <Button variant="ghost" size="icon-xs" aria-label="恢复默认名称" title="恢复默认名称" onClick={() => void resetBotName(activeBot.id).catch((err) => toast.error(String(err)))}>
                  <HugeiconsIcon icon={ArrowTurnBackwardIcon} size={12} />
                </Button>
              )}
            </div>
          </div>
        )}
      </div>

      <div
        ref={scrollRef}
        className="reader-scrollbar min-h-0 flex-1 space-y-3 overflow-x-hidden overflow-y-auto px-3 py-3"
      >
        {!activeBot ? (
          <div className="flex h-full items-center justify-center p-6 text-center text-xs leading-relaxed text-muted-foreground">
            请在 Agent 侧栏右键聊天线程选择「设为总管家」，或右键项目线程选择「绑定为项目 Bot」。
          </div>
        ) : visibleMessages.length === 0 && threadFanouts.length === 0 ? (
          <div className="flex h-full items-center justify-center p-6 text-center text-xs text-muted-foreground">
            发送消息将直连真实会话；输入 <code>@</code> 可向上弹出选择多个 Bot 并发单跳派发。
          </div>
        ) : (
          <>
            {visibleMessages.map((msg) => {
              if (msg.kind === "notice") {
                return (
                  <div
                    key={msg.id}
                    className="break-words rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-1.5 text-[11px] text-destructive [overflow-wrap:anywhere]"
                  >
                    {msg.text}
                  </div>
                );
              }
              if (msg.role === "user") {
                const parsed = splitReferences(msg.text);
                const body = parsed.text.trim();
                if (!body && !parsed.refs.length) return null;
                return (
                  <div key={msg.id} className="flex flex-col items-end gap-1">
                    {parsed.refs.length > 0 && <SessionReferences items={parsed.refs} />}
                    {body && (
                      <div className="max-w-[82%] break-words rounded-2xl bg-primary px-3 py-2 text-[12px] leading-relaxed text-primary-foreground [overflow-wrap:anywhere]">
                        <div className="whitespace-pre-wrap">{body}</div>
                      </div>
                    )}
                  </div>
                );
              }
              return (
                <div key={msg.id} className="flex min-w-0 items-start gap-2">
                  <BotAvatar avatar={activeBot.avatar} size={18} className="mt-0.5" />
                  <div className="min-w-0 max-w-[85%] break-words rounded-lg border border-border bg-card px-3 py-2 text-[12px] leading-relaxed [overflow-wrap:anywhere]">
                    <div className="mb-0.5 flex items-center gap-1.5 text-[10px] text-muted-foreground">
                      <span className="font-medium text-foreground/80">
                        {activeBot.displayName}
                      </span>
                      {msg.streaming && <span>生成中…</span>}
                    </div>
                    <div className="agent-markdown bot-markdown">
                      <Streamdown
                        isAnimating={msg.streaming}
                        controls={BOT_STREAMDOWN_CONTROLS}
                        components={botMarkdownComponents}
                      >
                        {msg.text}
                      </Streamdown>
                    </div>
                  </div>
                </div>
              );
            })}
            {threadFanouts.map((run) => (
              <FanOutRunCard
                key={run.fanoutId}
                run={run}
                onJumpToSession={onJumpToSession}
              />
            ))}
            {activeBusy && (
              <div className="text-[11px] text-muted-foreground">
                {activeBot.displayName} 正在执行…
              </div>
            )}
          </>
        )}
      </div>

      {activeBot && activeView && connection === "connected" ? (
        <AgentComposer
          session={activeView}
          compact
          botMentions={botMentionOptions}
          onInterceptSend={handleInterceptSend}
          placeholderOverride={`给 ${activeBot.displayName} 发消息，@ Bot 单跳派发或引用线程，/ 查看命令…`}
        />
      ) : (
        <BotFallbackComposer
          activeBot={activeBot}
          allBots={allBots}
          connection={connection}
          onDispatchFanOut={dispatchFanOut}
        />
      )}
    </div>
  );
}
