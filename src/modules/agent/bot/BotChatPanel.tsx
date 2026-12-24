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
import { resolveContextPercent } from "../ContextViz";
import { splitReferences } from "../sessionReferences";
import { isBusy } from "../types";
import { BotAvatar } from "./BotAvatar";
import { BotFallbackComposer } from "./BotFallbackComposer";
import { FanOutRunCard } from "./BotFanOutRunCard";
import { CHIEF_BOT_ID, parseBotMentions, useBotPrototypeStore } from "./store";
import type { BotBinding } from "./types";

const botMarkdownComponents = { a: MarkdownLink, table: MarkdownTable };
const BOT_STREAMDOWN_CONTROLS = { code: { copy: true, download: false }, table: false } as const;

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
  const handoffBot = useBotPrototypeStore((s) => s.handoffBot);
  const handoffInflight = useBotPrototypeStore((s) => s.handoffInflight);
  const botConfig = useBotPrototypeStore((s) => s.botConfig);
  const updateBotConfig = useBotPrototypeStore((s) => s.updateBotConfig);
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
  const isHandoffing = activeBot ? Boolean(handoffInflight[activeBot.id]) : false;
  const contextPercent = useMemo(
    () => resolveContextPercent(activeView?.context),
    [activeView?.context],
  );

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
      .filter(
        (m) =>
          m.kind === "message" ||
          (m.kind === "notice" &&
            (m.isError || m.rawKind === "bot_handoff_notice")),
      )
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
        description: bot.role === "chief" ? "全局唯一总管家" : "工作区常驻管家",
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
                  <button
                    type="button"
                    onClick={() =>
                      updateBotConfig({ autoHandoff: !botConfig.autoHandoff })
                    }
                    title={
                      botConfig.autoHandoff
                        ? `已开启自动交接：上下文达 ${botConfig.handoffThresholdPercent}% 时自动生成交接摘要并开启新对话，点击可关闭`
                        : "自动交接已关闭，点击开启（默认 70%）"
                    }
                    className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-1.5 py-0.5 text-[10px] transition-colors ${
                      botConfig.autoHandoff
                        ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-300"
                        : "border-border bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground"
                    }`}
                  >
                    <span
                      className={`size-1.5 rounded-full ${
                        botConfig.autoHandoff
                          ? "bg-emerald-500"
                          : "bg-muted-foreground/50"
                      }`}
                    />
                    <span>
                      {botConfig.autoHandoff
                        ? `自动交接 ${
                            contextPercent !== null
                              ? `${Math.round(contextPercent)}%/`
                              : ""
                          }${botConfig.handoffThresholdPercent}%`
                        : "自动交接 关"}
                    </span>
                  </button>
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
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-0.5">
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
            <Button
              variant="outline"
              size="xs"
              disabled={isHandoffing}
              className="shrink-0 gap-1 whitespace-nowrap px-2 text-[10.5px]"
              title="立即整理当前对话关键上下文并交接到新对话"
              onClick={() =>
                void handoffBot(activeBot.id)
                  .then(() => toast.success("已生成交接摘要并开启新对话"))
                  .catch((err) =>
                    toast.error(err instanceof Error ? err.message : String(err)),
                  )
              }
            >
              <HugeiconsIcon
                icon={Refresh01Icon}
                size={11}
                className={isHandoffing ? "animate-spin" : undefined}
              />
              <span>{isHandoffing ? "交接中…" : "交接新对话"}</span>
            </Button>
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
                if (msg.rawKind === "bot_handoff_notice") {
                  return (
                    <div
                      key={msg.id}
                      className="break-words rounded-md border border-border/70 bg-muted/40 px-2.5 py-1.5 text-[11px] text-muted-foreground [overflow-wrap:anywhere]"
                    >
                      {msg.text}
                    </div>
                  );
                }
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
                if (!body && !parsed.refs.length && !parsed.cronNotice) return null;
                return (
                  <div key={msg.id} className="flex flex-col items-end gap-1">
                    {parsed.cronNotice && (
                      <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-600 dark:text-amber-400">
                        定时任务 · {parsed.cronNotice.title || parsed.cronNotice.id}
                      </span>
                    )}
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
