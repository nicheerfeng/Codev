import { Button } from "@/components/ui/button";
import { agentClient, HOST_OPS, type BuiltinSkillInfo } from "@/shared/host-rpc";
import { writeClipboardText } from "@/shared/ui-primitives";
import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useState } from "react";
import { toast } from "sonner";

function statusMeta(status: string): { label: string; cls: string } {
  switch (status) {
    case "enabled":
      return {
        label: "已开启",
        cls: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
      };
    case "on_demand":
      return {
        label: "按需可用",
        cls: "bg-sky-500/15 text-sky-600 dark:text-sky-400",
      };
    default:
      return {
        label: "已关闭",
        cls: "bg-muted text-muted-foreground",
      };
  }
}

export function BuiltinSkillsPanel({
  onJumpTab,
}: {
  onJumpTab: (tab: "browser" | "orchestration" | "bot") => void;
}) {
  const [skills, setSkills] = useState<BuiltinSkillInfo[]>([]);
  const [expandedIds, setExpandedIds] = useState<string[]>([]);
  const [error, setError] = useState<string>("");

  useEffect(() => {
    let active = true;
    void agentClient
      .request<BuiltinSkillInfo[]>(HOST_OPS.hostBuiltinSkillsList, {})
      .then((list) => {
        if (!active) return;
        setSkills(list);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <section className="space-y-3">
      {error && (
        <div
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
        >
          {error}
        </div>
      )}
      <div className="space-y-3">
        {skills.map((skill) => {
          const meta = statusMeta(skill.status);
          const expanded = expandedIds.includes(skill.id);
          return (
            <div
              key={skill.id}
              className={`overflow-hidden rounded-xl border transition-colors ${
                expanded
                  ? "border-border bg-muted/25"
                  : "border-border/70 bg-muted/15 hover:border-border"
              }`}
            >
              <button
                type="button"
                aria-expanded={expanded}
                className="flex w-full items-start gap-3 px-4 py-3.5 text-left transition-colors hover:bg-accent/35"
                onClick={() =>
                  setExpandedIds((prev) =>
                    prev.includes(skill.id)
                      ? prev.filter((id) => id !== skill.id)
                      : [...prev, skill.id],
                  )
                }
              >
                <HugeiconsIcon
                  icon={expanded ? ArrowDown01Icon : ArrowRight01Icon}
                  size={15}
                  className="mt-0.5 shrink-0 text-muted-foreground"
                />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-medium text-foreground">
                      {skill.name}
                    </span>
                    <code className="rounded bg-background/60 px-1.5 py-0.5 text-[10px] text-muted-foreground">
                      {skill.cliCommand}
                    </code>
                    <span
                      className={`ml-auto shrink-0 rounded px-1.5 py-0.5 text-[10px] ${meta.cls}`}
                    >
                      {meta.label}
                    </span>
                  </div>
                  {skill.summary && (
                    <p className="text-[11px] leading-relaxed text-muted-foreground">
                      {skill.summary.replace(/[。.]+$/, "")}
                    </p>
                  )}
                </div>
              </button>

              {expanded && (
                <div className="space-y-2.5 border-t border-border/50 bg-background/40 px-4 py-3.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <code className="min-w-0 flex-1 break-all text-[10px] text-muted-foreground">
                      {skill.path}
                    </code>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        className="h-6 px-2 text-[11px]"
                        onClick={() => {
                          void writeClipboardText(skill.path)
                            .then(() => toast.success("已复制路径"))
                            .catch(() => toast.error("复制失败"));
                        }}
                      >
                        复制路径
                      </Button>
                      {skill.settingsTab && (
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          className="h-6 px-2 text-[11px]"
                          onClick={() => {
                            if (
                              skill.settingsTab === "browser" ||
                              skill.settingsTab === "orchestration" ||
                              skill.settingsTab === "bot"
                            ) {
                              onJumpTab(skill.settingsTab);
                            }
                          }}
                        >
                          前往配置
                        </Button>
                      )}
                    </div>
                  </div>
                  <pre className="reader-scrollbar max-h-80 overflow-y-auto whitespace-pre-wrap break-words rounded border border-border/60 bg-background/60 p-3 font-mono text-[11px] leading-relaxed text-foreground/90">
                    {skill.content}
                  </pre>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
