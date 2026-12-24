import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatShortTime } from "./helpers";
import { CHIEF_BOT_ID, useBotPrototypeStore } from "./store";
import type {
  BlackboardEntryKind,
  BlackboardStatus,
  BotBinding,
} from "./types";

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
