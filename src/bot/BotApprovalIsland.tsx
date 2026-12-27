import "../styles/globals.css";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  disconnectDesktop,
  subscribeBotStorageSync,
  useAgentStore,
  useBotStore,
} from "@/modules/agent";
import { ThemeProvider } from "@/modules/theme";
import { isTauri } from "@/shared/ipc";

export interface BotApprovalIslandProps {
  chiefName: string;
  onExpandWorkspace: () => void;
  onCollapse: () => void;
}

/**
 * Compact floating approval island for `bot-float`: lets the user approve, reply,
 * or dismiss open `needs_you` items without switching back to the main window.
 */
export default function BotApprovalIsland({
  chiefName,
  onExpandWorkspace,
  onCollapse,
}: BotApprovalIslandProps) {
  const inbox = useBotStore((s) => s.inbox);
  const answerInboxItem = useBotStore((s) => s.answerInboxItem);
  const dismissInboxItem = useBotStore((s) => s.dismissInboxItem);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    const unsub = subscribeBotStorageSync();
    if (isTauri()) {
      void useAgentStore.getState().initDesktop().catch(() => {});
    }
    return () => {
      unsub();
      disconnectDesktop();
    };
  }, []);

  const openItems = inbox.filter(
    (item) => item.status === "open" && item.severity === "needs_you",
  );

  const handleAnswer = async (id: string, answer: string) => {
    const trimmed = answer.trim();
    if (!trimmed) return;
    setBusyId(id);
    try {
      await answerInboxItem(id, trimmed);
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
    } catch (err) {
      toast.error(String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleDismiss = async (id: string) => {
    setBusyId(id);
    try {
      await dismissInboxItem(id);
    } catch (err) {
      toast.error(String(err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <ThemeProvider manageWindowMaterial={false}>
      <TooltipProvider>
        <div className="flex h-screen w-screen flex-col overflow-hidden rounded-xl border border-border/70 bg-background/95 text-foreground shadow-xl backdrop-blur-xl">
          <header
            data-tauri-drag-region
            className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 px-3 py-2"
          >
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-[12.5px] font-semibold">
                {chiefName} · 审批岛
              </span>
              {openItems.length > 0 && (
                <span className="rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-300">
                  {openItems.length}
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={onExpandWorkspace}
              >
                工作台
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={onCollapse}
              >
                收起
              </Button>
            </div>
          </header>

          <div className="reader-scrollbar min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3">
            {openItems.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
                <p className="text-[12.5px] font-medium">当前没有待拍板事项</p>
                <p className="text-[11px] text-muted-foreground">
                  常规进度静默收纳，需要你确认时会在这里弹出。
                </p>
                <div className="mt-1 flex items-center gap-2">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={onExpandWorkspace}
                  >
                    打开完整工作台
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={onCollapse}
                  >
                    收起悬浮球
                  </Button>
                </div>
              </div>
            ) : (
              openItems.map((item) => {
                const draft = drafts[item.id] ?? "";
                const busy = busyId === item.id;
                return (
                  <article
                    key={item.id}
                    className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-2.5"
                  >
                    <div className="flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
                      <span className="font-medium text-amber-700 dark:text-amber-300">
                        {item.botName || chiefName}
                      </span>
                      <span>等你拍板</span>
                    </div>
                    <h4 className="mt-1 text-[12px] font-medium leading-snug">
                      {item.title}
                    </h4>
                    {item.summary && (
                      <p className="mt-1 line-clamp-4 whitespace-pre-wrap text-[11px] leading-relaxed text-muted-foreground">
                        {item.summary}
                      </p>
                    )}

                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      {item.options?.map((option) => (
                        <Button
                          key={option}
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={busy}
                          onClick={() => void handleAnswer(item.id, option)}
                        >
                          {option}
                        </Button>
                      ))}
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={busy}
                        className="ml-auto text-muted-foreground"
                        onClick={() => void handleDismiss(item.id)}
                      >
                        已知晓
                      </Button>
                    </div>

                    <form
                      className="mt-2 flex items-center gap-1.5"
                      onSubmit={(event) => {
                        event.preventDefault();
                        void handleAnswer(item.id, draft);
                      }}
                    >
                      <input
                        type="text"
                        value={draft}
                        disabled={busy}
                        onChange={(e) =>
                          setDrafts((prev) => ({
                            ...prev,
                            [item.id]: e.target.value,
                          }))
                        }
                        placeholder="或输入简短指示直接回复…"
                        className="h-6 min-w-0 flex-1 rounded-md border border-border/70 bg-background/80 px-2 text-[11px] outline-none focus:border-primary/60"
                      />
                      <Button
                        type="submit"
                        size="xs"
                        variant="secondary"
                        disabled={busy || !draft.trim()}
                      >
                        回复
                      </Button>
                    </form>
                  </article>
                );
              })
            )}
          </div>
        </div>
      </TooltipProvider>
    </ThemeProvider>
  );
}
