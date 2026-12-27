import type { PointerEvent as ReactPointerEvent, RefObject } from "react";
import {
  ContextMenu,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { Input } from "@/components/ui/input";
import { BotAvatar } from "./bot/BotAvatar";
import type { BotBinding } from "./bot/types";
import { HarnessIcon } from "./HarnessIcon";
import { SessionContextMenuContent } from "./SessionContextMenu";
import { useAgentStore } from "./store";
import { SubagentChildList, SubagentParentCapsule } from "./SubagentTree";
import {
  isBusy,
  statusLabel,
  type Harness,
  type SessionSummary,
  type SessionView,
} from "./types";

export interface AgentSidebarSessionRowProps {
  session: SessionSummary;
  liveSession: SessionSummary | SessionView;
  boundBot?: BotBinding;
  childList: SessionSummary[];
  childrenByParent: Map<string, SessionSummary[]>;
  subagentsExpanded: boolean;
  onToggleSubagents: () => void;
  onExpandSubagents: () => void;
  views: Record<string, SessionView>;
  harnesses: Harness[];
  selected: string | null;
  slots: Array<string | null>;
  unread: string[];
  mobile?: boolean;
  dropClass: string;
  renaming: boolean;
  renameValue: string;
  onRenameChange: (value: string) => void;
  onRenameStart: (initial: string) => void;
  onRenameCancel: () => void;
  onRenameSubmit: () => void;
  selectTimerRef: RefObject<ReturnType<typeof setTimeout> | null>;
  suppressClickRef: RefObject<boolean>;
  onChoose: (session: SessionSummary) => void;
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerCancel: () => void;
}

export function AgentSidebarSessionRow({
  session,
  liveSession,
  boundBot,
  childList,
  childrenByParent,
  subagentsExpanded,
  onToggleSubagents,
  onExpandSubagents,
  views,
  harnesses,
  selected,
  slots,
  unread,
  mobile,
  dropClass,
  renaming,
  renameValue,
  onRenameChange,
  onRenameStart,
  onRenameCancel,
  onRenameSubmit,
  selectTimerRef,
  suppressClickRef,
  onChoose,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
}: AgentSidebarSessionRowProps) {
  const displayTitle = boundBot?.displayName ?? session.title;
  const clearSelectTimer = () => {
    if (selectTimerRef.current) clearTimeout(selectTimerRef.current);
    selectTimerRef.current = null;
  };

  return (
    <div>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            className={`agent-session-row ${session.id === selected ? "is-selected" : ""} ${dropClass}`}
            data-agent-session-row={session.id}
            onContextMenu={clearSelectTimer}
          >
            {renaming ? (
              <form
                className="flex min-w-0 flex-1"
                onSubmit={(e) => {
                  e.preventDefault();
                  onRenameSubmit();
                }}
              >
                <Input
                  autoFocus
                  aria-label="重命名会话"
                  value={renameValue}
                  onChange={(e) => onRenameChange(e.target.value)}
                  onBlur={onRenameSubmit}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") onRenameCancel();
                  }}
                  className="h-6 text-xs!"
                />
              </form>
            ) : (
              <button
                type="button"
                className="agent-session-select"
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerCancel}
                onLostPointerCapture={onPointerCancel}
                onDoubleClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  clearSelectTimer();
                  onRenameStart(displayTitle);
                }}
                onKeyDown={(e) => {
                  if (e.key === "F2") {
                    e.preventDefault();
                    clearSelectTimer();
                    onRenameStart(displayTitle);
                  }
                }}
                onClick={() => {
                  if (suppressClickRef.current) {
                    suppressClickRef.current = false;
                    return;
                  }
                  clearSelectTimer();
                  selectTimerRef.current = setTimeout(() => {
                    selectTimerRef.current = null;
                    onChoose(session);
                  }, 220);
                }}
                title={`${displayTitle}${boundBot ? (boundBot.role === "chief" ? " · 全局总管家（永久置顶，不可删除）" : " · 项目 Bot（永久置顶，不可删除）") : ""}\n${harnesses.find((h) => h.id === session.harnessId)?.displayName ?? session.harnessId} · ${statusLabel(liveSession.state)}\n可拖拽排序或拖入视口；双击或 F2 重命名`}
              >
                <span
                  role="img"
                  aria-label={
                    views[session.id]?.pendingRequests?.length
                      ? "等待输入"
                      : isBusy(liveSession)
                        ? "运行中"
                        : unread.includes(session.id)
                          ? "已完成，待查看"
                          : "就绪"
                  }
                  className={`agent-state-dot ${views[session.id]?.pendingRequests?.length ? "is-waiting" : isBusy(liveSession) ? "is-working" : unread.includes(session.id) ? "is-unread" : ""}`}
                />
                {boundBot ? (
                  <BotAvatar avatar={boundBot.avatar} size={15} />
                ) : (
                  <HarnessIcon
                    harnessId={session.harnessId}
                    harness={harnesses.find((h) => h.id === session.harnessId)}
                    readOnly={session.readOnly}
                    size={14}
                  />
                )}
                <span className="min-w-0 flex-1 truncate">
                  {!boundBot && session.pinned ? "· " : ""}
                  {displayTitle || "新会话"}
                </span>
                {boundBot && (
                  <span
                    className={`bot-sidebar-badge ${boundBot.role === "chief" ? "is-chief" : ""}`}
                  >
                    {boundBot.role === "chief" ? "Master" : "Bot"}
                  </span>
                )}
              </button>
            )}
            {!renaming && (session.unreadMail ?? 0) > 0 && (
              <span
                title={`${session.unreadMail} 条未读邮件`}
                className="mr-1 shrink-0 rounded-full bg-sky-500/15 px-1.5 py-0.5 text-[10px] leading-none text-sky-600 dark:text-sky-400 tabular-nums"
              >
                ✉ {session.unreadMail}
              </span>
            )}
            {!renaming && childList.length > 0 && (
              <SubagentParentCapsule
                childrenSessions={childList}
                views={views}
                expanded={subagentsExpanded}
                onToggle={onToggleSubagents}
              />
            )}
          </div>
        </ContextMenuTrigger>
        <SessionContextMenuContent
          session={session}
          liveSession={liveSession}
          harnesses={harnesses}
          mobile={Boolean(mobile)}
          onRenameStart={() => onRenameStart(displayTitle)}
          onForked={(view) => {
            if (view.subagent?.originParentSessionId === session.id) {
              onExpandSubagents();
            }
          }}
        />
      </ContextMenu>
      {subagentsExpanded && childList.length > 0 && (
        <SubagentChildList
          childrenSessions={childList}
          childrenByParent={childrenByParent}
          views={views}
          harnesses={harnesses}
          selected={selected}
          slots={slots}
          mobile={Boolean(mobile)}
          onOpen={(childId) => {
            void useAgentStore
              .getState()
              .select(childId)
              .catch((err) => useAgentStore.getState().report(err));
          }}
        />
      )}
    </div>
  );
}
