import type { EditorPaneHandle } from "@/modules/editor";
import type { CloseTabsPlan, Tab } from "@/modules/tabs";
import {
  disposeSession,
  hasLeaf,
  leafIds,
  type TerminalPaneHandle,
} from "@/modules/terminal";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { SearchAddon } from "@xterm/addon-search";
import {
  type MutableRefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

type UseAppPaneHandlesOptions = {
  tabs: Tab[];
  tabsRef: MutableRefObject<Tab[]>;
  activeId: number;
  activeLeafId: number | null;
  setActiveId: (id: number) => void;
  closeTab: (id: number) => void;
  closeTabs: (anchorId: number, plan: CloseTabsPlan) => number[];
  updateTab: (id: number, patch: Record<string, unknown>) => void;
  setLeafCwd: (leafId: number, cwd: string) => void;
  focusPane: (tabId: number, leafId: number) => void;
  closePaneByLeaf: (leafId: number) => void;
};

/** 集中维护终端与编辑器子面板句柄表、存活叶子清理与焦点同步。 */
export function useAppPaneHandles({
  tabs,
  tabsRef,
  activeId,
  activeLeafId,
  setActiveId,
  closeTab,
  closeTabs,
  updateTab,
  setLeafCwd,
  focusPane,
  closePaneByLeaf,
}: UseAppPaneHandlesOptions) {
  const searchAddons = useRef<Map<number, SearchAddon>>(new Map());
  const [activeSearchAddon, setActiveSearchAddon] =
    useState<SearchAddon | null>(null);
  const terminalRefs = useRef<Map<number, TerminalPaneHandle>>(new Map());
  const editorRefs = useRef<Map<number, EditorPaneHandle>>(new Map());
  const editorHandleOwners = useRef<
    Map<number, "editor" | "markdown" | "html">
  >(new Map());
  const [activeEditorHandle, setActiveEditorHandle] =
    useState<EditorPaneHandle | null>(null);
  const pendingEditorNavigation = useRef<
    Map<number, { line?: number; focus: boolean }>
  >(new Map());
  const liveLeavesRef = useRef<Set<number>>(new Set());

  const clearWorkspaceState = useCallback(() => {
    for (const id of liveLeavesRef.current) disposeSession(id);
    searchAddons.current.clear();
    terminalRefs.current.clear();
    editorRefs.current.clear();
    editorHandleOwners.current.clear();
    setActiveSearchAddon(null);
    setActiveEditorHandle(null);
  }, []);

  useEffect(() => {
    setActiveSearchAddon(
      activeLeafId !== null
        ? (searchAddons.current.get(activeLeafId) ?? null)
        : null,
    );
    setActiveEditorHandle(editorRefs.current.get(activeId) ?? null);
  }, [activeId, activeLeafId]);

  useEffect(() => {
    const live = new Set<number>();
    for (const t of tabs) {
      if (t.kind === "terminal") {
        for (const id of leafIds(t.paneTree)) live.add(id);
      }
    }
    for (const id of liveLeavesRef.current) {
      if (!live.has(id)) disposeSession(id);
    }
    liveLeavesRef.current = live;
    for (const k of [...terminalRefs.current.keys()])
      if (!live.has(k)) terminalRefs.current.delete(k);
    for (const k of [...searchAddons.current.keys()])
      if (!live.has(k)) searchAddons.current.delete(k);
  }, [tabs]);

  const handleSearchReady = useCallback(
    (leafId: number, addon: SearchAddon) => {
      searchAddons.current.set(leafId, addon);
      if (leafId === activeLeafId) setActiveSearchAddon(addon);
    },
    [activeLeafId],
  );

  const disposeTab = useCallback(
    (id: number) => {
      editorRefs.current.delete(id);
      editorHandleOwners.current.delete(id);
      closeTab(id);
    },
    [closeTab],
  );

  /** 从编辑器句柄保存指定文件，为关闭流程提供统一入口。 */
  const saveTab = useCallback(async (id: number): Promise<boolean> => {
    const handle = editorRefs.current.get(id);
    if (!handle) return false;
    return handle.save();
  }, []);

  const disposeTabs = useCallback(
    (anchorId: number, plan: CloseTabsPlan) => {
      const closedIds = closeTabs(anchorId, plan);
      for (const id of closedIds) {
        editorRefs.current.delete(id);
        editorHandleOwners.current.delete(id);
      }
    },
    [closeTabs],
  );

  const registerTerminalHandle = useCallback(
    (leafId: number, h: TerminalPaneHandle | null) => {
      if (h) terminalRefs.current.set(leafId, h);
      else terminalRefs.current.delete(leafId);
    },
    [],
  );

  const registerEditorHandle = useCallback(
    (
      id: number,
      h: EditorPaneHandle | null,
      owner: "editor" | "markdown" | "html",
    ) => {
      if (h) {
        editorRefs.current.set(id, h);
        editorHandleOwners.current.set(id, owner);
        const pending = pendingEditorNavigation.current.get(id);
        if (pending != null) {
          pendingEditorNavigation.current.delete(id);
          if (pending.line === undefined) h.focus();
          else h.gotoLine(pending.line, { focus: pending.focus });
        }
        if (id === activeId) setActiveEditorHandle(h);
      } else if (editorHandleOwners.current.get(id) === owner) {
        editorRefs.current.delete(id);
        editorHandleOwners.current.delete(id);
        if (id === activeId) setActiveEditorHandle(null);
      }
    },
    [activeId],
  );

  const handleTerminalCwd = useCallback(
    (leafId: number, cwd: string) => setLeafCwd(leafId, cwd),
    [setLeafCwd],
  );

  /** 多视口点击同时切换终端标签与子面板，确保输入和搜索指向同一会话。 */
  const handleFocusLeaf = useCallback(
    (tabId: number, leafId: number) => {
      setActiveId(tabId);
      focusPane(tabId, leafId);
    },
    [focusPane, setActiveId],
  );

  const handleLeafExit = useCallback(
    (leafId: number, _code: number) => {
      const all = tabsRef.current;
      const tab = all.find(
        (t) => t.kind === "terminal" && hasLeaf(t.paneTree, leafId),
      );
      if (!tab || tab.kind !== "terminal") return;
      if (leafIds(tab.paneTree).length === 1 && all.length === 1) {
        void getCurrentWindow().close();
      } else {
        closePaneByLeaf(leafId);
      }
    },
    [closePaneByLeaf, tabsRef],
  );

  const handleEditorDirty = useCallback(
    (id: number, dirty: boolean) => updateTab(id, { dirty }),
    [updateTab],
  );

  const handleRenameTab = useCallback(
    (id: number, title: string) => updateTab(id, { customTitle: title.trim() }),
    [updateTab],
  );

  return {
    terminalRefs,
    editorRefs,
    pendingEditorNavigation,
    activeSearchAddon,
    activeEditorHandle,
    clearWorkspaceState,
    handleSearchReady,
    disposeTab,
    saveTab,
    disposeTabs,
    registerTerminalHandle,
    registerEditorHandle,
    handleTerminalCwd,
    handleFocusLeaf,
    handleLeafExit,
    handleEditorDirty,
    handleRenameTab,
  };
}
