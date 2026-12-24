import { createCommandItems } from "@/modules/command-palette";
import type { EditorPaneHandle } from "@/modules/editor";
import type { FileExplorerHandle } from "@/modules/explorer";
import type { SearchInlineHandle, SearchTarget } from "@/modules/header";
import { openSettingsWindow, useZoom } from "@/modules/settings";
import {
  type ShortcutHandlers,
  type ShortcutId,
  useGlobalShortcuts,
} from "@/modules/shortcuts";
import {
  canSplitTab,
  isTerminalTab as isTabTerminal,
  type Tab,
} from "@/modules/tabs";
import {
  clearFocusedTerminal,
  leafIds,
  type TerminalPaneHandle,
  writeToSession,
} from "@/modules/terminal";
import type { SearchAddon } from "@xterm/addon-search";
import {
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
  useCallback,
  useEffect,
  useMemo,
} from "react";
import { canReplaceInTab } from "../registries";

type UseAppShortcutsOptions = {
  tabs: Tab[];
  tabsRef: MutableRefObject<Tab[]>;
  activeId: number;
  activeTab: Tab | undefined;
  activeLeafId: number | null;
  isTerminalTab: boolean;
  isSearchableDocumentTab: boolean;
  activeSearchAddon: SearchAddon | null;
  activeEditorHandle: EditorPaneHandle | null;
  searchInlineRef: MutableRefObject<SearchInlineHandle | null>;
  terminalRefs: MutableRefObject<Map<number, TerminalPaneHandle>>;
  editorRefs: MutableRefObject<Map<number, EditorPaneHandle>>;
  pendingEditorNavigation: MutableRefObject<
    Map<number, { line?: number; focus: boolean }>
  >;
  explorerRef: MutableRefObject<FileExplorerHandle | null>;
  explorerRoot: string | null;
  home: string | null;
  commandPaletteOpen: boolean;
  openCommandPalette: (mode?: "commands" | "content") => void;
  setNewEditorOpen: Dispatch<SetStateAction<boolean>>;
  setZenMode: Dispatch<SetStateAction<boolean>>;
  openNewTab: () => number;
  handleClose: (id: number) => Promise<void> | void;
  stepSwitcher: (delta: 1 | -1) => void;
  selectByIndex: (index: number) => void;
  splitActivePane: (tabId: number, dir: "row" | "col") => void;
  closeActivePane: (tabId: number) => void;
  focusNextPaneInTab: (tabId: number, delta: 1 | -1) => void;
  toggleSidebar: () => void;
  toggleExplorerFocus: () => void;
  handleOpenFile: (path: string, pin?: boolean) => number | null | undefined;
};

