import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { agentClient, HOST_OPS, type BuiltinSkillInfo } from "@/shared/host-rpc";
import {
  SettingCard,
  SettingNote,
  SettingSegmentedControl,
  writeClipboardText,
} from "@/shared/ui-primitives";
import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { useAgentStore } from "./store";

type SkillGroup = "bot" | "orchestration" | "system";

function groupForSkill(id: string): SkillGroup {
  if (
    id.startsWith("codev-bot") ||
    id === "codev-handoff" ||
    id === "codev-chief-reflect"
  ) {
    return "bot";
  }
  if (id === "codev-agent" || id === "session") {
    return "orchestration";
  }
  return "system";
}

function displaySkillName(skill: BuiltinSkillInfo): string {
  return skill.id === "codev-agent" ? "智能体编排" : skill.name;
}

function isSkillEnabled(
  skill: BuiltinSkillInfo,
  browserEnabled: boolean,
): boolean {
  if (skill.id === "codev-web") return browserEnabled;
  return skill.status === "enabled";
}

export function BuiltinSkillsPanel() {
  const browserEnabled = useAgentStore((s) => s.browserEnabled);
  const [skills, setSkills] = useState<BuiltinSkillInfo[]>([]);
  const [group, setGroup] = useState<SkillGroup>("bot");
  const [expandedId, setExpandedId] = useState<string | null>(null);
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

  const visibleSkills = useMemo(
    () => skills.filter((skill) => groupForSkill(skill.id) === group),
    [skills, group],
  );

  return (
    <section className="space-y-3">
      {error && (
        <SettingNote tone="destructive" role="alert">
          {error}
        </SettingNote>
      )}

      <SettingSegmentedControl<SkillGroup>
        ariaLabel="内置技能分组"
        value={group}
        onChange={(next) => {
          setGroup(next);
          setExpandedId(null);
        }}
        options={[
          { value: "bot", label: "Bot 管家" },
          { value: "orchestration", label: "智能体编排" },
          { value: "system", label: "系统能力" },
        ]}
      />

      {visibleSkills.length === 0 ? (
        !error && <SettingNote>暂无内置技能</SettingNote>
      ) : (
        <SettingCard>
          {visibleSkills.map((skill) => {
            const expanded = expandedId === skill.id;
            const enabled = isSkillEnabled(skill, browserEnabled);
            return (
              <div key={skill.id}>
                <div className="flex min-h-[40px] items-center gap-2 px-3.5 py-1.5 transition-colors hover:bg-accent/25">
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => setExpandedId(expanded ? null : skill.id)}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  >
                    <HugeiconsIcon
                      icon={expanded ? ArrowDown01Icon : ArrowRight01Icon}
                      size={12}
                      className="shrink-0 text-muted-foreground/70"
                    />
                    <span className="truncate text-[12px] font-medium text-foreground">
                      {displaySkillName(skill)}
                    </span>
                    <code className="shrink-0 rounded bg-muted/60 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                      {skill.cliCommand}
                    </code>
                  </button>

                  <div className="flex shrink-0 items-center gap-2.5">
                    {expanded && skill.path && (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        className="text-muted-foreground hover:text-foreground"
                        onClick={() => {
                          void writeClipboardText(skill.path)
                            .then(() => toast.success("已复制路径"))
                            .catch(() => toast.error("复制失败"));
                        }}
                      >
                        复制路径
                      </Button>
                    )}
                    <span
                      className={cn(
                        "inline-flex shrink-0 items-center gap-1.5 text-[11px]",
                        enabled
                          ? "text-foreground/75"
                          : "text-muted-foreground/60",
                      )}
                    >
                      <span
                        aria-hidden="true"
                        className={cn(
                          "size-1.5 shrink-0 rounded-full",
                          enabled
                            ? "bg-emerald-500/80"
                            : "bg-muted-foreground/40",
                        )}
                      />
                      {enabled ? "已启用" : "未启用"}
                    </span>
                  </div>
                </div>

                {expanded && (
                  <div className="space-y-2.5 border-t border-border/30 bg-muted/15 px-3.5 py-3">
                    {skill.summary && (
                      <p className="text-[11px] leading-relaxed text-muted-foreground">
                        {skill.summary.replace(/[。.]+$/, "")}
                      </p>
                    )}
                    <pre className="reader-scrollbar max-h-80 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-border/50 bg-background/60 p-3 font-mono text-[11px] leading-relaxed text-foreground/90">
                      {skill.content}
                    </pre>
                  </div>
                )}
              </div>
            );
          })}
        </SettingCard>
      )}
    </section>
  );
}
