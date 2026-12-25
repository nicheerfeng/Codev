import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Alert02Icon from "@hugeicons/core-free-icons/Alert02Icon";
import ArrowTurnBackwardIcon from "@hugeicons/core-free-icons/ArrowTurnBackwardIcon";
import CheckmarkCircle02Icon from "@hugeicons/core-free-icons/CheckmarkCircle02Icon";
import InformationCircleIcon from "@hugeicons/core-free-icons/InformationCircleIcon";
import LinkSquare02Icon from "@hugeicons/core-free-icons/LinkSquare02Icon";
import MoreHorizontalIcon from "@hugeicons/core-free-icons/MoreHorizontalIcon";
import PencilEdit01Icon from "@hugeicons/core-free-icons/PencilEdit01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  agentClient,
  type CronSettings,
  HOST_OPS,
  onHostEvent,
  type ScheduleRow,
} from "@/shared/host-rpc";
import { AgentComposer, type ComposerBotOption } from "../AgentComposer";
import { AgentTranscript } from "../AgentTranscript";
import { useAgentStore } from "../store";
import { resolveContextPercent } from "../ContextViz";
import { BotAvatar } from "./BotAvatar";
import { BotFallbackComposer } from "./BotFallbackComposer";
import { FanOutRunCard } from "./BotFanOutRunCard";
import { BotInspectorDrawer } from "./BotInspectorDrawer";
import { computeBotHealth, filterBotCronJobs, type BotHealthLevel } from "./botHealth";
import {
  CHIEF_BOT_ID,
  parseBotMentions,
  useBotStore,
} from "./store";
import type { BotActorConfig, BotBinding } from "./types";

type CronSnapshot = {
  settings: CronSettings;
  jobs: ScheduleRow[];
};

function healthIconProps(level: BotHealthLevel) {
  switch (level) {
    case "error":
      return {
        icon: Alert02Icon,
        cls: "text-destructive hover:text-destructive",
      };
    case "warn":
      return {
        icon: Alert02Icon,
        cls: "text-amber-600 hover:text-amber-500 dark:text-amber-400",
      };
    case "ok":
      return {
        icon: CheckmarkCircle02Icon,
        cls: "text-emerald-600/80 hover:text-emerald-600 dark:text-emerald-400/80 dark:hover:text-emerald-400",
      };
    default:
      return {
        icon: InformationCircleIcon,
        cls: "text-muted-foreground/70 hover:text-muted-foreground",
      };
  }
}

