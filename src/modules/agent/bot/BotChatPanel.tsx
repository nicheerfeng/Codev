import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Alert02Icon from "@hugeicons/core-free-icons/Alert02Icon";
import ArrowTurnBackwardIcon from "@hugeicons/core-free-icons/ArrowTurnBackwardIcon";
import CheckmarkCircle02Icon from "@hugeicons/core-free-icons/CheckmarkCircle02Icon";
import InformationCircleIcon from "@hugeicons/core-free-icons/InformationCircleIcon";
import LinkSquare02Icon from "@hugeicons/core-free-icons/LinkSquare02Icon";
import MoreHorizontalIcon from "@hugeicons/core-free-icons/MoreHorizontalIcon";
import PencilEdit01Icon from "@hugeicons/core-free-icons/PencilEdit01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { Streamdown } from "streamdown";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MarkdownLink, MarkdownTable } from "@/modules/markdown";
import {
  agentClient,
  type CronSettings,
  HOST_OPS,
  onHostEvent,
  type ScheduleRow,
} from "@/shared/host-rpc";
import { AgentComposer, type ComposerBotOption } from "../AgentComposer";
import { SessionReferences } from "../SessionReferenceChips";
import { useAgentStore } from "../store";
import { resolveContextPercent } from "../ContextViz";
import { splitReferences } from "../sessionReferences";
import { isBusy } from "../types";
import { BotAvatar } from "./BotAvatar";
import { BotFallbackComposer } from "./BotFallbackComposer";
import { FanOutRunCard } from "./BotFanOutRunCard";
import { BotInspectorDrawer } from "./BotInspectorDrawer";
import { computeBotHealth, filterBotCronJobs, type BotHealthLevel } from "./botHealth";
import {
  CHIEF_BOT_ID,
  parseBotMentions,
  resolveEffectiveBotHandoff,
  useBotPrototypeStore,
} from "./store";
import type { BotActorConfig, BotBinding } from "./types";

