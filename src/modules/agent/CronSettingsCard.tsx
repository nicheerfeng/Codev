import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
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
  SettingBadge,
  SettingCard,
  SettingNote,
  SettingNumberInput,
  SettingRow,
  SettingSegmentedControl,
  SettingSelect,
} from "@/shared/ui-primitives";
import {
  DAY_OF_MONTH_OPTIONS,
  formatScheduleSummary,
  INTERVAL_UNIT_OPTIONS,
  parseScheduleToUi,
  serializeUiToSchedule,
  switchCronUiMode,
  WEEKDAY_OPTIONS,
  type CronUiDraft,
  type CronUiMode,
  type IntervalUnit,
} from "./cronScheduleUi";
import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import Delete02Icon from "@hugeicons/core-free-icons/Delete02Icon";
import FlashIcon from "@hugeicons/core-free-icons/FlashIcon";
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

function statusMeta(job: ScheduleRow): { label: string; dot: string } {
  if (!job.enabled || job.status === "paused") {
    return { label: "已暂停", dot: "bg-muted-foreground/45" };
  }
  if (job.status === "completed") {
    return { label: "已完成", dot: "bg-sky-500" };
  }
  if (job.status === "error" || job.lastStatus === "error") {
    return { label: "异常", dot: "bg-destructive" };
  }
  return { label: "运行中", dot: "bg-emerald-500" };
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
  onMutate: (
    op: HostOperation,
    payload: Record<string, unknown>,
    id?: string,
    successMessage?: string,
  ) => Promise<boolean>;
}) {
  const meta = statusMeta(job);
  const runs = parseRuns(job.recentRunsJson);
  const paused = !job.enabled || job.status === "paused";

  const [draftTitle, setDraftTitle] = useState(job.title);
  const [scheduleDraft, setScheduleDraft] = useState<CronUiDraft>(() =>
    parseScheduleToUi(job.scheduleKind, job.scheduleExpr),
  );
  const [draftPayload, setDraftPayload] = useState(job.payload);

  useEffect(() => {
    setDraftTitle(job.title);
    setScheduleDraft(parseScheduleToUi(job.scheduleKind, job.scheduleExpr));
    setDraftPayload(job.payload);
  }, [job.id, job.title, job.scheduleKind, job.scheduleExpr, job.payload]);

  const serialized = serializeUiToSchedule(scheduleDraft);
  const dirty =
    (!protectedJob && draftTitle !== job.title) ||
    serialized.scheduleKind !== job.scheduleKind ||
    serialized.scheduleExpr !== job.scheduleExpr ||
    draftPayload !== job.payload;

  const resetDraft = () => {
    setDraftTitle(job.title);
    setScheduleDraft(parseScheduleToUi(job.scheduleKind, job.scheduleExpr));
    setDraftPayload(job.payload);
  };

  const handleSave = () => {
    const payload: Record<string, unknown> = {
      id: job.id,
      scheduleKind: serialized.scheduleKind,
      scheduleExpr: serialized.scheduleExpr,
      payload: draftPayload,
    };
    if (!protectedJob) payload.title = draftTitle;
    void onMutate(HOST_OPS.cronUpdate, payload, job.id, "已保存");
  };

  const frequencyOptions: Array<{ value: CronUiMode; label: string }> = [
    { value: "daily", label: "每天" },
    { value: "weekdays", label: "工作日" },
    { value: "weekly", label: "每周" },
    { value: "monthly", label: "每月" },
    { value: "interval", label: "每隔" },
  ];
  if (!protectedJob || scheduleDraft.mode === "once") {
    frequencyOptions.push({ value: "once", label: "指定时间" });
  }
  frequencyOptions.push({ value: "custom", label: "高级（Cron）" });

  return (
    <div>
      <div className="flex min-h-[40px] items-center gap-2 px-3.5 py-1.5 transition-colors hover:bg-accent/25">
        <button
          type="button"
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
          onClick={onToggleExpand}
        >
          <HugeiconsIcon
            icon={expanded ? ArrowDown01Icon : ArrowRight01Icon}
            size={12}
            className="shrink-0 text-muted-foreground/70"
          />
          <span
            title={meta.label}
            aria-label={meta.label}
            className={cn("size-1.5 shrink-0 rounded-full", meta.dot)}
          />
          <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-foreground">
            {job.title}
          </span>
          <span
            title={`${job.scheduleKind}:${job.scheduleExpr}`}
            className="shrink-0 pl-2 text-[11px] tabular-nums text-muted-foreground/75"
          >
            {formatScheduleSummary(job.scheduleKind, job.scheduleExpr)}
          </span>
        </button>

        <div className="flex shrink-0 items-center gap-0.5">
          {job.status !== "completed" && (
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              disabled={busy}
              title={paused ? "恢复" : "暂停"}
              aria-label={paused ? "恢复" : "暂停"}
              onClick={() => {
                void onMutate(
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
            size="icon-xs"
            variant="ghost"
            disabled={busy}
            title="立即执行"
            aria-label="立即执行"
            onClick={() => {
              void onMutate(HOST_OPS.cronRun, { id: job.id }, job.id);
            }}
          >
            <HugeiconsIcon icon={FlashIcon} size={12} />
          </Button>
          {!protectedJob && (
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              disabled={busy}
              className="text-muted-foreground hover:text-destructive"
              title="删除"
              aria-label="删除"
              onClick={() => {
                void onMutate(HOST_OPS.cronDelete, { id: job.id }, job.id);
              }}
            >
              <HugeiconsIcon icon={Delete02Icon} size={12} />
            </Button>
          )}
        </div>
      </div>

      {expanded && (
        <div className="space-y-3 border-t border-border/30 bg-muted/15 px-3.5 py-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
            <span>{meta.label}</span>
            <span>·</span>
            <span>{targetLabel(job)}</span>
            <span>·</span>
            <span>下次：{formatTime(job.nextRunAt)}</span>
            <span>·</span>
            <span>累计：{job.runCount} 次</span>
            {job.lastError && (
              <span className="truncate text-destructive">{job.lastError}</span>
            )}
          </div>

          <div className="space-y-2">
            {!protectedJob && (
              <label className="block space-y-1">
                <span className="block text-[11px] text-muted-foreground">
                  标题
                </span>
                <Input
                  value={draftTitle}
                  disabled={busy}
                  onChange={(e) => setDraftTitle(e.target.value)}
                  className="px-2.5 text-[11px]"
                />
              </label>
            )}

            <div className="space-y-1">
              <span className="block text-[11px] text-muted-foreground">
                执行频率
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <SettingSelect<CronUiMode>
                  width="medium"
                  ariaLabel="执行频率"
                  disabled={busy}
                  value={scheduleDraft.mode}
                  onValueChange={(nextMode) =>
                    setScheduleDraft((current) =>
                      switchCronUiMode(
                        current,
                        nextMode,
                        job.scheduleKind,
                        job.scheduleExpr,
                      ),
                    )
                  }
                  options={frequencyOptions}
                />

                {(scheduleDraft.mode === "daily" ||
                  scheduleDraft.mode === "weekdays") && (
                  <Input
                    type="time"
                    aria-label="执行时间"
                    disabled={busy}
                    value={scheduleDraft.time}
                    onChange={(e) =>
                      setScheduleDraft((cur) => ({ ...cur, time: e.target.value }))
                    }
                    className="w-28 px-2.5 font-mono text-[11px] tabular-nums"
                  />
                )}

                {scheduleDraft.mode === "weekly" && (
                  <>
                    <SettingSelect
                      ariaLabel="星期"
                      disabled={busy}
                      value={scheduleDraft.weekday}
                      onValueChange={(weekday) =>
                        setScheduleDraft((cur) => ({ ...cur, weekday }))
                      }
                      options={WEEKDAY_OPTIONS}
                      className="w-20"
                    />
                    <Input
                      type="time"
                      aria-label="执行时间"
                      disabled={busy}
                      value={scheduleDraft.time}
                      onChange={(e) =>
                        setScheduleDraft((cur) => ({ ...cur, time: e.target.value }))
                      }
                      className="w-28 px-2.5 font-mono text-[11px] tabular-nums"
                    />
                  </>
                )}

                {scheduleDraft.mode === "monthly" && (
                  <>
                    <SettingSelect
                      ariaLabel="每月日期"
                      disabled={busy}
                      value={scheduleDraft.dayOfMonth}
                      onValueChange={(dayOfMonth) =>
                        setScheduleDraft((cur) => ({ ...cur, dayOfMonth }))
                      }
                      options={DAY_OF_MONTH_OPTIONS}
                      className="w-20"
                    />
                    <Input
                      type="time"
                      aria-label="执行时间"
                      disabled={busy}
                      value={scheduleDraft.time}
                      onChange={(e) =>
                        setScheduleDraft((cur) => ({ ...cur, time: e.target.value }))
                      }
                      className="w-28 px-2.5 font-mono text-[11px] tabular-nums"
                    />
                  </>
                )}

                {scheduleDraft.mode === "interval" && (
                  <>
                    <SettingNumberInput
                      width="compact"
                      integer
                      min={1}
                      max={9999}
                      ariaLabel="间隔数值"
                      disabled={busy}
                      value={scheduleDraft.intervalValue}
                      onChange={(intervalValue) =>
                        setScheduleDraft((cur) => ({ ...cur, intervalValue }))
                      }
                    />
                    <SettingSelect<IntervalUnit>
                      ariaLabel="间隔单位"
                      disabled={busy}
                      value={scheduleDraft.intervalUnit}
                      onValueChange={(intervalUnit) =>
                        setScheduleDraft((cur) => ({ ...cur, intervalUnit }))
                      }
                      options={INTERVAL_UNIT_OPTIONS}
                      className="w-20"
                    />
                  </>
                )}

                {scheduleDraft.mode === "once" && (
                  <Input
                    type="datetime-local"
                    aria-label="指定执行时间"
                    disabled={busy}
                    value={scheduleDraft.onceAt}
                    onChange={(e) =>
                      setScheduleDraft((cur) => ({ ...cur, onceAt: e.target.value }))
                    }
                    className="w-48 px-2.5 font-mono text-[11px] tabular-nums"
                  />
                )}

                {scheduleDraft.mode === "custom" && (
                  <Input
                    aria-label="Cron 表达式"
                    disabled={busy}
                    value={scheduleDraft.customExpr}
                    placeholder="0 6 * * *"
                    onChange={(e) =>
                      setScheduleDraft((cur) => ({
                        ...cur,
                        customExpr: e.target.value,
                      }))
                    }
                    className="min-w-36 flex-1 px-2.5 font-mono text-[11px]"
                  />
                )}
              </div>
            </div>

            <label className="block space-y-1">
              <span className="block text-[11px] text-muted-foreground">
                任务内容
              </span>
              <Textarea
                rows={4}
                disabled={busy}
                value={draftPayload}
                onChange={(e) => setDraftPayload(e.target.value)}
                className="font-mono text-[11px]!"
              />
            </label>

            <div className="flex items-center justify-end gap-1.5">
              {dirty && (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={busy}
                  onClick={resetDraft}
                >
                  取消
                </Button>
              )}
              <Button
                type="button"
                size="xs"
                disabled={busy || !dirty}
                onClick={handleSave}
              >
                保存
              </Button>
            </div>
          </div>

          {runs.length > 0 && (
            <div className="space-y-0.5 border-t border-border/30 pt-2 text-[11px] text-muted-foreground">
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
  const [tab, setTab] = useState<"builtin" | "custom">("builtin");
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
  const visibleJobs = tab === "builtin" ? builtin : custom;

  const mutate = useCallback(
    async (
      op: HostOperation,
      payload: Record<string, unknown>,
      id?: string,
      successMessage?: string,
    ): Promise<boolean> => {
      setBusyId(id ?? "__toggle__");
      try {
        const next = await agentClient.request<CronSnapshot>(op, payload);
        if (next) setSnapshot(next);
        if (successMessage) toast.success(successMessage);
        return true;
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
        return false;
      } finally {
        setBusyId(null);
      }
    },
    [],
  );

  return (
    <div className="space-y-4">
      <SettingCard>
        <SettingRow
          htmlFor="agent-cron-enabled-switch"
          title="启用内置 Cron"
          control={
            <div className="flex items-center gap-2.5">
              {activeCount > 0 && (
                <SettingBadge tone="success">
                  {activeCount} 个运行中
                </SettingBadge>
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

      <div className="space-y-3" data-cron-section={tab}>
        <SettingSegmentedControl<"builtin" | "custom">
          ariaLabel="定时任务分类"
          value={tab}
          onChange={(next) => {
            setTab(next);
            setExpandedJobId(null);
          }}
          options={[
            { value: "builtin", label: "系统内置" },
            { value: "custom", label: "自定义" },
          ]}
        />

        {visibleJobs.length === 0 ? (
          <SettingNote>
            {tab === "builtin"
              ? "暂无系统内置定时任务"
              : "暂无自定义定时任务，可在对话中说「每天早上 9 点提醒我…」创建"}
          </SettingNote>
        ) : (
          <SettingCard>
            {visibleJobs.map((job) => (
              <CronJobRow
                key={job.id}
                job={job}
                expanded={expandedJobId === job.id}
                busy={busyId === job.id}
                protectedJob={tab === "builtin"}
                onToggleExpand={() =>
                  setExpandedJobId(expandedJobId === job.id ? null : job.id)
                }
                onMutate={mutate}
              />
            ))}
          </SettingCard>
        )}
      </div>
    </div>
  );
}
