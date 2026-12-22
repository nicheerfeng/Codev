import { Button } from "@/components/ui/button";
import { useT } from "@/lib/i18n";
import { isBusy, type RunOutcome } from "@/shared/host-rpc";
import { HarnessIcon } from "./HarnessIcon";
import { useAgentStore } from "./store";
import type { ParsedSubagentCall } from "./subagentParser";

function outcomeMeta(
  outcome: RunOutcome | null | undefined,
  t: (s: string) => string,
): { label: string; cls: string } | null {
  switch (outcome) {
    case "completed":
      return { label: t("Completed"), cls: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400" };
    case "failed":
      return { label: t("Failed"), cls: "bg-red-500/15 text-red-600 dark:text-red-400" };
    case "cancelled":
      return { label: t("Cancelled"), cls: "bg-amber-500/15 text-amber-600 dark:text-amber-400" };
    case "budget_exceeded":
      return { label: t("Budget exceeded"), cls: "bg-orange-500/15 text-orange-600 dark:text-orange-400" };
    case "interrupted":
      return { label: t("Interrupted"), cls: "bg-amber-500/15 text-amber-600 dark:text-amber-400" };
    default:
      return null;
  }
}

export function SubagentInvocationCard({
  parsed,
  runningTool,
  failed,
  parentSessionId,
  parentReadOnly,
}: {
  parsed: ParsedSubagentCall;
  runningTool?: boolean;
  failed?: boolean;
  parentSessionId?: string;
  parentReadOnly?: boolean;
}) {
  const t = useT();
  const childSession = useAgentStore((s) =>
    parsed.sessionId ? s.sessions[parsed.sessionId] : undefined,
  );
  const childView = useAgentStore((s) =>
    parsed.sessionId ? s.views[parsed.sessionId] : undefined,
  );
  const parentSessionReadOnly = useAgentStore((s) =>
    parentSessionId ? Boolean(s.sessions[parentSessionId]?.readOnly) : false,
  );
  const effectiveParentReadOnly = Boolean(parentReadOnly || parentSessionReadOnly);
  const harnesses = useAgentStore((s) => s.harnesses);
  const command = useAgentStore((s) => s.command);
  const report = useAgentStore((s) => s.report);

  const live = childView ?? childSession;
  const meta = childSession?.subagent;
  const harnessId = live?.harnessId ?? parsed.harnessId ?? "pi-rust";
  const harness = harnesses.find((h) => h.id === harnessId);
  const name = meta?.agentName ?? parsed.name ?? parsed.op;
  const role = meta?.agentRole ?? parsed.role;
  const accessMode = meta?.accessMode ?? parsed.accessMode;
  const runSeq = meta?.runSeq ?? parsed.runSeq;
  const busy = live ? isBusy(live) : Boolean(runningTool);
  const outcome = !busy
    ? outcomeMeta(meta?.lastOutcome ?? parsed.lastOutcome, t)
    : null;
  const canStop = Boolean(
    parsed.sessionId &&
      busy &&
      !effectiveParentReadOnly &&
      !childSession?.readOnly,
  );

  const opLabel: Record<ParsedSubagentCall["op"], string> = {
    spawn: t("Spawn subagent"),
    wait: t("Wait subagent"),
    send: t("Send to subagent"),
    rename: t("Rename subagent"),
    stop: t("Stop subagent"),
    list: t("List subagents"),
    read: t("Read subagent"),
    archive: t("Archive subagent"),
    models: t("List models"),
  };

  return (
    <div
      className={`my-1.5 rounded-md border px-3 py-2 text-xs transition-colors ${
        failed
          ? "border-red-500/40 bg-red-500/5"
          : busy
            ? "border-teal-500/35 bg-teal-500/5"
            : "border-border/70 bg-muted/35"
      }`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <HarnessIcon
          harnessId={harnessId}
          harness={harness}
          readOnly={accessMode === "read_only"}
          size={14}
        />
        <span className="font-medium text-foreground">{name}</span>
        {role && (
          <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
            {role}
          </span>
        )}
        <span className="text-[10px] text-muted-foreground">{opLabel[parsed.op]}</span>
        {runSeq !== undefined && runSeq > 0 && (
          <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-mono text-muted-foreground">
            #{runSeq}
          </span>
        )}
        {accessMode && (
          <span
            className={`rounded px-1.5 py-0.5 text-[10px] ${
              accessMode === "read_only"
                ? "bg-sky-500/15 text-sky-600 dark:text-sky-400"
                : "bg-amber-500/15 text-amber-600 dark:text-amber-400"
            }`}
          >
            {accessMode === "read_only" ? t("Read-only") : t("Write")}
          </span>
        )}
        <div className="ml-auto flex items-center gap-1.5">
          {busy ? (
            <span className="inline-flex items-center gap-1 rounded bg-teal-500/15 px-1.5 py-0.5 text-[10px] text-teal-600 dark:text-teal-300">
              <span className="size-1.5 rounded-full bg-teal-500 animate-pulse" />
              {t("Running")}
            </span>
          ) : outcome ? (
            <span className={`rounded px-1.5 py-0.5 text-[10px] ${outcome.cls}`}>
              {outcome.label}
            </span>
          ) : failed ? (
            <span className="rounded bg-red-500/15 px-1.5 py-0.5 text-[10px] text-red-600 dark:text-red-400">
              {t("Failed")}
            </span>
          ) : null}
          {canStop && parsed.sessionId && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="h-6 px-2 text-[11px] text-amber-600 hover:text-amber-500"
              onClick={() => {
                void command("session.cancel", {}, parsed.sessionId).catch(report);
              }}
            >
              {t("Stop")}
            </Button>
          )}
        </div>
      </div>
      {parsed.summary && (
        <p className="mt-1.5 line-clamp-3 whitespace-pre-wrap break-words text-[11px] leading-relaxed text-muted-foreground">
          {parsed.summary}
        </p>
      )}
    </div>
  );
}
