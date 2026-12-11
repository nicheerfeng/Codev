import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { cn } from "@/lib/utils";
import { EditorStack, type EditorPaneHandle } from "@/modules/editor";
import { MarkdownStack } from "@/modules/markdown";
import { HtmlStack } from "@/modules/html";
import { WebStack } from "@/modules/web";
import type { OpenVcsDiffInput } from "@/modules/vcs/VcsPanel";
import { ReaderContextMenu } from "@/modules/editor/ReaderContextMenu";
import { TabBar } from "@/modules/tabs";
import type { Tab } from "@/modules/tabs";
import { lazy, Suspense, useCallback, useRef } from "react";

const VcsDiffView = lazy(() =>
  import("@/modules/vcs/VcsDiffView").then((m) => ({
    default: m.VcsDiffView,
  })),
);
const VcsHistoryView = lazy(() =>
  import("@/modules/vcs/VcsHistoryView").then((m) => ({
    default: m.VcsHistoryView,
  })),
);

type EditorGroupId = "primary" | "secondary";

type EditorGroupProps = {
  groupId: EditorGroupId;
  tabs: Tab[];
  activeId: number;
  workspaceRoots: string[];
  labelScopeTabs: Tab[];
  onSelect: (id: number) => void;
  onClose: (id: number) => void;
  onCloseTabsToLeft: (groupIds: number[], id: number) => void;
  onCloseTabsToRight: (groupIds: number[], id: number) => void;
  onCloseAllTabs: (groupIds: number[], id: number) => void;
  onPin: (id: number) => void;
  onRename: (id: number, title: string) => void;
  onReorder: (fromId: number, toGapIndex: number) => void;
  onOverrideLanguage: (id: number, lang: string | null) => void;
  onMoveToGroup: (id: number, group: EditorGroupId) => void;
  registerEditorHandle: (
    id: number,
    handle: EditorPaneHandle | null,
    owner: "editor" | "markdown" | "html",
  ) => void;
  onDirtyChange: (id: number, dirty: boolean) => void;
  onSetMarkdownView: (id: number, mode: "rendered" | "raw") => void;
  onSetHtmlView: (id: number, mode: "rendered" | "raw") => void;
  onNavigateWebTab: (id: number, url: string) => void;
  onFocusSearch: () => void;
  onFocusEditor: (id: number) => void;
  onOpenGitDiff?: (input: OpenVcsDiffInput) => void;
};

