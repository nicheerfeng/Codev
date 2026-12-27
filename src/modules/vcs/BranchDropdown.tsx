import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import {
  emitHostEvent,
  useHostConnected,
  type VcsBranch,
  type VcsWorktree,
} from "@/shared/host-rpc";
import { usePreferencesStore } from "@/modules/settings";
import { findSnapshotForPath, useVcsStore } from "./store";
import { normalizeVcsPath, parseVcsError } from "./types";
import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import ArrowUp01Icon from "@hugeicons/core-free-icons/ArrowUp01Icon";
import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon";
import GitBranchIcon from "@hugeicons/core-free-icons/GitBranchIcon";
import Search01Icon from "@hugeicons/core-free-icons/Search01Icon";
import Tick02Icon from "@hugeicons/core-free-icons/Tick02Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

const EMPTY_BRANCHES: VcsBranch[] = [];
const EMPTY_WORKTREES: VcsWorktree[] = [];

/** 按多关键词（空格分词、大小写不敏感）过滤本地分支，前缀命中优先于中间包含。 */
export function filterLocalBranches(
  branches: VcsBranch[],
  query: string,
): VcsBranch[] {
  const tokens = query
    .trim()
    .toLocaleLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return branches;

  const matched = branches.filter((branch) => {
    const hay = branch.name.toLocaleLowerCase();
    return tokens.every((token) => hay.includes(token));
  });

  const firstToken = tokens[0] ?? "";
  return [...matched].sort((a, b) => {
    const aStarts = a.name.toLocaleLowerCase().startsWith(firstToken) ? 0 : 1;
    const bStarts = b.name.toLocaleLowerCase().startsWith(firstToken) ? 0 : 1;
    if (aStarts !== bStarts) return aStarts - bStarts;
    if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
    return 0;
  });
}

