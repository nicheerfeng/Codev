import { useEffect, useState } from "react";
import Alert02Icon from "@hugeicons/core-free-icons/Alert02Icon";
import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon";
import CheckmarkCircle02Icon from "@hugeicons/core-free-icons/CheckmarkCircle02Icon";
import Clock01Icon from "@hugeicons/core-free-icons/Clock01Icon";
import Delete02Icon from "@hugeicons/core-free-icons/Delete02Icon";
import File01Icon from "@hugeicons/core-free-icons/File01Icon";
import InformationCircleIcon from "@hugeicons/core-free-icons/InformationCircleIcon";
import PauseIcon from "@hugeicons/core-free-icons/PauseIcon";
import PlayIcon from "@hugeicons/core-free-icons/PlayIcon";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  agentClient,
  HOST_OPS,
  type HostOperation,
  type ScheduleRow,
} from "@/shared/host-rpc";
import type { BotHealthStatus } from "./botHealth";
import { resolveEffectiveBotHandoff } from "./helpers";
import type { BotActorConfig, BotBinding, BotConfig } from "./types";

const HEARTBEAT_PRESETS: Array<{ label: string; mins: number | null }> = [
  { label: "关闭", mins: null },
  { label: "15m", mins: 15 },
  { label: "30m", mins: 30 },
  { label: "1h", mins: 60 },
  { label: "2h", mins: 120 },
];

function formatNextRun(ms: number | null): string {
  if (!ms) return "—";
  try {
    return new Date(ms).toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  } catch {
    return "—";
  }
}

function healthVisual(level: BotHealthStatus["level"]) {
  switch (level) {
    case "error":
      return {
        icon: Alert02Icon,
        cls: "text-destructive",
        bgCls: "border-destructive/30 bg-destructive/8",
      };
    case "warn":
      return {
        icon: Alert02Icon,
        cls: "text-amber-600 dark:text-amber-400",
        bgCls: "border-amber-500/30 bg-amber-500/10",
      };
    case "ok":
      return {
        icon: CheckmarkCircle02Icon,
        cls: "text-emerald-600 dark:text-emerald-400",
        bgCls: "border-emerald-500/25 bg-emerald-500/8",
      };
    default:
      return {
        icon: InformationCircleIcon,
        cls: "text-muted-foreground",
        bgCls: "border-border bg-muted/40",
      };
  }
}