/** 渲染一个拥有独立标签栏和阅览器堆栈的编辑器组。 */
function EditorGroup({
  groupId,
  tabs,
  activeId,
  workspaceRoots,
  labelScopeTabs,
  onSelect,
  onClose,
  onCloseTabsToLeft,
  onCloseTabsToRight,
  onCloseAllTabs,
  onPin,
  onRename,
  onReorder,
  onOverrideLanguage,
  onMoveToGroup,
  registerEditorHandle,
  onDirtyChange,
  onSetMarkdownView,
  onSetHtmlView,
  onNavigateWebTab,
  onFocusSearch,
  onFocusEditor,
  onOpenGitDiff,
}: EditorGroupProps) {
  const activeTab = tabs.find((tab) => tab.id === activeId);
  const showEditorStack =
    activeTab?.kind === "editor" ||
    ((activeTab?.kind === "markdown" || activeTab?.kind === "html") &&
      activeTab.viewMode === "raw");
  const showMarkdownStack =
    activeTab?.kind === "markdown" && activeTab.viewMode === "rendered";
  const showHtmlStack =
    activeTab?.kind === "html" && activeTab.viewMode === "rendered";
  const showWebStack = activeTab?.kind === "web";
  const showGitDiff = activeTab?.kind === "git-diff";
  const showGitHistory = activeTab?.kind === "git-history";
  const htmlHandles = useRef(new Map<number, EditorPaneHandle>());
  const registerGroupHandle = useCallback(
    (
      id: number,
      handle: EditorPaneHandle | null,
      owner: "editor" | "markdown" | "html",
    ) => {
      registerEditorHandle(id, handle, owner);
      if (owner === "html") {
        if (handle) htmlHandles.current.set(id, handle);
        else htmlHandles.current.delete(id);
      }
    },
    [registerEditorHandle],
  );

  return (
    <div
      data-editor-group={groupId}
      className="flex h-full min-h-0 min-w-0 flex-col"
    >
      {tabs.length > 0 && (
        <div className="flex h-8 min-w-0 shrink-0 items-center border-b border-border/60 px-2">
          <TabBar
            tabs={tabs}
            activeId={activeId}
            onSelect={onSelect}
            onClose={onClose}
            onCloseTabsToLeft={(id) =>
              onCloseTabsToLeft(
                tabs.map((tab) => tab.id),
                id,
              )
            }
            onCloseTabsToRight={(id) =>
              onCloseTabsToRight(
                tabs.map((tab) => tab.id),
                id,
              )
            }
            onCloseAllTabs={(id) =>
              onCloseAllTabs(
                tabs.map((tab) => tab.id),
                id,
              )
            }
            onPin={onPin}
            onRename={onRename}
            onReorder={onReorder}
            onOverrideLanguage={onOverrideLanguage}
            workspaceRoots={workspaceRoots}
            labelScopeTabs={labelScopeTabs}
            groupId={groupId}
            onMoveToGroup={onMoveToGroup}
          />
        </div>
      )}
      <ReaderContextMenu
        onRefreshHtml={() => htmlHandles.current.get(activeId)?.reload()}
      >
        <div
          className="absolute inset-0"
          onFocusCapture={() => {
            if (activeTab) onFocusEditor(activeTab.id);
          }}
        >
          <div
            className={cn(
              "absolute inset-0",
              showEditorStack ? "pointer-events-auto" : "pointer-events-none",
            )}
          >
            <EditorStack
              tabs={tabs}
              activeId={activeId}
              registerHandle={registerEditorHandle}
              onDirtyChange={onDirtyChange}
              onSetMarkdownView={onSetMarkdownView}
              onSetHtmlView={onSetHtmlView}
            />
          </div>
          <div
            className={cn(
              "absolute inset-0",
              showHtmlStack ? "pointer-events-auto" : "pointer-events-none",
            )}
          >
            <HtmlStack
              tabs={tabs}
              activeId={activeId}
              registerHandle={registerGroupHandle}
              onSetHtmlView={onSetHtmlView}
              onFocusSearch={onFocusSearch}
            />
          </div>
          <div
            className={cn(
              "absolute inset-0",
              showMarkdownStack ? "pointer-events-auto" : "pointer-events-none",
            )}
          >
            <MarkdownStack
              tabs={tabs}
              activeId={activeId}
              registerHandle={registerEditorHandle}
              onSetMarkdownView={onSetMarkdownView}
            />
          </div>
          <div
            className={cn(
              "absolute inset-0",
              showWebStack ? "pointer-events-auto" : "pointer-events-none",
            )}
          >
            <WebStack
              tabs={tabs}
              activeId={activeId}
              onNavigateWebTab={onNavigateWebTab}
            />
          </div>
          {showGitHistory && activeTab?.kind === "git-history" && (
            <div className="absolute inset-0">
              <Suspense fallback={null}>
                <VcsHistoryView
                  repoRoot={activeTab.repoRoot}
                  initialCommits={activeTab.commits}
                  onOpenDiff={onOpenGitDiff}
                />
              </Suspense>
            </div>
          )}
          {showGitDiff && activeTab?.kind === "git-diff" && (
            <div className="absolute inset-0">
              <Suspense fallback={null}>
                <VcsDiffView
                  key={activeTab.id}
                  repoRoot={activeTab.repoRoot}
                  path={activeTab.path}
                  diff={activeTab.diff}
                  staged={activeTab.staged}
                  conflict={activeTab.conflict}
                  commitHash={activeTab.commitHash}
                />
              </Suspense>
            </div>
          )}
        </div>
      </ReaderContextMenu>
    </div>
  );
}

