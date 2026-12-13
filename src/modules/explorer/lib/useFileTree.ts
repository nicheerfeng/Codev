import {
  fsCreateDir,
  fsCreateFile,
  fsDelete,
  fsReadDir,
  fsRename,
} from "@/shared/ipc";
import { uiState } from "@/lib/uiState";
import { useCallback, useEffect, useRef, useState } from "react";
import { currentWorkspaceEnv } from "@/modules/workspace";
import { usePreferencesStore } from "@/modules/settings";
import { replacePathPrefix } from "@/lib/pathPrefix";
import { workspaceAuthorize } from "@/modules/workspace";
import { changedTreeDirectories } from "./treePath";
import { listenFsChanged, watchAdd, watchRemove } from "@/modules/workspace";

export type DirEntry = {
  name: string;
  kind: "file" | "dir" | "symlink";
  size: number;
  mtime: number;
};

type ChildrenState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "loaded"; entries: DirEntry[] }
  | { status: "error"; message: string };

type TreeState = Record<string, ChildrenState>;

export type PendingCreate = {
  parentPath: string;
  kind: "file" | "dir";
};

function joinPath(parent: string, name: string): string {
  if (parent.endsWith("/")) return `${parent}${name}`;
  return `${parent}/${name}`;
}

function dirname(path: string): string {
  const i = path.lastIndexOf("/");
  if (i <= 0) return "/";
  return path.slice(0, i);
}

const EXPANSION_CACHE_LIMIT = 8;
const expansionCache = new Map<string, string[]>();
const EXPANSION_STORAGE_KEY = "codev.file-tree.expanded";

/** 读取跨重载保存的目录展开状态。 */
function readStoredExpansion(root: string): string[] {
  try {
    const value = JSON.parse(uiState.getItem(EXPANSION_STORAGE_KEY) ?? "{}");
    return Array.isArray(value[root])
      ? value[root].filter(
          (item: unknown): item is string => typeof item === "string",
        )
      : [];
  } catch {
    return [];
  }
}

/** 保存当前根目录的目录展开状态。 */
function writeStoredExpansion(root: string, expanded: Set<string>): void {
  try {
    const value = JSON.parse(uiState.getItem(EXPANSION_STORAGE_KEY) ?? "{}");
    value[root] = [...expanded];
    uiState.setItem(EXPANSION_STORAGE_KEY, JSON.stringify(value));
  } catch {
    /* storage unavailable */
  }
}

function rememberExpansion(root: string, expanded: Set<string>): void {
  expansionCache.delete(root);
  if (expanded.size > 0) expansionCache.set(root, [...expanded]);
  while (expansionCache.size > EXPANSION_CACHE_LIMIT) {
    const oldest = expansionCache.keys().next().value;
    if (oldest === undefined) break;
    expansionCache.delete(oldest);
  }
}

function recallExpansion(root: string): string[] {
  const v = expansionCache.get(root);
  if (!v) return [];
  expansionCache.delete(root);
  expansionCache.set(root, v);
  return v;
}

/** 在根目录改名时把已展开路径迁移到新根缓存。 */
export function cacheRenamedExpansion(
  from: string,
  to: string,
  expanded: string[],
): void {
  expansionCache.delete(to);
  expansionCache.set(
    to,
    expanded.map((path) => replacePathPrefix(path, from, to)),
  );
}

function isUnder(key: string, root: string): boolean {
  return key === root || key.startsWith(`${root}/`);
}

// mtime/size are ignored on purpose: the tree never renders them, so a watcher
// refetch that only bumps mtime (saving a file) must not count as a change.
function sameDirListing(a: DirEntry[], b: DirEntry[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].name !== b[i].name || a[i].kind !== b[i].kind) return false;
  }
  return true;
}

type Options = {
  onPathRenamed?: (from: string, to: string) => void;
  onPathDeleted?: (path: string) => void;
};

