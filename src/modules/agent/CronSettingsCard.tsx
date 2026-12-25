import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  agentClient,
  type CronSettings,
  HOST_OPS,
  type HostOperation,
  onHostEvent,
  type ScheduleRow,
  type ScheduleRunEntry,
} from "@/shared/host-rpc";
import {
  SettingCard,
  SettingRow,
  SettingSectionHeader,
} from "@/shared/ui-primitives";
import Delete02Icon from "@hugeicons/core-free-icons/Delete02Icon";
import PauseIcon from "@hugeicons/core-free-icons/PauseIcon";
import PlayIcon from "@hugeicons/core-free-icons/PlayIcon";
import { HugeiconsIcon } from "@hugeicons/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

type CronSnapshot = {
  settings: CronSettings;
  jobs: ScheduleRow[];
};

export function isBuiltinCronJob(job: Pick<ScheduleRow, "createdBy">): boolean {
  return job.createdBy === "bot:distill" || job.createdBy === "bot:heartbeat";
}

export function partitionCronJobs(jobs: ScheduleRow[]): {
  builtin: ScheduleRow[];
  custom: ScheduleRow[];
} {
  const builtin: ScheduleRow[] = [];
  const custom: ScheduleRow[] = [];
  for (const job of jobs) {
    if (isBuiltinCronJob(job)) builtin.push(job);
    else custom.push(job);
  }
  return { builtin, custom };
}

function formatTime(ms: number | null): string {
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

function targetLabel(job: ScheduleRow): string {
  if (job.targetKind === "inbox") return "信息箱";
  if (job.targetKind === "bot") return job.targetId === "bot:chief" ? "总管家" : "Bot";
  return "线程";
}

function statusMeta(job: ScheduleRow): { label: string; cls: string } {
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

function parseRuns(raw: string): ScheduleRunEntry[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ScheduleRunEntry[]) : [];
  } catch {
    return [];
  }
}