/** 绑定全局快捷键、内联搜索目标、命令面板条目及内容检索跳转。 */
export function useAppShortcuts({
  tabs,
  tabsRef,
  activeId,
  activeTab,
  activeLeafId,
  isTerminalTab,
  isSearchableDocumentTab,
  activeSearchAddon,
  activeEditorHandle,
  searchInlineRef,
  terminalRefs,
  editorRefs,
  pendingEditorNavigation,
  explorerRef,
  explorerRoot,
  home,
  commandPaletteOpen,
  openCommandPalette,
  setNewEditorOpen,
  setZenMode,
  openNewTab,
  handleClose,
  stepSwitcher,
  selectByIndex,
  splitActivePane,
  closeActivePane,
  focusNextPaneInTab,
  toggleSidebar,
  toggleExplorerFocus,
  handleOpenFile,
}: UseAppShortcutsOptions) {
  const { zoomIn, zoomOut, zoomReset } = useZoom();

  const splitActivePaneInActiveTab = useCallback(
    (dir: "row" | "col") => {
      const t = tabsRef.current.find((x) => x.id === activeId);
      if (!canSplitTab(t)) return;
      splitActivePane(activeId, dir);
    },
    [activeId, splitActivePane, tabsRef],
  );

  const handleCloseTabOrPane = useCallback(() => {
    const t = tabsRef.current.find((x) => x.id === activeId);
    if (isTabTerminal(t) && leafIds(t.paneTree).length > 1) {
      closeActivePane(activeId);
      return;
    }
    void handleClose(activeId);
  }, [activeId, closeActivePane, handleClose, tabsRef]);

  const shortcutHandlers = useMemo<ShortcutHandlers>(
    () => ({
      "commandPalette.open": () => openCommandPalette("commands"),
      "commandPalette.content": () => openCommandPalette("content"),
      "tab.new": openNewTab,
      "tab.newEditor": () => setNewEditorOpen(true),
      "tab.close": handleCloseTabOrPane,
      "tab.next": () => stepSwitcher(1),
      "tab.prev": () => stepSwitcher(-1),
      "tab.selectByIndex": (e) => selectByIndex(parseInt(e.key, 10) - 1),
      "pane.splitRight": () => splitActivePaneInActiveTab("row"),
      "pane.splitDown": () => splitActivePaneInActiveTab("col"),
      "pane.focusNext": () => focusNextPaneInTab(activeId, 1),
      "pane.focusPrev": () => focusNextPaneInTab(activeId, -1),
      "terminal.clear": () => {
        clearFocusedTerminal();
      },
      "search.focus": () => searchInlineRef.current?.focus(),
      "settings.open": () => void openSettingsWindow(),
      "sidebar.toggle": toggleSidebar,
      "explorer.focus": toggleExplorerFocus,
      "view.zoomIn": zoomIn,
      "view.zoomOut": zoomOut,
      "view.zoomReset": zoomReset,
      "view.zenMode": () => setZenMode((v) => !v),
    }),
    [
      activeId,
      openCommandPalette,
      setNewEditorOpen,
      setZenMode,
      searchInlineRef,
      stepSwitcher,
      handleCloseTabOrPane,
      openNewTab,
      selectByIndex,
      splitActivePaneInActiveTab,
      focusNextPaneInTab,
      toggleSidebar,
      toggleExplorerFocus,
      zoomIn,
      zoomOut,
      zoomReset,
    ],
  );

  const shortcutsDisabled = useCallback((id: ShortcutId, e: KeyboardEvent) => {
    if (id === "terminal.clear") {
      const target =
        (e.target as HTMLElement | null) ?? document.activeElement;
      return !(target as HTMLElement | null)?.closest?.(".xterm");
    }
    if (id === "sidebar.toggle") {
      const target =
        (e.target as HTMLElement | null) ?? document.activeElement;
      const inTerminal = !!(target as HTMLElement | null)?.closest?.(".xterm");
      return inTerminal && !e.shiftKey;
    }
    return false;
  }, []);

  useGlobalShortcuts(shortcutHandlers, { isDisabled: shortcutsDisabled });

  useEffect(() => {
    const focusSearch = () => searchInlineRef.current?.focus();
    window.addEventListener("codev-search-focus", focusSearch);
    return () => window.removeEventListener("codev-search-focus", focusSearch);
  }, [searchInlineRef]);

  const activeDocumentCanReplace = canReplaceInTab(activeTab);

  const searchTarget = useMemo<SearchTarget>(() => {
    if (isTerminalTab && activeLeafId !== null && activeSearchAddon)
      return {
        kind: "terminal",
        addon: activeSearchAddon,
        focus: () => terminalRefs.current.get(activeLeafId)?.focus(),
      };
    if (isSearchableDocumentTab && activeEditorHandle)
      return {
        kind: "editor",
        handle: activeEditorHandle,
        focus: () => activeEditorHandle.focus(),
        canReplace: activeDocumentCanReplace,
      };
    return null;
  }, [
    isTerminalTab,
    isSearchableDocumentTab,
    activeLeafId,
    activeSearchAddon,
    activeEditorHandle,
    activeDocumentCanReplace,
    terminalRefs,
  ]);

  const commandPaletteItems = useMemo(
    () =>
      commandPaletteOpen
        ? createCommandItems({
            tabs,
            activeId,
            searchTarget,
            explorerRoot,
            home,
            openNewTab,
            openNewEditor: () => setNewEditorOpen(true),
            closeActiveTabOrPane: handleCloseTabOrPane,
            splitPaneRight: () => splitActivePaneInActiveTab("row"),
            splitPaneDown: () => splitActivePaneInActiveTab("col"),
            focusSearch: () => searchInlineRef.current?.focus(),
            focusExplorerSearch: () => explorerRef.current?.focusSearch(),
            toggleSidebar,
            openSettings: () => void openSettingsWindow(),
          })
        : [],
    [
      commandPaletteOpen,
      tabs,
      activeId,
      searchTarget,
      explorerRoot,
      home,
      openNewTab,
      setNewEditorOpen,
      searchInlineRef,
      explorerRef,
      handleCloseTabOrPane,
      splitActivePaneInActiveTab,
      toggleSidebar,
    ],
  );

  const openContentHit = useCallback(
    (path: string, line: number) => {
      const id = handleOpenFile(path, true);
      if (id == null) return;
      const h = editorRefs.current.get(id);
      if (h) h.gotoLine(line);
      else pendingEditorNavigation.current.set(id, { line, focus: true });
    },
    [editorRefs, handleOpenFile, pendingEditorNavigation],
  );

  const insertHistoryCommand = useMemo(
    () =>
      isTerminalTab && activeLeafId !== null
        ? (cmd: string) => {
            writeToSession(activeLeafId, cmd);
            terminalRefs.current.get(activeLeafId)?.focus();
          }
        : null,
    [isTerminalTab, activeLeafId, terminalRefs],
  );

  return {
    searchTarget,
    commandPaletteItems,
    openContentHit,
    insertHistoryCommand,
  };
}