function jobStatusBadge(job: ScheduleRow): { label: string; cls: string } {
  if (!job.enabled || job.status === "paused") {
    return { label: "已暂停", cls: "bg-muted text-muted-foreground" };
  }
  if (job.status === "completed") {
    return { label: "已完成", cls: "bg-sky-500/15 text-sky-600 dark:text-sky-400" };
  }
  if (job.status === "error" || job.lastStatus === "error") {
    return { label: "异常", cls: "bg-destructive/15 text-destructive" };
  }
  return { label: "运行中", cls: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400" };
}

export function BotInspectorDrawer({
  open,
  onClose,
  activeBot,
  health,
  contextPercent,
  botConfig,
  isHandoffing,
  cronEnabled,
  botCronJobs,
  onUpdateBotActorConfig,
  onHandoff,
  onOpenDoc,
  onRefreshCron,
}: {
  open: boolean;
  onClose: () => void;
  activeBot: BotBinding | null;
  health: BotHealthStatus;
  contextPercent: number | null;
  botConfig: BotConfig;
  isHandoffing: boolean;
  cronEnabled: boolean;
  botCronJobs: ScheduleRow[];
  onUpdateBotActorConfig: (patch: Partial<BotActorConfig>) => void;
  onHandoff: () => void;
  onOpenDoc?: (which: "soul" | "memory") => void;
  onRefreshCron: () => void;
}) {
  const [busyJobId, setBusyJobId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const visual = healthVisual(health.level);
  const clampedPercent =
    contextPercent !== null ? Math.min(100, Math.max(0, Math.round(contextPercent))) : null;
  const effective = resolveEffectiveBotHandoff(activeBot, botConfig);
  const threshold = effective.thresholdPercent;
  const currentHeartbeat = activeBot?.config?.heartbeatIntervalMins ?? null;
  const barColor =
    health.level === "error"
      ? "bg-destructive"
      : clampedPercent !== null && clampedPercent >= Math.max(0, threshold - 15)
        ? "bg-amber-500"
        : "bg-emerald-500";

  const mutateCron = async (op: HostOperation, jobId: string) => {
    setBusyJobId(jobId);
    try {
      await agentClient.request(op, { id: jobId });
      onRefreshCron();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyJobId(null);
    }
  };

  return (
    <>
      <div
        className="bot-inspector-backdrop"
        aria-hidden="true"
        onClick={onClose}
      />
      <aside
        className="bot-inspector-drawer"
        role="dialog"
        aria-label="Bot 详情与设置"
      >
        <div className="flex h-10 shrink-0 items-center justify-between border-b border-border/70 px-3">
          <div className="min-w-0">
            <div className="truncate text-[12px] font-medium">
              {activeBot ? activeBot.displayName : "Bot 详情"}
            </div>
          </div>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="关闭侧栏"
            title="关闭 (Esc)"
            onClick={onClose}
          >
            <HugeiconsIcon icon={Cancel01Icon} size={14} />
          </Button>
        </div>

        <div className="reader-scrollbar min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
          <section className="space-y-2.5">
            <div className="text-[10.5px] font-medium text-muted-foreground">
              健康度与上下文
            </div>
            <div className={`flex items-start gap-2 rounded-lg border px-2.5 py-2 ${visual.bgCls}`}>
              <HugeiconsIcon
                icon={visual.icon}
                size={14}
                className={`mt-0.5 shrink-0 ${visual.cls}`}
              />
              <div className="min-w-0 flex-1">
                <div className={`text-[11.5px] font-medium ${visual.cls}`}>
                  {health.label}
                </div>
                <p className="mt-0.5 break-words text-[10.5px] leading-snug text-muted-foreground">
                  {health.reason}
                </p>
              </div>
            </div>

            {activeBot && (
              <div className="space-y-2 rounded-lg border border-border/70 bg-card/50 p-2.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-muted-foreground">当前上下文</span>
                  <span className="font-mono text-[10.5px]">
                    {clampedPercent !== null ? `${clampedPercent}%` : "暂无采样"} / {threshold}%
                  </span>
                </div>
                <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className={`h-full rounded-full transition-all ${barColor}`}
                    style={{ width: `${clampedPercent ?? 0}%` }}
                  />
                  <div
                    className="absolute inset-y-0 w-px bg-foreground/45"
                    style={{ left: `${threshold}%` }}
                    title={`自动交接阈值 ${threshold}%`}
                  />
                </div>

                <div className="flex items-center justify-between gap-2 pt-1">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-[11px]">
                      <span>自动交接</span>
                      <span className="rounded bg-muted px-1 py-0.25 text-[9.5px] text-muted-foreground">
                        {effective.isCustom ? "自定义" : "跟随全局"}
                      </span>
                    </div>
                    <div className="text-[10px] text-muted-foreground">
                      达阈值时整理摘要并开启新对话
                    </div>
                  </div>
                  <Switch
                    checked={effective.autoHandoff}
                    onCheckedChange={(checked: boolean) =>
                      onUpdateBotActorConfig({ autoHandoff: checked })
                    }
                  />
                </div>

                <div className="space-y-1 pt-0.5">
                  <div className="flex items-center justify-between text-[10.5px] text-muted-foreground">
                    <span>单 Bot 交接阈值</span>
                    <div className="flex items-center gap-1.5">
                      {effective.isCustom && (
                        <button
                          type="button"
                          className="text-[10px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                          onClick={() =>
                            onUpdateBotActorConfig({
                              autoHandoff: null,
                              handoffThresholdPercent: null,
                            })
                          }
                        >
                          恢复全局({botConfig.handoffThresholdPercent}%)
                        </button>
                      )}
                      <span className="font-mono text-foreground">{threshold}%</span>
                    </div>
                  </div>
                  <input
                    type="range"
                    min={50}
                    max={95}
                    step={5}
                    value={threshold}
                    aria-label="单 Bot 自动交接阈值百分比"
                    className="w-full accent-primary"
                    onChange={(e) =>
                      onUpdateBotActorConfig({
                        handoffThresholdPercent: Number(e.target.value),
                      })
                    }
                  />
                </div>

                <Button
                  variant="outline"
                  size="xs"
                  disabled={isHandoffing}
                  className="mt-1 w-full gap-1.5"
                  onClick={onHandoff}
                >
                  <HugeiconsIcon
                    icon={Refresh01Icon}
                    size={12}
                    className={isHandoffing ? "animate-spin" : undefined}
                  />
                  <span>{isHandoffing ? "交接中…" : "立即交接新对话"}</span>
                </Button>
              </div>
            )}
          </section>

          {activeBot && onOpenDoc && (
            <section className="space-y-2 border-t border-border/60 pt-3">
              <div className="text-[10.5px] font-medium text-muted-foreground">
                人设与记忆
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <Button
                  variant="outline"
                  size="xs"
                  className="justify-start gap-1.5"
                  onClick={() => onOpenDoc("soul")}
                >
                  <HugeiconsIcon icon={File01Icon} size={12} />
                  <span>SOUL.md</span>
                </Button>
                <Button
                  variant="outline"
                  size="xs"
                  className="justify-start gap-1.5"
                  onClick={() => onOpenDoc("memory")}
                >
                  <HugeiconsIcon icon={File01Icon} size={12} />
                  <span>MEMORY.md</span>
                </Button>
              </div>
            </section>
          )}

          {activeBot && (
            <section className="space-y-2 border-t border-border/60 pt-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10.5px] font-medium text-muted-foreground">
                  心跳自检周期
                </span>
                <span className="text-[10px] text-muted-foreground">
                  {currentHeartbeat ? `每 ${currentHeartbeat} 分钟` : "已关闭"}
                </span>
              </div>
              <div className="grid grid-cols-5 gap-1">
                {HEARTBEAT_PRESETS.map((preset) => {
                  const active = currentHeartbeat === preset.mins;
                  return (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() =>
                        onUpdateBotActorConfig({ heartbeatIntervalMins: preset.mins })
                      }
                      className={`rounded-md border px-1.5 py-1 text-[10.5px] transition-colors ${
                        active
                          ? "border-primary/60 bg-primary/12 font-medium text-foreground"
                          : "border-border/70 bg-card/40 text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
              <p className="text-[10px] leading-relaxed text-muted-foreground">
                开启后由内置 Cron 调度器驱动，休眠错过自动跳过、运行中不抢占对话。
              </p>
            </section>
          )}

          {activeBot && (
            <section className="space-y-2 border-t border-border/60 pt-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1 text-[10.5px] font-medium text-muted-foreground">
                  <HugeiconsIcon icon={Clock01Icon} size={12} />
                  <span>定时任务（{botCronJobs.length}）</span>
                </div>
                {!cronEnabled && (
                  <span className="rounded bg-muted px-1.5 py-0.5 text-[9.5px] text-muted-foreground">
                    全局已关
                  </span>
                )}
              </div>

              {botCronJobs.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border/70 px-2.5 py-2.5 text-[10.5px] leading-relaxed text-muted-foreground">
                  暂无绑定到当前 Bot 的 Cron 任务。可直接在对话中说「每天早上 9 点帮我巡检…」创建，或在上方开启心跳自检。
                </p>
              ) : (
                <div className="space-y-1.5">
                  {botCronJobs.map((job) => {
                    const badge = jobStatusBadge(job);
                    const paused = !job.enabled || job.status === "paused";
                    const busy = busyJobId === job.id;
                    const isHeartbeat = job.createdBy === "bot:heartbeat";
                    return (
                      <div
                        key={job.id}
                        className="rounded-lg border border-border/60 bg-card/40 p-2 text-[10.5px]"
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <div className="flex min-w-0 items-center gap-1">
                            {isHeartbeat && (
                              <span className="shrink-0 rounded bg-primary/12 px-1 py-0.25 text-[9px] text-primary">
                                心跳
                              </span>
                            )}
                            <span className="truncate font-medium text-foreground">
                              {job.title}
                            </span>
                          </div>
                          <span className={`shrink-0 rounded px-1.5 py-0.5 text-[9.5px] ${badge.cls}`}>
                            {badge.label}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-[9.5px] text-muted-foreground">
                          <code className="rounded bg-muted px-1 py-0.5">
                            {job.scheduleExpr}
                          </code>
                          <span>下次：{formatNextRun(job.nextRunAt)}</span>
                        </div>
                        {job.lastError && (
                          <div className="mt-1 break-words text-[9.5px] text-destructive">
                            {job.lastError}
                          </div>
                        )}
                        <div className="mt-1.5 flex items-center justify-end gap-0.5">
                          {job.status !== "completed" && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              disabled={busy}
                              title={paused ? "恢复任务" : "暂停任务"}
                              onClick={() =>
                                void mutateCron(
                                  paused ? HOST_OPS.cronResume : HOST_OPS.cronPause,
                                  job.id,
                                )
                              }
                            >
                              <HugeiconsIcon
                                icon={paused ? PlayIcon : PauseIcon}
                                size={11}
                              />
                            </Button>
                          )}
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            disabled={busy}
                            className="h-6 px-1.5 text-[10px]"
                            onClick={() => void mutateCron(HOST_OPS.cronRun, job.id)}
                          >
                            执行
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            disabled={busy}
                            title="删除任务"
                            className="text-muted-foreground hover:text-destructive"
                            onClick={() => void mutateCron(HOST_OPS.cronDelete, job.id)}
                          >
                            <HugeiconsIcon icon={Delete02Icon} size={11} />
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {activeBot && (
            <section className="space-y-1.5 border-t border-border/60 pt-3 text-[10.5px] text-muted-foreground">
              <div className="font-medium">基础信息与预留</div>
              <div className="flex items-center justify-between">
                <span>角色</span>
                <span className="text-foreground">
                  {activeBot.role === "chief" ? "总管家" : "项目 Bot"}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span>当前班次</span>
                <span className="font-mono text-foreground">
                  #{activeBot.rotationEpoch}
                </span>
              </div>
              <p className="pt-1 text-[10px] leading-relaxed text-muted-foreground/85">
                关联技能（Skills）与默认模型偏好将在此处扩展。
              </p>
            </section>
          )}
        </div>
      </aside>
    </>
  );
}
