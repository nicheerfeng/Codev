import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type HTMLAttributes,
} from "react";
import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import BookOpen01Icon from "@hugeicons/core-free-icons/BookOpen01Icon";
import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon";
import Delete02Icon from "@hugeicons/core-free-icons/Delete02Icon";
import HelpCircleIcon from "@hugeicons/core-free-icons/HelpCircleIcon";
import PlusSignIcon from "@hugeicons/core-free-icons/PlusSignIcon";
import Search01Icon from "@hugeicons/core-free-icons/Search01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { copyToClipboard } from "@/shared/ui-primitives";
import {
  isActiveItem,
  isActiveProject,
  notepadToMarkdown,
  parsePastedTodoLines,
} from "./model";
import { NoteTrashView } from "./NoteTrashView";
import { notepadSync, useNotePad } from "./store";
import { NoteInput, ProjectBlock } from "./NoteProjectBlock";
import { TMP_PROJECT_ID } from "./types";
type ViewMode = "todo" | "markdown" | "trash";

function MarkdownModeIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="size-3"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="2.5" y="4.5" width="19" height="15" rx="2.5" />
      <path d="M6.5 15V9l3.25 3.5L13 9v6" />
      <path d="M16.5 9v6" />
      <path d="M14.5 13l2 2 2-2" />
    </svg>
  );
}

export function RemoteNotepad({ active }: { active: boolean }) {
  useEffect(notepadSync.subscribe, []);
  return (
    <div className="mx-auto flex h-full max-w-3xl flex-col p-3 sm:p-5">
      <NotepadPanel active={active} />
    </div>
  );
}