type Props = {
  primaryTabs: Tab[];
  primaryActiveId: number;
  secondaryTabs: Tab[];
  secondaryActiveId: number;
  workspaceRoots: string[];
  onSelectPrimary: (id: number) => void;
  onSelectSecondary: (id: number) => void;
  onClose: (id: number) => void;
  onCloseTabsToLeft: (groupIds: number[], id: number) => void;
  onCloseTabsToRight: (groupIds: number[], id: number) => void;
  onCloseAllTabs: (groupIds: number[], id: number) => void;
  onPin: (id: number) => void;
  onRename: (id: number, title: string) => void;
  onReorderPrimary: (fromId: number, toGapIndex: number) => void;
  onReorderSecondary: (fromId: number, toGapIndex: number) => void;
  onOverrideLanguage: (id: number, lang: string | null) => void;
  onMoveToGroup: (id: number, group: EditorGroupId) => void;
  registerEditorHandle: (
    id: number,
    handle: EditorPaneHandle | null,
    owner: "editor" | "markdown" | "html",
  ) => void;
  onDirtyChange: (id: number, dirty: boolean) => void;
  onSetMarkdownView: (id: number, mode: "rendered" | "raw") => void;
  onSetHtmlView: (id: number, mode: "rendered" | "raw") => void;
  onNavigateWebTab: (id: number, url: string) => void;
  onFocusSearch: () => void;
  onFocusEditor: (id: number) => void;
  onOpenGitDiff?: (input: OpenVcsDiffInput) => void;
};

/** 在中央区域渲染单栏或固定双栏的编辑器布局。 */
export function EditorCompareView({
  primaryTabs,
  primaryActiveId,
  secondaryTabs,
  secondaryActiveId,
  workspaceRoots,
  onSelectPrimary,
  onSelectSecondary,
  onClose,
  onCloseTabsToLeft,
  onCloseTabsToRight,
  onCloseAllTabs,
  onPin,
  onRename,
  onReorderPrimary,
  onReorderSecondary,
  onOverrideLanguage,
  onMoveToGroup,
  registerEditorHandle,
  onDirtyChange,
  onSetMarkdownView,
  onSetHtmlView,
  onNavigateWebTab,
  onFocusSearch,
  onFocusEditor,
  onOpenGitDiff,
}: Props) {
  const labelScopeTabs = [...primaryTabs, ...secondaryTabs];
  const primary = (
    <EditorGroup
      groupId="primary"
      tabs={primaryTabs}
      activeId={primaryActiveId}
      workspaceRoots={workspaceRoots}
      labelScopeTabs={labelScopeTabs}
      onSelect={onSelectPrimary}
      onClose={onClose}
      onCloseTabsToLeft={onCloseTabsToLeft}
      onCloseTabsToRight={onCloseTabsToRight}
      onCloseAllTabs={onCloseAllTabs}
      onPin={onPin}
      onRename={onRename}
      onReorder={onReorderPrimary}
      onOverrideLanguage={onOverrideLanguage}
      onMoveToGroup={onMoveToGroup}
      registerEditorHandle={registerEditorHandle}
      onDirtyChange={onDirtyChange}
      onSetMarkdownView={onSetMarkdownView}
      onSetHtmlView={onSetHtmlView}
      onNavigateWebTab={onNavigateWebTab}
      onFocusSearch={onFocusSearch}
      onFocusEditor={onFocusEditor}
      onOpenGitDiff={onOpenGitDiff}
    />
  );

  const secondary = (
    <EditorGroup
      groupId="secondary"
      tabs={secondaryTabs}
      activeId={secondaryActiveId}
      workspaceRoots={workspaceRoots}
      labelScopeTabs={labelScopeTabs}
      onSelect={onSelectSecondary}
      onClose={onClose}
      onCloseTabsToLeft={onCloseTabsToLeft}
      onCloseTabsToRight={onCloseTabsToRight}
      onCloseAllTabs={onCloseAllTabs}
      onPin={onPin}
      onRename={onRename}
      onReorder={onReorderSecondary}
      onOverrideLanguage={onOverrideLanguage}
      onMoveToGroup={onMoveToGroup}
      registerEditorHandle={registerEditorHandle}
      onDirtyChange={onDirtyChange}
      onSetMarkdownView={onSetMarkdownView}
      onSetHtmlView={onSetHtmlView}
      onNavigateWebTab={onNavigateWebTab}
      onFocusSearch={onFocusSearch}
      onFocusEditor={onFocusEditor}
      onOpenGitDiff={onOpenGitDiff}
    />
  );

  if (primaryTabs.length === 0) return secondary;
  if (secondaryTabs.length === 0) return primary;

  return (
    <ResizablePanelGroup
      orientation="horizontal"
      className="h-full min-h-0 min-w-0 flex-1"
    >
      <ResizablePanel id="editor-left" minSize="30%">
        {primary}
      </ResizablePanel>
      <ResizableHandle withHandle />
      <ResizablePanel id="editor-right" defaultSize="50%" minSize="30%">
        {secondary}
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}
