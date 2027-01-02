import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { VcsEntry, VcsSnapshot } from "@/shared/host-rpc";
import CheckmarkCircle02Icon from "@hugeicons/core-free-icons/CheckmarkCircle02Icon";
import SparklesIcon from "@hugeicons/core-free-icons/SparklesIcon";
import { HugeiconsIcon } from "@hugeicons/react";
import { useState } from "react";
import { entryIndicator } from "./store";

export function VcsChangesTab({
  snapshot,
  repoRoot,
  modalMode,
  busy,
  aiBusy,
  message,
  conflicts,
  staged,
  changes,
  hasChanges,
  pushOnly,
  onMessageChange,
  onGenerateMessage,
  onCommit,
  onOpenFileDiff,
  onStage,
  onStageAll,
  onDiscard,
}: {
  snapshot: VcsSnapshot;
  repoRoot: string | null;
  modalMode: boolean;
  busy: boolean;
  aiBusy: boolean;
  message: string;
  conflicts: VcsEntry[];
  staged: VcsEntry[];
  changes: VcsEntry[];
  hasChanges: boolean;
  pushOnly: boolean;
  onMessageChange: (value: string) => void;
  onGenerateMessage: () => void;
  onCommit: (automatic: boolean) => void;
  onOpenFileDiff: (entry: VcsEntry, staged: boolean) => void;
  onStage: (root: string, paths: string[], staged: boolean) => void;
  onStageAll: (root: string, staged: boolean) => void;
  onDiscard: (root: string, paths: string[]) => void;
}) {
  const [confirmDiscardPath, setConfirmDiscardPath] = useState<string | null>(
    null,
  );

  const renderEntryRow = (entry: VcsEntry, isStagedList: boolean) => {
    const ind = entryIndicator(entry);
    const isConfirming =
      confirmDiscardPath === `${isStagedList ? "s" : "w"}:${entry.path}`;
    return (
      <div
        key={`${isStagedList ? "staged" : "work"}:${entry.path}`}
        className="group flex h-6.5 items-center gap-1.5 rounded px-1.5 text-[11px] hover:bg-muted/70"
      >
        <span
          className={cn(
            "w-3 shrink-0 font-mono text-[10px] font-semibold",
            ind.tone === "conflict"
              ? "text-red-400"
              : ind.tone === "added" || ind.tone === "untracked"
                ? "text-emerald-400"
                : ind.tone === "deleted"
                  ? "text-rose-400"
                  : "text-amber-300",
          )}
        >
          {ind.code}
        </span>
        <button
          type="button"
          className="min-w-0 flex-1 truncate text-left text-foreground/90 hover:text-foreground"
          onClick={() => onOpenFileDiff(entry, isStagedList)}
          title={entry.path}
        >
          {entry.path}
        </button>
        {!entry.conflicted && repoRoot && (
          <div className="flex shrink-0 items-center gap-0.5 opacity-0 group-hover:opacity-100">
            {!isStagedList &&
              (isConfirming ? (
                <button
                  type="button"
                  disabled={busy}
                  className="rounded bg-destructive/20 px-1 py-0.5 text-[10px] text-destructive hover:bg-destructive/30"
                  onClick={() => {
                    setConfirmDiscardPath(null);
                    onDiscard(repoRoot, [entry.path]);
                  }}
                >
                  确认丢弃
                </button>
              ) : (
                <button
                  type="button"
                  className="rounded px-1 text-[11px] text-muted-foreground hover:bg-accent hover:text-rose-400"
                  title="还原/丢弃修改"
                  onClick={() => setConfirmDiscardPath(`w:${entry.path}`)}
                >
                  ↺
                </button>
              ))}
            <button
              type="button"
              disabled={busy}
              className="rounded px-1 text-[12px] text-muted-foreground hover:bg-accent hover:text-foreground"
              title={isStagedList ? "取消暂存" : "暂存"}
              onClick={() => onStage(repoRoot, [entry.path], !isStagedList)}
            >
              {isStagedList ? "−" : "+"}
            </button>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div
        className={cn(
          "space-y-2",
          modalMode ? "px-4 py-2.5" : "border-b border-border/60 p-2",
        )}
      >
        <div className="relative">
          <textarea
            data-slot="textarea"
            value={message}
            onChange={(e) => onMessageChange(e.target.value)}
            placeholder="输入提交说明（Ctrl+Enter 提交并推送）…"
            rows={2}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                e.preventDefault();
                onCommit(false);
              }
            }}
            className="w-full resize-none rounded-md border border-border/70 bg-background/60 p-2 pr-7 text-[11px] outline-none focus:border-primary/60"
          />
          <button
            type="button"
            disabled={aiBusy}
            onClick={onGenerateMessage}
            title="按规则生成提交说明，确认后再提交"
            className="absolute top-1.5 right-1.5 rounded p-1 text-muted-foreground hover:bg-muted hover:text-primary disabled:opacity-40"
          >
            <HugeiconsIcon
              icon={SparklesIcon}
              size={12}
              className={aiBusy ? "animate-pulse text-primary" : ""}
            />
          </button>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          <div className="flex items-center gap-1">
            <Button
              size="sm"
              variant="outline"
              className="h-6 px-2 text-[10.5px]"
              disabled={
                busy ||
                aiBusy ||
                !hasChanges ||
                !message.trim() ||
                conflicts.length > 0
              }
              title="全部暂存，使用输入框的说明提交到本地并推送到云端"
              onClick={() => onCommit(false)}
            >
              手动提交并推送
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="h-6 px-2 text-[10.5px]"
              disabled={
                busy ||
                aiBusy ||
                conflicts.length > 0 ||
                (!hasChanges && !pushOnly)
              }
              title={
                pushOnly
                  ? "只推送已有提交"
                  : "全部暂存，按规则生成说明并提交推送，不使用输入框草稿"
              }
              onClick={() => onCommit(true)}
            >
              {pushOnly
                ? `推送到云端 (${snapshot.ahead ?? 0})`
                : "自动提交并推送"}
            </Button>
          </div>
        </div>
      </div>

      {modalMode && (
        <div className="mx-4 mb-2 shrink-0 border-b border-border/40" />
      )}

      <div
        className={cn(
          "reader-scrollbar min-h-0 flex-1 space-y-2.5 overflow-y-auto",
          modalMode ? "px-4 pb-3" : "p-1.5",
        )}
      >
        {conflicts.length > 0 && (
          <section className="space-y-0.5 rounded border border-destructive/40 bg-destructive/5 p-1">
            <div className="px-1 text-[10px] font-semibold text-destructive">
              合并冲突（{conflicts.length}）— 点击打开三路合并
            </div>
            {conflicts.map((entry) => renderEntryRow(entry, false))}
          </section>
        )}

        {staged.length > 0 && (
          <section className="space-y-0.5">
            <div className="flex items-center justify-between px-1 text-[10px] font-medium text-muted-foreground">
              <span>已暂存（{staged.length}）</span>
              <button
                type="button"
                disabled={busy}
                onClick={() => onStageAll(snapshot.worktreeRoot, false)}
                className="hover:text-foreground"
              >
                全部取消 −
              </button>
            </div>
            {staged.map((entry) => renderEntryRow(entry, true))}
          </section>
        )}

        <section className="space-y-0.5">
          <div className="flex items-center justify-between px-1 text-[10px] font-medium text-muted-foreground">
            <span>工作区更改（{changes.length}）</span>
          </div>
          {changes.length === 0 &&
          staged.length === 0 &&
          conflicts.length === 0 ? (
            <div className="flex items-center gap-1.5 px-2 py-4 text-[11px] text-muted-foreground">
              <HugeiconsIcon
                icon={CheckmarkCircle02Icon}
                size={13}
                className="text-emerald-400"
              />
              工作区干净，暂无未提交改动
            </div>
          ) : (
            changes.map((entry) => renderEntryRow(entry, false))
          )}
        </section>
      </div>
    </div>
  );
}
