import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { BotAvatar } from "./BotAvatar";
import { CHIEF_BOT_ID, useBotPrototypeStore } from "./store";
import type {
  BlackboardEntryKind,
  BlackboardStatus,
  BotBinding,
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

export function BotChatPanel({
  activeBot,
  allBots,
  onJumpToSession,
  onOpenBoard,
}: {
  activeBot: BotBinding | null;
  allBots: BotBinding[];
  onJumpToSession?: (sessionId: string) => void;
  onOpenBoard: () => void;
}) {
  const messages = useBotPrototypeStore((s) => s.messages);
  const sendMultiBotPrompt = useBotPrototypeStore((s) => s.sendMultiBotPrompt);
  const renameBot = useBotPrototypeStore((s) => s.renameBot);
  const resetBotName = useBotPrototypeStore((s) => s.resetBotName);
  const [draft, setDraft] = useState("");
  const [editingName, setEditingName] = useState(false);
  const [nameInput, setNameInput] = useState("");

  const threadKey = activeBot?.id ?? CHIEF_BOT_ID;
  const visibleMessages = useMemo(
    () => messages.filter((m) => m.threadKey === threadKey || m.threadKey === CHIEF_BOT_ID && !activeBot),
    [messages, threadKey, activeBot],
  );

  const mentionMatch = useMemo(() => {
    const idx = draft.lastIndexOf("@");
    if (idx < 0) return null;
    const token = draft.slice(idx + 1);
    if (/\s/.test(token)) return null;
    return { start: idx, query: token.toLowerCase() };
  }, [draft]);

  const mentionCandidates = useMemo(() => {
    if (!mentionMatch) return [];
    return allBots.filter((bot) =>
      bot.displayName.toLowerCase().includes(mentionMatch.query),
    );
  }, [allBots, mentionMatch]);

  const insertMention = (bot: BotBinding) => {
    if (mentionMatch) {
      const before = draft.slice(0, mentionMatch.start);
      setDraft(`${before}@${bot.displayName} `);
    } else {
      setDraft((cur) => `${cur}${cur && !cur.endsWith(" ") ? " " : ""}@${bot.displayName} `);
    }
  };

  const handleSend = () => {
    const text = draft.trim();
    if (!text) return;
    sendMultiBotPrompt({ activeBotId: threadKey, text });
    setDraft("");
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-border/70 bg-card/40 px-3 py-2">
        <BotAvatar avatar={activeBot?.avatar ?? "orbit"} size={24} />
        <div className="min-w-0 flex-1">
          {editingName && activeBot ? (
            <form
              className="flex items-center gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                renameBot(activeBot.id, nameInput);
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
                {activeBot?.displayName ?? "总管家（待绑定聊天线程）"}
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
                  {activeBot.customName && (
                    <span className="rounded bg-amber-500/15 px-1 py-0.5 text-[10px] text-amber-600 dark:text-amber-300">
                      已二改
                    </span>
                  )}
                </>
              )}
            </div>
          )}
          <div className="mt-0.5 truncate font-mono text-[10px] text-muted-foreground">
            {activeBot
              ? `Home: ${activeBot.homeDir} · 绑定会话 ${activeBot.sessionId.slice(0, 8)}`
              : "右键聊天线程选择「设为总管家」，或右键项目线程选择「绑定为项目 Bot」"}
          </div>
        </div>
        {activeBot && (
          <div className="flex shrink-0 items-center gap-1">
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
                  resetBotName(
                    activeBot.id,
                    activeBot.displayName.replace(/-bot$/i, ""),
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
                打开原线程
              </Button>
            )}
          </div>
        )}
      </div>

      <div className="reader-scrollbar min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3">
        <div className="rounded-lg border border-border/70 bg-muted/35 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
          Stage 0 交互原型：支持一次 <strong>@多个 Bot</strong> 并发单跳扇出（
          <code>peer_cascade=false</code> · <code>terminal=true</code>），避免回合制死循环。
          常规状态汇报默认写入
          <button
            type="button"
            className="mx-1 underline underline-offset-2 hover:text-foreground"
            onClick={onOpenBoard}
          >
            零唤醒共享白板
          </button>
          。
        </div>

        {visibleMessages.map((msg) => {
          if (msg.role === "user") {
            return (
              <div key={msg.id} className="flex justify-end">
                <div className="max-w-[82%] rounded-2xl bg-primary px-3 py-2 text-[12px] leading-relaxed text-primary-foreground">
                  <div className="whitespace-pre-wrap">{msg.text}</div>
                  {msg.mentions && msg.mentions.length > 0 && (
                    <div className="mt-1 flex flex-wrap gap-1 opacity-90">
                      <span className="rounded bg-black/15 px-1.5 py-0.5 text-[10px]">
                        单跳扇出 {msg.mentions.length} 个 Bot
                      </span>
                    </div>
                  )}
                </div>
              </div>
            );
          }

          if (msg.role === "fanout" && msg.replies) {
            return (
              <div key={msg.id} className="space-y-1.5">
                <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
                  <span>并排扇出回执</span>
                  <span className="rounded bg-muted px-1.5 py-0.5">
                    terminal: true · 禁止互唤
                  </span>
                </div>
                <div className="bot-fanout-grid">
                  {msg.replies.map((reply) => (
                    <article
                      key={`${msg.id}-${reply.botId}`}
                      className="rounded-lg border border-border bg-card p-2.5"
                    >
                      <div className="flex items-center gap-1.5">
                        <BotAvatar avatar={reply.avatar} size={18} />
                        <span className="truncate text-[11px] font-medium">
                          {reply.botName}
                        </span>
                        <span className="ml-auto text-[10px] text-muted-foreground">
                          {formatShortTime(reply.createdAt)}
                        </span>
                      </div>
                      <p className="mt-1.5 text-[11.5px] leading-relaxed text-foreground/90">
                        {reply.text}
                      </p>
                    </article>
                  ))}
                </div>
              </div>
            );
          }

          const sender = msg.senderBotId
            ? allBots.find((b) => b.id === msg.senderBotId)
            : activeBot;
          return (
            <div key={msg.id} className="flex items-start gap-2">
              <BotAvatar avatar={sender?.avatar ?? "orbit"} size={20} className="mt-0.5" />
              <div className="max-w-[85%] rounded-lg border border-border bg-card px-3 py-2 text-[12px] leading-relaxed">
                <div className="mb-1 flex items-center gap-1.5 text-[10px] text-muted-foreground">
                  <span className="font-medium text-foreground/80">
                    {sender?.displayName ?? "总管家"}
                  </span>
                  <span>{formatShortTime(msg.createdAt)}</span>
                </div>
                <div className="whitespace-pre-wrap">{msg.text}</div>
              </div>
            </div>
          );
        })}
      </div>

      <div className="border-t border-border bg-card/50 p-2.5">
        {mentionCandidates.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-1 rounded-md border border-border bg-popover p-1.5">
            {mentionCandidates.map((bot) => (
              <button
                key={bot.id}
                type="button"
                className="flex items-center gap-1.5 rounded px-2 py-1 text-[11px] hover:bg-accent"
                onClick={() => insertMention(bot)}
              >
                <BotAvatar avatar={bot.avatar} size={14} />
                <span>{bot.displayName}</span>
              </button>
            ))}
          </div>
        )}
        {allBots.length > 0 && (
          <div className="mb-1.5 flex flex-wrap items-center gap-1">
            <span className="text-[10px] text-muted-foreground">快捷 @：</span>
            {allBots.map((bot) => (
              <button
                key={bot.id}
                type="button"
                className="inline-flex items-center gap-1 rounded-full border border-border/80 bg-background px-2 py-0.5 text-[10px] text-muted-foreground transition-colors hover:border-primary/50 hover:text-foreground"
                onClick={() => insertMention(bot)}
              >
                <BotAvatar avatar={bot.avatar} size={12} />
                @{bot.displayName}
              </button>
            ))}
          </div>
        )}
        <div className="flex items-end gap-2">
          <Textarea
            rows={2}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="输入指令，可一次 @总管家 @项目-bot 并发单跳询问…"
            className="min-h-14 flex-1 resize-none text-xs!"
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                handleSend();
              }
            }}
          />
          <Button size="sm" onClick={handleSend} disabled={!draft.trim()}>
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
  const postMockNeedsYou = useBotPrototypeStore((s) => s.postMockNeedsYou);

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
      <p className="mt-1 text-[11.5px] leading-relaxed text-muted-foreground">
        {item.summary}
      </p>
      {item.status === "open" ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          {item.options?.map((option) => (
            <Button
              key={option}
              size="xs"
              variant="outline"
              onClick={() => answerInboxItem(item.id, option)}
            >
              {option}
            </Button>
          ))}
          <Button
            size="xs"
            variant="ghost"
            className="ml-auto text-muted-foreground"
            onClick={() => dismissInboxItem(item.id)}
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
            彻底分离「Needs you」审批/决策与静默 FYI 汇报，防止消息风暴。
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button size="xs" variant="ghost" onClick={() => postMockNeedsYou()}>
            模拟待拍板
          </Button>
          <Button size="xs" variant="outline" onClick={() => postChiefDigest()}>
            模拟总管家收菜
          </Button>
        </div>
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
  const [notice, setNotice] = useState("");

  const actingAs = activeBot?.id ?? CHIEF_BOT_ID;
  const isChiefView = !activeBot || activeBot.role === "chief";

  const entries = useMemo(
    () =>
      filter === "all"
        ? blackboard
        : blackboard.filter((item) => item.status === filter),
    [blackboard, filter],
  );

  const submit = () => {
    const created = postBlackboard({
      authorBotId: actingAs,
      kind,
      content,
      workspaceId: activeBot?.workspaceId,
    });
    if (created) {
      setContent("");
      setNotice("已写入白板（Zero-Wake：不会唤醒任何 Bot）。");
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-b border-border/70 bg-card/40 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[13px] font-medium">共享信息白板（Zero-Wake）</h3>
            <p className="text-[11px] text-muted-foreground">
              当前视角：{isChiefView ? "总管家 / 人类（可清理与治理）" : `${activeBot?.displayName}（仅可追加与标记本人误写）`}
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
            placeholder="追加一条跨项目共享状态（零唤醒）…"
            className="h-7 flex-1 text-xs!"
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                submit();
              }
            }}
          />
          <Button size="xs" onClick={submit} disabled={!content.trim()}>
            写入
          </Button>
        </div>
        {notice && (
          <p className="mt-1.5 text-[10.5px] text-sky-600 dark:text-sky-400">
            {notice}
          </p>
        )}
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
                    onClick={() => {
                      const res = flagBlackboard(entry.id, actingAs, "内容需要总管家核对");
                      setNotice(res.ok ? "已标记为待治理（免回，不唤醒对方）。" : res.error ?? "");
                    }}
                  >
                    标记误写
                  </Button>
                )}
                {isChiefView && entry.status !== "resolved" && entry.status !== "purged" && (
                  <>
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => {
                        const res = resolveBlackboard(entry.id, actingAs, "resolve");
                        setNotice(res.ok ? "已标记解决（免回，不唤醒提交者）。" : res.error ?? "");
                      }}
                    >
                      标为已解决
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      className="text-destructive"
                      onClick={() => {
                        const res = resolveBlackboard(entry.id, actingAs, "purge");
                        setNotice(res.ok ? "已清理归档（仅总管家/人类可执行）。" : res.error ?? "");
                      }}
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
