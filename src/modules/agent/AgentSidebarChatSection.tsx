import type { ReactNode } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { COMPACT_CONTENT, COMPACT_ITEM } from "@/shared/ui-primitives";
import { CHAT_GROUP_ID } from "./AgentSidebarStorage";
import { HarnessIcon } from "./HarnessIcon";
import type { Harness, SessionSummary } from "./types";

export interface AgentSidebarChatSectionProps {
  collapsed: boolean;
  onToggleCollapse: () => void;
  chatOpen: boolean;
  hasActiveChat: boolean;
  quickHarnesses: string[];
  harnesses: Harness[];
  creating: boolean;
  mobile?: boolean;
  search: string;
  chatRows: SessionSummary[];
  chatVisible: SessionSummary[];
  renderSessionRow: (session: SessionSummary) => ReactNode;
  onStartChatSession: (harnessId: string) => void;
  onPiRustSettings?: () => void;
  onShowMore: () => void;
}

export function AgentSidebarChatSection({
  collapsed,
  onToggleCollapse,
  chatOpen,
  hasActiveChat,
  quickHarnesses,
  harnesses,
  creating,
  mobile,
  search,
  chatRows,
  chatVisible,
  renderSessionRow,
  onStartChatSession,
  onPiRustSettings,
  onShowMore,
}: AgentSidebarChatSectionProps) {
  return (
    <section
      className="agent-project-group"
      data-agent-chat-section=""
      data-chat-group-id={CHAT_GROUP_ID}
    >
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            className={`agent-sidebar-root agent-chat-heading ${!chatOpen && hasActiveChat ? "is-live" : ""}`}
          >
            <button
              type="button"
              className="agent-group-toggle"
              aria-expanded={!collapsed}
              onClick={onToggleCollapse}
            >
              <HugeiconsIcon
                icon={collapsed ? ArrowRight01Icon : ArrowDown01Icon}
                size={12}
              />
              <span className="truncate">聊天</span>
              {!chatOpen && hasActiveChat && (
                <span
                  role="img"
                  aria-label="聊天运行中"
                  className="agent-state-dot is-working agent-project-activity"
                />
              )}
            </button>
            <div className="agent-project-actions">
              {quickHarnesses.map((id) => {
                const harness = harnesses.find((item) => item.id === id);
                if (
                  !harness ||
                  (harness.capabilities.installableInApp && !harness.installed)
                ) {
                  return null;
                }
                return (
                  <button
                    type="button"
                    key={id}
                    disabled={creating}
                    title={`使用 ${harness.displayName} 新建聊天`}
                    aria-label={`使用 ${harness.displayName} 新建聊天`}
                    onClick={() => onStartChatSession(id)}
                  >
                    <HarnessIcon harnessId={id} harness={harness} />
                  </button>
                );
              })}
            </div>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent className={COMPACT_CONTENT}>
          {harnesses.map((harness) => (
            <ContextMenuItem
              key={harness.id}
              className={COMPACT_ITEM}
              disabled={
                creating ||
                (mobile &&
                  harness.capabilities.installableInApp &&
                  !harness.installed)
              }
              onSelect={() => {
                if (
                  harness.capabilities.installableInApp &&
                  !harness.installed
                ) {
                  onPiRustSettings?.();
                } else {
                  onStartChatSession(harness.id);
                }
              }}
            >
              <HarnessIcon harnessId={harness.id} harness={harness} />
              {harness.capabilities.installableInApp && !harness.installed
                ? mobile
                  ? `配置 ${harness.displayName}（需桌面端安装）`
                  : `配置 ${harness.displayName}`
                : `使用 ${harness.displayName} 新建聊天`}
            </ContextMenuItem>
          ))}
        </ContextMenuContent>
      </ContextMenu>
      {chatOpen && (
        <>
          {!chatRows.length && (
            <p className="agent-sidebar-empty">
              {search ? "暂无匹配聊天" : "暂无聊天，悬停选择代理开始"}
            </p>
          )}
          {chatVisible.map(renderSessionRow)}
          {chatRows.length > chatVisible.length && (
            <button
              type="button"
              className="agent-sidebar-empty"
              onClick={onShowMore}
            >
              显示更多（{chatRows.length - chatVisible.length}）
            </button>
          )}
        </>
      )}
    </section>
  );
}