export function BotChatPanel({
  activeBot,
  allBots,
  showAvatar = false,
  renameTrigger = null,
  onJumpToSession,
  onOpenFile,
}: {
  activeBot: BotBinding | null;
  allBots: BotBinding[];
  showAvatar?: boolean;
  renameTrigger?: { botId: string; nonce: number } | null;
  onJumpToSession?: (sessionId: string) => void;
  onOpenFile?: (path: string) => void;
}) {
  const renameBot = useBotStore((s) => s.renameBot);
  const resetBotName = useBotStore((s) => s.resetBotName);
  const handoffBot = useBotStore((s) => s.handoffBot);
  const handoffInflight = useBotStore((s) => s.handoffInflight);
  const botConfig = useBotStore((s) => s.botConfig);
  const updateBotActorConfig = useBotStore((s) => s.updateBotActorConfig);
  const ensureBotFiles = useBotStore((s) => s.ensureBotFiles);
  const sendFanOut = useBotStore((s) => s.sendFanOut);
  const fanoutRuns = useBotStore((s) => s.fanoutRuns);
  const inbox = useBotStore((s) => s.inbox);
  const pendingCount = useBotStore((s) => s.pendingActions.length);

  const connection = useAgentStore((s) => s.connection);
  const activeView = useAgentStore((s) =>
    activeBot ? s.views[activeBot.sessionId] : undefined,
  );
  const activeSummary = useAgentStore((s) =>
    activeBot ? s.sessions[activeBot.sessionId] : undefined,
  );

  const [editingBotId, setEditingBotId] = useState<string | null>(null);
  const [nameInput, setNameInput] = useState("");
  const editingName = Boolean(activeBot && editingBotId === activeBot.id);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [cronSnapshot, setCronSnapshot] = useState<CronSnapshot>({
    settings: { enabled: true },
    jobs: [],
  });

  const threadKey = activeBot?.id ?? CHIEF_BOT_ID;
  const isHandoffing = activeBot ? Boolean(handoffInflight[activeBot.id]) : false;
  const contextPercent = useMemo(
    () => resolveContextPercent(activeView?.context),
    [activeView?.context],
  );

  const loadCronSnapshot = useCallback(() => {
    if (connection !== "connected") return;
    void agentClient
      .request<CronSnapshot>(HOST_OPS.cronSnapshot, {})
      .then((snap) => {
        if (snap) setCronSnapshot(snap);
      })
      .catch(() => {});
  }, [connection]);

  useEffect(() => {
    loadCronSnapshot();
    return onHostEvent("cron.changed", (payload) => {
      if (
        payload &&
        typeof payload === "object" &&
        "settings" in payload &&
        "jobs" in payload
      ) {
        setCronSnapshot(payload as CronSnapshot);
      } else {
        loadCronSnapshot();
      }
    });
  }, [loadCronSnapshot]);

  useEffect(() => {
    if (!activeBot || !renameTrigger || renameTrigger.botId !== activeBot.id) return;
    setNameInput(activeBot.displayName);
    setEditingBotId(activeBot.id);
  }, [activeBot, renameTrigger]);

  const botCronJobs = useMemo(
    () => filterBotCronJobs(cronSnapshot.jobs, activeBot),
    [cronSnapshot.jobs, activeBot],
  );

  const botInboxItems = useMemo(
    () => (activeBot ? inbox.filter((item) => item.botId === activeBot.id) : []),
    [inbox, activeBot],
  );

  const sessionError = activeView?.error ?? activeSummary?.error ?? null;
  const health = useMemo(
    () =>
      computeBotHealth({
        activeBot,
        contextPercent,
        handoffThresholdPercent: botConfig.handoffThresholdPercent,
        autoHandoff: botConfig.autoHandoff,
        pendingCount,
        hasSessionError: Boolean(sessionError),
        sessionErrorMessage: sessionError,
        botInboxItems,
        botCronJobs,
      }),
    [
      activeBot,
      contextPercent,
      botConfig.handoffThresholdPercent,
      botConfig.autoHandoff,
      pendingCount,
      sessionError,
      botInboxItems,
      botCronJobs,
    ],
  );

  useEffect(() => {
    if (!activeBot?.sessionId || connection !== "connected") return;
    if (!useAgentStore.getState().views[activeBot.sessionId]) {
      void useAgentStore
        .getState()
        .command(HOST_OPS.sessionOpen, {}, activeBot.sessionId)
        .catch(() => {});
    }
  }, [activeBot?.sessionId, connection]);

  const threadFanouts = useMemo(
    () => fanoutRuns.filter((r) => r.threadKey === threadKey),
    [fanoutRuns, threadKey],
  );

  const openedTargetsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (connection !== "connected") {
      openedTargetsRef.current.clear();
      return;
    }
    const views = useAgentStore.getState().views;
    for (const run of threadFanouts) {
      for (const target of run.targets) {
        const sid = target.sessionId;
        if (!sid || views[sid] || openedTargetsRef.current.has(sid)) continue;
        openedTargetsRef.current.add(sid);
        void useAgentStore
          .getState()
          .command(HOST_OPS.sessionOpen, {}, sid)
          .catch(() => {
            openedTargetsRef.current.delete(sid);
          });
      }
    }
  }, [connection, threadFanouts]);

  const handleOpenBotDoc = async (which: "soul" | "memory" | "project_map") => {
    if (!activeBot || !onOpenFile) return;
    try {
      const files = await ensureBotFiles(activeBot.id, {
        ensureProjectMap: which === "project_map",
      });
      const target =
        which === "soul"
          ? files.soulPath
          : which === "memory"
            ? files.memoryPath
            : files.projectMapPath;
      onOpenFile(target);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const sendConfiguredPrompt = async (prompt: string) => {
    if (!activeBot || !prompt.trim()) return;
    try {
      await useAgentStore
        .getState()
        .command(HOST_OPS.sessionPrompt, { text: prompt }, activeBot.sessionId);
      setInspectorOpen(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const handleStartInit = async () => {
    await sendConfiguredPrompt(botConfig.projectInitPrompt);
  };

  const handleStartDistill = async () => {
    if (!activeBot) return;
    const prompt =
      activeBot.role === "chief"
        ? botConfig.chiefReflectPrompt
        : botConfig.projectDistillPrompt;
    await sendConfiguredPrompt(prompt);
  };

  const botMentionOptions = useMemo<ComposerBotOption[]>(
    () =>
      allBots.map((bot) => ({
        id: bot.id,
        label: bot.displayName,
        description: bot.role === "chief" ? "全局唯一总管家" : "工作区常驻管家",
        roleLabel: bot.role === "chief" ? "总管家" : "项目 Bot",
      })),
    [allBots],
  );

  const dispatchFanOut = async (targets: string[], text: string) => {
    await sendFanOut({ threadKey, targets, text });
    for (const tid of targets) {
      const bot = allBots.find((b) => b.id === tid);
      if (bot?.sessionId) {
        void useAgentStore
          .getState()
          .command(HOST_OPS.sessionOpen, {}, bot.sessionId)
          .catch(() => {});
      }
    }
  };

  const handleInterceptSend = async (rawText: string): Promise<boolean> => {
    const text = rawText.trim();
    if (!text) return false;
    const mentionedIds = parseBotMentions(text, allBots);
    if (
      mentionedIds.length > 1 ||
      (mentionedIds.length === 1 && mentionedIds[0] !== activeBot?.id)
    ) {
      await dispatchFanOut(mentionedIds, text);
      return true;
    }
    return false;
  };

  const startRename = () => {
    if (!activeBot) return;
    setNameInput(activeBot.displayName);
    setEditingBotId(activeBot.id);
  };

  const healthMeta = healthIconProps(health.level);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div className="group/bot-header flex h-10 shrink-0 items-center gap-2 border-b border-border/70 bg-card/40 px-3">
        {showAvatar && (
          <BotAvatar avatar={activeBot?.avatar ?? "orbit"} size={18} />
        )}
        <div className="min-w-0 flex-1">
          {editingName && activeBot ? (
            <form
              className="flex items-center gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                void renameBot(activeBot.id, nameInput).catch((err) =>
                  toast.error(String(err)),
                );
                setEditingBotId(null);
              }}
            >
              <Input
                autoFocus
                className="h-6 max-w-44 text-xs!"
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") setEditingBotId(null);
                }}
              />
              <Button type="submit" size="xs">
                保存
              </Button>
              {activeBot.customName && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="恢复默认名称"
                  title="恢复默认名称"
                  onClick={() => {
                    void resetBotName(activeBot.id).catch((err) =>
                      toast.error(String(err)),
                    );
                    setEditingBotId(null);
                  }}
                >
                  <HugeiconsIcon icon={ArrowTurnBackwardIcon} size={12} />
                </Button>
              )}
            </form>
          ) : (
            <div className="flex min-w-0 items-center gap-1">
              <button
                type="button"
                className="min-w-0 truncate text-left text-[13px] font-medium"
                title={activeBot ? `${activeBot.displayName}（双击重命名）` : undefined}
                onDoubleClick={startRename}
              >
                {activeBot?.displayName ?? "总管家（未绑定）"}
              </button>
              {activeBot && (
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label="重命名 Bot"
                  title="重命名"
                  className="text-muted-foreground opacity-0 transition-opacity focus-visible:opacity-100 group-hover/bot-header:opacity-100"
                  onClick={startRename}
                >
                  <HugeiconsIcon icon={PencilEdit01Icon} size={12} />
                </Button>
              )}
              {pendingCount > 0 && (
                <span className="shrink-0 whitespace-nowrap rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-600 dark:text-amber-300">
                  待发 {pendingCount}
                </span>
              )}
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={`Bot 健康度：${health.label}`}
            title={`${health.label} · ${health.reason}（点击查看详情）`}
            className={healthMeta.cls}
            onClick={() => setInspectorOpen(true)}
          >
            <HugeiconsIcon icon={healthMeta.icon} size={14} />
          </Button>
          {activeBot && onJumpToSession && (
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="打开绑定原线程"
              title="打开绑定原线程"
              className="text-muted-foreground"
              onClick={() => onJumpToSession(activeBot.sessionId)}
            >
              <HugeiconsIcon icon={LinkSquare02Icon} size={14} />
            </Button>
          )}
          <Button
            variant={inspectorOpen ? "secondary" : "ghost"}
            size="icon-xs"
            aria-label="Bot 详情与设置"
            aria-expanded={inspectorOpen}
            title="Bot 详情与设置"
            className={inspectorOpen ? "text-foreground" : "text-muted-foreground"}
            onClick={() => setInspectorOpen((prev) => !prev)}
          >
            <HugeiconsIcon icon={MoreHorizontalIcon} size={15} />
          </Button>
        </div>
      </div>

      <BotInspectorDrawer
        open={inspectorOpen}
        onClose={() => setInspectorOpen(false)}
        activeBot={activeBot}
        health={health}
        contextPercent={contextPercent}
        botConfig={botConfig}
        isHandoffing={isHandoffing}
        cronEnabled={cronSnapshot.settings.enabled}
        botCronJobs={botCronJobs}
        onUpdateBotActorConfig={(patch: Partial<BotActorConfig>) => {
          if (!activeBot) return;
          void updateBotActorConfig(activeBot.id, patch).catch((err) =>
            toast.error(err instanceof Error ? err.message : String(err)),
          );
        }}
        onHandoff={() => {
          if (!activeBot) return;
          void handoffBot(activeBot.id)
            .then(() => toast.success("已生成交接摘要并开启新对话"))
            .catch((err) =>
              toast.error(err instanceof Error ? err.message : String(err)),
            );
        }}
        onOpenDoc={onOpenFile ? (which) => void handleOpenBotDoc(which) : undefined}
        onStartInit={() => void handleStartInit()}
        onStartDistill={() => void handleStartDistill()}
        onRefreshCron={loadCronSnapshot}
      />

      {!activeBot ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-center text-xs leading-relaxed text-muted-foreground">
          请在 Agent 侧栏右键聊天线程选择「设为总管家」，或右键项目线程选择「绑定为项目 Bot」。
        </div>
      ) : activeView ? (
        <AgentTranscript
          key={activeView.id}
          session={activeView}
          compact
          onOpenFile={onOpenFile}
          searchOpen={false}
          onCloseSearch={() => {}}
          emptyHint={`直接向 ${activeBot.displayName} 发消息即可对话；输入 @ 可派发给其他 Bot。`}
          footer={
            threadFanouts.length > 0 ? (
              <div className="mt-4 space-y-3 border-t border-border/50 pt-3">
                {threadFanouts.map((run) => (
                  <FanOutRunCard
                    key={run.fanoutId}
                    run={run}
                    onJumpToSession={onJumpToSession}
                  />
                ))}
              </div>
            ) : undefined
          }
        />
      ) : (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-center text-xs text-muted-foreground">
          正在连接 {activeBot.displayName} 的真实会话…
        </div>
      )}

      {activeBot && activeView && connection === "connected" ? (
        <AgentComposer
          key={activeView.id}
          session={activeView}
          compact
          botMentions={botMentionOptions}
          onInterceptSend={handleInterceptSend}
          placeholderOverride={`直接给 ${activeBot.displayName} 发消息，或 @ 其他 Bot 派发任务…`}
        />
      ) : (
        <BotFallbackComposer
          activeBot={activeBot}
          allBots={allBots}
          connection={connection}
          onDispatchFanOut={dispatchFanOut}
        />
      )}
    </div>
  );
}
