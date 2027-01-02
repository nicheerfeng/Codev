import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import { Input } from "@/components/ui/input";
import { useT } from "@/lib/i18n";
import {
  type Harness,
  isBusy,
  type RunOutcome,
  type SessionSummary,
  type SessionView,
  statusLabel, HOST_OPS } from "@/shared/host-rpc";
import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { useState } from "react";
import { HarnessIcon } from "./HarnessIcon";
import {
  SessionContextMenuContent,
  subagentDisplayName,
} from "./SessionContextMenu";
import { useAgentStore } from "./store";

function outcomeLabel(
  outcome: RunOutcome | null | undefined,
  t: (s: string) => string,
) {
  switch (outcome) {
    case "completed":
      return { text: t("Completed"), cls: "text-emerald-500" };
    case "failed":
      return { text: t("Failed"), cls: "text-red-500" };
    case "cancelled":
      return { text: t("Cancelled"), cls: "text-amber-500" };
    case "budget_exceeded":
      return { text: t("Budget exceeded"), cls: "text-orange-500" };
    case "interrupted":
      return { text: t("Interrupted"), cls: "text-amber-500" };
    default:
      return null;
  }
}

export function SubagentParentCapsule({
  childrenSessions,
  views,
  expanded,
  onToggle,
}: {
  childrenSessions: SessionSummary[];
  views: Record<string, SessionView>;
  expanded: boolean;
  onToggle: () => void;
}) {
  const t = useT();
  if (!childrenSessions.length) return null;
  const activeCount = childrenSessions.filter((c) =>
    isBusy(views[c.id] ?? c),
  ).length;
  const visibleCount = childrenSessions.filter(
    (c) => !c.archived || isBusy(views[c.id] ?? c),
  ).length;
  const countText =
    activeCount > 0
      ? `${activeCount}/${visibleCount || childrenSessions.length}`
      : `${visibleCount || childrenSessions.length}`;

  return (
    <button
      type="button"
      className={`mr-1 flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] leading-none transition-colors hover:bg-accent ${
        activeCount > 0
          ? "bg-teal-500/15 text-teal-600 dark:text-teal-300"
          : "bg-muted/70 text-muted-foreground"
      }`}
      aria-expanded={expanded}
      title={
        activeCount > 0
          ? t("Subagents running — click to expand")
          : t("Subagents — click to expand")
      }
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
    >
      {activeCount > 0 && (
        <span
          aria-hidden="true"
          className="size-1.5 rounded-full bg-teal-500 animate-pulse"
        />
      )}
      <HugeiconsIcon
        icon={expanded ? ArrowDown01Icon : ArrowRight01Icon}
        size={10}
      />
      <span>{countText}</span>
    </button>
  );
}

