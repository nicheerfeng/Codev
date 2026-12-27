import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useLocale, useT } from "@/lib/i18n";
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
  SettingAccordionRow,
  SettingCard,
  SettingNote,
  SettingNumberInput,
  SettingRow,
  SettingSegmentedControl,
  SettingSelect,
  SettingStatusDot,
  SettingStatusText,
  type SettingStatusTone,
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

function targetLabel(job: ScheduleRow, t: (text: string) => string): string {
  if (job.targetKind === "inbox") return t("Inbox");
  if (job.targetKind === "bot") {
    return job.targetId === "bot:chief" ? t("Chief") : "Bot";
  }
  return t("Thread");
}

function statusMeta(
  job: ScheduleRow,
  t: (text: string) => string,
): { label: string; tone: SettingStatusTone } {
  if (!job.enabled || job.status === "paused") {
    return { label: t("Paused"), tone: "muted" };
  }
  if (job.status === "completed") {
    return { label: t("Completed"), tone: "info" };
  }
  if (job.status === "error" || job.lastStatus === "error") {
    return { label: t("Error"), tone: "danger" };
  }
  return { label: t("Running"), tone: "active" };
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
  const t = useT();
  const locale = useLocale();
  const meta = statusMeta(job, t);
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
    void onMutate(HOST_OPS.cronUpdate, payload, job.id, t("Saved"));
  };

  const frequencyOptions: Array<{ value: CronUiMode; label: string }> = [
    { value: "daily", label: t("Daily") },
    { value: "weekdays", label: t("Weekdays") },
    { value: "weekly", label: t("Weekly") },
    { value: "monthly", label: t("Monthly") },
    { value: "interval", label: t("Every") },
  ];
  if (!protectedJob || scheduleDraft.mode === "once") {
    frequencyOptions.push({ value: "once", label: t("Once at") });
  }
  frequencyOptions.push({ value: "custom", label: t("Advanced (Cron)") });

  const weekdayOptions = WEEKDAY_OPTIONS.map((item) => ({
    value: item.value,
    label:
      locale === "en"
        ? (
            {
              "1": "Mon",
              "2": "Tue",
              "3": "Wed",
              "4": "Thu",
              "5": "Fri",
              "6": "Sat",
              "0": "Sun",
            } as Record<string, string>
          )[item.value] ?? item.label
        : item.label,
  }));

  const dayOfMonthOptions = DAY_OF_MONTH_OPTIONS.map((item) => ({
    value: item.value,
    label: t("Day {n}").replace("{n}", item.value),
  }));

  const intervalUnitOptions = INTERVAL_UNIT_OPTIONS.map((item) => ({
    value: item.value,
    label: t(
      item.value === "m" ? "minutes" : item.value === "h" ? "hours" : "days",
    ),
  }));

  return (
    <SettingAccordionRow
      expanded={expanded}
      onToggle={onToggleExpand}
      leading={
        <SettingStatusDot
          tone={meta.tone}
          title={meta.label}
          ariaLabel={meta.label}
        />
      }
      title={job.title}
      meta={
        <span
          title={`${job.scheduleKind}:${job.scheduleExpr}`}
          className="ml-auto shrink-0 pl-2 text-[11px] tabular-nums text-muted-foreground/75"
        >
          {formatScheduleSummary(
            job.scheduleKind,
            job.scheduleExpr,
            new Date(),
            locale,
          )}
        </span>
      }
      actions={
        <div className="flex shrink-0 items-center gap-0.5">
          {job.status !== "completed" && (
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              disabled={busy}
              title={paused ? t("Resume") : t("Pause")}
              aria-label={paused ? t("Resume") : t("Pause")}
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
            title={t("Run now")}
            aria-label={t("Run now")}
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
              title={t("Delete")}
              aria-label={t("Delete")}
              onClick={() => {
                void onMutate(HOST_OPS.cronDelete, { id: job.id }, job.id);
              }}
            >
              <HugeiconsIcon icon={Delete02Icon} size={12} />
            </Button>
          )}
        </div>
      }
      bodyClassName="space-y-3"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
            <span>{meta.label}</span>
            <span>·</span>
            <span>{targetLabel(job, t)}</span>
            <span>·</span>
            <span>
              {t("Next:")} {formatTime(job.nextRunAt)}
            </span>
            <span>·</span>
            <span>
              {t("Total:")}{" "}
              {t("{count} runs").replace("{count}", String(job.runCount))}
            </span>
            {job.lastError && (
              <span className="truncate text-destructive">{job.lastError}</span>
            )}
          </div>

          <div className="space-y-2">
            {!protectedJob && (
              <label className="block space-y-1">
                <span className="block text-[11px] text-muted-foreground">
                  {t("Title")}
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
                {t("Frequency")}
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <SettingSelect<CronUiMode>
                  width="medium"
                  ariaLabel={t("Frequency")}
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
                    aria-label={t("Run time")}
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
                      ariaLabel={t("Weekday")}
                      disabled={busy}
                      value={scheduleDraft.weekday}
                      onValueChange={(weekday) =>
                        setScheduleDraft((cur) => ({ ...cur, weekday }))
                      }
                      options={weekdayOptions}
                      className="w-20"
                    />
                    <Input
                      type="time"
                      aria-label={t("Run time")}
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
                      ariaLabel={t("Day of month")}
                      disabled={busy}
                      value={scheduleDraft.dayOfMonth}
                      onValueChange={(dayOfMonth) =>
                        setScheduleDraft((cur) => ({ ...cur, dayOfMonth }))
                      }
                      options={dayOfMonthOptions}
                      className="w-20"
                    />
                    <Input
                      type="time"
                      aria-label={t("Run time")}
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
                      ariaLabel={t("Interval value")}
                      disabled={busy}
                      value={scheduleDraft.intervalValue}
                      onChange={(intervalValue) =>
                        setScheduleDraft((cur) => ({ ...cur, intervalValue }))
                      }
                    />
                    <SettingSelect<IntervalUnit>
                      ariaLabel={t("Interval unit")}
                      disabled={busy}
                      value={scheduleDraft.intervalUnit}
                      onValueChange={(intervalUnit) =>
                        setScheduleDraft((cur) => ({ ...cur, intervalUnit }))
                      }
                      options={intervalUnitOptions}
                      className="w-20"
                    />
                  </>
                )}

                {scheduleDraft.mode === "once" && (
                  <Input
                    type="datetime-local"
                    aria-label={t("Scheduled date & time")}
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
                    aria-label={t("Cron expression")}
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
                {t("Task prompt")}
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
                  {t("Cancel")}
                </Button>
              )}
              <Button
                type="button"
                size="xs"
                disabled={busy || !dirty}
                onClick={handleSave}
              >
                {t("Save")}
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
    </SettingAccordionRow>
  );
}

export function CronSettingsCard() {
  const t = useT();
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
          title={t("Enable built-in Cron")}
          control={
            <div className="flex items-center gap-2.5">
              {activeCount > 0 && (
                <SettingStatusText
                  tone="active"
                  label={t("{count} running").replace(
                    "{count}",
                    String(activeCount),
                  )}
                />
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
          ariaLabel={t("Scheduled task categories")}
          value={tab}
          onChange={(next) => {
            setTab(next);
            setExpandedJobId(null);
          }}
          options={[
            { value: "builtin", label: t("Built-in") },
            { value: "custom", label: t("Custom") },
          ]}
        />

        {visibleJobs.length === 0 ? (
          <SettingNote>
            {tab === "builtin"
              ? t("No built-in scheduled tasks")
              : t(
                  'No custom scheduled tasks. Ask in chat (e.g. "Remind me every day at 9 AM…") to create one.',
                )}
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
