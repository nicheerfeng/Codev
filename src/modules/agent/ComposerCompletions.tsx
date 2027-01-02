import { Switch } from "@/components/ui/switch";
import Search01Icon from "@hugeicons/core-free-icons/Search01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import type { KeyboardEvent, RefObject } from "react";
import { referenceTrigger } from "./sessionReferences";
import type { SessionView } from "./types";

export type ComposerInvocation = {
  token: string;
  label: string;
  description?: string;
  group: "命令" | "技能" | "线程" | "Bot";
  source: string;
  local?: "compact" | "fork";
};

export type ComposerInvocationTrigger = {
  prefix: "/" | "$" | "@";
  start: number;
  end: number;
  query: string;
};

export function invocationTrigger(
  text: string,
  cursor: number,
): ComposerInvocationTrigger | null {
  const before = text.slice(0, cursor);
  const slash = before.match(/^\/([^\s/]*)$/u);
  if (slash) return { prefix: "/", start: 0, end: cursor, query: slash[1] };
  const dollar = before.match(/(?:^|\s)\$([^\s$]*)$/u);
  if (dollar)
    return {
      prefix: "$",
      start: cursor - dollar[1].length - 1,
      end: cursor,
      query: dollar[1],
    };
  return referenceTrigger(before);
}

export function ComposerCompletions({
  trigger,
  pickingThread,
  session,
  skillsLoading,
  matches,
  busy,
  menuIndex,
  allWorkspaces,
  menuRef,
  threadSearchRef,
  onQueryChange,
  onMenuKeyDown,
  onAllWorkspacesChange,
  onHoverIndex,
  onChoose,
}: {
  trigger: ComposerInvocationTrigger;
  pickingThread: boolean;
  session: SessionView;
  skillsLoading: boolean;
  matches: ComposerInvocation[];
  busy: boolean;
  menuIndex: number;
  allWorkspaces: boolean;
  menuRef: RefObject<HTMLDivElement | null>;
  threadSearchRef: RefObject<HTMLInputElement | null>;
  onQueryChange: (query: string) => void;
  onMenuKeyDown: (e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => boolean;
  onAllWorkspacesChange: (checked: boolean) => void;
  onHoverIndex: (index: number) => void;
  onChoose: (entry: ComposerInvocation) => void;
}) {
  return (
    <div
      data-web-overlay="true"
      className="agent-invocation-menu flex flex-col"
      ref={menuRef}
    >
      {pickingThread && (
        <div className="mb-1 flex shrink-0 items-center gap-3 border-b border-border/70 px-1.5 pt-1 pb-2">
          <label
            data-glass-input=""
            className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-border bg-background/60 px-2 text-muted-foreground focus-within:border-ring"
          >
            <HugeiconsIcon icon={Search01Icon} size={14} className="shrink-0" />
            <input
              ref={threadSearchRef}
              type="search"
              aria-label="搜索引用线程"
              placeholder="搜索线程关键词"
              className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
              value={trigger.query}
              onChange={(e) => onQueryChange(e.target.value)}
              onKeyDown={onMenuKeyDown}
            />
          </label>
          <label
            className="flex shrink-0 cursor-pointer items-center gap-2 pr-1 text-[11px] text-muted-foreground"
            title="开启后搜索全部工作区，关闭后仅搜索当前工作区"
          >
            <Switch
              size="sm"
              aria-label="全局搜索"
              checked={allWorkspaces}
              onCheckedChange={onAllWorkspacesChange}
            />
            {allWorkspaces ? "全部工作区" : "当前工作区"}
          </label>
        </div>
      )}
      <div
        className="reader-scrollbar min-h-0 overflow-y-auto"
        role="listbox"
        aria-label={
          pickingThread
            ? "引用线程"
            : trigger.prefix === "$"
              ? "技能"
              : "命令与技能"
        }
      >
        {!pickingThread && (session.state === "starting" || skillsLoading) ? (
          <div className="agent-invocation-empty">正在加载…</div>
        ) : !pickingThread && !session.instanceId ? (
          <div className="agent-invocation-empty">代理未连接</div>
        ) : matches.length === 0 ? (
          <div className="agent-invocation-empty">
            没有匹配的
            {pickingThread
              ? "线程"
              : trigger.prefix === "$"
                ? "技能"
                : "命令或技能"}
          </div>
        ) : (
          matches.map((entry, index) => (
            <button
              key={`${entry.source}:${entry.token}`}
              type="button"
              role="option"
              aria-selected={index === menuIndex % matches.length}
              disabled={!!entry.local && busy}
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => onHoverIndex(index)}
              onClick={() => onChoose(entry)}
            >
              <span
                className="agent-invocation-name max-w-[55%] truncate"
                title={entry.label}
              >
                {entry.group === "Bot" ? `@${entry.label}` : entry.label}
              </span>
              <span className="agent-invocation-description">
                {entry.description}
              </span>
              <span className="agent-invocation-source">
                {entry.local
                  ? "Codev"
                  : entry.group === "Bot"
                    ? `Bot · ${entry.source}`
                    : entry.group === "技能"
                      ? `${entry.source} · 技能`
                      : entry.source}
              </span>
            </button>
          ))
        )}
      </div>
    </div>
  );
}
