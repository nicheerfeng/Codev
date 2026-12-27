import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { confirmDialog } from "@/lib/confirmDialog";
import { COMPACT_CONTENT, COMPACT_ITEM } from "@/shared/ui-primitives";
import { HugeiconsIcon } from "@hugeicons/react";
import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import { HarnessIcon } from "./HarnessIcon";
import { subagentDisplayName } from "./SessionContextMenu";
import { isChatWorkspace, type SessionSummary, type Workspace } from "./types";

export function ArchivedSessionsSection({
  archive,
  onToggleArchive,
  search,
  totalArchivedCount,
  archivedRows,
  workspaces,
  selected,
  onChoose,
  onRestore,
  onDelete,
}: {
  archive: boolean;
  onToggleArchive: () => void;
  search: string;
  totalArchivedCount: number;
  archivedRows: SessionSummary[];
  workspaces: Workspace[];
  selected: string | null;
  onChoose: (session: SessionSummary) => void;
  onRestore: (sessionId: string) => void;
  onDelete: (sessionId: string) => void;
}) {
  return (
    <section className="mx-1 mt-2.5 border-t border-border/65 pt-2.5">
      <button
        type="button"
        className="flex min-h-[26px] w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
        aria-expanded={archive}
        onClick={onToggleArchive}
      >
        <HugeiconsIcon
          icon={archive ? ArrowDown01Icon : ArrowRight01Icon}
          size={12}
        />
        <span>已归档</span>
        <span className="ml-auto tabular-nums">{totalArchivedCount}</span>
      </button>
      {(archive || search.trim().length > 0) && (
        <div className="mt-1 flex flex-col gap-0.5">
          {archivedRows.length === 0 ? (
            <p className="agent-sidebar-empty">暂无归档会话</p>
          ) : (
            archivedRows.map((session) => {
              const ws = workspaces.find((w) => w.id === session.workspaceId);
              return (
                <ContextMenu key={session.id}>
                  <ContextMenuTrigger asChild>
                    <div
                      className={`agent-session-row ${session.id === selected ? "is-selected" : ""}`}
                      data-agent-session-row={session.id}
                    >
                      <button
                        type="button"
                        className="agent-session-select"
                        onClick={() => onChoose(session)}
                      >
                        <HarnessIcon
                          harnessId={session.harnessId}
                          size={12}
                          readOnly={session.readOnly}
                        />
                        <span className="min-w-0 flex-1 truncate">
                          {session.subagent
                            ? subagentDisplayName(session)
                            : session.title}
                        </span>
                        {session.subagent && (
                          <small className="shrink-0 rounded bg-muted px-1 py-px text-[9px]">
                            {session.subagent.adopted ? "已收编" : "子代理"}
                          </small>
                        )}
                        {ws && (
                          <small>
                            {isChatWorkspace(ws) ? "聊天" : ws.title}
                          </small>
                        )}
                      </button>
                    </div>
                  </ContextMenuTrigger>
                  <ContextMenuContent className={COMPACT_CONTENT}>
                    <ContextMenuItem
                      className={COMPACT_ITEM}
                      onSelect={() => onRestore(session.id)}
                    >
                      恢复线程
                    </ContextMenuItem>
                    <ContextMenuItem
                      className={`${COMPACT_ITEM} text-destructive`}
                      onSelect={() => {
                        void confirmDialog(
                          `确认永久删除「${session.title}」？`,
                          {
                            title: "删除线程",
                            kind: "warning",
                            okLabel: "删除",
                            cancelLabel: "取消",
                          },
                        ).then((confirmed) => {
                          if (confirmed) onDelete(session.id);
                        });
                      }}
                    >
                      删除线程
                    </ContextMenuItem>
                  </ContextMenuContent>
                </ContextMenu>
              );
            })
          )}
        </div>
      )}
    </section>
  );
}
