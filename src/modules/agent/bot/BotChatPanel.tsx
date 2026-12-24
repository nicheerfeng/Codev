import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAgentStore } from "../store";
import { stripBotInjectedTags } from "../sessionReferences";
import { isBusy } from "../types";
import { BotAvatar } from "./BotAvatar";
import { FanOutRunCard } from "./BotFanOutRunCard";
import { CHIEF_BOT_ID, parseBotMentions, useBotPrototypeStore } from "./store";
import type { BotBinding } from "./types";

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
  const enqueuePendingAction = useBotPrototypeStore((s) => s.enqueuePendingAction);

  const connection = useAgentStore((s) => s.connection);
  const activeView = useAgentStore((s) =>
    activeBot ? s.views[activeBot.sessionId] : undefined,
  );
  const activeSummary = useAgentStore((s) =>
    activeBot ? s.sessions[activeBot.sessionId] : undefined,
  );

  const [draft, setDraft] = useState("");
  const [editingName, setEditingName] = useState(false);
  const [nameInput, setNameInput] = useState("");
  const [sending, setSending] = useState(false);
  const [mentionOpen, setMentionOpen] = useState(false);
  const [mentionIndex, setMentionIndex] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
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

  const mentionMatch = useMemo(() => {
    const idx = draft.lastIndexOf("@");
    if (idx < 0) return null;
    const token = draft.slice(idx + 1);
    if (/\s/.test(token)) return null;
    return { start: idx, query: token.toLowerCase() };
  }, [draft]);

  const mentionCandidates = useMemo(() => {
    if (!mentionMatch || !mentionOpen) return [];
    return allBots.filter((bot) =>
      bot.displayName.toLowerCase().includes(mentionMatch.query),
    );
  }, [allBots, mentionMatch, mentionOpen]);

  useEffect(() => {
    setMentionIndex(0);
  }, [mentionMatch?.query, mentionCandidates.length]);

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

  const insertMention = (bot: BotBinding) => {
    if (mentionMatch) {
      const before = draft.slice(0, mentionMatch.start);
      setDraft(`${before}@${bot.displayName} `);
    } else {
      setDraft((cur) => `${cur}${cur && !cur.endsWith(" ") ? " " : ""}@${bot.displayName} `);
    }
    setMentionOpen(false);
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const handleOpenBotDoc = async (which: "soul" | "memory") => {
    if (!activeBot || !onOpenFile) return;
    try {
      const files = await ensureBotFiles(activeBot.id);
      onOpenFile(which === "soul" ? files.soulPath : files.memoryPath);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSend = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    if (text === "@") {
      setMentionOpen(true);
      return;
    }
    const mentionedIds = parseBotMentions(text, allBots);
    setDraft("");
    setMentionOpen(false);

    if (connection !== "connected") {
      if (activeBot) {
        enqueuePendingAction({
          kind: "prompt",
          payload: { sessionId: activeBot.sessionId, text },
        });
        toast.info("当前离线，消息已加入待发队列，重连后自动投递");
      } else {
        toast.error("未连接到宿主服务");
      }
      return;
    }

    setSending(true);
    try {
      if (mentionedIds.length > 1 || (mentionedIds.length === 1 && mentionedIds[0] !== activeBot?.id)) {
        const targets = mentionedIds;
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
      } else if (activeBot) {
        await useAgentStore
          .getState()
          .command("session.prompt", { text }, activeBot.sessionId);
      } else {
        toast.warning("请先在 Agent 侧栏右键线程绑定为总管家或项目 Bot");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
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
              className="shrink-0 whitespace-nowrap"
              onClick={() => onJumpToSession(activeBot.sessionId)}
            >
              原线程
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
                  <Button variant="ghost" size="xs" className="whitespace-nowrap px-1.5 text-[10.5px]" onClick={() => void handleOpenBotDoc("soul")}>
                    SOUL.md
                  </Button>
                  <Button variant="ghost" size="xs" className="whitespace-nowrap px-1.5 text-[10.5px]" onClick={() => void handleOpenBotDoc("memory")}>
                    MEMORY.md
                  </Button>
                </>
              )}
              <Button
                variant="ghost"
                size="xs"
                className="whitespace-nowrap px-1.5 text-[10.5px]"
                onClick={() => void rotateBot(activeBot.id).then((next) => toast.success(`已开启新班次 #${next.rotationEpoch}`)).catch((err) => toast.error(String(err)))}
              >
                新班次
              </Button>
              {!editingName && (
                <Button variant="ghost" size="xs" className="whitespace-nowrap px-1.5 text-[10.5px]" onClick={() => { setNameInput(activeBot.displayName); setEditingName(true); }}>
                  改名
                </Button>
              )}
              {activeBot.customName && (
                <Button variant="ghost" size="xs" className="whitespace-nowrap px-1.5 text-[10.5px]" onClick={() => void resetBotName(activeBot.id).catch((err) => toast.error(String(err)))}>
                  恢复默认
                </Button>
              )}
            </div>
          </div>
        )}
      </div>

      <div
        ref={scrollRef}
        className="reader-scrollbar min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3"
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
                    className="rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-1.5 text-[11px] text-destructive"
                  >
                    {msg.text}
                  </div>
                );
              }
              if (msg.role === "user") {
                const body = stripBotInjectedTags(msg.text);
                if (!body) return null;
                return (
                  <div key={msg.id} className="flex justify-end">
                    <div className="max-w-[82%] rounded-2xl bg-primary px-3 py-2 text-[12px] leading-relaxed text-primary-foreground">
                      <div className="whitespace-pre-wrap">{body}</div>
                    </div>
                  </div>
                );
              }
              return (
                <div key={msg.id} className="flex items-start gap-2">
                  <BotAvatar avatar={activeBot.avatar} size={18} className="mt-0.5" />
                  <div className="max-w-[85%] rounded-lg border border-border bg-card px-3 py-2 text-[12px] leading-relaxed">
                    <div className="mb-0.5 flex items-center gap-1.5 text-[10px] text-muted-foreground">
                      <span className="font-medium text-foreground/80">
                        {activeBot.displayName}
                      </span>
                      {msg.streaming && <span>生成中…</span>}
                    </div>
                    <div className="whitespace-pre-wrap">{msg.text}</div>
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

      <div className="relative border-t border-border bg-card/50 p-2.5">
        {mentionCandidates.length > 0 && (
          <div
            role="listbox"
            aria-label="选择要 @ 的 Bot"
            className="absolute right-2.5 bottom-full left-2.5 z-20 mb-1.5 max-h-48 overflow-y-auto rounded-lg border border-border bg-popover p-1 shadow-lg"
          >
            {mentionCandidates.map((bot, idx) => (
              <button
                key={bot.id}
                type="button"
                role="option"
                aria-selected={idx === mentionIndex}
                onMouseEnter={() => setMentionIndex(idx)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  insertMention(bot);
                }}
                className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[12px] transition-colors ${
                  idx === mentionIndex
                    ? "bg-accent text-accent-foreground"
                    : "text-foreground hover:bg-accent/60"
                }`}
              >
                <BotAvatar avatar={bot.avatar} size={15} />
                <span className="min-w-0 flex-1 truncate">{bot.displayName}</span>
                <span className="text-[10px] text-muted-foreground">
                  {bot.role === "chief" ? "总管家" : "项目 Bot"}
                </span>
              </button>
            ))}
          </div>
        )}

        <div className="flex items-end gap-2">
          <Textarea
            ref={textareaRef}
            rows={2}
            value={draft}
            onChange={(e) => {
              const next = e.target.value;
              setDraft(next);
              const at = next.lastIndexOf("@");
              setMentionOpen(at >= 0 && !/\s/.test(next.slice(at + 1)));
            }}
            placeholder={
              activeBot
                ? `给 ${activeBot.displayName} 发消息，或输入 @ 选择多个 Bot 并发派发…`
                : "输入 @ 选择已绑定的 Bot…"
            }
            className="min-h-14 flex-1 resize-none text-xs!"
            onKeyDown={(e) => {
              if (mentionCandidates.length > 0) {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setMentionIndex((i) => (i + 1) % mentionCandidates.length);
                  return;
                }
                if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setMentionIndex(
                    (i) => (i - 1 + mentionCandidates.length) % mentionCandidates.length,
                  );
                  return;
                }
                if (e.key === "Enter" || e.key === "Tab") {
                  e.preventDefault();
                  const chosen = mentionCandidates[mentionIndex] ?? mentionCandidates[0];
                  if (chosen) insertMention(chosen);
                  return;
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  setMentionOpen(false);
                  return;
                }
              }
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void handleSend();
              }
            }}
          />
          <Button
            size="sm"
            onClick={() => void handleSend()}
            disabled={!draft.trim() || sending}
          >
            发送
          </Button>
        </div>
      </div>
    </div>
  );
}
