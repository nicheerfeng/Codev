import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAgentStore } from "../store";
import { isBusy, type AgentMessage } from "../types";
import { BotAvatar } from "./BotAvatar";
import { CHIEF_BOT_ID, parseBotMentions, useBotPrototypeStore } from "./store";
import type {
  BlackboardEntryKind,
  BlackboardStatus,
  BotBinding,
  BotFanOutRun,
} from "./types";

function formatShortTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

function stripBotTurnTag(text: string): string {
  return text.replace(/<codev-bot-turn[\s\S]*?<\/codev-bot-turn>/g, "").trim();
}

function latestAssistantReplyAfter(
  messages: AgentMessage[] | undefined,
  baselineCount: number,
): { text: string; streaming: boolean } | null {
  if (!messages || messages.length <= baselineCount) return null;
  for (let i = messages.length - 1; i >= baselineCount; i -= 1) {
    const m = messages[i];
    if (m.kind === "message" && m.role === "assistant") {
      return { text: m.text, streaming: Boolean(m.streaming) };
    }
  }
  return null;
}

function FanOutRunCard({ run }: { run: BotFanOutRun }) {
  const views = useAgentStore((s) => s.views);
  const sessions = useAgentStore((s) => s.sessions);

  return (
    <div className="space-y-1.5">
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-2xl bg-primary px-3 py-2 text-[12px] leading-relaxed text-primary-foreground">
          <div className="whitespace-pre-wrap">{run.text}</div>
          <div className="mt-1 text-[10px] opacity-85">
            单跳并发派发 · {run.targets.length} 个 Bot
          </div>
        </div>
      </div>
      <div className="bot-fanout-grid">
        {run.targets.map((target) => {
          const liveView = target.sessionId ? views[target.sessionId] : undefined;
          const liveSummary = target.sessionId ? sessions[target.sessionId] : undefined;
          const busy = liveView ? isBusy(liveView) : liveSummary ? isBusy(liveSummary) : false;
          const reply = latestAssistantReplyAfter(
            liveView?.messages,
            target.baselineMsgCount ?? 0,
          );
          return (
            <article
              key={`${run.fanoutId}-${target.actorId}`}
              className="rounded-lg border border-border bg-card p-2.5"
            >
              <div className="flex items-center gap-1.5">
                <BotAvatar avatar={target.avatar ?? "orbit"} size={16} />
                <span className="truncate text-[11px] font-medium">
                  {target.displayName ?? target.actorId}
                </span>
                <span className="ml-auto text-[10px] text-muted-foreground">
                  {!target.accepted
                    ? "未送达"
                    : busy || reply?.streaming
                      ? "生成中…"
                      : reply
                        ? "已完成"
                        : "已派发"}
                </span>
              </div>
              <div className="mt-1.5 whitespace-pre-wrap text-[11.5px] leading-relaxed text-foreground/90">
                {!target.accepted
                  ? target.error ?? "派发失败"
                  : reply?.text
                    ? reply.text
                    : busy
                      ? "正在等待真实会话回复…"
                      : "已投递至真实会话，正在响应…"}
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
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
      <div className="flex flex-wrap items-center gap-2 border-b border-border/70 bg-card/40 px-3 py-2">
        <BotAvatar avatar={activeBot?.avatar ?? "orbit"} size={22} />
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
            <div className="flex items-center gap-1.5">
              <span className="truncate text-[13px] font-medium">
                {activeBot?.displayName ?? "总管家（未绑定）"}
              </span>
              {activeBot && (
                <>
                  <span
                    className={`bot-sidebar-badge ${activeBot.role === "chief" ? "is-chief" : ""}`}
                  >
                    {activeBot.role === "chief" ? "总管家" : "项目 Bot"}
                  </span>
                  <span className="rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
                    班次 #{activeBot.rotationEpoch}
                  </span>
                </>
              )}
              {pendingCount > 0 && (
                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-600 dark:text-amber-300">
                  待发 {pendingCount}
                </span>
              )}
            </div>
          )}
          {activeBot && (
            <div className="mt-0.5 truncate font-mono text-[10px] text-muted-foreground">
              {activeBot.homeDir}
            </div>
          )}
        </div>
        {activeBot && (
          <div className="flex shrink-0 flex-wrap items-center gap-1">
            {onOpenFile && (
              <>
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => void handleOpenBotDoc("soul")}
                >
                  SOUL.md
                </Button>
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => void handleOpenBotDoc("memory")}
                >
                  MEMORY.md
                </Button>
              </>
            )}
            <Button
              variant="ghost"
              size="xs"
              onClick={() =>
                void rotateBot(activeBot.id)
                  .then((next) => toast.success(`已开启新班次 #${next.rotationEpoch}`))
                  .catch((err) => toast.error(String(err)))
              }
            >
              新班次
            </Button>
            {!editingName && (
              <Button
                variant="ghost"
                size="xs"
                onClick={() => {
                  setNameInput(activeBot.displayName);
                  setEditingName(true);
                }}
              >
                改名
              </Button>
            )}
            {activeBot.customName && (
              <Button
                variant="ghost"
                size="xs"
                onClick={() =>
                  void resetBotName(activeBot.id).catch((err) =>
                    toast.error(String(err)),
                  )
                }
              >
                恢复默认
              </Button>
            )}
            {onJumpToSession && (
              <Button
                variant="outline"
                size="xs"
                onClick={() => onJumpToSession(activeBot.sessionId)}
              >
                原线程
              </Button>
            )}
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
                const body = stripBotTurnTag(msg.text);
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
              <FanOutRunCard key={run.fanoutId} run={run} />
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

export function BotInboxPanel() {
  const inbox = useBotPrototypeStore((s) => s.inbox);
  const answerInboxItem = useBotPrototypeStore((s) => s.answerInboxItem);
  const dismissInboxItem = useBotPrototypeStore((s) => s.dismissInboxItem);
  const postChiefDigest = useBotPrototypeStore((s) => s.postChiefDigest);

  const needsYou = inbox.filter((i) => i.severity === "needs_you");
  const fyi = inbox.filter((i) => i.severity === "fyi");

  const renderCard = (item: (typeof inbox)[number]) => (
    <article
      key={item.id}
      className={`rounded-lg border p-3 ${
        item.status === "open" && item.severity === "needs_you"
          ? "border-amber-500/45 bg-amber-500/5"
          : "border-border bg-card"
      }`}
    >
      <div className="flex items-center gap-2">
        <span
          className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
            item.severity === "needs_you"
              ? "bg-amber-500/18 text-amber-700 dark:text-amber-300"
              : "bg-muted text-muted-foreground"
          }`}
        >
          {item.severity === "needs_you" ? "等你拍板" : "FYI 静默"}
        </span>
        <span className="text-[10px] text-muted-foreground">{item.botName}</span>
        <span className="ml-auto text-[10px] text-muted-foreground">
          {formatShortTime(item.createdAt)}
        </span>
      </div>
      <h4 className="mt-1.5 text-[12.5px] font-medium">{item.title}</h4>
      <p className="mt-1 whitespace-pre-wrap text-[11.5px] leading-relaxed text-muted-foreground">
        {item.summary}
      </p>
      {item.status === "open" ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          {item.options?.map((option) => (
            <Button
              key={option}
              size="xs"
              variant="outline"
              onClick={() =>
                void answerInboxItem(item.id, option).catch((err) =>
                  toast.error(String(err)),
                )
              }
            >
              {option}
            </Button>
          ))}
          <Button
            size="xs"
            variant="ghost"
            className="ml-auto text-muted-foreground"
            onClick={() =>
              void dismissInboxItem(item.id).catch((err) =>
                toast.error(String(err)),
              )
            }
          >
            已知晓
          </Button>
        </div>
      ) : (
        <div className="mt-2 text-[10.5px] text-muted-foreground">
          {item.status === "answered"
            ? `已处理：${item.answer}`
            : "已归档（不再提醒）"}
        </div>
      )}
    </article>
  );

  return (
    <div className="reader-scrollbar min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="text-[13px] font-medium">Freedom 信息箱</h3>
          <p className="text-[11px] text-muted-foreground">
            集中处理审批与决策卡，常规汇总静默收纳。
          </p>
        </div>
        <Button
          size="xs"
          variant="outline"
          onClick={() =>
            void postChiefDigest().catch((err) => toast.error(String(err)))
          }
        >
          总管家收菜
        </Button>
      </div>
      <section className="space-y-2">
        <div className="text-[11px] font-medium text-amber-600 dark:text-amber-300">
          等你拍板（{needsYou.filter((i) => i.status === "open").length} 待处理）
        </div>
        {needsYou.length > 0 ? (
          needsYou.map(renderCard)
        ) : (
          <p className="text-[11px] text-muted-foreground">当前没有需要拍板的事项。</p>
        )}
      </section>
      <section className="space-y-2">
        <div className="text-[11px] font-medium text-muted-foreground">
          静默汇总（FYI）
        </div>
        {fyi.length > 0 ? (
          fyi.map(renderCard)
        ) : (
          <p className="text-[11px] text-muted-foreground">暂无静默汇总。</p>
        )}
      </section>
    </div>
  );
}

export function BotBlackboardPanel({
  activeBot,
}: {
  activeBot: BotBinding | null;
}) {
  const blackboard = useBotPrototypeStore((s) => s.blackboard);
  const postBlackboard = useBotPrototypeStore((s) => s.postBlackboard);
  const flagBlackboard = useBotPrototypeStore((s) => s.flagBlackboard);
  const resolveBlackboard = useBotPrototypeStore((s) => s.resolveBlackboard);

  const [kind, setKind] = useState<BlackboardEntryKind>("note");
  const [content, setContent] = useState("");
  const [filter, setFilter] = useState<"all" | BlackboardStatus>("all");

  const actingAs = activeBot?.id ?? CHIEF_BOT_ID;
  const isChiefView = !activeBot || activeBot.role === "chief";

  const entries = useMemo(
    () =>
      filter === "all"
        ? blackboard
        : blackboard.filter((item) => item.status === filter),
    [blackboard, filter],
  );

  const submit = async () => {
    try {
      const created = await postBlackboard({
        authorBotId: actingAs,
        kind,
        content,
        workspaceId: activeBot?.workspaceId,
      });
      if (created) {
        setContent("");
        toast.success("已写入白板（零唤醒）");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-b border-border/70 bg-card/40 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[13px] font-medium">共享信息白板</h3>
            <p className="text-[11px] text-muted-foreground">
              {isChiefView
                ? "当前视角：总管家 / 人类（可清理与治理）"
                : `${activeBot?.displayName}（仅可追加与标记本人误写）`}
            </p>
          </div>
          <div className="flex items-center gap-1">
            {(["all", "active", "flagged", "resolved", "purged"] as const).map(
              (st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setFilter(st)}
                  className={`rounded px-2 py-0.5 text-[10px] ${
                    filter === st
                      ? "bg-accent text-accent-foreground"
                      : "text-muted-foreground hover:bg-muted"
                  }`}
                >
                  {st === "all"
                    ? "全部"
                    : st === "active"
                      ? "有效"
                      : st === "flagged"
                        ? "待治理"
                        : st === "resolved"
                          ? "已解决"
                          : "已清理"}
                </button>
              ),
            )}
          </div>
        </div>
        <div className="mt-2 flex items-center gap-1.5">
          <select
            aria-label="条目类型"
            value={kind}
            onChange={(e) => setKind(e.target.value as BlackboardEntryKind)}
            className="h-7 rounded-md border border-border bg-background px-2 text-[11px]"
          >
            <option value="note">进展备注</option>
            <option value="milestone">里程碑</option>
            <option value="decision">决策记录</option>
            <option value="blocker">阻塞项</option>
          </select>
          <Input
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="追加跨项目共享状态（零唤醒）…"
            className="h-7 flex-1 text-xs!"
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void submit();
              }
            }}
          />
          <Button size="xs" onClick={() => void submit()} disabled={!content.trim()}>
            写入
          </Button>
        </div>
      </div>

      <div className="reader-scrollbar min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
        {entries.map((entry) => {
          const canFlag =
            entry.status === "active" &&
            (isChiefView || entry.authorBotId === actingAs);
          return (
            <article
              key={entry.id}
              className={`rounded-lg border p-2.5 ${
                entry.status === "flagged"
                  ? "border-amber-500/45 bg-amber-500/5"
                  : entry.status === "purged"
                    ? "border-border/50 bg-muted/30 opacity-65"
                    : "border-border bg-card"
              }`}
            >
              <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground">
                <span className="rounded bg-muted px-1.5 py-0.5 font-medium text-foreground/80">
                  {entry.kind}
                </span>
                <span>{entry.authorName}</span>
                <span className="rounded bg-muted/80 px-1.5 py-0.5">
                  {entry.status}
                </span>
                <span className="ml-auto">{formatShortTime(entry.createdAt)}</span>
              </div>
              <p
                className={`mt-1.5 text-[11.5px] leading-relaxed ${
                  entry.status === "purged" ? "line-through" : ""
                }`}
              >
                {entry.content}
              </p>
              {entry.flagReason && (
                <p className="mt-1 text-[10.5px] text-amber-600 dark:text-amber-300">
                  治理标记：{entry.flagReason}
                </p>
              )}
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {canFlag && (
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() =>
                      void flagBlackboard(entry.id, actingAs, "内容需要总管家核对").then(
                        (res) => {
                          if (res.ok) toast.info("已标记为待治理（零唤醒）");
                          else toast.error(res.error ?? "操作失败");
                        },
                      )
                    }
                  >
                    标记误写
                  </Button>
                )}
                {isChiefView &&
                  entry.status !== "resolved" &&
                  entry.status !== "purged" && (
                    <>
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() =>
                          void resolveBlackboard(entry.id, actingAs, "resolve").then(
                            (res) => {
                              if (res.ok) toast.success("已标记解决");
                              else toast.error(res.error ?? "操作失败");
                            },
                          )
                        }
                      >
                        标为已解决
                      </Button>
                      <Button
                        size="xs"
                        variant="ghost"
                        className="text-destructive"
                        onClick={() =>
                          void resolveBlackboard(entry.id, actingAs, "purge").then(
                            (res) => {
                              if (res.ok) toast.success("已清理归档");
                              else toast.error(res.error ?? "操作失败");
                            },
                          )
                        }
                      >
                        清理
                      </Button>
                    </>
                  )}
                {entry.resolvedBy && (
                  <span className="ml-auto text-[10px] text-muted-foreground">
                    治理人：{entry.resolvedBy}
                  </span>
                )}
              </div>
            </article>
          );
        })}
        {entries.length === 0 && (
          <p className="py-6 text-center text-[11px] text-muted-foreground">
            当前筛选条件下暂无白板条目。
          </p>
        )}
      </div>
    </div>
  );
}
