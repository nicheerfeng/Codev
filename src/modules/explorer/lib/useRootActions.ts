import { useT } from "@/lib/i18n";
import { replacePathPrefix } from "@/lib/pathPrefix";
import { currentWorkspaceEnv } from "@/modules/workspace";
import { fsRename } from "@/shared/ipc";
import {
  assignRootToGroup,
  DEFAULT_WORKSPACE_GROUP_ID,
  getRootGroupId,
  migrateRenamedRootInOrganization,
  removeRootFromOrganization,
  rootBasename as basename,
  rootCollapseKey,
  setGroupCollapsed,
  type WorkspaceOrganization,
} from "@/shared/workspace-org";
import { open } from "@tauri-apps/plugin-dialog";
import {
  type Dispatch,
  type MutableRefObject,
  type RefObject,
  type SetStateAction,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import type { RootTreeHandle } from "../RootTree";
import { cacheRenamedExpansion } from "./useFileTree";
import { useWorkspaceFolderDrop } from "./useWorkspaceFolderDrop";

export type RootRevealRequest = {
  root: string;
  nonce: number;
  path: string;
};

type UseRootActionsOptions = {
  roots: string[];
  activeRoot: string | null;
  containerRef: RefObject<HTMLDivElement | null>;
  treeRefs: MutableRefObject<Map<string, RootTreeHandle>>;
  organizationRef: MutableRefObject<WorkspaceOrganization>;
  updateOrganization: (
    updater:
      | WorkspaceOrganization
      | ((prev: WorkspaceOrganization) => WorkspaceOrganization),
  ) => void;
  knownCollapsedRoots: MutableRefObject<Set<string>>;
  setCollapsedRoots: Dispatch<SetStateAction<Set<string>>>;
  setSelectedPaths: Dispatch<SetStateAction<string[]>>;
  rebaseClipboardPaths: (from: string, to: string) => void;
  onAddRoot: (path: string) => void;
  onRemoveRoot: (path: string) => void;
  onRenameRoot: (from: string, to: string) => void | Promise<void>;
  onSetActiveRoot: (path: string | null) => void;
  onPathRenamed?: (from: string, to: string) => void;
};

/** 封装工作区根目录的添加、重命名、移除、定位滚动与文件夹拖入导入逻辑。 */
export function useRootActions({
  roots,
  activeRoot,
  containerRef,
  treeRefs,
  organizationRef,
  updateOrganization,
  knownCollapsedRoots,
  setCollapsedRoots,
  setSelectedPaths,
  rebaseClipboardPaths,
  onAddRoot,
  onRemoveRoot,
  onRenameRoot,
  onSetActiveRoot,
  onPathRenamed,
}: UseRootActionsOptions) {
  const t = useT();
  const rootRevealNonceRef = useRef(0);
  const [rootRevealRequest, setRootRevealRequest] =
    useState<RootRevealRequest | null>(null);
  const pendingRevealRootRef = useRef<string | null>(null);

  const resolveImplicitTargetGroupId = useCallback(
    (fallbackRoot?: string | null): string | undefined => {
      const org = organizationRef.current;
      if (org.groups.length === 0) return undefined;
      const anchor = fallbackRoot ?? activeRoot;
      if (anchor) {
        const anchorGroup = getRootGroupId(org, anchor);
        if (anchorGroup !== DEFAULT_WORKSPACE_GROUP_ID) {
          return anchorGroup;
        }
      }
      return undefined;
    },
    [activeRoot, organizationRef],
  );

  const addRootIntoGroup = useCallback(
    (rawPath: string, targetGroupId?: string) => {
      const normalized = rawPath.replace(/\\/g, "/");
      const existing = roots.find(
        (r) => rootCollapseKey(r) === rootCollapseKey(normalized),
      );
      if (targetGroupId !== undefined) {
        updateOrganization((prev) =>
          assignRootToGroup(prev, normalized, targetGroupId, true),
        );
      } else if (existing) {
        const ownerGroup = getRootGroupId(organizationRef.current, existing);
        updateOrganization((prev) =>
          setGroupCollapsed(prev, ownerGroup, false),
        );
      } else {
        const implicitGroupId = resolveImplicitTargetGroupId();
        if (implicitGroupId !== undefined) {
          updateOrganization((prev) =>
            assignRootToGroup(prev, normalized, implicitGroupId, true),
          );
        } else {
          updateOrganization((prev) =>
            setGroupCollapsed(prev, DEFAULT_WORKSPACE_GROUP_ID, false),
          );
        }
      }
      onAddRoot(normalized);
    },
    [
      onAddRoot,
      organizationRef,
      resolveImplicitTargetGroupId,
      roots,
      updateOrganization,
    ],
  );

  const addDroppedRoots = useCallback(
    (paths: string[], targetGroupId?: string) => {
      for (const rawPath of paths) {
        addRootIntoGroup(rawPath, targetGroupId);
      }
    },
    [addRootIntoGroup],
  );

  useWorkspaceFolderDrop({ onAddRoot: addDroppedRoots });

  const requestAddFolder = useCallback(
    (defaultPath?: unknown, targetGroupId?: string) => {
      void open({
        directory: true,
        multiple: false,
        defaultPath: typeof defaultPath === "string" ? defaultPath : undefined,
        title: t("Select folder"),
      })
        .then((result) => {
          if (typeof result !== "string") return;
          addRootIntoGroup(result, targetGroupId);
        })
        .catch((cause) => {
          console.error("[Codev] folder picker failed:", cause);
        });
    },
    [addRootIntoGroup, t],
  );

  const removeRoot = useCallback(
    (root: string) => {
      setSelectedPaths((paths) =>
        paths.filter((path) => path !== root && !path.startsWith(`${root}/`)),
      );
      updateOrganization((prev) => removeRootFromOrganization(prev, root));
      onRemoveRoot(root);
    },
    [onRemoveRoot, setSelectedPaths, updateOrganization],
  );

  const handleTreePathRenamed = useCallback(
    (from: string, to: string) => {
      setSelectedPaths((paths) =>
        paths.map((path) => replacePathPrefix(path, from, to)),
      );
      rebaseClipboardPaths(from, to);
      onPathRenamed?.(from, to);
    },
    [onPathRenamed, rebaseClipboardPaths, setSelectedPaths],
  );

  const renameRoot = useCallback(
    async (root: string, newName: string) => {
      const trimmed = newName.trim();
      if (!trimmed || trimmed === basename(root)) return;
      if (/[\\/]/.test(trimmed)) {
        toast.error("名称不能包含路径分隔符");
        return;
      }
      const separator = root.lastIndexOf("/");
      if (separator < 0) return;
      const to = `${root.slice(0, separator + 1)}${trimmed}`;
      try {
        await fsRename({
          from: root,
          to,
          workspace: currentWorkspaceEnv(),
        });
        cacheRenamedExpansion(
          root,
          to,
          treeRefs.current.get(root)?.expandedPaths() ?? [],
        );
        const fromKey = rootCollapseKey(root);
        const toKey = rootCollapseKey(to);
        if (fromKey !== toKey) {
          knownCollapsedRoots.current.delete(fromKey);
          knownCollapsedRoots.current.add(toKey);
          setCollapsedRoots((current) => {
            if (!current.has(fromKey)) return current;
            const next = new Set(current);
            next.delete(fromKey);
            next.add(toKey);
            return next;
          });
        }
        handleTreePathRenamed(root, to);
        updateOrganization((prev) =>
          migrateRenamedRootInOrganization(prev, root, to),
        );
        await onRenameRoot(root, to);
      } catch (error) {
        toast.error(`重命名失败：${String(error)}`);
      }
    },
    [
      handleTreePathRenamed,
      knownCollapsedRoots,
      onRenameRoot,
      setCollapsedRoots,
      treeRefs,
      updateOrganization,
    ],
  );

  const revealRootPath = useCallback(
    (root: string, path: string) => {
      treeRefs.current.get(root)?.revealPath(path);
      setRootRevealRequest(null);
    },
    [treeRefs],
  );

  const revealSearchDirectory = useCallback(
    (path: string) => {
      const target = path.replace(/\\/g, "/").replace(/\/+$/, "");
      let owner: string | null = null;
      for (const root of roots) {
        const normalized = root.replace(/\\/g, "/").replace(/\/+$/, "");
        if (
          (target === normalized || target.startsWith(`${normalized}/`)) &&
          (!owner || normalized.length > owner.length)
        ) {
          owner = root;
        }
      }
      if (owner) {
        const ownerGroupId = getRootGroupId(organizationRef.current, owner);
        updateOrganization((prev) =>
          setGroupCollapsed(prev, ownerGroupId, false),
        );
        const nonce = ++rootRevealNonceRef.current;
        setRootRevealRequest({ root: owner, nonce, path });
        onSetActiveRoot(owner);
      }
    },
    [onSetActiveRoot, organizationRef, roots, updateOrganization],
  );

  const applyRevealRoot = useCallback(
    (rawPath: string): boolean => {
      const targetKey = rootCollapseKey(rawPath);
      if (!targetKey) return false;
      const matched = roots.find((root) => rootCollapseKey(root) === targetKey);
      if (!matched) return false;
      const ownerGroupId = getRootGroupId(organizationRef.current, matched);
      updateOrganization((prev) =>
        setGroupCollapsed(prev, ownerGroupId, false),
      );
      setSelectedPaths([matched]);
      onSetActiveRoot(matched);
      requestAnimationFrame(() => {
        const container = containerRef.current;
        if (!container) return;
        const targetEl = Array.from(
          container.querySelectorAll<HTMLElement>("[data-fs-path]"),
        ).find((el) => el.dataset.fsPath === matched);
        const header =
          targetEl?.querySelector<HTMLElement>("[data-root-reorder-header]") ??
          targetEl;
        header?.scrollIntoView({ block: "nearest" });
      });
      return true;
    },
    [containerRef, onSetActiveRoot, organizationRef, roots, setSelectedPaths, updateOrganization],
  );

  useEffect(() => {
    if (!pendingRevealRootRef.current) return;
    if (applyRevealRoot(pendingRevealRootRef.current)) {
      pendingRevealRootRef.current = null;
    }
  }, [applyRevealRoot]);

  const scheduleRevealRoot = useCallback(
    (path: string) => {
      if (!applyRevealRoot(path)) {
        pendingRevealRootRef.current = path;
      }
    },
    [applyRevealRoot],
  );

  return {
    rootRevealRequest,
    addRootIntoGroup,
    requestAddFolder,
    removeRoot,
    handleTreePathRenamed,
    renameRoot,
    revealRootPath,
    revealSearchDirectory,
    scheduleRevealRoot,
  };
}
