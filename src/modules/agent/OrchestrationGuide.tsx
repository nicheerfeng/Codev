import { useT } from "@/lib/i18n";
import { SettingSectionHeader } from "@/shared/ui-primitives";

export function OrchestrationGuide() {
  const t = useT();
  return (
    <div className="space-y-3">
      <SettingSectionHeader
        title={t("Notes & role presets")}
        description={t(
          "Full CLI commands are maintained in Built-in Skills (single source SKILL.md)",
        )}
      />
      <div className="reader-scrollbar max-h-64 space-y-3 overflow-y-auto rounded-lg border border-border/70 bg-muted/20 p-3.5 text-xs leading-relaxed text-muted-foreground">
        <section className="space-y-1.5">
          <h4 className="font-medium text-foreground">
            {t("Role presets (.agents/subagents/*.yaml)")}
          </h4>
          <pre className="overflow-x-auto rounded border border-border/60 bg-background/60 p-2.5 font-mono text-[11px] leading-snug text-foreground/90">
{`name: reviewer
role: code-reviewer
harness: pi-rust
model: pharma-ds/deepseek-flash
thinking: high
access: workspace_write
instructions: |
  Review architecture boundaries, edge cases, and regressions with file references.`}
          </pre>
        </section>

        <section className="space-y-1.5">
          <h4 className="font-medium text-foreground">
            {t("Troubleshooting notes")}
          </h4>
          <ul className="list-disc space-y-1 pl-5">
            <li>
              <strong className="text-foreground">
                {t("OAuth concurrency rejection")}
              </strong>
              {" — "}
              {t(
                "Same OAuth identity cannot run parallel subagents; pick an API-key model via agent models or another harness",
              )}
            </li>
            <li>
              <strong className="text-foreground">
                {t("Windows PowerShell & stdin")}
              </strong>
              {" — "}
              {t(
                "Prefix quoted paths with &, strip \\r from ID files, and pass multi-line prompts via --stdin-json",
              )}
            </li>
            <li>
              <strong className="text-foreground">
                {t("CRLF & ID resolution")}
              </strong>
              {" — "}
              {t(
                "codev session matches sessionId; codev agent matches sessionId or agent_name",
              )}
            </li>
            <li>
              <strong className="text-foreground">
                {t("Model self-report is unreliable")}
              </strong>
              {" — "}
              {t(
                "Trust agent list or native JSONL metadata over prompt self-introspection",
              )}
            </li>
            <li>
              <strong className="text-foreground">
                {t("Remote read-only devices")}
              </strong>
              {" — "}
              {t(
                "Write operations in codev agent and codev session are blocked on read-only remote devices",
              )}
            </li>
          </ul>
        </section>
      </div>
    </div>
  );
}