function CronJobRow({
  job,
  expanded,
  busy,
  protectedJob,
  onToggleExpand,
  onMutate,
}: {
  job: ScheduleRow;
  expanded: boolean;
  busy: boolean;
  protectedJob: boolean;
  onToggleExpand: () => void;
  onMutate: (op: HostOperation, payload: Record<string, unknown>, id?: string) => void;
}) {
  const meta = statusMeta(job);
  const runs = parseRuns(job.recentRunsJson);
  const paused = !job.enabled || job.status === "paused";
  const presetLabel =
    job.createdBy === "bot:distill"
      ? "预设·蒸馏"
      : job.createdBy === "bot:heartbeat"
        ? "预设·心跳"
        : null;

  return (
    <div className="rounded-lg border border-border/60 bg-background/50 px-3 py-2 text-[11px]">
      <div className="flex items-center gap-2">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
          onClick={onToggleExpand}
        >
          {presetLabel && (
            <span className="shrink-0 rounded bg-primary/12 px-1 py-0.5 text-[10px] font-medium text-primary">
              {presetLabel}
            </span>
          )}
          <span className="truncate font-medium text-foreground">{job.title}</span>
          <code className="shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
            {job.scheduleKind}:{job.scheduleExpr}
          </code>
          <span className="shrink-0 rounded bg-muted/70 px-1 py-0.5 text-[10px] text-muted-foreground">
            {targetLabel(job)}
          </span>
          <span className={`ml-auto shrink-0 rounded px-1.5 py-0.5 text-[10px] ${meta.cls}`}>
            {meta.label}
          </span>
        </button>
        <div className="flex shrink-0 items-center gap-1">
          {job.status !== "completed" && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={busy}
              className="h-6 px-1.5 text-[10px]"
              title={paused ? "恢复" : "暂停"}
              onClick={() => {
                onMutate(
                  paused ? HOST_OPS.cronResume : HOST_OPS.cronPause,
                  { id: job.id },
                  job.id,
                );
              }}
            >
              <HugeiconsIcon icon={paused ? PlayIcon : PauseIcon} size={12} />
            </Button>
          )}
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={busy}
            className="h-6 px-1.5 text-[10px]"
            onClick={() => {
              onMutate(HOST_OPS.cronRun, { id: job.id }, job.id);
            }}
          >
            执行
          </Button>
          {!protectedJob && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={busy}
              className="h-6 px-1.5 text-[10px] text-muted-foreground hover:text-destructive"
              title="删除"
              onClick={() => {
                onMutate(HOST_OPS.cronDelete, { id: job.id }, job.id);
              }}
            >
              <HugeiconsIcon icon={Delete02Icon} size={12} />
            </Button>
          )}
        </div>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-3 text-[10px] text-muted-foreground">
        <span>下次：{formatTime(job.nextRunAt)}</span>
        <span>累计：{job.runCount} 次</span>
        {job.lastError && <span className="truncate text-destructive">{job.lastError}</span>}
      </div>
      {expanded && (
        <div className="mt-2 space-y-1.5 border-t border-border/50 pt-2">
          <p className="whitespace-pre-wrap break-words text-[11px] text-foreground/85">
            {job.payload}
          </p>
          {runs.length > 0 && (
            <div className="space-y-0.5 text-[10px] text-muted-foreground">
              {runs.slice(0, 5).map((r, i) => (
                <div key={`${r.at}-${i}`} className="flex items-center gap-2">
                  <span className="shrink-0 font-mono">{formatTime(r.at)}</span>
                  <span className="shrink-0">{r.status}</span>
                  <span className="truncate">{r.error ?? r.summary ?? r.trigger}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function CronSettingsCard() {
  const [snapshot, setSnapshot] = useState<CronSnapshot>({
    settings: { enabled: true },
    jobs: [],
  });
  const [expandedJobId, setExpandedJobId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(() => {
    void agentClient
      .request<CronSnapshot>(HOST_OPS.cronSnapshot, {})
      .then((snap) => setSnapshot(snap))
      .catch(() => {});
  }, []);

  useEffect(() => {
    load();
    return onHostEvent("cron.changed", (payload) => {
      if (payload && typeof payload === "object" && "settings" in payload && "jobs" in payload) {
        setSnapshot(payload as CronSnapshot);
      } else {
        load();
      }
    });
  }, [load]);

  const activeCount = snapshot.jobs.filter((j) => j.enabled && j.status === "active").length;
  const { builtin, custom } = useMemo(
    () => partitionCronJobs(snapshot.jobs),
    [snapshot.jobs],
  );

  const mutate = useCallback(
    async (op: HostOperation, payload: Record<string, unknown>, id?: string) => {
      setBusyId(id ?? "__toggle__");
      try {
        const next = await agentClient.request<CronSnapshot>(op, payload);
        if (next) setSnapshot(next);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setBusyId(null);
      }
    },
    [],
  );

  const handleMutate = useCallback(
    (op: HostOperation, payload: Record<string, unknown>, id?: string) => {
      void mutate(op, payload, id);
    },
    [mutate],
  );

  return (
    <div className="space-y-6">
      <section className="space-y-4">
        <SettingSectionHeader title="定时任务（cron）" />
        <SettingCard>
          <SettingRow
            htmlFor="agent-cron-enabled-switch"
            title="启用内置 Cron"
            description="默认开启；在任意对话或 Bot 中直接说明即可创建提醒与周期任务"
            control={
              <div className="flex items-center gap-2.5">
                {activeCount > 0 && (
                  <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                    {activeCount} 个运行中
                  </span>
                )}
                <Switch
                  id="agent-cron-enabled-switch"
                  checked={snapshot.settings.enabled}
                  disabled={busyId === "__toggle__"}
                  onCheckedChange={(checked) => {
                    void mutate(HOST_OPS.cronSettingsSet, { enabled: checked });
                  }}
                />
              </div>
            }
          />
        </SettingCard>
      </section>

      <section className="space-y-3" data-cron-section="builtin">
        <div className="flex items-center justify-between">
          <SettingSectionHeader title={`系统内置（${builtin.length}）`} />
          <span className="text-[10px] text-muted-foreground">
            由 Bot 管家自动维护，支持启停与立即执行，不可删除
          </span>
        </div>
        <SettingCard>
          <div className="space-y-2 p-3">
            {builtin.length === 0 ? (
              <p className="rounded-lg border border-dashed border-border/70 px-3 py-3 text-center text-[11px] text-muted-foreground">
                暂无系统内置定时任务；绑定总管家或项目 Bot 后会自动生成预设蒸馏与心跳任务
              </p>
            ) : (
              builtin.map((job) => (
                <CronJobRow
                  key={job.id}
                  job={job}
                  expanded={expandedJobId === job.id}
                  busy={busyId === job.id}
                  protectedJob
                  onToggleExpand={() => setExpandedJobId(expandedJobId === job.id ? null : job.id)}
                  onMutate={handleMutate}
                />
              ))
            )}
          </div>
        </SettingCard>
      </section>

      <section className="space-y-3" data-cron-section="custom">
        <div className="flex items-center justify-between">
          <SettingSectionHeader title={`自定义（${custom.length}）`} />
          <span className="text-[10px] text-muted-foreground">
            在对话中创建的提醒与周期任务，支持暂停、执行与删除
          </span>
        </div>
        <SettingCard>
          <div className="space-y-2 p-3">
            {custom.length === 0 ? (
              <p className="rounded-lg border border-dashed border-border/70 px-3 py-3 text-center text-[11px] text-muted-foreground">
                暂无自定义定时任务，可在对话中说「每天早上 9 点提醒我…」创建
              </p>
            ) : (
              custom.map((job) => (
                <CronJobRow
                  key={job.id}
                  job={job}
                  expanded={expandedJobId === job.id}
                  busy={busyId === job.id}
                  protectedJob={false}
                  onToggleExpand={() => setExpandedJobId(expandedJobId === job.id ? null : job.id)}
                  onMutate={handleMutate}
                />
              ))
            )}
          </div>
        </SettingCard>
      </section>
    </div>
  );
}