export function useFileTree(rootPath: string | null, options?: Options) {
  const showHidden = usePreferencesStore((s) => s.showHidden);
  const showHiddenRef = useRef(showHidden);
  const [nodes, setNodes] = useState<TreeState>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [pendingCreate, setPendingCreate] = useState<PendingCreate | null>(
    null,
  );
  const [renaming, setRenaming] = useState<string | null>(null);

  const expandedRef = useRef(expanded);
  const nodesRef = useRef(nodes);
  const watchedRef = useRef<Set<string>>(new Set());
  const watchesReadyRef = useRef(false);

  useEffect(() => {
    showHiddenRef.current = showHidden;
  }, [showHidden]);

  useEffect(() => {
    expandedRef.current = expanded;
  }, [expanded]);

  useEffect(() => {
    nodesRef.current = nodes;
  }, [nodes]);

  const addWatch = useCallback((path: string) => {
    if (watchedRef.current.has(path)) return;
    watchedRef.current.add(path);
    if (watchesReadyRef.current) watchAdd([path]);
  }, []);

  const removeWatch = useCallback((path: string) => {
    if (!watchedRef.current.delete(path)) return;
    if (watchesReadyRef.current) watchRemove([path]);
  }, []);

  const fetchChildren = useCallback(async (path: string) => {
    if (nodesRef.current[path]?.status !== "loaded") {
      setNodes((s) => ({ ...s, [path]: { status: "loading" } }));
    }
    try {
      const entries = await fsReadDir<DirEntry[]>({
        path,
        showHidden: showHiddenRef.current,
        workspace: currentWorkspaceEnv(),
      });

      const prev = nodesRef.current[path];
      if (prev?.status === "loaded" && sameDirListing(prev.entries, entries)) {
        return;
      }

      const liveDirs = new Set(
        entries
          .filter((e) => e.kind === "dir")
          .map((e) => joinPath(path, e.name)),
      );
      const removedRoots: string[] = [];
      for (const key of Object.keys(nodesRef.current)) {
        if (dirname(key) === path && !liveDirs.has(key)) removedRoots.push(key);
      }
      const dead = new Set<string>();
      if (removedRoots.length > 0) {
        const candidates = new Set<string>([
          ...Object.keys(nodesRef.current),
          ...expandedRef.current,
          ...watchedRef.current,
        ]);
        for (const k of candidates) {
          if (removedRoots.some((r) => isUnder(k, r))) dead.add(k);
        }
      }

      setNodes((s) => {
        const next: TreeState = {};
        for (const [k, v] of Object.entries(s)) if (!dead.has(k)) next[k] = v;
        next[path] = { status: "loaded", entries };
        return next;
      });

      if (dead.size > 0) {
        setExpanded((c) => {
          let changed = false;
          const n = new Set(c);
          for (const d of dead) if (n.delete(d)) changed = true;
          return changed ? n : c;
        });
        const toUnwatch: string[] = [];
        for (const d of dead)
          if (watchedRef.current.delete(d)) toUnwatch.push(d);
        if (watchesReadyRef.current) watchRemove(toUnwatch);
      }
    } catch (e) {
      setNodes((s) => ({
        ...s,
        [path]: { status: "error", message: String(e) },
      }));
    }
  }, []);

  // Root change → restore the cached expansion for this root, re-scope watches,
  // and persist the outgoing root's expansion on the way out.
  useEffect(() => {
    if (!rootPath) {
      setNodes({});
      setExpanded(new Set());
      setPendingCreate(null);
      setRenaming(null);
      return;
    }
    setPendingCreate(null);
    setRenaming(null);

    const restored = recallExpansion(rootPath);
    const persisted = restored.length
      ? restored
      : readStoredExpansion(rootPath);
    setExpanded(new Set(persisted));
    setNodes({});
    // Sync the ref synchronously: nodesRef only updates after the next render,
    // so without this a fast (cached) fetchChildren below would read the stale
    // pre-clear "loaded" node, hit the sameDirListing early-return, and skip
    // re-populating — leaving a valid root with an empty tree when rootPath
    // changes rapidly (e.g. switching folders in quick succession).
    nodesRef.current = {};

    const toWatch = new Set([rootPath, ...persisted]);
    void fetchChildren(rootPath);
    for (const d of persisted) void fetchChildren(d);
    for (const p of toWatch) watchedRef.current.add(p);
    // Reading a directory does not authorize native watches. Restored and newly
    // imported roots must register before any expanded-directory subscriptions.
    let alive = true;
    void workspaceAuthorize(rootPath)
      .then(() => {
        if (!alive) return;
        watchesReadyRef.current = true;
        watchAdd([...watchedRef.current]);
        // Catch changes made while authorization was pending.
        for (const path of watchedRef.current) void fetchChildren(path);
      })
      .catch((error) =>
        console.error("File tree watch authorization failed:", error),
      );

    return () => {
      alive = false;
      rememberExpansion(rootPath, expandedRef.current);
      writeStoredExpansion(rootPath, expandedRef.current);
      if (watchesReadyRef.current) watchRemove([...watchedRef.current]);
      watchesReadyRef.current = false;
      watchedRef.current.clear();
    };
  }, [rootPath, fetchChildren]);

  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    void listenFsChanged((paths) => {
      for (const d of changedTreeDirectories(
        nodesRef.current,
        paths,
        rootPath,
      )) {
        void fetchChildren(d);
      }
    }).then((un) => {
      if (alive) unlisten = un;
      else un();
    });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [fetchChildren, rootPath]);

  useEffect(() => {
    if (!rootPath) return;
    const loadedPaths = Object.entries(nodes)
      .filter(([, state]) => state.status === "loaded")
      .map(([path]) => path);
    for (const path of loadedPaths) void fetchChildren(path);
    // Re-list loaded directories when visibility changes.
    // `nodes` is intentionally omitted so ordinary tree edits don't refetch
    // every expanded directory.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showHidden, rootPath, fetchChildren]);

  const toggle = useCallback(
    (path: string) => {
      if (expandedRef.current.has(path)) {
        setExpanded((curr) => {
          const next = new Set(curr);
          next.delete(path);
          return next;
        });
        removeWatch(path);
      } else {
        setExpanded((curr) => {
          const next = new Set(curr);
          next.add(path);
          return next;
        });
        addWatch(path);
        void fetchChildren(path);
      }
    },
    [fetchChildren, addWatch, removeWatch],
  );

  const expand = useCallback(
    (path: string) => {
      if (expandedRef.current.has(path)) return;
      setExpanded((curr) => {
        const next = new Set(curr);
        next.add(path);
        return next;
      });
      addWatch(path);
      void fetchChildren(path);
    },
    [fetchChildren, addWatch],
  );

  /** 展开根目录到目标目录的必要祖先链，并加载目标目录内容。 */
  const revealPath = useCallback(
    (path: string) => {
      if (!rootPath) return;
      const root = rootPath.replace(/\\/g, "/").replace(/\/+$/, "");
      const target = path.replace(/\\/g, "/").replace(/\/+$/, "");
      if (target !== root && !target.startsWith(`${root}/`)) return;
      const parts = target.slice(root.length).split("/").filter(Boolean);
      let current = root;
      for (const part of parts) {
        current = joinPath(current, part);
        expand(current);
      }
    },
    [expand, rootPath],
  );

  const refresh = useCallback(
    (path: string) => {
      void fetchChildren(path);
    },
    [fetchChildren],
  );

  // --- mutations ---

  const beginCreate = useCallback(
    (parentPath: string, kind: "file" | "dir") => {
      setRenaming(null);
      setPendingCreate({ parentPath, kind });
      // Ensure the parent is expanded so the input row is visible.
      if (rootPath && parentPath !== rootPath) {
        setExpanded((curr) => {
          if (curr.has(parentPath)) return curr;
          const next = new Set(curr);
          next.add(parentPath);
          return next;
        });
        addWatch(parentPath);
      }
      setNodes((curr) => {
        if (!curr[parentPath]) void fetchChildren(parentPath);
        return curr;
      });
    },
    [rootPath, fetchChildren, addWatch],
  );

  const cancelCreate = useCallback(() => setPendingCreate(null), []);

  const commitCreate = useCallback(
    async (name: string) => {
      if (!pendingCreate) return;
      const trimmed = name.trim();
      if (!trimmed) {
        setPendingCreate(null);
        return;
      }
      const path = joinPath(pendingCreate.parentPath, trimmed);
      const create =
        pendingCreate.kind === "dir" ? fsCreateDir : fsCreateFile;
      try {
        await create({ path, workspace: currentWorkspaceEnv() });
        await fetchChildren(pendingCreate.parentPath);
      } catch (e) {
        const cmd =
          pendingCreate.kind === "dir" ? "fs_create_dir" : "fs_create_file";
        console.error(`${cmd} failed:`, e);
      } finally {
        setPendingCreate(null);
      }
    },
    [pendingCreate, fetchChildren],
  );

  const beginRename = useCallback((path: string) => {
    setPendingCreate(null);
    setRenaming(path);
  }, []);

  const cancelRename = useCallback(() => setRenaming(null), []);

  /** 重定位目录改名影响的树节点、展开项和文件监听路径。 */
  const rebaseTreeState = useCallback((from: string, to: string) => {
    const nextNodes: TreeState = {};
    for (const [path, state] of Object.entries(nodesRef.current)) {
      nextNodes[replacePathPrefix(path, from, to)] = state;
    }
    nodesRef.current = nextNodes;
    setNodes(nextNodes);

    const nextExpanded = new Set(
      [...expandedRef.current].map((path) => replacePathPrefix(path, from, to)),
    );
    expandedRef.current = nextExpanded;
    setExpanded(nextExpanded);

    const previousWatches = [...watchedRef.current];
    const nextWatches = new Set(
      previousWatches.map((path) => replacePathPrefix(path, from, to)),
    );
    watchedRef.current = nextWatches;
    if (watchesReadyRef.current) {
      watchRemove(previousWatches);
      watchAdd([...nextWatches]);
    }

    setPendingCreate((pending) =>
      pending
        ? {
            ...pending,
            parentPath: replacePathPrefix(pending.parentPath, from, to),
          }
        : null,
    );
  }, []);

  const commitRename = useCallback(
    async (newName: string) => {
      if (!renaming) return;
      const trimmed = newName.trim();
      const parent = dirname(renaming);
      const oldName = renaming.slice(parent === "/" ? 1 : parent.length + 1);
      if (!trimmed || trimmed === oldName || /[\\/]/.test(trimmed)) {
        setRenaming(null);
        return;
      }
      const to = joinPath(parent, trimmed);
      try {
        await fsRename({
          from: renaming,
          to,
          workspace: currentWorkspaceEnv(),
        });
        rebaseTreeState(renaming, to);
        options?.onPathRenamed?.(renaming, to);
        await fetchChildren(parent);
      } catch (e) {
        console.error("fs_rename failed:", e);
      } finally {
        setRenaming(null);
      }
    },
    [renaming, fetchChildren, options, rebaseTreeState],
  );

  const deletePath = useCallback(
    async (path: string) => {
      try {
        await fsDelete({ path, workspace: currentWorkspaceEnv() });
        options?.onPathDeleted?.(path);
        await fetchChildren(dirname(path));
      } catch (e) {
        console.error("fs_delete failed:", e);
      }
    },
    [fetchChildren, options],
  );

  const movePath = useCallback(
    async (from: string, toDir: string) => {
      const name = from.slice(from.lastIndexOf("/") + 1);
      const to = joinPath(toDir, name);
      if (to === from) return;
      const target = nodesRef.current[toDir];
      if (
        target?.status === "loaded" &&
        target.entries.some((e) => e.name === name)
      ) {
        console.warn(`move skipped: "${name}" already exists in ${toDir}`);
        return;
      }
      try {
        await fsRename({
          from,
          to,
          workspace: currentWorkspaceEnv(),
        });
        options?.onPathRenamed?.(from, to);
        await Promise.all([fetchChildren(dirname(from)), fetchChildren(toDir)]);
      } catch (e) {
        console.error("fs_rename (move) failed:", e);
      }
    },
    [fetchChildren, options],
  );

  return {
    nodes,
    expanded,
    pendingCreate,
    renaming,
    toggle,
    expand,
    revealPath,
    refresh,
    beginCreate,
    cancelCreate,
    commitCreate,
    beginRename,
    cancelRename,
    commitRename,
    deletePath,
    movePath,
    joinPath,
  };
}
