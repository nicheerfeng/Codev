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
  notifyAgent,
  useAgentStore,
} from "./store";
import {
  type Harness,
  isBusy,
  isChatWorkspace,
  isPiHarness,
  type SessionSummary,
  type SessionView,
} from "./types";
import { CHIEF_BOT_ID, useBotStore } from "./bot/store";
import { HOST_OPS } from "@/shared/host-rpc";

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
  const workspaces = useAgentStore((s) => s.workspaces);
  const maxDepth = useAgentStore((s) => s.orchestrationSettings.maxDepth);
  const botMap = useBotStore((s) => s.bots);
  const botEnabled = useBotStore((s) => s.botConfig.enabled);
  const bindChief = useBotStore((s) => s.bindChief);
  const bindProjectBot = useBotStore((s) => s.bindProjectBot);
  const unbindBot = useBotStore((s) => s.unbindBot);
  const workspace = workspaces.find((w) => w.id === session.workspaceId);
  const isChat = isChatWorkspace(workspace);
  const boundBot = Object.values(botMap).find(
    (bot) => bot.sessionId === session.id,
  );
  const workspaceProjectBot = !isChat
    ? Object.values(botMap).find(
        (bot) => bot.role === "project" && bot.workspaceId === session.workspaceId,
      )
    : undefined;
  const existingChief = botMap[CHIEF_BOT_ID];
  const busy = isBusy(liveSession);
  const meta = session.subagent;
  const canForkAsSubthread = (meta?.depth ?? 0) + 1 < maxDepth;
  const loadSession = (id: string) =>
    useAgentStore.getState().command<SessionView>(HOST_OPS.sessionOpen, {}, id);
  const harnessObj = harnesses.find((h) => h.id === session.harnessId);
  const caps = views[session.id]?.capabilities ?? harnessObj?.capabilities;
  const supportsFork =
    (caps?.supportsFork ?? isPiHarness(harnessObj ?? session.harnessId)) && !session.readOnly;
  const supportsLiveFork = caps?.supportsLiveFork ?? false;
  const forkBlockedReason =
    liveSession.state === "starting" || liveSession.state === "compacting"
      ? "会话正在启动或压缩中，请稍后再分叉"
      : busy && !supportsLiveFork
        ? "当前代理暂不支持运行中分叉，请等待当前回复完成"
        : undefined;
  const forkBlockedByState = Boolean(forkBlockedReason);
  const runFork = (asSubagent: boolean) => {
    const wasBusy = busy;
    void loadSession(session.id)
      .then(() =>
        useAgentStore
          .getState()
          .command<SessionView>(
            HOST_OPS.sessionFork,
            asSubagent ? { asSubagent: true } : {},
            session.id,
          ),
      )
      .then((view) => {
        useAgentStore.setState((s) => ({
          sessions: { ...s.sessions, [view.id]: view },
          views: { ...s.views, [view.id]: view },
        }));
        notifyAgent(
          wasBusy
            ? `已从最近完成的回复分叉：${view.title}`
            : `已分叉：${view.title}`,
          "info",
        );
        if (onForked) return onForked(view);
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
      {!mobile && isPiHarness(harnesses.find((h) => h.id === session.harnessId) ?? session.harnessId) && (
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
                .command(HOST_OPS.sessionExportHtml, { outputPath }, session.id);
              notifyAgent("已导出完整 Pi 会话");
            })().catch(report)
          }
        >
          导出完整网页
        </ContextMenuItem>
      )}
      <ContextMenuSeparator className="my-0.5" />
      {!session.archived &&
        !session.readOnly &&
        isChat &&
        (botEnabled || boundBot?.role === "chief") && (
        <ContextMenuItem
          className={COMPACT_ITEM}
          onSelect={() => {
            if (boundBot?.role === "chief") {
              void unbindBot(boundBot.id)
                .then(() => notifyAgent("已解绑总管家", "info"))
                .catch(report);
              return;
            }
            void bindChief({
              workspaceId: session.workspaceId,
              sessionId: session.id,
            })
              .then((next) =>
                notifyAgent(`已设为全局唯一总管家：${next.displayName}`, "info"),
              )
              .catch(report);
          }}
        >
          {boundBot?.role === "chief"
            ? "解绑总管家"
            : existingChief
              ? "替换为总管家"
              : "设为总管家"}
        </ContextMenuItem>
      )}
      {!session.archived &&
        !session.readOnly &&
        !isChat &&
        workspace &&
        (botEnabled || boundBot?.role === "project") && (
        <ContextMenuItem
          className={COMPACT_ITEM}
          onSelect={() => {
            if (boundBot?.role === "project") {
              void unbindBot(boundBot.id)
                .then(() => notifyAgent(`已解绑项目 Bot：${boundBot.displayName}`, "info"))
                .catch(report);
              return;
            }
            void bindProjectBot({
              workspaceId: workspace.id,
              workspaceTitle: workspace.title,
              workspaceCwd: workspace.cwd,
              sessionId: session.id,
            })
              .then((next) =>
                notifyAgent(`已绑定项目 Bot：${next.displayName}`, "info"),
              )
              .catch(report);
          }}
        >
          {boundBot?.role === "project"
            ? "解绑项目 Bot"
            : workspaceProjectBot
              ? "替换为项目 Bot"
              : "绑定为项目 Bot"}
        </ContextMenuItem>
      )}
      {busy && !session.readOnly && (
        <ContextMenuItem
          className={COMPACT_ITEM}
          onSelect={() => {
            void command(HOST_OPS.sessionCancel, {}, session.id).catch(report);
          }}
        >
          {t("Stop current turn")}
        </ContextMenuItem>
      )}
      <ContextMenuItem
        className={COMPACT_ITEM}
        disabled={Boolean(boundBot) && session.pinned}
        title={boundBot ? "Bot 绑定线程始终置顶，请先解绑 Bot" : undefined}
        onSelect={() =>
          void command(
            HOST_OPS.sessionPin,
            { value: !session.pinned },
            session.id,
          ).catch(report)
        }
      >
        {boundBot ? "始终置顶（Bot）" : session.pinned ? "取消置顶" : "置顶"}
      </ContextMenuItem>
      <ContextMenuItem
        className={COMPACT_ITEM}
        disabled={busy}
        onSelect={() =>
          void command(
            HOST_OPS.sessionArchive,
            { value: !session.archived },
            session.id,
          ).catch(report)
        }
      >
        {session.archived ? "恢复线程" : "归档线程"}
      </ContextMenuItem>
      {((meta && !meta.promoted) || session.tmpFork) && !session.readOnly && onPromoteOrDetach && (
        <ContextMenuItem className={COMPACT_ITEM} onSelect={onPromoteOrDetach}>
          {meta?.adopted ? t("Detach to top-level") : t("Promote to top-level")}
        </ContextMenuItem>
      )}
      <ContextMenuItem
        className={COMPACT_ITEM}
        onSelect={() => {
          const run = () =>
            void command(
              HOST_OPS.sessionClose,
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
        disabled={busy || Boolean(boundBot)}
        title={boundBot ? "请先解绑 Bot 后再删除线程" : undefined}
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
              void command(HOST_OPS.sessionDelete, {}, session.id).catch(report);
          });
        }}
      >
        {boundBot ? "删除线程（需先解绑 Bot）" : "删除线程"}
      </ContextMenuItem>
    </ContextMenuContent>
  );
}
