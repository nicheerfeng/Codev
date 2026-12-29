import { PanelErrorBoundary } from "@/components/PanelErrorBoundary";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useVcsStore } from "@/modules/vcs/store";
import { normalizeVcsPath, type VcsCommit } from "@/modules/vcs/types";
import { type OpenVcsDiffInput, VcsPanel } from "@/modules/vcs/VcsPanel";
import GitBranchIcon from "@hugeicons/core-free-icons/GitBranchIcon";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useMemo, useRef, useState } from "react";

function folderLabel(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : path;
}

/** 多根工作区统一弹出的 Git 模态工作台（不切换左侧文件树）。 */
export function VcsModal({
  open,
  onOpenChange,
  workspaceRoots,
  initialRoot,
  onOpenDiff,
  onOpenHistory,
  onSwitchWorkspaceRoot,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceRoots: string[];
  initialRoot: string | null;
  onOpenDiff: (input: OpenVcsDiffInput) => void;
  onOpenHistory: (input: { repoRoot: string; commits: VcsCommit[] }) => void;
  onSwitchWorkspaceRoot?: (cwd: string) => void;
}) {
  const snapshots = useVcsStore((s) => s.snapshots);
  const nonRepoRoots = useVcsStore((s) => s.nonRepoRoots);

  const candidates = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{
      path: string;
      label: string;
      branch?: string;
      nonRepo?: boolean;
    }> = [];
    for (const root of workspaceRoots) {
      const key = normalizeVcsPath(root);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const snap = Object.values(snapshots).find((s) => {
        const sr = normalizeVcsPath(s.worktreeRoot);
        return key === sr || key.startsWith(`${sr}/`);
      });
      list.push({
        path: root,
        label: folderLabel(root),
        branch: snap?.branch,
        nonRepo: !snap && Boolean(nonRepoRoots[key]),
      });
    }
    if (initialRoot) {
      const key = normalizeVcsPath(initialRoot);
      if (key && !seen.has(key)) {
        seen.add(key);
        list.unshift({
          path: initialRoot,
          label: folderLabel(initialRoot),
          nonRepo: Boolean(nonRepoRoots[key]),
        });
      }
    }
    return list;
  }, [workspaceRoots, snapshots, nonRepoRoots, initialRoot]);

  const [selectedRoot, setSelectedRoot] = useState<string | null>(
    initialRoot ?? workspaceRoots[0] ?? null,
  );
  const wasOpenRef = useRef(false);

  // Only seed selectedRoot when opening the modal (or when caller explicitly opens with a new initialRoot);
  // never overwrite user's dropdown switch when `candidates`/`snapshots` update in the background.
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    const justOpened = !wasOpenRef.current;
    wasOpenRef.current = true;
    if (justOpened) {
      setSelectedRoot(initialRoot ?? workspaceRoots[0] ?? null);
    }
  }, [open, initialRoot, workspaceRoots]);

  // If the currently selected folder is removed from workspace, fall back to the first remaining candidate.
  useEffect(() => {
    if (!open || candidates.length === 0) return;
    setSelectedRoot((cur) => {
      if (cur && candidates.some((item) => item.path === cur)) return cur;
      return candidates[0]?.path ?? null;
    });
  }, [open, candidates]);

  const activeRepoRoot = selectedRoot ?? candidates[0]?.path ?? null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="flex h-[min(74vh,660px)] w-[min(92vw,720px)] max-w-[min(92vw,720px)]! flex-col gap-0 overflow-hidden rounded-xl p-0 sm:max-w-[min(92vw,720px)]"
      >
        <DialogHeader className="sr-only">
          <DialogTitle>Git 工作台</DialogTitle>
          <DialogDescription>
            在弹窗中管理多根目录 Git 仓库、更改、历史和分支，不打断左侧文件树。
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-hidden">
          <PanelErrorBoundary
            title="Git 工作台"
            onClose={() => onOpenChange(false)}
          >
            <VcsPanel
              key={activeRepoRoot ?? "none"}
              root={activeRepoRoot}
              hideBackButton
              modalMode
              headerLeft={
                <div className="flex min-w-0 items-center gap-2">
                  <HugeiconsIcon
                    icon={GitBranchIcon}
                    size={14}
                    className="shrink-0 text-muted-foreground"
                  />
                  {candidates.length > 0 && activeRepoRoot ? (
                    <Select
                      value={activeRepoRoot}
                      onValueChange={(value) => setSelectedRoot(value)}
                    >
                      <SelectTrigger className="h-7 max-w-[280px] text-[11.5px] font-medium">
                        <SelectValue placeholder="选择工作区目录" />
                      </SelectTrigger>
                      <SelectContent>
                        {candidates.map((item) => (
                          <SelectItem
                            key={item.path}
                            value={item.path}
                            className="text-[11px]"
                          >
                            {item.label}
                            {item.branch
                              ? ` (${item.branch})`
                              : item.nonRepo
                                ? " (非 Git)"
                                : ""}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <span className="truncate text-[12px] font-semibold">
                      Git 工作台
                    </span>
                  )}
                </div>
              }
              onOpenDiff={(input) => {
                onOpenDiff(input);
                onOpenChange(false);
              }}
              onOpenHistory={(input) => {
                onOpenHistory(input);
                onOpenChange(false);
              }}
              onSwitchWorkspaceRoot={onSwitchWorkspaceRoot}
              onClose={() => onOpenChange(false)}
            />
          </PanelErrorBoundary>
        </div>
      </DialogContent>
    </Dialog>
  );
}
