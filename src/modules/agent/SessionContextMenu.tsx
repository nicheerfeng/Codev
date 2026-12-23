import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
} from "@/components/ui/context-menu";
import { confirmDialog } from "@/lib/confirmDialog";
import { useT } from "@/lib/i18n";
import {
  COMPACT_CONTENT,
  COMPACT_ITEM,
  writeClipboardText,
} from "@/shared/ui-primitives";
import { save } from "@tauri-apps/plugin-dialog";
import {
  canAcceptViewportSlot,
  MAX_AGENT_VIEWPORTS,
  notifyAgent,
  useAgentStore,
} from "./store";
import {
  type Harness,
  isBusy,
  isPiHarness,
  type SessionSummary,
  type SessionView,
} from "./types";

function exportSessionMarkdown(
  view: SessionView | undefined,
  summary: SessionSummary,
) {
  const title = (summary.title || "session").replace(/[\\/:*?"<>|]+/g, "_");
  const lines: string[] = [`# ${summary.title || "Agent 会话"}`, ""];
  for (const m of view?.messages ?? []) {
    if (m.kind === "message") {
      lines.push(`## ${m.role === "user" ? "用户" : "助手"}`);
      if (m.thinking)
        lines.push(
          `<details><summary>思考</summary>\n\n${m.thinking}\n\n</details>`,
        );
      if (m.text) lines.push(m.text);
      lines.push("");
    } else if (m.kind === "toolCall") {
      lines.push(`- [工具] ${m.toolName} (${m.status})`);
    }
  }
  const blob = new Blob([lines.join("\n")], {
    type: "text/markdown;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${title}.md`;
  a.click();
  URL.revokeObjectURL(url);
}

export function subagentDisplayName(session: SessionSummary): string {
  const meta = session.subagent;
  if (!meta) return session.title || "新会话";
  if (
    meta.agentRole &&
    session.title === `${meta.agentName} (${meta.agentRole})`
  ) {
    return meta.agentName;
  }
  return session.title || meta.agentName;
}

export function SessionContextMenuContent({
  session,
  liveSession,
  harnesses,
  mobile,
  onRenameStart,
  onForked,
  onPromoteOrDetach,
}: {
  session: SessionSummary;
  liveSession: SessionSummary | SessionView;
  harnesses: Harness[];
  mobile: boolean;
  onRenameStart: () => void;
  onForked?: (view: SessionView) => Promise<void> | void;
  onPromoteOrDetach?: () => void;
}) {
  const t = useT();
  const command = useAgentStore((s) => s.command);
  const report = useAgentStore((s) => s.report);
  const views = useAgentStore((s) => s.views);
  const maxDepth = useAgentStore((s) => s.orchestrationSettings.maxDepth);
  const busy = isBusy(liveSession);
  const meta = session.subagent;
  const canForkAsSubthread = (meta?.depth ?? 0) + 1 < maxDepth;
  const loadSession = (id: string) =>
    useAgentStore.getState().command<SessionView>("session.open", {}, id);
  const caps =
    views[session.id]?.capabilities ??
    harnesses.find((h) => h.id === session.harnessId)?.capabilities;
  const supportsFork =
    (caps?.supportsFork ?? isPiHarness(session.harnessId)) && !session.readOnly;
  const supportsLiveFork = caps?.supportsLiveFork ?? false;
  const forkBlockedReason =
    liveSession.state === "starting" || liveSession.state === "compacting"
      ? "会话正在启动或压缩中，请稍后再分叉"
      : busy && !supportsLiveFork
        ? "当前代理暂不支持运行中分叉，请等待当前回复完成"
        : undefined;
  const forkBlockedByState = Boolean(forkBlockedReason);
  const runFork = (asSubagent: boolean) => {
    const state = useAgentStore.getState();
    const wasBusy = busy;
    if (!onForked && !canAcceptViewportSlot(state.slots)) {
      notifyAgent(
        `最多支持 ${MAX_AGENT_VIEWPORTS} 个视口，请先清空或关闭一个视口后再分叉`,
        "info",
      );
      return;
    }
    void loadSession(session.id)
      .then(() =>
        useAgentStore
          .getState()
          .command<SessionView>(
            "session.fork",
            asSubagent ? { asSubagent: true } : {},
            session.id,
          ),
      )
      .then((view) => {
        useAgentStore.setState((s) => ({
          sessions: { ...s.sessions, [view.id]: view },
          views: { ...s.views, [view.id]: view },
        }));
        if (wasBusy) {
          notifyAgent("已从最近完成的回复分叉新会话", "info");
        }
        if (onForked) return onForked(view);
        return useAgentStore.getState().select(view.id);
      })
      .catch(report);
  };

  return (
    <ContextMenuContent className={COMPACT_CONTENT}>
      <ContextMenuItem className={COMPACT_ITEM} onSelect={onRenameStart}>
        {t("Rename")}
      </ContextMenuItem>
      {supportsFork && (
        <>
          <ContextMenuItem
            className={COMPACT_ITEM}
            disabled={forkBlockedByState}
            title={forkBlockedReason}
            onSelect={() => runFork(false)}
          >
            分叉线程
          </ContextMenuItem>
          <ContextMenuItem
            className={COMPACT_ITEM}
            disabled={forkBlockedByState || !canForkAsSubthread}
            title={
              forkBlockedReason ??
              (canForkAsSubthread
                ? undefined
                : `${t("Max recursion depth")} (${maxDepth})`)
            }
            onSelect={() => runFork(true)}
          >
            {t("Fork as subthread")}
          </ContextMenuItem>
        </>
      )}
      {!mobile && (
        <ContextMenuItem
          className={COMPACT_ITEM}
          onSelect={() =>
            void loadSession(session.id)
              .then((view) => {
                if (!view.nativeSessionPath)
                  throw new Error("当前线程没有本地会话路径");
                return writeClipboardText(view.nativeSessionPath);
              })
              .catch(report)
          }
        >
          复制会话路径
        </ContextMenuItem>
      )}
      <ContextMenuItem
        className={COMPACT_ITEM}
        onSelect={() =>
          void loadSession(session.id)
            .then((view) => exportSessionMarkdown(view, session))
            .catch(report)
        }
      >
        导出 Markdown
      </ContextMenuItem>
      {!mobile && isPiHarness(session.harnessId) && (
        <ContextMenuItem
          className={COMPACT_ITEM}
          onSelect={() =>
            void (async () => {
              const title = (session.title || "Pi 会话").replace(
                /[\\/:*?"<>|]/g,
                "_",
              );
              const outputPath = await save({
                title: "导出完整 Pi 会话",
                defaultPath: `${title}.html`,
                filters: [{ name: "网页", extensions: ["html"] }],
              });
              if (!outputPath) return;
              await useAgentStore
                .getState()
                .command("session.export_html", { outputPath }, session.id);
              notifyAgent("已导出完整 Pi 会话");
            })().catch(report)
          }
        >
          导出完整网页
        </ContextMenuItem>
      )}
      <ContextMenuSeparator className="my-0.5" />
      {busy && !session.readOnly && (
        <ContextMenuItem
          className={COMPACT_ITEM}
          onSelect={() => {
            void command("session.cancel", {}, session.id).catch(report);
          }}
        >
          {t("Stop current turn")}
        </ContextMenuItem>
      )}
      <ContextMenuItem
        className={COMPACT_ITEM}
        onSelect={() =>
          void command(
            "session.pin",
            { value: !session.pinned },
            session.id,
          ).catch(report)
        }
      >
        {session.pinned ? "取消置顶" : "置顶"}
      </ContextMenuItem>
      <ContextMenuItem
        className={COMPACT_ITEM}
        disabled={busy}
        onSelect={() =>
          void command(
            "session.archive",
            { value: !session.archived },
            session.id,
          ).catch(report)
        }
      >
        {session.archived ? "恢复线程" : "归档线程"}
      </ContextMenuItem>
      {meta && !session.readOnly && !meta.promoted && onPromoteOrDetach && (
        <ContextMenuItem className={COMPACT_ITEM} onSelect={onPromoteOrDetach}>
          {meta.adopted ? t("Detach to top-level") : t("Promote to top-level")}
        </ContextMenuItem>
      )}
      <ContextMenuItem
        className={COMPACT_ITEM}
        onSelect={() => {
          const run = () =>
            void command(
              "session.close",
              busy ? { force: true } : {},
              session.id,
            ).catch(report);
          if (!busy) {
            run();
            return;
          }
          void confirmDialog("该线程正在运行，确定要断开并终止任务吗？", {
            title: "终止任务",
            kind: "warning",
            okLabel: "强制断开",
            cancelLabel: "取消",
          }).then((confirmed) => {
            if (confirmed) run();
          });
        }}
      >
        {busy ? "强制断开并终止任务" : "断开代理进程"}
      </ContextMenuItem>
      <ContextMenuItem
        className={`${COMPACT_ITEM} text-destructive`}
        disabled={busy}
        onSelect={() => {
          void confirmDialog(
            `确认永久删除「${meta ? subagentDisplayName(session) : session.title}」？`,
            {
              title: "删除线程",
              kind: "warning",
              okLabel: "删除",
              cancelLabel: "取消",
            },
          ).then((confirmed) => {
            if (confirmed)
              void command("session.delete", {}, session.id).catch(report);
          });
        }}
      >
        删除线程
      </ContextMenuItem>
    </ContextMenuContent>
  );
}
