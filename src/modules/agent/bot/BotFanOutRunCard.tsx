import { useAgentStore } from "../store";
import { isBusy, type AgentMessage } from "../types";
import { BotAvatar } from "./BotAvatar";
import type { BotFanOutRun } from "./types";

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

export function FanOutRunCard({ run }: { run: BotFanOutRun }) {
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