export function NotepadPanel({
  dragProps,
  active = true,
}: {
  dragProps?: HTMLAttributes<HTMLDivElement>;
  active?: boolean;
}) {
  const floating = Boolean(dragProps);
  const setOpen = useNotePad((s) => s.setPanelOpen);
  const ready = useNotePad((s) => s.ready);
  const saving = useNotePad((s) => s.saving);
  const error = useNotePad((s) => s.syncError);
  const readOnly = useNotePad((s) => s.readOnly);
  const [viewMode, setViewMode] = useState<ViewMode>("todo");
  const [draft, setDraft] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [markdownDraft, setMarkdownDraft] = useState("");
  const [markdownDirty, setMarkdownDirty] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const projects = useNotePad((state) => state.projects);
  const markdownBase = useRef(projects);
  const addInbox = useNotePad((state) => state.addInbox);
  const addManyToProject = useNotePad((state) => state.addManyToProject);
  const addProject = useNotePad((state) => state.addProject);
  const purgeItem = useNotePad((state) => state.purgeItem);
  const setAllCollapsed = useNotePad((state) => state.setAllCollapsed);
  const replaceFromMarkdown = useNotePad((state) => state.replaceFromMarkdown);

  /** 退出或切换编辑项时，自动彻底清理空白条目（不进入回收站）。 */
  const finishEditing = (nextId: string | null) => {
    if (editingId && editingId !== nextId) {
      const current = useNotePad
        .getState()
        .projects.flatMap((p) => p.items)
        .find((item) => item.id === editingId);
      if (current && !current.text.trim()) {
        purgeItem(current.id);
      }
    }
    setEditingId(nextId);
  };

  const activeProjects = useMemo(
    () => projects.filter(isActiveProject),
    [projects],
  );
  const stats = useMemo(() => {
    let pending = 0;
    let done = 0;
    let trash = projects.filter((p) => !isActiveProject(p)).length;
    for (const p of activeProjects) {
      for (const item of p.items) {
        if (!isActiveItem(item)) {
          trash += 1;
        } else if (item.done) {
          done += 1;
        } else {
          pending += 1;
        }
      }
    }
    return { pending, done, total: pending + done, trash };
  }, [activeProjects, projects]);

  const allCollapsed = useMemo(
    () =>
      activeProjects.length > 0 &&
      activeProjects.every((p) => p.collapsed === true),
    [activeProjects],
  );

  useEffect(() => {
    if (searchOpen) {
      searchInputRef.current?.focus({ preventScroll: true });
    }
  }, [searchOpen]);

  useEffect(() => {
    const onFocus = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      if (id) setEditingId(id);
    };
    window.addEventListener("codev-note-focus", onFocus);
    return () => window.removeEventListener("codev-note-focus", onFocus);
  }, []);

  useEffect(() => {
    if (!active) {
      if (markdownDirty) {
        replaceFromMarkdown(markdownDraft, markdownBase.current);
        setMarkdownDirty(false);
      }
      return;
    }
    if (!floating) return;
    const close = (event: PointerEvent) => {
      const target = event.target as Element;
      if (target.closest?.("[data-note-preview], [data-note-panel]")) return;
      finishEditing(null);
      if (viewMode === "markdown" && markdownDirty) {
        replaceFromMarkdown(markdownDraft, markdownBase.current);
        setMarkdownDirty(false);
      }
      if (!target.closest?.("[data-note-trigger]")) setOpen(false);
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        if (editingId) {
          finishEditing(null);
          return;
        }
        if (viewMode === "markdown" && markdownDirty) {
          replaceFromMarkdown(markdownDraft, markdownBase.current);
          setMarkdownDirty(false);
        }
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", onKey);
    };
  }, [
    active,
    floating,
    setOpen,
    editingId,
    viewMode,
    markdownDirty,
    markdownDraft,
    replaceFromMarkdown,
  ]);

  const switchMode = (nextMode: ViewMode) => {
    finishEditing(null);
    if (viewMode === "markdown" && markdownDirty && nextMode !== "markdown") {
      replaceFromMarkdown(markdownDraft, markdownBase.current);
      setMarkdownDirty(false);
    }
    if (nextMode === "markdown") {
      setMarkdownDraft(notepadToMarkdown({ projects }));
      setMarkdownDirty(false);
    }
    setViewMode(nextMode);
  };

  const submitInbox = (event?: FormEvent) => {
    event?.preventDefault();
    const text = draft.trim();
    if (!text) return;
    const parsed = parsePastedTodoLines(draft);
    if (parsed.length > 0) {
      addManyToProject(TMP_PROJECT_ID, parsed);
    } else {
      addInbox(text);
    }
    setDraft("");
  };

  useEffect(() => {
    if (viewMode === "markdown" && !markdownDirty) {
      markdownBase.current = projects;
      setMarkdownDraft(notepadToMarkdown({ projects }));
    }
  }, [projects, viewMode, markdownDirty]);

  if (error && !ready)
    return (
      <button type="button" onClick={notepadSync.reload}>
        {error} · 重试
      </button>
    );
  if (!ready)
    return <p className="text-xs text-muted-foreground">正在读取记事本…</p>;
  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onPointerDown={(e) => {
        if (
          !(e.target as Element).closest(
            "[data-note-item], textarea, input, button",
          )
        )
          finishEditing(null);
      }}
    >
      {error && (
        <button
          type="button"
          className="text-xs text-destructive"
          onClick={notepadSync.reload}
        >
          {error} · 重试
        </button>
      )}
      <div
        className={`flex shrink-0 flex-wrap items-center gap-1 border-b border-border/50 pb-1.5 ${floating ? "cursor-grab active:cursor-grabbing" : ""}`}
        {...dragProps}
      >
        <span className="truncate px-1 text-[11.5px] font-semibold">
          记事本
        </span>
        <span
          className="rounded bg-muted/80 px-1.5 py-0.5 text-[10px] tabular-nums text-muted-foreground"
          title={`待办 ${stats.pending} · 已完成 ${stats.done} · 总计 ${stats.total}`}
        >
          待办 {stats.pending} / {stats.total}
        </span>
        {readOnly && (
          <span className="text-xs text-muted-foreground">只读</span>
        )}
        <div className="min-w-0 flex-1" />

        <Button
          type="button"
          variant={viewMode === "markdown" ? "secondary" : "ghost"}
          size="icon-xs"
          className="size-5"
          aria-label={
            viewMode === "todo" ? "切换到 Markdown 源码视图" : "切换到阅读视图"
          }
          title={
            viewMode === "todo"
              ? "切换到 Markdown 源码视图"
              : viewMode === "markdown"
                ? "切回阅读视图（自动同步）"
                : "返回阅读视图"
          }
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => switchMode(viewMode === "todo" ? "markdown" : "todo")}
        >
          {viewMode === "todo" ? (
            <MarkdownModeIcon />
          ) : (
            <HugeiconsIcon icon={BookOpen01Icon} size={11} />
          )}
        </Button>
        <Button
          type="button"
          variant={viewMode === "trash" ? "secondary" : "ghost"}
          size="icon-xs"
          className="size-5"
          aria-label="回收站与导入导出"
          title="回收站与导入导出"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => switchMode(viewMode === "trash" ? "todo" : "trash")}
        >
          <HugeiconsIcon icon={Delete02Icon} size={11} />
        </Button>

        {viewMode === "todo" ? (
          <>
            <Button
              type="button"
              variant={searchOpen ? "secondary" : "ghost"}
              size="icon-xs"
              className="size-5"
              aria-label="搜索待办"
              title="搜索待办"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => {
                setSearchOpen((v) => {
                  if (v) setSearchQuery("");
                  return !v;
                });
              }}
            >
              <HugeiconsIcon icon={Search01Icon} size={11} />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="size-5"
              disabled={readOnly}
              aria-label={allCollapsed ? "全部展开" : "全部折叠"}
              title={allCollapsed ? "全部展开" : "全部折叠"}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => setAllCollapsed(!allCollapsed)}
            >
              <HugeiconsIcon
                icon={allCollapsed ? ArrowRight01Icon : ArrowDown01Icon}
                size={11}
              />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="size-5"
              disabled={readOnly}
              aria-label="新增分组"
              title="新增分组"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => addProject("新分组")}
            >
              <HugeiconsIcon icon={PlusSignIcon} size={11} />
            </Button>
          </>
        ) : null}

        <Tooltip delayDuration={200}>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="size-5"
              aria-label="使用说明"
              onPointerDown={(event) => event.stopPropagation()}
            >
              <HugeiconsIcon icon={HelpCircleIcon} size={11} />
            </Button>
          </TooltipTrigger>
          <TooltipContent
            side="bottom"
            align="end"
            className="z-[45] max-w-64 rounded-md border border-border bg-popover px-2.5 py-1.5 text-[11px] leading-relaxed text-popover-foreground shadow-md"
          >
            Enter 确认并退出编辑 · Ctrl+Enter 确认并新建下一条 · Shift+Enter
            条内换行 · Esc / 点击空白退出（空条自动清理）
          </TooltipContent>
        </Tooltip>
      </div>

      <fieldset
        disabled={readOnly}
        className="flex min-h-0 min-w-0 flex-1 flex-col"
      >
        {viewMode === "todo" ? (
          <>
            {searchOpen ? (
              <div
                data-glass-input=""
                className="mt-1.5 flex shrink-0 items-center gap-1 rounded border border-border/70 bg-background/40 px-1.5 py-0.5"
              >
                <HugeiconsIcon
                  icon={Search01Icon}
                  size={11}
                  className="shrink-0 text-muted-foreground"
                />
                <input
                  ref={searchInputRef}
                  value={searchQuery}
                  placeholder="筛选分组、待办或 #标签…"
                  className="h-5 min-w-0 flex-1 bg-transparent text-[11px] outline-none placeholder:text-muted-foreground/70"
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                {searchQuery ? (
                  <button
                    type="button"
                    className="text-muted-foreground hover:text-foreground"
                    onClick={() => setSearchQuery("")}
                  >
                    <HugeiconsIcon icon={Cancel01Icon} size={10} />
                  </button>
                ) : null}
              </div>
            ) : null}

            <div
              className="reader-scrollbar mt-1 min-h-0 flex-1 overflow-auto pr-0.5"
              data-note-projects=""
            >
              {activeProjects.map((project, index) => (
                <ProjectBlock
                  key={project.id}
                  project={project}
                  index={index}
                  searchQuery={searchQuery}
                  editingId={editingId}
                  onEdit={setEditingId}
                  onFinishEdit={finishEditing}
                />
              ))}
            </div>

            <form
              className="mt-1.5 shrink-0 border-t border-border/60 pt-1.5"
              onSubmit={submitInbox}
            >
              <div className="flex min-h-[24px] items-center rounded bg-background/35 px-1.5 py-0.5">
                <NoteInput
                  singleLine
                  maxHeight={88}
                  value={draft}
                  placeholder="速记到 tmp…"
                  onChange={setDraft}
                  onConfirm={() => submitInbox()}
                  onMultiPaste={(entries) => {
                    addManyToProject(TMP_PROJECT_ID, entries);
                    setDraft("");
                    toast.success(`已添加 ${entries.length} 条待办到 tmp`);
                  }}
                />
              </div>
            </form>
          </>
        ) : viewMode === "markdown" ? (
          <div className="mt-1.5 flex min-h-0 flex-1 flex-col gap-1.5">
            <textarea
              data-slot="textarea"
              data-note-markdown=""
              value={markdownDraft}
              spellCheck={false}
              placeholder={"## 分组名\n- [ ] 待办事项\n- [x] 已完成事项"}
              className="reader-scrollbar min-h-0 flex-1 resize-none rounded border border-border/70 bg-background/50 p-2 font-mono text-[11.5px] leading-relaxed outline-none"
              onChange={(e) => {
                setMarkdownDraft(e.target.value);
                setMarkdownDirty(true);
              }}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
                  e.preventDefault();
                  replaceFromMarkdown(markdownDraft, markdownBase.current);
                  setMarkdownDirty(false);
                }
              }}
            />
            <div className="flex shrink-0 items-center justify-between gap-1.5">
              <span className="text-[10px] text-muted-foreground">
                {markdownDirty
                  ? "未保存（切回视图自动同步）"
                  : error
                    ? "未同步"
                    : saving
                      ? "保存中…"
                      : "已同步"}
              </span>
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  className="h-6 px-2 text-[10.5px]"
                  onClick={() => {
                    void copyToClipboard(markdownDraft);
                  }}
                >
                  复制 MD
                </Button>
                <Button
                  type="button"
                  variant="default"
                  size="xs"
                  className="h-6 px-2 text-[10.5px]"
                  onClick={() => {
                    replaceFromMarkdown(markdownDraft, markdownBase.current);
                    setMarkdownDirty(false);
                    setViewMode("todo");
                  }}
                >
                  应用并切回
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <div className="mt-1.5 flex min-h-0 flex-1 flex-col">
            <NoteTrashView />
          </div>
        )}
      </fieldset>
    </div>
  );
}
