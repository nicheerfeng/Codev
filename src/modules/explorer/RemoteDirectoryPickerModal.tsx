import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  getWebRemoteTransport,
  type HostDirEntry,
} from "@/shared/transport";
import ArrowUp01Icon from "@hugeicons/core-free-icons/ArrowUp01Icon";
import Folder01Icon from "@hugeicons/core-free-icons/Folder01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { useCallback, useEffect, useState } from "react";

function parentDirOf(raw: string): string {
  const norm = raw.replace(/\\/g, "/").replace(/\/+$/, "");
  if (!norm || norm === "/") return "/";
  if (/^[A-Za-z]:$/u.test(norm)) return `${norm}/`;
  const idx = norm.lastIndexOf("/");
  if (idx <= 0) return "/";
  const parent = norm.slice(0, idx);
  return /^[A-Za-z]:$/u.test(parent) ? `${parent}/` : parent;
}

/**
 * Web/remote directory picker browsing the host filesystem via `fs.roots` & `fs.browseDir`.
 * Replaces native OS file dialogs when running in a remote browser shell.
 */
export function RemoteDirectoryPickerModal({
  open,
  onOpenChange,
  onSelect,
  title = "选择宿主机工作区目录",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (path: string) => void;
  title?: string;
}) {
  const [roots, setRoots] = useState<string[]>([]);
  const [currentPath, setCurrentPath] = useState("");
  const [manualPath, setManualPath] = useState("");
  const [entries, setEntries] = useState<HostDirEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const browse = useCallback(async (target?: string) => {
    setLoading(true);
    setError("");
    try {
      const transport = getWebRemoteTransport();
      const res = await transport.browseHostDir(target, false);
      setCurrentPath(res.path);
      setManualPath(res.path);
      setEntries(res.entries.filter((item) => item.kind === "dir"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const transport = getWebRemoteTransport();
    void transport
      .listHostRoots()
      .then((list) => setRoots(list))
      .catch(() => {});
    void browse("");
  }, [open, browse]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[82dvh] flex-col sm:max-w-lg">
        <DialogTitle data-dialog-drag-handle="">{title}</DialogTitle>
        <DialogDescription className="sr-only">
          浏览宿主机目录并选择工作区文件夹
        </DialogDescription>

        {roots.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {roots.map((root) => (
              <Button
                key={root}
                type="button"
                size="xs"
                variant={
                  currentPath.toLowerCase().startsWith(root.toLowerCase())
                    ? "secondary"
                    : "outline"
                }
                onClick={() => void browse(root)}
              >
                {root}
              </Button>
            ))}
          </div>
        )}

        <form
          className="flex items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (manualPath.trim()) void browse(manualPath.trim());
          }}
        >
          <Button
            type="button"
            size="icon-sm"
            variant="outline"
            title="上一级目录"
            aria-label="上一级目录"
            disabled={!currentPath || loading}
            onClick={() => void browse(parentDirOf(currentPath))}
          >
            <HugeiconsIcon icon={ArrowUp01Icon} size={14} />
          </Button>
          <Input
            value={manualPath}
            onChange={(e) => setManualPath(e.target.value)}
            placeholder="输入宿主机目录路径"
            className="h-7 flex-1 font-mono text-xs"
          />
          <Button type="submit" size="sm" variant="outline" disabled={loading}>
            跳转
          </Button>
        </form>

        {error && (
          <p className="rounded bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
            {error}
          </p>
        )}

        <div className="min-h-[200px] flex-1 overflow-y-auto rounded border border-border/60 bg-background/60 p-1">
          {loading ? (
            <p className="p-4 text-center text-xs text-muted-foreground">
              正在读取目录…
            </p>
          ) : entries.length === 0 ? (
            <p className="p-4 text-center text-xs text-muted-foreground">
              当前目录下无子文件夹
            </p>
          ) : (
            entries.map((entry) => {
              const nextPath = `${currentPath.replace(/\/+$/, "")}/${entry.name}`;
              return (
                <button
                  key={entry.name}
                  type="button"
                  onClick={() => void browse(nextPath)}
                  className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-accent"
                >
                  <HugeiconsIcon
                    icon={Folder01Icon}
                    size={14}
                    className="shrink-0 text-muted-foreground"
                  />
                  <span className="truncate">{entry.name}</span>
                </button>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between gap-2 pt-1">
          <span className="truncate font-mono text-[11px] text-muted-foreground">
            {currentPath || "未选择目录"}
          </span>
          <div className="flex shrink-0 gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => onOpenChange(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!currentPath}
              onClick={() => {
                if (!currentPath) return;
                onSelect(currentPath);
                onOpenChange(false);
              }}
            >
              选择此目录
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
