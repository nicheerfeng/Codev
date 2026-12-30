import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useHostConnected } from "@/shared/host-rpc";
import { buildCommitGraphLayout } from "./CommitGraph";
import { CommitGraphRailCell, RefBadgeList } from "./CommitGraphSvg";
import { entryIndicator, findSnapshotForPath, useVcsStore } from "./store";
import {
  normalizeVcsPath,
  parseVcsError,
  type VcsBranch,
  type VcsCommit,
  type VcsCommitDetail,
  type VcsEntry,
  type VcsWorktree,
} from "./types";
import { VcsDoctorModal } from "./VcsDoctorModal";
import Alert02Icon from "@hugeicons/core-free-icons/Alert02Icon";
import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import ArrowLeft01Icon from "@hugeicons/core-free-icons/ArrowLeft01Icon";
import ArrowUp01Icon from "@hugeicons/core-free-icons/ArrowUp01Icon";
import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon";
import CheckmarkCircle02Icon from "@hugeicons/core-free-icons/CheckmarkCircle02Icon";
import GitBranchIcon from "@hugeicons/core-free-icons/GitBranchIcon";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import Search01Icon from "@hugeicons/core-free-icons/Search01Icon";
import SparklesIcon from "@hugeicons/core-free-icons/SparklesIcon";
import { HugeiconsIcon } from "@hugeicons/react";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

type VcsTab = "changes" | "history" | "branches";

const EMPTY_BRANCHES: VcsBranch[] = [];
const EMPTY_COMMITS: VcsCommit[] = [];
const EMPTY_WORKTREES: VcsWorktree[] = [];

export type OpenVcsDiffInput = {
  repoRoot: string;
  path: string;
  diff: string;
  staged?: boolean;
  conflict?: boolean;
  commitHash?: string;
};