/** 右侧 Agent 输入框底部集成的轻量分支与 Worktree 控制器。 */
export function BranchDropdown({
  cwd,
  harnessId,
  disabled = false,
}: {
  cwd: string;
  harnessId: string;
  disabled?: boolean;
}) {
  const gitUiEnabled = usePreferencesStore((s) => s.gitUiEnabled);
  const snapshot = useVcsStore((s) =>
    gitUiEnabled ? findSnapshotForPath(s.snapshots, cwd) : null,
  );
  const repoKey = snapshot ? normalizeVcsPath(snapshot.worktreeRoot) : "";
  const branches = useVcsStore((s) =>
    repoKey ? (s.branches[repoKey] ?? EMPTY_BRANCHES) : EMPTY_BRANCHES,
  );
  const worktrees = useVcsStore((s) =>
    repoKey ? (s.worktrees[repoKey] ?? EMPTY_WORKTREES) : EMPTY_WORKTREES,
  );

  const refreshSnapshot = useVcsStore((s) => s.refreshSnapshot);
  const loadBranches = useVcsStore((s) => s.loadBranches);
  const loadWorktrees = useVcsStore((s) => s.loadWorktrees);
  const checkout = useVcsStore((s) => s.checkout);
  const createBranch = useVcsStore((s) => s.createBranch);
  const spawnWorktreeSession = useVcsStore((s) => s.spawnWorktreeSession);
  const pull = useVcsStore((s) => s.pull);
  const push = useVcsStore((s) => s.push);

  const [open, setOpen] = useState(false);
  const [branchInput, setBranchInput] = useState("");
  const [branchSearch, setBranchSearch] = useState("");
  const [busy, setBusy] = useState(false);

  const agentConnected = useHostConnected();

  useEffect(() => {
    if (!open) setBranchSearch("");
  }, [open]);

  useEffect(() => {
    if (!gitUiEnabled || !cwd || !agentConnected) return;
    void refreshSnapshot(cwd).catch(() => undefined);
  }, [gitUiEnabled, cwd, agentConnected, refreshSnapshot]);

  useEffect(() => {
    if (!gitUiEnabled || !open || !snapshot) return;
    void Promise.all([
      loadBranches(snapshot.worktreeRoot),
      loadWorktrees(snapshot.worktreeRoot),
    ]).catch(() => undefined);
  }, [gitUiEnabled, open, snapshot?.worktreeRoot, loadBranches, loadWorktrees]);

  const localBranches = useMemo(
    () => branches.filter((b) => !b.isRemote),
    [branches],
  );
  const filteredLocalBranches = useMemo(
    () => filterLocalBranches(localBranches, branchSearch),
    [localBranches, branchSearch],
  );

  if (!gitUiEnabled || !snapshot) {
    return (
      <div className="agent-composer-note">
        <span title={cwd}>{cwd}</span>
      </div>
    );
  }

  const handleAction = async (fn: () => Promise<void>, okMsg?: string) => {
    setBusy(true);
    try {
      await fn();
      if (okMsg) toast.success(okMsg);
    } catch (err) {
      toast.error(parseVcsError(err).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="agent-composer-note flex items-center justify-between gap-2">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            disabled={disabled}
            className={cn(
              "inline-flex max-w-[55%] items-center gap-1 rounded px-1 py-0.5 text-[10.5px] transition-colors hover:bg-muted/80",
              snapshot.isWorktree ? "text-purple-300" : "text-muted-foreground hover:text-foreground",
            )}
            title={`${snapshot.worktreeRoot}\n当前分支：${snapshot.branch}`}
          >
            <HugeiconsIcon icon={GitBranchIcon} size={11} className="shrink-0" />
            <span className="truncate">{snapshot.branch}</span>
            {snapshot.isWorktree && (
              <span className="shrink-0 rounded bg-purple-500/20 px-1 text-[9px] text-purple-300">
                WT
              </span>
            )}
          </button>
        </PopoverTrigger>

        <PopoverContent
          align="start"
          side="top"
          sideOffset={6}
          className="w-76 gap-2 rounded-xl border border-border/75 bg-popover/98 p-2.5 text-xs shadow-xl backdrop-blur-md"
        >
          <div className="flex items-center justify-between gap-2 border-b border-border/55 pb-2">
            <div className="min-w-0 leading-tight">
              <div className="truncate text-[12px] font-semibold text-foreground">
                {snapshot.repoName}{" "}
                <span className="font-normal text-muted-foreground">
                  ({snapshot.branch})
                </span>
              </div>
              <div className="mt-0.5 truncate font-mono text-[10px] text-muted-foreground/80">
                {snapshot.worktreeRoot}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                size="xs"
                variant="outline"
                className="h-6 min-w-6 rounded-md border-border/60 px-1.5 text-[10px] [&_svg:not([class*='size-'])]:size-3"
                disabled={busy}
                onClick={() =>
                  void handleAction(() => pull(snapshot.worktreeRoot), "已完成 Pull")
                }
                title="拉取远端"
              >
                <HugeiconsIcon icon={ArrowDown01Icon} size={11} />
                {snapshot.behind > 0 ? snapshot.behind : ""}
              </Button>
              <Button
                size="xs"
                variant="outline"
                className="h-6 min-w-6 rounded-md border-border/60 px-1.5 text-[10px] [&_svg:not([class*='size-'])]:size-3"
                disabled={busy}
                onClick={() =>
                  void handleAction(
                    () => push(snapshot.worktreeRoot, !snapshot.upstream),
                    "已推送",
                  )
                }
                title="推送到远端"
              >
                <HugeiconsIcon icon={ArrowUp01Icon} size={11} />
                {snapshot.ahead > 0 ? snapshot.ahead : ""}
              </Button>
            </div>
          </div>

          <div className="space-y-1.5">
            <Input
              value={branchInput}
              onChange={(e) => setBranchInput(e.target.value)}
              placeholder="输入新分支名（例如 codev/fix-ui）…"
              className="h-7 rounded-lg px-2.5 text-[11px]! md:text-[11px]! placeholder:text-[11px] placeholder:text-muted-foreground/70 focus-visible:ring-1"
            />
            <div className="grid grid-cols-2 gap-1.5">
              <Button
                size="xs"
                variant="outline"
                className="h-6.5 rounded-lg border-border/60 px-2 text-[11px] font-medium"
                disabled={busy || !branchInput.trim()}
                onClick={() =>
                  void handleAction(async () => {
                    const name = branchInput.trim();
                    await createBranch(snapshot.worktreeRoot, name, undefined, true);
                    setBranchInput("");
                    setOpen(false);
                  }, "已新建并切换分支")
                }
              >
                新建当前目录分支
              </Button>
              <Button
                size="xs"
                className="h-6.5 rounded-lg px-2 text-[11px] font-medium disabled:opacity-30"
                disabled={busy || !branchInput.trim()}
                onClick={() =>
                  void handleAction(async () => {
                    const name = branchInput.trim();
                    const res = await spawnWorktreeSession(snapshot.worktreeRoot, {
                      branch: name,
                      createBranch: true,
                      harnessId,
                      title: `WT · ${name}`,
                    });
                    setBranchInput("");
                    setOpen(false);
                    emitHostEvent("agent.focusSession", {
                      cwd: res.workspace.cwd,
                      sessionId: res.session.id,
                    });
                  }, "已创建独立 Worktree 并开启新线程")
                }
              >
                新开 Worktree 线程
              </Button>
            </div>
          </div>

          {localBranches.length > 0 && (
            <div className="space-y-1 border-t border-border/55 pt-2">
              <div className="flex items-center justify-between gap-2">
                <span className="shrink-0 text-[10.5px] font-medium text-muted-foreground">
                  切换本地分支
                  {branchSearch.trim() ? (
                    <span className="ml-1 font-mono text-[9.5px] text-muted-foreground/75">
                      {filteredLocalBranches.length}/{localBranches.length}
                    </span>
                  ) : null}
                </span>
                <div
                  data-glass-input=""
                  className="flex h-5.5 min-w-0 flex-1 max-w-44 items-center gap-1 rounded-md border border-border/55 bg-input/35 px-1.5 transition-colors focus-within:border-ring/70 focus-within:bg-background/60"
                >
                  <HugeiconsIcon
                    icon={Search01Icon}
                    size={11}
                    strokeWidth={1.75}
                    className="shrink-0 text-muted-foreground/75"
                  />
                  <input
                    type="text"
                    value={branchSearch}
                    onChange={(e) => setBranchSearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape" && branchSearch) {
                        e.preventDefault();
                        e.stopPropagation();
                        setBranchSearch("");
                      } else if (e.key === "Enter") {
                        e.preventDefault();
                      }
                    }}
                    placeholder="搜索分支…"
                    aria-label="搜索本地分支"
                    className="h-full w-full min-w-0 bg-transparent text-[10.5px] text-foreground outline-none placeholder:text-[10.5px] placeholder:text-muted-foreground/65"
                  />
                  {branchSearch ? (
                    <button
                      type="button"
                      onClick={() => setBranchSearch("")}
                      aria-label="清空分支搜索"
                      className="inline-flex size-3.5 shrink-0 items-center justify-center rounded-sm text-muted-foreground/75 transition-colors hover:bg-muted hover:text-foreground"
                    >
                      <HugeiconsIcon icon={Cancel01Icon} size={9} strokeWidth={2} />
                    </button>
                  ) : null}
                </div>
              </div>

              <div className="reader-scrollbar max-h-36 space-y-0.5 overflow-y-auto pr-0.5">
                {filteredLocalBranches.length > 0 ? (
                  filteredLocalBranches.map((b) => (
                    <button
                      key={b.fullName}
                      type="button"
                      disabled={busy || b.isCurrent}
                      onClick={() =>
                        void handleAction(async () => {
                          await checkout(snapshot.worktreeRoot, b.name);
                          setBranchSearch("");
                          setOpen(false);
                        }, `已切换到 ${b.name}`)
                      }
                      className={cn(
                        "flex h-6.5 w-full items-center justify-between gap-2 rounded-md px-2 text-left text-[11px] leading-none transition-colors hover:bg-muted/80 disabled:cursor-default",
                        b.isCurrent
                          ? "bg-primary/14 font-medium text-primary hover:bg-primary/14"
                          : "font-normal text-foreground/90",
                      )}
                      title={b.name}
                    >
                      <span className="min-w-0 truncate">{b.name}</span>
                      <span className="flex shrink-0 items-center gap-1">
                        {b.worktreePath && !b.isCurrent && (
                          <span className="rounded bg-purple-500/15 px-1 py-0.5 text-[9px] leading-none text-purple-300">
                            WT
                          </span>
                        )}
                        {b.isCurrent && (
                          <HugeiconsIcon
                            icon={Tick02Icon}
                            size={11}
                            strokeWidth={2}
                            className="text-primary"
                          />
                        )}
                      </span>
                    </button>
                  ))
                ) : (
                  <div className="px-2 py-2 text-center text-[10.5px] text-muted-foreground/80">
                    未找到匹配的本地分支
                  </div>
                )}
              </div>
            </div>
          )}

          {worktrees.length > 1 && (
            <div className="space-y-1 border-t border-border/55 pt-2">
              <div className="text-[10.5px] font-medium text-muted-foreground">
                并行 Worktree（{worktrees.length}）
              </div>
              <div className="reader-scrollbar max-h-24 space-y-0.5 overflow-y-auto pr-0.5">
                {worktrees.map((wt) => (
                  <div
                    key={wt.path}
                    className="flex h-5.5 items-center justify-between gap-2 rounded px-1.5 text-[10.5px] text-muted-foreground"
                  >
                    <span className="min-w-0 truncate text-foreground/85">
                      {wt.branch ?? wt.headOid}
                    </span>
                    <span className="shrink-0 font-mono text-[9.5px] text-muted-foreground/80">
                      {wt.isMain ? "主干" : `${wt.sessionIds.length} 线程`}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </PopoverContent>
      </Popover>

      <span className="min-w-0 truncate text-right opacity-75" title={cwd}>
        {cwd}
      </span>
    </div>
  );
}
