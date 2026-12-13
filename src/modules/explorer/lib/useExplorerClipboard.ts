import { replacePathPrefix } from "@/lib/pathPrefix";
import { currentWorkspaceEnv } from "@/modules/workspace";
import { fsDelete, fsGetFileClipboard, fsStat } from "@/shared/ipc";
import {
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
  useCallback,
  useEffect,
  useState,
} from "react";
import { toast } from "sonner";
import type { RootTreeHandle } from "../RootTree";
import {
  type ExplorerClipboardPayload,
  selectExplorerClipboard,
} from "./clipboardPriority";
import type { TransferResult } from "./useFileTransfer";

type ClipboardKind = "files" | "directories" | "mixed";

export type ClipboardSnapshot = {
  paths: string[];
  mode: "copy" | "move";
  kind: ClipboardKind;
  sequence: number;
};

type Options = {
  roots: string[];
  activeRoot: string | null;
  selectedPaths: string[];
  setSelectedPaths: Dispatch<SetStateAction<string[]>>;
  treeRefs: MutableRefObject<Map<string, RootTreeHandle>>;
  onPathDeleted?: (path: string) => void;
  transferStart: (
    sources: string[],
    destDir: string,
    mode: "copy" | "move",
  ) => Promise<TransferResult | null>;
  transferClear: () => void;
};

export function useExplorerClipboard({
  roots,
  activeRoot,
  selectedPaths,
  setSelectedPaths,
  treeRefs,
  onPathDeleted,
  transferStart,
  transferClear,
}: Options) {
  const [clipboard, setClipboard] = useState<ClipboardSnapshot | null>(null);
  const [externalClipboard, setExternalClipboard] =
    useState<ExplorerClipboardPayload | null>(null);

  const readExternalClipboard = useCallback(async () => {
    return fsGetFileClipboard<ExplorerClipboardPayload>().catch(() => null);
  }, []);

  const refreshExternalClipboard = useCallback(async () => {
    setExternalClipboard(await readExternalClipboard());
  }, [readExternalClipboard]);

  useEffect(() => {
    void refreshExternalClipboard();
    const onWindowFocus = () => void refreshExternalClipboard();
    window.addEventListener("focus", onWindowFocus);
    return () => window.removeEventListener("focus", onWindowFocus);
  }, [refreshExternalClipboard]);

  const parentPath = useCallback((path: string): string => {
    const index = path.lastIndexOf("/");
    return index > 0 ? path.slice(0, index) : path;
  }, []);

  const detectClipboardKind = useCallback(async (paths: string[]) => {
    const stats = await Promise.all(
      paths.map((path) =>
        fsStat({
          path,
          workspace: currentWorkspaceEnv(),
        }).catch(() => null),
      ),
    );
    if (stats.every((stat) => stat?.kind === "file")) return "files";
    if (stats.every((stat) => stat?.kind === "dir")) return "directories";
    return "mixed";
  }, []);

  const copyPaths = useCallback(
    async (paths: string[]) => {
      const uniquePaths = [...new Set(paths)];
      if (uniquePaths.length === 0) return;
      const kind = await detectClipboardKind(uniquePaths);
      const system = await readExternalClipboard();
      if (system) setExternalClipboard(system);
      transferClear();
      setClipboard({
        paths: uniquePaths,
        mode: "copy",
        kind,
        sequence: system?.sequence ?? externalClipboard?.sequence ?? 0,
      });
    },
    [
      detectClipboardKind,
      externalClipboard?.sequence,
      readExternalClipboard,
      transferClear,
    ],
  );

  const cutPaths = useCallback(
    async (paths: string[]) => {
      const uniquePaths = [...new Set(paths)];
      if (uniquePaths.length === 0) return;
      const kind = await detectClipboardKind(uniquePaths);
      const system = await readExternalClipboard();
      if (system) setExternalClipboard(system);
      transferClear();
      setClipboard({
        paths: uniquePaths,
        mode: "move",
        kind,
        sequence: system?.sequence ?? externalClipboard?.sequence ?? 0,
      });
    },
    [
      detectClipboardKind,
      externalClipboard?.sequence,
      readExternalClipboard,
      transferClear,
    ],
  );

  const deletePaths = useCallback(
    async (paths: string[]) => {
      for (const path of paths) {
        try {
          await fsDelete({
            path,
            workspace: currentWorkspaceEnv(),
          });
          onPathDeleted?.(path);
          const parent = parentPath(path);
          for (const [root, tree] of treeRefs.current) {
            if (parent === root || parent.startsWith(`${root}/`)) {
              tree.refreshPath(parent);
              break;
            }
          }
        } catch (error) {
          toast.error(`删除失败：${String(error)}`);
        }
      }
      setSelectedPaths([]);
    },
    [onPathDeleted, parentPath, setSelectedPaths, treeRefs],
  );

  const pasteClipboard = useCallback(
    async (targetDirectory?: string) => {
      const system = await readExternalClipboard();
      if (system) setExternalClipboard(system);
      const pending = selectExplorerClipboard(clipboard, system);
      if (!pending || pending.paths.length === 0) return;
      const selected = selectedPaths[selectedPaths.length - 1];
      const destination = targetDirectory ?? selected ?? activeRoot ?? roots[0];
      if (!destination) return;
      try {
        let toDir = targetDirectory;
        if (!toDir) {
          const stat = await fsStat({
            path: destination,
            workspace: currentWorkspaceEnv(),
          });
          toDir = stat.kind === "dir" ? destination : parentPath(destination);
        }
        const norm = (value: string) =>
          value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
        const normDest = norm(toDir);
        const includesSelf = pending.paths.some(
          (source) => norm(source) === normDest,
        );
        if (includesSelf) {
          if (pending.mode === "move") {
            toast.info("项目已在当前目录中");
            return;
          }
          const parent = parentPath(toDir);
          if (norm(parent) !== normDest) {
            toDir = parent;
          }
        }
        const result = await transferStart(
          pending.paths,
          toDir,
          pending.mode === "copy" ? "copy" : "move",
        );
        if (pending.mode === "move" && result?.status === "completed") {
          if (pending.source === "internal") setClipboard(null);
          setExternalClipboard(null);
        }
      } catch (error) {
        toast.error(`迁移启动失败：${String(error)}`);
      }
    },
    [
      activeRoot,
      clipboard,
      parentPath,
      readExternalClipboard,
      roots,
      selectedPaths,
      transferStart,
    ],
  );

  const pasteAvailable =
    selectExplorerClipboard(clipboard, externalClipboard) !== null;

  const handleExplorerKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      const target = event.target as HTMLElement;
      if (
        target.closest("input, textarea, [contenteditable='true']") ||
        !(event.ctrlKey || event.metaKey)
      ) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === "c" && selectedPaths.length > 0) {
        event.preventDefault();
        void copyPaths(selectedPaths);
      } else if (key === "x" && selectedPaths.length > 0) {
        event.preventDefault();
        void cutPaths(selectedPaths);
      } else if (key === "v") {
        event.preventDefault();
        void pasteClipboard();
      }
    },
    [copyPaths, cutPaths, pasteClipboard, selectedPaths],
  );

  const rebaseClipboardPaths = useCallback((from: string, to: string) => {
    setClipboard((current) =>
      current
        ? {
            ...current,
            paths: current.paths.map((path) => replacePathPrefix(path, from, to)),
          }
        : null,
    );
  }, []);

  return {
    clipboard,
    copyPaths,
    cutPaths,
    deletePaths,
    pasteClipboard,
    pasteAvailable,
    handleExplorerKeyDown,
    rebaseClipboardPaths,
  };
}
