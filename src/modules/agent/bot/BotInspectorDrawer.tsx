import { useCallback, useEffect, useState } from "react";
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
import SparklesIcon from "@hugeicons/core-free-icons/SparklesIcon";
import { HugeiconsIcon } from "@hugeicons/react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/lib/confirmDialog";
import {
  agentClient,
  type BotDocSnapshotRow,
  HOST_OPS,
  type HostOperation,
  type ScheduleRow,
  type SnapshotCaptureResult,
} from "@/shared/host-rpc";
import type { BotHealthStatus } from "./botHealth";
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
  onStartInit,
  onStartDistill,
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
  onOpenDoc?: (which: "soul" | "memory" | "project_map") => void;
  onStartInit?: () => void;
  onStartDistill?: () => void;
  onRefreshCron: () => void;
}) {
  const [busyJobId, setBusyJobId] = useState<string | null>(null);
  const [snapshots, setSnapshots] = useState<BotDocSnapshotRow[]>([]);
  const [snapshotBusy, setSnapshotBusy] = useState(false);

  const loadSnapshots = useCallback(async () => {
    if (!activeBot) {
      setSnapshots([]);
      return;
    }
    try {
      const res = await agentClient.request<{ snapshots: BotDocSnapshotRow[] }>(
        HOST_OPS.botDocSnapshotList,
        { actorId: activeBot.id },
      );
      setSnapshots(res.snapshots ?? []);
    } catch {
      setSnapshots([]);
    }
  }, [activeBot]);

  useEffect(() => {
    if (!open) return;
    void loadSnapshots();
  }, [open, loadSnapshots]);

  const handleCaptureSnapshot = async () => {
    if (!activeBot) return;
    setSnapshotBusy(true);
    try {
      const res = await agentClient.request<SnapshotCaptureResult>(
        HOST_OPS.botDocSnapshotCapture,
        { actorId: activeBot.id, reason: "manual" },
      );
      await loadSnapshots();
      if (res.savedKinds.length > 0) {
        toast.success(`已备份：${res.savedKinds.join(" / ")}`);
      } else {
        toast.info("当前文档与最新快照一致，无需重复备份");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSnapshotBusy(false);
    }
  };

  const mapDocFilename =
    activeBot?.role === "chief" ? "GLOBAL-PROJECT-MAP.md" : "PROJECT-MAP.md";
  const mapDocShortLabel =
    activeBot?.role === "chief" ? "GLOBAL-MAP" : "MAP";

  const handleRestoreSnapshot = async (snap: BotDocSnapshotRow) => {
    if (!activeBot) return;
    const label =
      snap.docKind === "soul"
        ? "SOUL.md"
        : snap.docKind === "memory"
          ? "MEMORY.md"
          : mapDocFilename;
    const ok = await confirmDialog(
      `确定将 ${label} 恢复为 ${formatNextRun(snap.createdAt)} 的备份吗？（恢复前会自动备份当前版本）`,
      { title: "恢复文档快照", kind: "warning" },
    );
    if (!ok) return;
    setSnapshotBusy(true);
    try {
      await agentClient.request(HOST_OPS.botDocSnapshotRestore, {
        actorId: activeBot.id,
        snapshotId: snap.id,
      });
      await loadSnapshots();
      toast.success(`已恢复 ${label}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSnapshotBusy(false);
    }
  };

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
  const threshold = botConfig.handoffThresholdPercent;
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
            {activeBot && (
              <div className="truncate text-[10px] text-muted-foreground">
                {activeBot.role === "chief" ? "总管家" : "项目 Bot"} · 班次 #{activeBot.rotationEpoch}
              </div>
            )}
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
                    title={`全局自动交接阈值 ${threshold}%`}
                  />
                </div>
                <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                  <span>全局自动交接</span>
                  <span>
                    {botConfig.autoHandoff ? `已开启 · ${threshold}%` : "已关闭"}
                  </span>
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

          {activeBot && (onOpenDoc || onStartInit || onStartDistill) && (
            <section className="space-y-2 border-t border-border/60 pt-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10.5px] font-medium text-muted-foreground">
                  {activeBot.role === "chief" ? "人设、方法论与全局版图" : "人设、记忆与架构蓝图"}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={snapshotBusy}
                  className="h-5 px-1.5 text-[10px] text-muted-foreground"
                  onClick={() => void handleCaptureSnapshot()}
                >
                  立即备份
                </Button>
              </div>
              {onOpenDoc && (
                <div className="grid grid-cols-3 gap-1.5">
                  <Button
                    variant="outline"
                    size="xs"
                    className="justify-start gap-1 px-2"
                    onClick={() => onOpenDoc("soul")}
                  >
                    <HugeiconsIcon icon={File01Icon} size={11} />
                    <span className="truncate">SOUL</span>
                  </Button>
                  <Button
                    variant="outline"
                    size="xs"
                    className="justify-start gap-1 px-2"
                    onClick={() => onOpenDoc("memory")}
                  >
                    <HugeiconsIcon icon={File01Icon} size={11} />
                    <span className="truncate">MEMORY</span>
                  </Button>
                  <Button
                    variant="outline"
                    size="xs"
                    className="justify-start gap-1 px-2"
                    title={mapDocFilename}
                    onClick={() => onOpenDoc("project_map")}
                  >
                    <HugeiconsIcon icon={File01Icon} size={11} />
                    <span className="truncate">{mapDocShortLabel}</span>
                  </Button>
                </div>
              )}
              {activeBot.role !== "chief" && onStartInit && (
                <Button
                  variant="outline"
                  size="xs"
                  className="w-full gap-1.5"
                  onClick={onStartInit}
                >
                  <HugeiconsIcon icon={SparklesIcon} size={12} />
                  <span>首次初始化架构蓝图（需人类确认）</span>
                </Button>
              )}
              {onStartDistill && (
                <Button
                  variant="outline"
                  size="xs"
                  className="w-full gap-1.5"
                  onClick={onStartDistill}
                >
                  <HugeiconsIcon icon={SparklesIcon} size={12} />
                  <span>
                    {activeBot.role === "chief"
                      ? "跨项目收菜与版图复盘"
                      : "增量蒸馏项目认知"}
                  </span>
                </Button>
              )}
              {snapshots.length > 0 && (
                <div className="space-y-1 pt-1">
                  <div className="text-[10px] text-muted-foreground">
                    最近自动备份（每文档最多保留 3 份）
                  </div>
                  <div className="space-y-1">
                    {snapshots.slice(0, 6).map((snap) => {
                      const docLabel =
                        snap.docKind === "soul"
                          ? "SOUL"
                          : snap.docKind === "memory"
                            ? "MEMORY"
                            : mapDocShortLabel;
                      return (
                        <div
                          key={snap.id}
                          className="flex items-center justify-between gap-1.5 rounded-md border border-border/60 bg-card/40 px-2 py-1 text-[10px]"
                        >
                          <div className="min-w-0 truncate">
                            <span className="font-medium text-foreground">{docLabel}</span>
                            <span className="ml-1.5 text-muted-foreground">
                              {formatNextRun(snap.createdAt)}
                            </span>
                          </div>
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            disabled={snapshotBusy}
                            className="h-5 shrink-0 px-1.5 text-[10px]"
                            onClick={() => void handleRestoreSnapshot(snap)}
                          >
                            恢复
                          </Button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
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
                托管于下方预设心跳 Cron（默认关闭、不可删除）；失败时自动向信息箱与白板发出掉线告警。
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
                    const presetLabel =
                      job.createdBy === "bot:distill"
                        ? "预设·蒸馏"
                        : job.createdBy === "bot:heartbeat"
                          ? "预设·心跳"
                          : null;
                    const isProtected = presetLabel !== null;
                    return (
                      <div
                        key={job.id}
                        className="rounded-lg border border-border/60 bg-card/40 p-2 text-[10.5px]"
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <div className="flex min-w-0 items-center gap-1">
                            {presetLabel && (
                              <span className="shrink-0 rounded bg-primary/12 px-1 py-0.25 text-[9px] text-primary">
                                {presetLabel}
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
                          {!isProtected && (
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
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}
        </div>
      </aside>
    </>
  );
}
