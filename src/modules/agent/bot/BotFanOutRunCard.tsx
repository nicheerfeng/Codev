import LinkSquare02Icon from "@hugeicons/core-free-icons/LinkSquare02Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { Button } from "@/components/ui/button";
import { AgentMarkdown } from "../AgentMarkdown";
import { useAgentStore } from "../store";
import { isBusy, type AgentMessage } from "../types";
import { BotAvatar } from "./BotAvatar";
import type { BotFanOutRun } from "./types";

interface TargetOutcome {
  reply: { text: string; streaming: boolean } | null;
  errorText: string | null;
}

/**
 * Locate live streaming reply / post-mail error in the target session transcript
 * anchored strictly to `<codev-mail id="{mailId}"` (never brittle array indices).
 */
export function resolveFanOutTargetOutcome(
  messages: AgentMessage[] | undefined,
  mailId: string | undefined,
  viewError?: string | null,
): TargetOutcome {
  let reply: TargetOutcome["reply"] = null;
  let errorText: string | null = null;
  if (messages && messages.length > 0 && mailId) {
    const marker = `<codev-mail id="${mailId}"`;
    let anchorIdx = -1;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (m.kind === "message" && m.role === "user" && m.text.includes(marker)) {
        anchorIdx = i;
        break;
      }
    }
    if (anchorIdx >= 0) {
      for (let i = messages.length - 1; i > anchorIdx; i -= 1) {
        const m = messages[i];
        if (!reply && m.kind === "message" && m.role === "assistant" && m.text.trim()) {
          reply = { text: m.text, streaming: Boolean(m.streaming) };
        } else if (
          !errorText &&
          m.kind === "notice" &&
          (m.isError || m.status === "error" || m.status === "failed") &&
          m.text.trim()
        ) {
          errorText = m.text.trim();
        }
        if (reply && errorText) break;
      }
    }
  }
  if (!errorText && viewError && viewError.trim()) {
    errorText = viewError.trim();
  }
  return { reply, errorText };
}

export function FanOutRunCard({
  run,
  onJumpToSession,
}: {
  run: BotFanOutRun;
  onJumpToSession?: (sessionId: string) => void;
}) {
  const views = useAgentStore((s) => s.views);
  const sessions = useAgentStore((s) => s.sessions);

  const recipientNames = run.targets
    .map((t) => `@${t.displayName ?? t.actorId}`)
    .join(" ");

  return (
    <div className="space-y-1.5">
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-2xl bg-muted px-3 py-2 text-[12px] leading-relaxed text-foreground">
          <div className="mb-0.5 text-[10px] text-muted-foreground">
            你 → {recipientNames}
          </div>
          <div className="whitespace-pre-wrap">{run.text}</div>
        </div>
      </div>
      <div className="bot-fanout-grid">
        {run.targets.map((target) => {
          const liveView = target.sessionId ? views[target.sessionId] : undefined;
          const liveSummary = target.sessionId ? sessions[target.sessionId] : undefined;
          const busy = liveView ? isBusy(liveView) : liveSummary ? isBusy(liveSummary) : false;
          const status = target.status ?? (target.accepted ? "accepted" : "failed");
          const settledReply = target.replyBody?.trim() || null;
          const live = resolveFanOutTargetOutcome(
            liveView?.messages,
            target.mailId,
            liveView?.error,
          );

          const isFailed =
            !target.accepted ||
            status === "failed" ||
            status === "timed_out" ||
            status === "cancelled" ||
            status === "unknown";
          const isReplied = status === "replied";
          const isPending = !isFailed && !isReplied;
          const displayText = settledReply ?? live.reply?.text ?? null;
          const isStreaming = isPending && Boolean(live.reply?.streaming);
          const errorMessage = target.error ?? (isFailed ? settledReply ?? live.errorText : null);

          const statusText = isFailed
            ? status === "timed_out"
              ? "已超时"
              : "派发失败"
            : isReplied
              ? "已回复"
              : busy || isStreaming
                ? "执行中…"
                : status === "queued" || status === "delivering"
                  ? "投递中…"
                  : "等待执行…";

          const statusClass = isFailed
            ? "text-destructive font-medium"
            : isReplied
              ? "text-emerald-600 dark:text-emerald-400"
              : "text-amber-600 dark:text-amber-300";

          return (
            <article
              key={`${run.fanoutId}-${target.mailId ?? target.actorId}`}
              className={`rounded-lg border p-2.5 ${
                isFailed
                  ? "border-destructive/40 bg-destructive/5"
                  : "border-border bg-card"
              }`}
            >
              <div className="flex items-center gap-1.5">
                <BotAvatar avatar={target.avatar ?? "orbit"} size={16} />
                <span className="min-w-0 truncate text-[11px] font-medium">
                  {target.displayName ?? target.actorId}
                </span>
                <span className={`ml-auto shrink-0 whitespace-nowrap text-[10px] ${statusClass}`}>
                  {statusText}
                </span>
                {target.sessionId && onJumpToSession && (
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label="打开原线程"
                    title="打开原线程"
                    className="size-5 shrink-0"
                    onClick={() => onJumpToSession(target.sessionId!)}
                  >
                    <HugeiconsIcon icon={LinkSquare02Icon} size={11} />
                  </Button>
                )}
              </div>
              <div
                className={`mt-1.5 break-words text-[11.5px] leading-relaxed [overflow-wrap:anywhere] ${
                  isFailed ? "text-destructive" : "text-foreground/90"
                }`}
              >
                {isFailed ? (
                  errorMessage ?? "派发失败，请点击右上角查看原线程"
                ) : displayText ? (
                  <div className="agent-markdown bot-markdown">
                    <AgentMarkdown isAnimating={isStreaming}>
                      {displayText}
                    </AgentMarkdown>
                  </div>
                ) : isReplied ? (
                  <span className="text-muted-foreground">
                    已完成执行（可点右上角查看原线程完整过程）。
                  </span>
                ) : (
                  <span className="text-muted-foreground">
                    已通过邮箱投递，正在等待 {target.displayName ?? "Bot"} 处理…
                  </span>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