export function SubagentChildList({
  childrenSessions,
  childrenByParent,
  views,
  harnesses,
  selected,
  slots,
  mobile = false,
  onOpen,
  visited = new Set<string>(),
}: {
  childrenSessions: SessionSummary[];
  childrenByParent?: Map<string, SessionSummary[]>;
  views: Record<string, SessionView>;
  harnesses: Harness[];
  selected: string | null;
  slots: Array<string | null>;
  mobile?: boolean;
  onOpen: (id: string) => void;
  visited?: Set<string>;
}) {
  const t = useT();
  const [renaming, setRenaming] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const command = useAgentStore((s) => s.command);
  const promoteSubagent = useAgentStore((s) => s.promoteSubagent);
  const report = useAgentStore((s) => s.report);

  const visible = childrenSessions
    .filter((c) => !c.archived || isBusy(views[c.id] ?? c))
    .slice()
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return b.updatedAt - a.updatedAt;
    });

  const finishRename = (child: SessionSummary) => {
    const next = draftName.trim();
    const current = subagentDisplayName(child);
    setRenaming(null);
    if (next && next !== current && next !== child.title) {
      void command(HOST_OPS.sessionRename, { title: next }, child.id).catch(report);
    }
  };

  return (
    <div className="ml-5 border-l border-border/60 pl-2 py-0.5 space-y-0.5">
      {visible.map((child) => {
        const live = views[child.id] ?? child;
        const meta = child.subagent;
        const busy = isBusy(live);
        const active = selected === child.id || slots.includes(child.id);
        const outcome = !busy ? outcomeLabel(meta?.lastOutcome, t) : null;
        const harness = harnesses.find((h) => h.id === child.harnessId);
        const displayName = subagentDisplayName(child);
        const nextVisited = new Set(visited);
        nextVisited.add(child.id);
        const grandchildren = (childrenByParent?.get(child.id) ?? []).filter(
          (g) => !nextVisited.has(g.id),
        );

        return (
          <div key={child.id}>
          <ContextMenu>
            <ContextMenuTrigger asChild>
              {renaming === child.id ? (
                <form
                  className="flex min-w-0 flex-1 px-1 py-0.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    finishRename(child);
                  }}
                >
                  <Input
                    autoFocus
                    aria-label={t("Rename")}
                    value={draftName}
                    onChange={(e) => setDraftName(e.target.value)}
                    onBlur={() => finishRename(child)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") setRenaming(null);
                    }}
                    className="h-6 text-[11px]!"
                  />
                </form>
              ) : (
                <button
                  type="button"
                  data-agent-subagent-row={child.id}
                  className={`flex w-full items-center gap-1.5 rounded px-2 py-1 text-left text-[11px] transition-colors hover:bg-accent/70 ${
                    active
                      ? "bg-accent text-foreground font-medium"
                      : "text-muted-foreground"
                  } ${child.archived ? "opacity-65" : ""}`}
                  title={`${displayName}\n${harness?.displayName ?? child.harnessId} · ${statusLabel(live.state)}${meta?.adopted ? ` · ${t("Adopted")}` : ""}`}
                  onClick={() => onOpen(child.id)}
                >
                  <span
                    aria-hidden="true"
                    className={`agent-state-dot ${busy ? "is-working" : meta?.lastOutcome === "failed" || meta?.lastOutcome === "budget_exceeded" ? "is-waiting" : ""}`}
                  />
                  <HarnessIcon
                    harnessId={child.harnessId}
                    harness={harness}
                    size={12}
                  />
                  <span className="min-w-0 flex-1 truncate">
                    {child.pinned ? "· " : ""}
                    {displayName}
                  </span>
                  {child.tmpFork && (
                    <span
                      title="临时旁路分叉（父会话删除或重启 Host 后自动清理）"
                      className="shrink-0 rounded bg-amber-500/15 px-1 py-px text-[9px] font-mono font-medium text-amber-500 dark:text-amber-400"
                    >
                      tmp
                    </span>
                  )}
                  {(child.unreadMail ?? 0) > 0 && (
                    <span
                      title={`${child.unreadMail} 条未读邮件`}
                      className="shrink-0 rounded-full bg-sky-500/15 px-1 py-px text-[9px] text-sky-600 dark:text-sky-400 tabular-nums"
                    >
                      ✉ {child.unreadMail}
                    </span>
                  )}
                  {meta?.agentRole && (
                    <span className="shrink-0 truncate max-w-16 rounded bg-muted px-1 py-px text-[9px]">
                      {meta.agentRole}
                    </span>
                  )}
                  {outcome && !busy && (
                    <span className={`shrink-0 text-[9px] ${outcome.cls}`}>
                      {outcome.text}
                    </span>
                  )}
                </button>
              )}
            </ContextMenuTrigger>
            <SessionContextMenuContent
              session={child}
              liveSession={live}
              harnesses={harnesses}
              mobile={mobile}
              onRenameStart={() => {
                setRenaming(child.id);
                setDraftName(displayName);
              }}
              onPromoteOrDetach={() => {
                void promoteSubagent(child.id).catch(report);
              }}
            />
          </ContextMenu>
          {grandchildren.length > 0 && (
            <SubagentChildList
              childrenSessions={grandchildren}
              childrenByParent={childrenByParent}
              views={views}
              harnesses={harnesses}
              selected={selected}
              slots={slots}
              mobile={mobile}
              onOpen={onOpen}
              visited={nextVisited}
            />
          )}
          </div>
        );
      })}
    </div>
  );
}
