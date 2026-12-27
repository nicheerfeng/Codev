import { Button } from "@/components/ui/button";
import { useT } from "@/lib/i18n";
import { agentClient, HOST_OPS, type BuiltinSkillInfo } from "@/shared/host-rpc";
import {
  SettingAccordionRow,
  SettingCard,
  SettingNote,
  SettingSegmentedControl,
  SettingStatusText,
  writeClipboardText,
} from "@/shared/ui-primitives";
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

function displaySkillName(
  skill: BuiltinSkillInfo,
  t: (text: string) => string,
): string {
  return skill.id === "codev-agent" ? t("Agent Orchestration") : skill.name;
}

function isSkillEnabled(
  skill: BuiltinSkillInfo,
  browserEnabled: boolean,
): boolean {
  if (skill.id === "codev-web") return browserEnabled;
  return skill.status === "enabled";
}

export function BuiltinSkillsPanel() {
  const t = useT();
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
        ariaLabel={t("Built-in skill groups")}
        value={group}
        onChange={(next) => {
          setGroup(next);
          setExpandedId(null);
        }}
        options={[
          { value: "bot", label: t("Bot Steward") },
          { value: "orchestration", label: t("Agent Orchestration") },
          { value: "system", label: t("System Capabilities") },
        ]}
      />

      {visibleSkills.length === 0 ? (
        !error && <SettingNote>{t("No built-in skills")}</SettingNote>
      ) : (
        <SettingCard>
          {visibleSkills.map((skill) => {
            const expanded = expandedId === skill.id;
            const enabled = isSkillEnabled(skill, browserEnabled);
            return (
              <SettingAccordionRow
                key={skill.id}
                expanded={expanded}
                onToggle={() => setExpandedId(expanded ? null : skill.id)}
                title={displaySkillName(skill, t)}
                meta={
                  <code className="shrink-0 rounded bg-muted/60 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                    {skill.cliCommand}
                  </code>
                }
                actions={
                  expanded && skill.path ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      className="text-muted-foreground hover:text-foreground"
                      onClick={() => {
                        void writeClipboardText(skill.path)
                          .then(() => toast.success(t("Path copied")))
                          .catch(() => toast.error(t("Copy failed")));
                      }}
                    >
                      {t("Copy Path")}
                    </Button>
                  ) : undefined
                }
                trailing={
                  <SettingStatusText
                    tone={enabled ? "active" : "muted"}
                    label={enabled ? t("Enabled") : t("Disabled")}
                  />
                }
              >
                {skill.summary && (
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    {skill.summary.replace(/[。.]+$/, "")}
                  </p>
                )}
                <pre className="reader-scrollbar max-h-80 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-border/50 bg-background/60 p-3 font-mono text-[11px] leading-relaxed text-foreground/90">
                  {skill.content}
                </pre>
              </SettingAccordionRow>
            );
          })}
        </SettingCard>
      )}
    </section>
  );
}
