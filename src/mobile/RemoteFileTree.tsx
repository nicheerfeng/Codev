import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { HostDirEntry } from "@/shared/transport";
import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import File01Icon from "@hugeicons/core-free-icons/File01Icon";
import Folder01Icon from "@hugeicons/core-free-icons/Folder01Icon";
import MoreHorizontalIcon from "@hugeicons/core-free-icons/MoreHorizontalIcon";
import { HugeiconsIcon } from "@hugeicons/react";
import { fileKey } from "./remoteTabs";
import { useEffect, useRef, useState } from "react";
import {
  type RemoteFileActions,
  RemoteFileMenuItems,
} from "./RemoteFileMenuItems";

type Props = {
  reveal?: { path: string };
  roots: string[];
  activeRoot: string | null;
  selectedDirectory: string | null;
  selectedPath: string | null;
  showHidden: boolean;
  refreshKey: number;
  compact: boolean;
  onReadDir: (path: string, showHidden: boolean) => Promise<HostDirEntry[]>;
  onDirectorySelect: (path: string) => void;
  actions: RemoteFileActions;
  onRootSelect: (path: string) => void;
};

type NodeProps = Omit<Props, "roots" | "activeRoot"> & {
  path: string;
  name: string;
  directory: boolean;
  depth: number;
  autoExpand?: boolean;
};

function TreeNode({
  path,
  name,
  directory,
  depth,
  autoExpand = false,
  ...tree
}: NodeProps) {
  const entryRef = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(autoExpand);
  const [loaded, setLoaded] = useState<{
    entries: HostDirEntry[];
    hidden: boolean;
    refresh: number;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const { onReadDir, showHidden, refreshKey, reveal } = tree;
  useEffect(() => {
    if (!directory || !reveal) return;
    const target = fileKey(reveal.path);
    const key = fileKey(path).replace(/\/$/, "");
    if (target === key || target.startsWith(`${key}/`)) setExpanded(true);
    if (target === key) entryRef.current?.scrollIntoView({ block: "nearest" });
  }, [directory, reveal, path]);

  useEffect(() => {
    if (autoExpand) setExpanded(true);
  }, [autoExpand]);

  useEffect(() => {
    if (!directory || !expanded) return;
    if (loaded?.hidden === showHidden && loaded.refresh === refreshKey) return;
    let alive = true;
    setLoading(true);
    setError("");
    void onReadDir(path, showHidden)
      .then((entries) => {
        if (alive)
          setLoaded({ entries, hidden: showHidden, refresh: refreshKey });
      })
      .catch((reason) => {
        if (alive)
          setError(String(reason instanceof Error ? reason.message : reason));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [directory, expanded, loaded, onReadDir, path, refreshKey, showHidden]);

  const target = { path, directory };
  const selected = directory
    ? fileKey(tree.selectedDirectory ?? "") === fileKey(path)
    : fileKey(tree.selectedPath ?? "") === fileKey(path);
  return (
    <div>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            className={`group flex min-w-0 items-center rounded-md ${selected ? "bg-accent text-accent-foreground" : "hover:bg-accent/50"}`}
          >
            <button
              type="button"
              ref={entryRef}
              title={path}
              aria-expanded={directory ? expanded : undefined}
              onClick={() => {
                if (directory) {
                  tree.onDirectorySelect(path);
                  if (depth === 0) tree.onRootSelect(path);
                  setExpanded((value) => !value);
                } else tree.actions.open(path);
              }}
              className={`flex min-w-0 flex-1 items-center gap-1.5 pr-1 text-left text-[13px] ${tree.compact ? "min-h-8" : "min-h-11"} ${depth === 0 ? "font-medium" : ""}`}
              style={{ paddingLeft: 6 + depth * 14 }}
            >
              {directory ? (
                <HugeiconsIcon
                  icon={expanded ? ArrowDown01Icon : ArrowRight01Icon}
                  size={13}
                  className="shrink-0 text-muted-foreground"
                />
              ) : (
                <span className="w-[13px] shrink-0" />
              )}
              <HugeiconsIcon
                icon={directory ? Folder01Icon : File01Icon}
                size={15}
                className="shrink-0 text-muted-foreground"
              />
              <span className="min-w-0 truncate">{name}</span>
            </button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  title={`${name}的操作`}
                  aria-label={`${name}的操作`}
                  className={`mr-0.5 grid shrink-0 place-items-center rounded text-muted-foreground hover:bg-accent focus-visible:opacity-100 ${tree.compact ? "size-7 opacity-0 group-hover:opacity-100 data-[state=open]:opacity-100" : "size-10"}`}
                >
                  <HugeiconsIcon icon={MoreHorizontalIcon} size={16} />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <RemoteFileMenuItems
                  target={target}
                  actions={tree.actions}
                  dropdown
                />
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <RemoteFileMenuItems target={target} actions={tree.actions} />
        </ContextMenuContent>
      </ContextMenu>
      {directory && (
        <div hidden={!expanded}>
          {loading && (
            <p className="px-8 py-1 text-xs text-muted-foreground">正在加载…</p>
          )}
          {error && (
            <p
              role="alert"
              className="break-words px-5 py-2 text-xs text-destructive"
            >
              {error}
            </p>
          )}
          {!loading && !error && loaded?.entries.length === 0 && (
            <p className="px-8 py-1 text-xs text-muted-foreground">空文件夹</p>
          )}
          {loaded?.entries.map((entry) => (
            <TreeNode
              key={entry.name}
              {...tree}
              path={`${path.replace(/[\\/]+$/, "")}/${entry.name}`}
              name={entry.name}
              directory={entry.kind === "dir"}
              depth={depth + 1}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/** Each directory owns its expansion and cached children, preserving sibling branches. */
export function RemoteFileTree({ roots, activeRoot, ...tree }: Props) {
  return (
    <div className="reader-scrollbar min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-1.5 py-1">
      {roots.map((root) => (
        <TreeNode
          key={root}
          {...tree}
          path={root}
          name={
            root.replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop() ||
            root
          }
          directory
          depth={0}
          autoExpand={root === activeRoot}
        />
      ))}
      {roots.length === 0 && (
        <p className="p-5 text-center text-xs text-muted-foreground">
          通过右上角添加工作区目录
        </p>
      )}
    </div>
  );
}