const botMarkdownComponents = { a: MarkdownLink, table: MarkdownTable };
const BOT_STREAMDOWN_CONTROLS = { code: { copy: true, download: false }, table: false } as const;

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
  const renameBot = useBotPrototypeStore((s) => s.renameBot);
  const resetBotName = useBotPrototypeStore((s) => s.resetBotName);
  const handoffBot = useBotPrototypeStore((s) => s.handoffBot);
  const handoffInflight = useBotPrototypeStore((s) => s.handoffInflight);
  const botConfig = useBotPrototypeStore((s) => s.botConfig);
  const updateBotActorConfig = useBotPrototypeStore((s) => s.updateBotActorConfig);
  const ensureBotFiles = useBotPrototypeStore((s) => s.ensureBotFiles);
  const sendFanOut = useBotPrototypeStore((s) => s.sendFanOut);
  const fanoutRuns = useBotPrototypeStore((s) => s.fanoutRuns);
  const inbox = useBotPrototypeStore((s) => s.inbox);
  const pendingCount = useBotPrototypeStore((s) => s.pendingActions.length);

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
  const scrollRef = useRef<HTMLDivElement>(null);

  const threadKey = activeBot?.id ?? CHIEF_BOT_ID;
  const activeBusy = activeView ? isBusy(activeView) : activeSummary ? isBusy(activeSummary) : false;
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

  const effectiveHandoff = useMemo(
    () => resolveEffectiveBotHandoff(activeBot, botConfig),
    [activeBot, botConfig],
  );
  const sessionError = activeView?.error ?? activeSummary?.error ?? null;
  const health = useMemo(
    () =>
      computeBotHealth({
        activeBot,
        contextPercent,
        handoffThresholdPercent: effectiveHandoff.thresholdPercent,
        autoHandoff: effectiveHandoff.autoHandoff,
        pendingCount,
        hasSessionError: Boolean(sessionError),
        sessionErrorMessage: sessionError,
        botInboxItems,
        botCronJobs,
      }),
    [
      activeBot,
      contextPercent,
      effectiveHandoff.thresholdPercent,
      effectiveHandoff.autoHandoff,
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
        .command("session.open", {}, activeBot.sessionId)
        .catch(() => {});
    }
  }, [activeBot?.sessionId, connection]);

  const visibleMessages = useMemo(() => {
    const raw = activeView?.messages ?? [];
    return raw
      .filter(
        (m) =>
          m.kind === "message" ||
          (m.kind === "notice" &&
            (m.isError || m.rawKind === "bot_handoff_notice")),
      )
      .slice(-40);
  }, [activeView?.messages]);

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
          .command("session.open", {}, sid)
          .catch(() => {
            openedTargetsRef.current.delete(sid);
          });
      }
    }
  }, [connection, threadFanouts]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [visibleMessages.length, threadFanouts.length, activeView?.messages]);

  const handleOpenBotDoc = async (which: "soul" | "memory") => {
    if (!activeBot || !onOpenFile) return;
    try {
      const files = await ensureBotFiles(activeBot.id);
      onOpenFile(which === "soul" ? files.soulPath : files.memoryPath);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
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
          .command("session.open", {}, bot.sessionId)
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
        onRefreshCron={loadCronSnapshot}
      />

      <div
        ref={scrollRef}
        className="reader-scrollbar min-h-0 flex-1 space-y-3 overflow-x-hidden overflow-y-auto px-5 py-3 [scrollbar-gutter:stable]"
      >
        {!activeBot ? (
          <div className="flex h-full items-center justify-center p-6 text-center text-xs leading-relaxed text-muted-foreground">
            请在 Agent 侧栏右键聊天线程选择「设为总管家」，或右键项目线程选择「绑定为项目 Bot」。
          </div>
        ) : visibleMessages.length === 0 && threadFanouts.length === 0 ? (
          <div className="flex h-full items-center justify-center p-6 text-center text-xs text-muted-foreground">
            发送消息将直连真实会话；输入 <code>@</code> 可向上弹出选择多个 Bot 并发单跳派发。
          </div>
        ) : (
          <>
            {visibleMessages.map((msg) => {
              if (msg.kind === "notice") {
                if (msg.rawKind === "bot_handoff_notice") {
                  return (
                    <div
                      key={msg.id}
                      className="break-words rounded-md border border-border/70 bg-muted/40 px-2.5 py-1.5 text-[11px] text-muted-foreground [overflow-wrap:anywhere]"
                    >
                      {msg.text}
                    </div>
                  );
                }
                return (
                  <div
                    key={msg.id}
                    className="break-words rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-1.5 text-[11px] text-destructive [overflow-wrap:anywhere]"
                  >
                    {msg.text}
                  </div>
                );
              }
              if (msg.role === "user") {
                const parsed = splitReferences(msg.text);
                const body = parsed.text.trim();
                if (!body && !parsed.refs.length && !parsed.cronNotice) return null;
                return (
                  <div key={msg.id} className="flex flex-col items-end gap-1">
                    {parsed.cronNotice && (
                      <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-600 dark:text-amber-400">
                        定时任务 · {parsed.cronNotice.title || parsed.cronNotice.id}
                      </span>
                    )}
                    {parsed.refs.length > 0 && <SessionReferences items={parsed.refs} />}
                    {body && (
                      <div className="max-w-[82%] break-words rounded-2xl bg-muted px-3 py-2 text-[12px] leading-relaxed text-foreground [overflow-wrap:anywhere]">
                        <div className="whitespace-pre-wrap">{body}</div>
                      </div>
                    )}
                  </div>
                );
              }
              return (
                <div key={msg.id} className="flex min-w-0 items-start gap-2">
                  <BotAvatar avatar={activeBot.avatar} size={18} className="mt-0.5" />
                  <div className="min-w-0 max-w-[85%] break-words rounded-lg border border-border bg-card px-3 py-2 text-[12px] leading-relaxed [overflow-wrap:anywhere]">
                    <div className="mb-0.5 flex items-center gap-1.5 text-[10px] text-muted-foreground">
                      <span className="font-medium text-foreground/80">
                        {activeBot.displayName}
                      </span>
                      {msg.streaming && <span>生成中…</span>}
                    </div>
                    <div className="agent-markdown bot-markdown">
                      <Streamdown
                        isAnimating={msg.streaming}
                        controls={BOT_STREAMDOWN_CONTROLS}
                        components={botMarkdownComponents}
                      >
                        {msg.text}
                      </Streamdown>
                    </div>
                  </div>
                </div>
              );
            })}
            {threadFanouts.map((run) => (
              <FanOutRunCard
                key={run.fanoutId}
                run={run}
                onJumpToSession={onJumpToSession}
              />
            ))}
            {activeBusy && (
              <div className="text-[11px] text-muted-foreground">
                {activeBot.displayName} 正在执行…
              </div>
            )}
          </>
        )}
      </div>

      {activeBot && activeView && connection === "connected" ? (
        <AgentComposer
          session={activeView}
          compact
          botMentions={botMentionOptions}
          onInterceptSend={handleInterceptSend}
          placeholderOverride={`给 ${activeBot.displayName} 发消息，@ Bot 单跳派发或引用线程，/ 查看命令…`}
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
