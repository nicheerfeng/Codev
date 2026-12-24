import LinkSquare02Icon from "@hugeicons/core-free-icons/LinkSquare02Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { Streamdown } from "streamdown";
import { Button } from "@/components/ui/button";
import { MarkdownLink, MarkdownTable } from "@/modules/markdown";
import { useAgentStore } from "../store";
import { isBusy, type AgentMessage } from "../types";
import { BotAvatar } from "./BotAvatar";
import type { BotFanOutRun } from "./types";

const fanoutMarkdownComponents = { a: MarkdownLink, table: MarkdownTable };
const FANOUT_STREAMDOWN_CONTROLS = { code: { copy: true, download: false }, table: false } as const;

interface TargetOutcome {
  reply: { text: string; streaming: boolean } | null;
  errorText: string | null;
}

export function resolveFanOutTargetOutcome(
  messages: AgentMessage[] | undefined,
  baselineCount: number,
  viewError?: string | null,
): TargetOutcome {
  let reply: TargetOutcome["reply"] = null;
  let errorText: string | null = null;
  const safeStart = Math.max(0, baselineCount);
  if (messages && messages.length > safeStart) {
    for (let i = messages.length - 1; i >= safeStart; i -= 1) {
      const m = messages[i];
      if (!reply && m.kind === "message" && m.role === "assistant") {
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

  const label =
    run.targets.length === 1
      ? "单跳派发 · 1 个 Bot"
      : `单跳并发派发 · ${run.targets.length} 个 Bot`;

  return (
    <div className="space-y-1.5">
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-2xl bg-muted px-3 py-2 text-[12px] leading-relaxed text-foreground">
          <div className="whitespace-pre-wrap">{run.text}</div>
          <div className="mt-1 text-[10px] text-muted-foreground">{label}</div>
        </div>
      </div>
      <div className="bot-fanout-grid">
        {run.targets.map((target) => {
          const liveView = target.sessionId ? views[target.sessionId] : undefined;
          const liveSummary = target.sessionId ? sessions[target.sessionId] : undefined;
          const busy = liveView ? isBusy(liveView) : liveSummary ? isBusy(liveSummary) : false;
          const { reply, errorText } = resolveFanOutTargetOutcome(
            liveView?.messages,
            target.baselineMsgCount ?? 0,
            liveView?.error,
          );
          const isFailed = !target.accepted || (!busy && !reply?.text && Boolean(errorText));
          const isDone = Boolean(reply?.text) && !busy && !reply?.streaming;
          const isNoReplyIdle =
            target.accepted && Boolean(liveView) && !busy && !reply?.text && !errorText;

          const statusText = !target.accepted
            ? "未送达"
            : busy || reply?.streaming
              ? "生成中…"
              : isDone
                ? "已完成"
                : isFailed
                  ? "执行失败"
                  : isNoReplyIdle
                    ? "暂无回复"
                    : "已派发";

          const statusClass = isFailed
            ? "text-destructive font-medium"
            : isDone
              ? "text-emerald-600 dark:text-emerald-400"
              : busy || reply?.streaming
                ? "text-amber-600 dark:text-amber-300"
                : "text-muted-foreground";

          return (
            <article
              key={`${run.fanoutId}-${target.actorId}`}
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
                {!target.accepted ? (
                  target.error ?? "派发失败"
                ) : reply?.text ? (
                  <div className="agent-markdown bot-markdown">
                    <Streamdown
                      isAnimating={reply.streaming}
                      controls={FANOUT_STREAMDOWN_CONTROLS}
                      components={fanoutMarkdownComponents}
                    >
                      {reply.text}
                    </Streamdown>
                  </div>
                ) : busy ? (
                  "正在等待真实会话回复…"
                ) : errorText ? (
                  errorText
                ) : isNoReplyIdle ? (
                  "会话已结束，未返回回复（可点右上角跳转原线程）。"
                ) : (
                  "已投递至真实会话，等待状态同步…"
                )}
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