/** 重构后的 3 标签 Git 工作台：更改 / 历史提交图 / 分支与工作区（可在弹窗或侧栏渲染）。 */
export function VcsPanel({
  root,
  onBack,
  hideBackButton = false,
  modalMode = false,
  headerLeft,
  onOpenDiff,
  onOpenHistory,
  onSwitchWorkspaceRoot,
  onClose,
}: {
  root: string | null;
  onBack?: () => void;
  hideBackButton?: boolean;
  modalMode?: boolean;
  headerLeft?: ReactNode;
  onOpenDiff: (input: OpenVcsDiffInput) => void;
  onOpenHistory: (input: { repoRoot: string; commits: VcsCommit[] }) => void;
  onSwitchWorkspaceRoot?: (cwd: string) => void;
  onClose?: () => void;
}) {
  const snapshot = useVcsStore((s) => findSnapshotForPath(s.snapshots, root));
  const normalizedRoot = root ? normalizeVcsPath(root) : "";
  const isKnownNonRepo = useVcsStore((s) =>
    normalizedRoot ? Boolean(s.nonRepoRoots[normalizedRoot]) : false,
  );
  const repoKey = snapshot
    ? normalizeVcsPath(snapshot.worktreeRoot)
    : normalizedRoot;
  const branches = useVcsStore((s) =>
    repoKey ? (s.branches[repoKey] ?? EMPTY_BRANCHES) : EMPTY_BRANCHES,
  );
  const commits = useVcsStore((s) =>
    repoKey ? (s.commits[repoKey] ?? EMPTY_COMMITS) : EMPTY_COMMITS,
  );
  const worktrees = useVcsStore((s) =>
    repoKey ? (s.worktrees[repoKey] ?? EMPTY_WORKTREES) : EMPTY_WORKTREES,
  );

  const refreshSnapshot = useVcsStore((s) => s.refreshSnapshot);
  const initRepo = useVcsStore((s) => s.initRepo);
  const stage = useVcsStore((s) => s.stage);
  const stageAll = useVcsStore((s) => s.stageAll);
  const discard = useVcsStore((s) => s.discard);
  const commit = useVcsStore((s) => s.commit);
  const ruleCommit = useVcsStore((s) => s.ruleCommit);
  const fetchRemote = useVcsStore((s) => s.fetch);
  const pullRemote = useVcsStore((s) => s.pull);
  const pushRemote = useVcsStore((s) => s.push);
  const loadBranches = useVcsStore((s) => s.loadBranches);
  const loadLog = useVcsStore((s) => s.loadLog);
  const loadCommitDetail = useVcsStore((s) => s.loadCommitDetail);
  const loadWorktrees = useVcsStore((s) => s.loadWorktrees);
  const checkout = useVcsStore((s) => s.checkout);
  const deleteBranch = useVcsStore((s) => s.deleteBranch);
  const merge = useVcsStore((s) => s.merge);
  const continueOp = useVcsStore((s) => s.continueOp);
  const abortOp = useVcsStore((s) => s.abortOp);
  const worktreeRemove = useVcsStore((s) => s.worktreeRemove);

  const [tab, setTab] = useState<VcsTab>("changes");
  const [message, setMessage] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorBanner, setErrorBanner] = useState<{ code: string | null; message: string } | null>(null);
  const [confirmDiscardPath, setConfirmDiscardPath] = useState<string | null>(null);
  const [doctorOpen, setDoctorOpen] = useState(false);

  // History state
  const [allBranches, setAllBranches] = useState(true);
  const [historyQuery, setHistoryQuery] = useState("");
  const [selectedCommitHash, setSelectedCommitHash] = useState<string | null>(null);
  const [commitDetail, setCommitDetail] = useState<VcsCommitDetail | null>(null);

  // Branches & worktree filter state
  const [branchQuery, setBranchQuery] = useState("");
  const [worktreeQuery, setWorktreeQuery] = useState("");

  const repoRoot = snapshot?.worktreeRoot ?? root;

  const runAction = useCallback(
    async (fn: () => Promise<void>, successToast?: string) => {
      setBusy(true);
      setErrorBanner(null);
      try {
        await fn();
        if (successToast) toast.success(successToast);
      } catch (err) {
        const parsed = parseVcsError(err);
        setErrorBanner(parsed);
        toast.error(parsed.message);
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  const agentConnected = useHostConnected();
  const [probing, setProbing] = useState(false);

  useEffect(() => {
    if (!root || !agentConnected) {
      setProbing(false);
      return;
    }
    let alive = true;
    if (!snapshot && !isKnownNonRepo) {
      setProbing(true);
    }
    void refreshSnapshot(root)
      .catch(() => undefined)
      .finally(() => {
        if (alive) setProbing(false);
      });
    return () => {
      alive = false;
    };
  }, [root, agentConnected, refreshSnapshot, snapshot, isKnownNonRepo]);

  useEffect(() => {
    if (!snapshot) return;
    const r = snapshot.worktreeRoot;
    if (tab === "history") {
      void loadLog(r, { all: allBranches, limit: 80, search: historyQuery.trim() || undefined }).catch(
        () => undefined,
      );
    } else if (tab === "branches") {
      void Promise.all([loadBranches(r), loadWorktrees(r)]).catch(() => undefined);
    }
  }, [snapshot?.worktreeRoot, snapshot?.snapshotId, tab, allBranches]);

  useEffect(() => {
    if (!repoRoot || !selectedCommitHash) {
      setCommitDetail(null);
      return;
    }
    void loadCommitDetail(repoRoot, selectedCommitHash)
      .then(setCommitDetail)
      .catch(() => setCommitDetail(null));
  }, [loadCommitDetail, repoRoot, selectedCommitHash]);

  const conflicts = useMemo(
    () => snapshot?.entries.filter((e) => e.conflicted) ?? [],
    [snapshot],
  );
  const staged = useMemo(
    () => snapshot?.entries.filter((e) => e.staged && !e.conflicted) ?? [],
    [snapshot],
  );
  const changes = useMemo(
    () => snapshot?.entries.filter((e) => (e.unstaged || e.untracked) && !e.conflicted) ?? [],
    [snapshot],
  );

  const graphLayout = useMemo(() => buildCommitGraphLayout(commits), [commits]);

  const filteredBranches = useMemo(() => {
    const q = branchQuery.trim().toLowerCase();
    if (!q) return branches;
    return branches.filter((b) => b.name.toLowerCase().includes(q));
  }, [branches, branchQuery]);

  const filteredWorktrees = useMemo(() => {
    const q = worktreeQuery.trim().toLowerCase();
    if (!q) return worktrees;
    return worktrees.filter(
      (wt) =>
        (wt.branch ?? wt.headOid).toLowerCase().includes(q) ||
        wt.path.toLowerCase().includes(q),
    );
  }, [worktrees, worktreeQuery]);

  const openFileDiff = (entry: VcsEntry, isStaged: boolean) => {
    if (!repoRoot) return;
    onOpenDiff({
      repoRoot,
      path: entry.path,
      diff: "",
      staged: isStaged,
      conflict: entry.conflicted,
    });
  };

  const handleGenerateMessage = async () => {
    if (!repoRoot) return;
    setAiBusy(true);
    try {
      const generated = await ruleCommit(repoRoot);
      setMessage(generated);
    } catch (error) {
      toast.error(parseVcsError(error).message);
    } finally {
      setAiBusy(false);
    }
  };

  const hasChanges = staged.length > 0 || changes.length > 0;
  const pushOnly = !hasChanges && (snapshot?.ahead ?? 0) > 0;
  const handleCommit = async (automatic: boolean) => {
    if (!repoRoot || busy || aiBusy || (!automatic && !message.trim())) return;
    if (conflicts.length > 0) {
      toast.error("存在未解决的合并冲突，请先解决冲突后再提交推送");
      return;
    }
    if (!hasChanges) {
      const pending = snapshot?.ahead ?? 0;
      if (pending > 0) {
        await runAction(
          () => pushRemote(repoRoot, !snapshot?.upstream),
          `已推送到云端（${pending} 个提交）`,
        );
      } else {
        toast.info("工作区干净，暂无待提交或推送的改动");
      }
      return;
    }

    // 提交与推送拆成两步：先本地提交，再推云端；推送失败时保留“已提交”的事实并明确报告。
    const setUpstream = !snapshot?.upstream;
    setBusy(true);
    setErrorBanner(null);
    try {
      await stageAll(repoRoot, true);
      const usedMessage = automatic ? await ruleCommit(repoRoot) : message.trim();
      await commit(repoRoot, usedMessage, {
        amend: false,
        push: false,
        setUpstream: false,
      });
      setMessage("");
      try {
        await pushRemote(repoRoot, setUpstream);
        toast.success(`已提交并推送到云端：${usedMessage}`);
      } catch (pushErr) {
        const parsed = parseVcsError(pushErr);
        setErrorBanner({
          code: parsed.code,
          message: `已提交到本地，但推送到云端失败：${parsed.message}`,
        });
        toast.error(`已提交到本地，但推送到云端失败：${parsed.message}`);
      }
    } catch (err) {
      const parsed = parseVcsError(err);
      setErrorBanner({ code: parsed.code, message: parsed.message });
      toast.error(parsed.message);
    } finally {
      setBusy(false);
    }
  };

  const renderEntryRow = (entry: VcsEntry, isStagedList: boolean) => {
    const ind = entryIndicator(entry);
    const isConfirming = confirmDiscardPath === `${isStagedList ? "s" : "w"}:${entry.path}`;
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
          onClick={() => openFileDiff(entry, isStagedList)}
          title={entry.path}
        >
          {entry.path}
        </button>
        {!entry.conflicted && repoRoot && (
          <div className="flex shrink-0 items-center gap-0.5 opacity-0 group-hover:opacity-100">
            {!isStagedList && (
              isConfirming ? (
                <button
                  type="button"
                  disabled={busy}
                  className="rounded bg-destructive/20 px-1 py-0.5 text-[10px] text-destructive hover:bg-destructive/30"
                  onClick={() => {
                    setConfirmDiscardPath(null);
                    void runAction(() => discard(repoRoot, [entry.path]), "已还原文件修改");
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
              )
            )}
            <button
              type="button"
              disabled={busy}
              className="rounded px-1 text-[12px] text-muted-foreground hover:bg-accent hover:text-foreground"
              title={isStagedList ? "取消暂存" : "暂存"}
              onClick={() =>
                void runAction(() => stage(repoRoot, [entry.path], !isStagedList))
              }
            >
              {isStagedList ? "−" : "+"}
            </button>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-card text-xs">
      <header
        data-dialog-drag-handle={modalMode ? "" : undefined}
        className={cn(
          "flex shrink-0 items-center gap-1.5 border-b border-border/60",
          modalMode ? "h-11 px-4" : "h-8 px-2",
        )}
      >
        {!modalMode && !hideBackButton && onBack && (
          <button
            type="button"
            onClick={onBack}
            className="flex h-6 items-center gap-1 rounded px-1.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
            title="返回文件树"
          >
            <HugeiconsIcon icon={ArrowLeft01Icon} size={12} />
            <span>文件</span>
          </button>
        )}
        {modalMode && headerLeft ? (
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {headerLeft}
            {snapshot?.isWorktree && (
              <span className="shrink-0 rounded bg-purple-500/15 px-1.5 py-0.5 text-[9.5px] text-purple-300">
                WT
              </span>
            )}
            {snapshot?.detached && (
              <button
                type="button"
                onClick={() => setTab("branches")}
                className="shrink-0 rounded bg-amber-500/20 px-1.5 py-0.5 text-[9.5px] text-amber-300"
              >
                游离指针
              </button>
            )}
          </div>
        ) : (
          <div className="min-w-0 flex-1 truncate px-1 text-[11px] font-medium text-foreground">
            {snapshot ? snapshot.repoName : "Git 工作台"}
          </div>
        )}
        {snapshot && (
          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              disabled={busy}
              onClick={() => void runAction(() => fetchRemote(snapshot.worktreeRoot, true), "已完成 Fetch")}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
              title="Fetch 远端状态"
            >
              <HugeiconsIcon icon={Refresh01Icon} size={12} />
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void runAction(() => pullRemote(snapshot.worktreeRoot), "已完成 Pull")}
              className="inline-flex h-7 min-w-7 shrink-0 items-center justify-center gap-0.5 rounded-md px-1 text-[10px] text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
              title="Pull 拉取"
            >
              <HugeiconsIcon icon={ArrowDown01Icon} size={11} />
              {snapshot.behind > 0 && <span>{snapshot.behind}</span>}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void runAction(
                  () => pushRemote(snapshot.worktreeRoot, !snapshot.upstream),
                  "已推送到远端",
                )
              }
              className="inline-flex h-7 min-w-7 shrink-0 items-center justify-center gap-0.5 rounded-md px-1 text-[10px] text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
              title="Push 推送"
            >
              <HugeiconsIcon icon={ArrowUp01Icon} size={11} />
              {snapshot.ahead > 0 && <span>{snapshot.ahead}</span>}
            </button>
          </div>
        )}
        <button
          type="button"
          onClick={() => setDoctorOpen(true)}
          className="inline-flex h-7 shrink-0 items-center justify-center rounded-md px-2 text-[10.5px] text-muted-foreground hover:bg-muted hover:text-foreground"
          title="Git 环境体检与分支图指南"
        >
          体检
        </button>
        {modalMode && onClose && (
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground/75 hover:bg-destructive/15 hover:text-destructive"
            aria-label="关闭"
            title="关闭"
          >
            <HugeiconsIcon icon={Cancel01Icon} size={14} strokeWidth={1.75} />
          </button>
        )}
      </header>

      {!root ? (
        <div className="p-4 text-[11px] text-muted-foreground">
          请先在文件树中打开或添加一个项目文件夹。
        </div>
      ) : !snapshot && probing ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-5 text-center text-[11px] text-muted-foreground">
          <HugeiconsIcon icon={GitBranchIcon} size={20} className="animate-pulse text-muted-foreground/70" />
          <div>正在检测当前目录的 Git 状态…</div>
        </div>
      ) : !snapshot ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-5 text-center">
          <HugeiconsIcon icon={GitBranchIcon} size={24} className="text-muted-foreground" />
          <div className="space-y-1">
            <div className="font-medium text-foreground">当前目录还不是 Git 仓库</div>
            <div className="text-[11px] text-muted-foreground">
              {root}
            </div>
          </div>
          <Button
            size="sm"
            className="h-7 text-[11px]"
            disabled={busy}
            onClick={() =>
              void runAction(async () => {
                await initRepo(root, "main");
              }, "已初始化 Git 仓库 (main)")
            }
          >
            初始化 Git 仓库 (main)
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-6 text-[11px]"
            onClick={() => setDoctorOpen(true)}
          >
            先运行 Git 环境体检
          </Button>
        </div>
      ) : (
        <>
          {!modalMode && (
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/50 bg-muted/20 px-2.5 py-1 text-[10.5px]">
              <div className="flex min-w-0 items-center gap-1.5">
                <HugeiconsIcon icon={GitBranchIcon} size={11} className="shrink-0 text-primary" />
                <span className="truncate font-medium text-foreground">
                  {snapshot.branch}
                </span>
                {snapshot.isWorktree && (
                  <span className="rounded bg-purple-500/15 px-1 text-[9.5px] text-purple-300">
                    WT
                  </span>
                )}
                {snapshot.detached && (
                  <button
                    type="button"
                    onClick={() => setTab("branches")}
                    className="rounded bg-amber-500/20 px-1 text-[9.5px] text-amber-300"
                  >
                    游离指针
                  </button>
                )}
              </div>
              <span className="shrink-0 truncate font-mono text-[10px] text-muted-foreground">
                {snapshot.upstream ?? "未关联远端"}
              </span>
            </div>
          )}

          {errorBanner && (
            <div className="flex items-start justify-between gap-2 border-b border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-[10.5px] text-destructive">
              <div className="flex min-w-0 items-start gap-1.5">
                <HugeiconsIcon icon={Alert02Icon} size={12} className="mt-0.5 shrink-0" />
                <span className="min-w-0 break-words">{errorBanner.message}</span>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {errorBanner.code === "MissingAuthorIdentity" && (
                  <button
                    type="button"
                    className="rounded bg-destructive/20 px-1.5 py-0.5 text-[10px] hover:bg-destructive/30"
                    onClick={() => setDoctorOpen(true)}
                  >
                    去配置
                  </button>
                )}
                {errorBanner.code === "NonFastForward" && (
                  <button
                    type="button"
                    className="rounded bg-destructive/20 px-1.5 py-0.5 text-[10px] hover:bg-destructive/30"
                    onClick={() => void runAction(() => pullRemote(snapshot.worktreeRoot, true))}
                  >
                    Pull --rebase
                  </button>
                )}
                <button
                  type="button"
                  className="opacity-70 hover:opacity-100"
                  onClick={() => setErrorBanner(null)}
                >
                  ✕
                </button>
              </div>
            </div>
          )}

          {["Merging", "Rebasing", "CherryPicking", "Reverting"].includes(snapshot.repoState) && (
            <div className="flex shrink-0 items-center justify-between border-b border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
              <span>状态：{snapshot.repoState}</span>
              <div className="flex items-center gap-1">
                <Button
                  size="sm"
                  variant="outline"
                  className="h-5 px-2 text-[10px]"
                  disabled={busy}
                  onClick={() => void runAction(() => continueOp(snapshot.worktreeRoot), "已继续完成操作")}
                >
                  继续
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-5 px-2 text-[10px] text-rose-300"
                  disabled={busy}
                  onClick={() => void runAction(() => abortOp(snapshot.worktreeRoot), "已中止操作")}
                >
                  中止
                </Button>
              </div>
            </div>
          )}

          <div
            className={cn(
              "flex shrink-0 items-center justify-between gap-2",
              modalMode ? "px-4 pt-2.5 pb-1" : "border-b border-border/60 px-2 py-1",
            )}
          >
            <div className="inline-flex w-fit items-center gap-0.5 rounded-md bg-muted/40 p-0.5 text-[11px]">
              {(
                [
                  ["changes", `更改 ${conflicts.length + staged.length + changes.length}`],
                  ["history", "历史"],
                  ["branches", "分支"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTab(id)}
                  className={cn(
                    "rounded px-2.5 py-0.5 text-center font-medium transition-colors",
                    tab === id
                      ? "bg-accent text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
            {modalMode && (
              <span
                className="shrink-0 truncate font-mono text-[10.5px] text-muted-foreground/60"
                title={snapshot.worktreeRoot}
              >
                {snapshot.upstream ?? "未关联远端"}
              </span>
            )}
          </div>

          {tab === "changes" && (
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
                    onChange={(e) => setMessage(e.target.value)}
                    placeholder="输入提交说明（Ctrl+Enter 提交并推送）…"
                    rows={2}
                    onKeyDown={(e) => {
                      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                        e.preventDefault();
                        void handleCommit(false);
                      }
                    }}
                    className="w-full resize-none rounded-md border border-border/70 bg-background/60 p-2 pr-7 text-[11px] outline-none focus:border-primary/60"
                  />
                  <button
                    type="button"
                    disabled={aiBusy}
                    onClick={() => void handleGenerateMessage()}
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
                      disabled={busy || aiBusy || !hasChanges || !message.trim() || conflicts.length > 0}
                      title="全部暂存，使用输入框的说明提交到本地并推送到云端"
                      onClick={() => void handleCommit(false)}
                    >
                      手动提交并推送
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-6 px-2 text-[10.5px]"
                      disabled={busy || aiBusy || conflicts.length > 0 || (!hasChanges && !pushOnly)}
                      title={pushOnly ? "只推送已有提交" : "全部暂存，按规则生成说明并提交推送，不使用输入框草稿"}
                      onClick={() => void handleCommit(true)}
                    >
                      {pushOnly ? `推送到云端 (${snapshot?.ahead ?? 0})` : "自动提交并推送"}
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
                        onClick={() => void runAction(() => stageAll(snapshot.worktreeRoot, false))}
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
                  {changes.length === 0 && staged.length === 0 && conflicts.length === 0 ? (
                    <div className="flex items-center gap-1.5 px-2 py-4 text-[11px] text-muted-foreground">
                      <HugeiconsIcon icon={CheckmarkCircle02Icon} size={13} className="text-emerald-400" />
                      工作区干净，暂无未提交改动
                    </div>
                  ) : (
                    changes.map((entry) => renderEntryRow(entry, false))
                  )}
                </section>
              </div>
            </div>
          )}

          {tab === "history" && (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <div
                className={cn(
                  "flex shrink-0 items-center gap-1.5",
                  modalMode ? "px-4 pt-2 pb-2" : "p-2",
                )}
              >
                <div
                  data-glass-input=""
                  className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-border/55 bg-input/35 px-2 transition-colors focus-within:border-ring/70"
                >
                  <HugeiconsIcon
                    icon={Search01Icon}
                    size={12}
                    strokeWidth={1.75}
                    className="shrink-0 text-muted-foreground/75"
                  />
                  <input
                    type="text"
                    value={historyQuery}
                    onChange={(e) => setHistoryQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        void loadLog(snapshot.worktreeRoot, {
                          all: allBranches,
                          limit: 80,
                          search: historyQuery.trim() || undefined,
                        });
                      }
                    }}
                    placeholder="检索历史提交（回车）…"
                    aria-label="检索历史提交"
                    className="h-full min-w-0 flex-1 bg-transparent text-[11px] text-foreground outline-none placeholder:text-muted-foreground/65"
                  />
                  {historyQuery && (
                    <button
                      type="button"
                      onClick={() => {
                        setHistoryQuery("");
                        void loadLog(snapshot.worktreeRoot, {
                          all: allBranches,
                          limit: 80,
                        });
                      }}
                      aria-label="清空历史检索"
                      className="inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground/75 hover:bg-muted hover:text-foreground"
                    >
                      <HugeiconsIcon icon={Cancel01Icon} size={10} strokeWidth={2} />
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setAllBranches((v) => !v)}
                  className={cn(
                    "h-7 shrink-0 rounded-md px-2 text-[10.5px] transition-colors",
                    allBranches
                      ? "bg-accent/55 font-medium text-foreground"
                      : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
                  )}
                >
                  {allBranches ? "全分支" : "当前分支"}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onOpenHistory({ repoRoot: snapshot.worktreeRoot, commits })
                  }
                  className="h-7 shrink-0 rounded-md px-2 text-[10.5px] text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
                  title="在主区打开完整 Commit Graph"
                >
                  大图
                </button>
              </div>

              {modalMode && (
                <div className="mx-4 mb-1.5 shrink-0 border-b border-border/40" />
              )}

              <div
                className={cn(
                  "reader-scrollbar min-h-0 flex-1 space-y-0.5 overflow-y-auto",
                  modalMode ? "px-4 pb-3" : "px-1.5 pb-2",
                )}
              >
                {graphLayout.rows.length === 0 ? (
                  <div className="px-2 py-6 text-center text-[11px] text-muted-foreground/75">
                    暂无符合条件的提交记录
                  </div>
                ) : (
                  graphLayout.rows.map((row) => {
                    const selected = selectedCommitHash === row.commit.hash;
                    return (
                      <div key={row.commit.hash} className="flex flex-col">
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedCommitHash(selected ? null : row.commit.hash)
                          }
                          className={cn(
                            "flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted/50",
                            selected && "bg-accent/55",
                          )}
                        >
                          <CommitGraphRailCell layout={row} maxLanes={graphLayout.maxLanes} />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-[11px] font-medium text-foreground">
                                {row.commit.subject}
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5 text-[9.5px] text-muted-foreground/80">
                              <span className="font-mono">{row.commit.shortHash}</span>
                              <span>{row.commit.author}</span>
                              <span>· {row.commit.dateDisplay}</span>
                            </div>
                            <RefBadgeList refs={row.commit.refs} compact />
                          </div>
                        </button>
                        {selected && commitDetail?.commit.hash === row.commit.hash && (
                          <div className="mt-0.5 mb-1.5 ml-4 space-y-0.5 rounded-md bg-muted/20 px-2.5 py-1.5 text-[10.5px]">
                            {commitDetail.files.map((f) => (
                              <button
                                key={f.path}
                                type="button"
                                onClick={() =>
                                  onOpenDiff({
                                    repoRoot: snapshot.worktreeRoot,
                                    path: f.path,
                                    diff: "",
                                    commitHash: row.commit.hash,
                                  })
                                }
                                className="flex h-6 w-full items-center gap-1.5 rounded px-1.5 text-left hover:bg-muted/60"
                              >
                                <span className="w-3 font-mono text-amber-300">{f.status}</span>
                                <span className="min-w-0 flex-1 truncate">{f.path}</span>
                                <span className="font-mono text-emerald-400">+{f.additions}</span>
                                <span className="font-mono text-rose-400">-{f.deletions}</span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {tab === "branches" && (
            <div
              className={cn(
                "min-h-0 flex-1 overflow-hidden text-[11px]",
                modalMode
                  ? "grid grid-cols-2 divide-x divide-border/40 px-4 pt-2 pb-3"
                  : "flex flex-col gap-3 p-2",
              )}
            >
              {/* Left column: searchable branch observation & checkout */}
              <section
                className={cn(
                  "flex min-h-0 min-w-0 flex-col gap-2",
                  modalMode ? "pr-4" : "max-h-[48%]",
                )}
              >
                <div className="flex shrink-0 items-center justify-between gap-2">
                  <span className="text-[10.5px] font-medium text-muted-foreground">
                    分支（{filteredBranches.length}
                    {branchQuery.trim() ? `/${branches.length}` : ""}）
                  </span>
                </div>
                <div
                  data-glass-input=""
                  className="flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-border/55 bg-input/35 px-2 transition-colors focus-within:border-ring/70"
                >
                  <HugeiconsIcon
                    icon={Search01Icon}
                    size={12}
                    strokeWidth={1.75}
                    className="shrink-0 text-muted-foreground/75"
                  />
                  <input
                    type="text"
                    value={branchQuery}
                    onChange={(e) => setBranchQuery(e.target.value)}
                    placeholder="检索分支…"
                    aria-label="检索分支"
                    className="h-full min-w-0 flex-1 bg-transparent text-[11px] text-foreground outline-none placeholder:text-muted-foreground/65"
                  />
                  {branchQuery && (
                    <button
                      type="button"
                      onClick={() => setBranchQuery("")}
                      aria-label="清空分支检索"
                      className="inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground/75 hover:bg-muted hover:text-foreground"
                    >
                      <HugeiconsIcon icon={Cancel01Icon} size={10} strokeWidth={2} />
                    </button>
                  )}
                </div>
                <div className="reader-scrollbar min-h-0 flex-1 space-y-0.5 overflow-y-auto pr-0.5">
                  {filteredBranches.length === 0 ? (
                    <div className="px-1.5 py-4 text-center text-[10.5px] text-muted-foreground/75">
                      未找到匹配分支
                    </div>
                  ) : (
                    filteredBranches.map((b) => (
                      <div
                        key={b.fullName}
                        className={cn(
                          "group flex h-7 items-center justify-between gap-1 rounded-md px-2 transition-colors hover:bg-muted/50",
                          b.isCurrent && "bg-accent/55",
                        )}
                      >
                        <button
                          type="button"
                          disabled={busy || b.isCurrent}
                          onClick={() =>
                            void runAction(
                              () =>
                                checkout(
                                  snapshot.worktreeRoot,
                                  b.isRemote ? b.name.replace(/^[^/]+\//, "") : b.name,
                                ),
                              `已切换到 ${b.name}`,
                            )
                          }
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                        >
                          <span
                            aria-hidden="true"
                            className={cn(
                              "size-1.5 shrink-0 rounded-full",
                              b.isCurrent ? "bg-foreground" : "bg-transparent",
                            )}
                          />
                          <span
                            className={cn(
                              "truncate",
                              b.isCurrent
                                ? "font-medium text-foreground"
                                : "text-foreground/85",
                            )}
                          >
                            {b.name}
                          </span>
                          {b.worktreePath && !b.isCurrent && (
                            <span className="shrink-0 rounded bg-muted px-1 text-[9px] text-muted-foreground">
                              WT
                            </span>
                          )}
                          {(b.ahead > 0 || b.behind > 0) && (
                            <span className="shrink-0 font-mono text-[9.5px] text-muted-foreground">
                              {b.ahead > 0 ? `↑${b.ahead}` : ""}
                              {b.behind > 0 ? `↓${b.behind}` : ""}
                            </span>
                          )}
                        </button>
                        {!b.isCurrent && (
                          <div className="hidden shrink-0 items-center gap-1 group-hover:flex">
                            <button
                              type="button"
                              onClick={() =>
                                void runAction(
                                  () => merge(snapshot.worktreeRoot, b.name),
                                  `已将 ${b.name} 合并到当前分支`,
                                )
                              }
                              className="rounded px-1 text-[10px] text-sky-300 hover:bg-muted"
                            >
                              Merge
                            </button>
                            {!b.isRemote && (
                              <button
                                type="button"
                                onClick={() =>
                                  void runAction(
                                    () => deleteBranch(snapshot.worktreeRoot, b.name, false, false),
                                    `已删除分支 ${b.name}`,
                                  )
                                }
                                className="rounded px-1 text-[10px] text-rose-400 hover:bg-muted"
                              >
                                删
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </section>

              {/* Right column: searchable Worktree observation & switching */}
              <section
                className={cn(
                  "flex min-h-0 min-w-0 flex-col gap-2",
                  modalMode ? "pl-4" : "max-h-[48%]",
                )}
              >
                <div className="flex shrink-0 items-center justify-between gap-2">
                  <span className="text-[10.5px] font-medium text-muted-foreground">
                    Worktree（{filteredWorktrees.length}
                    {worktreeQuery.trim() ? `/${worktrees.length}` : ""}）
                  </span>
                </div>
                <div
                  data-glass-input=""
                  className="flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-border/55 bg-input/35 px-2 transition-colors focus-within:border-ring/70"
                >
                  <HugeiconsIcon
                    icon={Search01Icon}
                    size={12}
                    strokeWidth={1.75}
                    className="shrink-0 text-muted-foreground/75"
                  />
                  <input
                    type="text"
                    value={worktreeQuery}
                    onChange={(e) => setWorktreeQuery(e.target.value)}
                    placeholder="检索 Worktree 或路径…"
                    aria-label="检索 Worktree"
                    className="h-full min-w-0 flex-1 bg-transparent text-[11px] text-foreground outline-none placeholder:text-muted-foreground/65"
                  />
                  {worktreeQuery && (
                    <button
                      type="button"
                      onClick={() => setWorktreeQuery("")}
                      aria-label="清空 Worktree 检索"
                      className="inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground/75 hover:bg-muted hover:text-foreground"
                    >
                      <HugeiconsIcon icon={Cancel01Icon} size={10} strokeWidth={2} />
                    </button>
                  )}
                </div>
                <div className="reader-scrollbar min-h-0 flex-1 space-y-0.5 overflow-y-auto pr-0.5">
                  {filteredWorktrees.length === 0 ? (
                    <div className="px-1.5 py-4 text-center text-[10.5px] text-muted-foreground/75">
                      未找到匹配 Worktree
                    </div>
                  ) : (
                    filteredWorktrees.map((wt) => (
                      <div
                        key={wt.path}
                        className="group flex items-center justify-between gap-2 rounded-md px-2 py-1.5 transition-colors hover:bg-muted/50"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate font-medium text-foreground">
                              {wt.branch ?? wt.headOid}
                            </span>
                            {wt.isMain && (
                              <span className="shrink-0 rounded bg-muted px-1 text-[9px] text-muted-foreground">
                                主干
                              </span>
                            )}
                            {wt.sessionIds.length > 0 && (
                              <span className="shrink-0 rounded bg-muted px-1 text-[9px] text-muted-foreground">
                                {wt.sessionIds.length} Agent
                              </span>
                            )}
                          </div>
                          <div
                            className="truncate font-mono text-[9.5px] text-muted-foreground/75"
                            title={wt.path}
                          >
                            {wt.path}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          {onSwitchWorkspaceRoot && (
                            <button
                              type="button"
                              onClick={() => onSwitchWorkspaceRoot(wt.path)}
                              className="rounded px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground"
                            >
                              切换
                            </button>
                          )}
                          {!wt.isMain && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                void runAction(
                                  () => worktreeRemove(snapshot.worktreeRoot, wt.path, false),
                                  "已移除 Worktree",
                                )
                              }
                              className="hidden rounded px-1.5 py-0.5 text-[10px] text-rose-400 hover:bg-destructive/15 group-hover:inline-flex"
                            >
                              清理
                            </button>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </section>
            </div>
          )}
        </>
      )}

      <VcsDoctorModal
        root={root}
        open={doctorOpen}
        onClose={() => setDoctorOpen(false)}
      />
    </div>
  );
}
