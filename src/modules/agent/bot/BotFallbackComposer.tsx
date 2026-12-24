import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useAgentStore } from "../store";
import { BotAvatar } from "./BotAvatar";
import { parseBotMentions, useBotPrototypeStore } from "./store";
import type { BotBinding } from "./types";
import { HOST_OPS } from "@/shared/host-rpc";

/** Fallback composer used when no bound session view is loaded yet or host is offline. */
export function BotFallbackComposer({
  activeBot,
  allBots,
  connection,
  onDispatchFanOut,
}: {
  activeBot: BotBinding | null;
  allBots: BotBinding[];
  connection: string;
  onDispatchFanOut: (targets: string[], text: string) => Promise<void>;
}) {
  const enqueuePendingAction = useBotPrototypeStore((s) => s.enqueuePendingAction);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [mentionOpen, setMentionOpen] = useState(false);
  const [mentionIndex, setMentionIndex] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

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
      if (
        mentionedIds.length > 1 ||
        (mentionedIds.length === 1 && mentionedIds[0] !== activeBot?.id)
      ) {
        await onDispatchFanOut(mentionedIds, text);
      } else if (activeBot) {
        await useAgentStore
          .getState()
          .command(HOST_OPS.sessionPrompt, { text }, activeBot.sessionId);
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
    <div className="relative bg-background p-2">
      {mentionCandidates.length > 0 && (
        <div
          role="listbox"
          aria-label="选择要 @ 的 Bot"
          className="absolute right-2 bottom-full left-2 z-20 mb-1.5 max-h-48 overflow-y-auto rounded-lg border border-border bg-popover p-1 shadow-lg"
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
          className="min-h-[clamp(44px,7.5dvh,72px)] flex-1 resize-none text-xs!"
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
  );
}
