import { useState } from "react";
import { toast } from "sonner";
import { HOST_OPS } from "@/shared/host-rpc";
import { useAgentStore } from "../store";
import { formatSpecialNoticePreview, splitReferences } from "../sessionReferences";
import { formatShortTime } from "./helpers";

type MailRow = {
  id: string;
  kind: string;
  fromSessionId: string;
  body: string;
  readAt: number | null;
  createdAt: number;
};

function mailKindLabel(kind: string): string {
  switch (kind) {
    case "subagent_result":
      return "子代理回执";
    case "ask":
      return "提问";
    case "reply":
      return "回复";
    case "send":
      return "来信";
    default:
      return kind || "邮件";
  }
}

function rowPreview(row: MailRow): string {
  const parsed = splitReferences(row.body);
  return (
    formatSpecialNoticePreview(parsed) ||
    parsed.text.trim().slice(0, 140) ||
    row.body.slice(0, 140)
  );
}

/**
 * 人类侧的邮箱可见性入口：Bot 面板侧栏上的未读徽标，展开后直接查看
 * 子代理回执 / 跨会话邮件，不必等主 agent 回合把内容写进对话。
 */
export function BotMailBadge({
  sessionId,
  collapsed,
}: {
  sessionId: string;
  collapsed: boolean;
}) {
  const unread = useAgentStore(
    (s) => s.sessions[sessionId]?.unreadMail ?? s.views[sessionId]?.unreadMail ?? 0,
  );
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<MailRow[]>([]);
  const [loading, setLoading] = useState(false);

  if (!sessionId || unread <= 0) return null;

  const load = () => {
    setLoading(true);
    void useAgentStore
      .getState()
      .command<{ messages: MailRow[] }>(
        HOST_OPS.sessionMailList,
        { limit: 20 },
        sessionId,
      )
      .then((res) => setRows(res.messages ?? []))
      .catch((err) => toast.error(String(err)))
      .finally(() => setLoading(false));
  };

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next) load();
  };

  const markRead = (id: string) => {
    void useAgentStore
      .getState()
      .command(HOST_OPS.sessionMailRead, { ids: [id] }, sessionId)
      .then(() => setRows((prev) => prev.filter((row) => row.id !== id)))
      .catch((err) => toast.error(String(err)));
  };

  if (collapsed) {
    return (
      <button
        type="button"
        title={`${unread} 条未读邮箱`}
        className="bot-ws-nav-item is-collapsed"
        onClick={toggle}
      >
        <span className="bot-ws-corner-badge">{unread > 99 ? "99+" : unread}</span>
      </button>
    );
  }

  return (
    <div className="min-w-0">
      <button
        type="button"
        title={`${unread} 条未读邮箱`}
        className="flex w-full items-center justify-between rounded px-1.5 py-0.5 text-[10px] text-sky-600 hover:bg-accent/50 dark:text-sky-400"
        onClick={toggle}
      >
        <span>✉ 邮箱 {unread}</span>
        <span className="text-[9px] text-muted-foreground">
          {open ? "收起" : "展开"}
        </span>
      </button>
      {open && (
        <div className="mt-1 space-y-1 rounded-md border border-border/60 bg-card/60 p-1.5">
          {loading && (
            <div className="text-[10px] text-muted-foreground">加载中…</div>
          )}
          {!loading && rows.length === 0 && (
            <div className="text-[10px] text-muted-foreground">没有未读消息</div>
          )}
          {rows.map((row) => (
            <div
              key={row.id}
              className="rounded border border-border/50 px-1.5 py-1 text-[10.5px]"
            >
              <div className="flex items-center gap-1">
                <span className="rounded bg-sky-500/15 px-1 py-0.5 text-[9px] text-sky-600 dark:text-sky-400">
                  {mailKindLabel(row.kind)}
                </span>
                <span className="ml-auto text-[9px] text-muted-foreground">
                  {formatShortTime(row.createdAt)}
                </span>
              </div>
              <p className="mt-1 line-clamp-3 whitespace-pre-wrap break-words text-muted-foreground">
                {rowPreview(row)}
              </p>
              {row.readAt === null && (
                <button
                  type="button"
                  className="mt-1 text-[9px] text-muted-foreground underline"
                  onClick={() => markRead(row.id)}
                >
                  标记已读
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
