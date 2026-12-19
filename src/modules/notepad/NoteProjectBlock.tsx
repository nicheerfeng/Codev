import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon";
import DragDropVerticalIcon from "@hugeicons/core-free-icons/DragDropVerticalIcon";
import PlusSignIcon from "@hugeicons/core-free-icons/PlusSignIcon";
import { HugeiconsIcon } from "@hugeicons/react";
import { toast } from "sonner";
import { useNotePad } from "./store";
import Copy01Icon from "@hugeicons/core-free-icons/Copy01Icon";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { copyToClipboard } from "@/shared/ui-primitives";
import { NoteInlineMarkdown } from "./NoteInlineMarkdown";
import { useNoteItemReorder, useNoteReorder } from "./useNoteReorder";
import { isActiveItem, parsePastedTodoLines } from "./model";
import type { NoteItem, NoteListId, NoteProject } from "./types";
const NOTE_LINE = 22;
const NOTE_MAX_INPUT = 180;

function growTextarea(
  node: HTMLTextAreaElement,
  min = NOTE_LINE,
  max = NOTE_MAX_INPUT,
) {
  node.style.height = `${min}px`;
  node.style.overflowY = "hidden";
  const next = node.value ? node.scrollHeight : min;
  node.style.height = `${Math.min(max, Math.max(min, next))}px`;
  node.style.overflowY = next > max ? "auto" : "hidden";
}

function insertLineBreak(node: HTMLTextAreaElement) {
  const start = node.selectionStart;
  const end = node.selectionEnd;
  const next = `${node.value.slice(0, start)}\n${node.value.slice(end)}`;
  const caret = start + 1;
  node.value = next;
  node.setSelectionRange(caret, caret);
  growTextarea(node);
  return next;
}

export function NoteInput({
  value,
  onChange,
  onConfirm,
  onConfirmAndNext,
  onCancel,
  onMultiPaste,
  placeholder,
  inputRef,
  singleLine = false,
  maxHeight,
}: {
  value: string;
  onChange: (value: string) => void;
  onConfirm: () => void;
  onConfirmAndNext?: () => void;
  onCancel?: () => void;
  onMultiPaste?: (entries: Array<{ text: string; done: boolean }>) => void;
  placeholder?: string;
  inputRef?: React.RefObject<HTMLTextAreaElement | null>;
  singleLine?: boolean;
  maxHeight?: number;
}) {
  const local = useRef<HTMLTextAreaElement>(null);
  const maxBoxHeight = maxHeight ?? (singleLine ? NOTE_LINE : NOTE_MAX_INPUT);
  const setRef = (node: HTMLTextAreaElement | null) => {
    local.current = node;
    if (inputRef) inputRef.current = node;
  };
  useLayoutEffect(() => {
    if (local.current) {
      growTextarea(local.current, NOTE_LINE, maxBoxHeight);
    }
  }, [value, maxBoxHeight]);
  useLayoutEffect(() => {
    const node = local.current;
    if (!node) return;
    let width = node.clientWidth;
    const observer = new ResizeObserver(() => {
      if (node.clientWidth === width) return;
      width = node.clientWidth;
      growTextarea(node, NOTE_LINE, maxBoxHeight);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [maxBoxHeight]);

  const onPaste = (event: ReactClipboardEvent<HTMLTextAreaElement>) => {
    if (!onMultiPaste) return;
    const raw = event.clipboardData.getData("text");
    if (!raw.includes("\n")) return;
    const parsed = parsePastedTodoLines(raw);
    if (parsed.length <= 1) return;
    event.preventDefault();
    onMultiPaste(parsed);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      if (onCancel) onCancel();
      else event.currentTarget.blur();
      return;
    }
    if (event.key !== "Enter") return;
    event.preventDefault();
    if (event.shiftKey && !singleLine) {
      onChange(insertLineBreak(event.currentTarget));
      return;
    }
    if ((event.ctrlKey || event.metaKey) && onConfirmAndNext) {
      onConfirmAndNext();
      return;
    }
    onConfirm();
  };

  return (
    <textarea
      ref={setRef}
      value={value}
      rows={1}
      aria-label={placeholder ?? "待办内容"}
      placeholder={placeholder}
      className="reader-scrollbar block h-[22px] min-h-[22px] w-full resize-none overflow-hidden bg-transparent p-0 pr-1 text-[11.5px] leading-[22px] outline-none [overflow-wrap:anywhere] placeholder:text-muted-foreground/70"
      onChange={(event) => onChange(event.target.value)}
      onPaste={onPaste}
      onKeyDown={onKeyDown}
    />
  );
}

function NoteRow({
  item,
  listId,
  editing,
  onEdit,
  onFinishEdit,
}: {
  item: NoteItem;
  listId: NoteListId;
  editing: boolean;
  onEdit: (id: string | null) => void;
  onFinishEdit: (nextId: string | null) => void;
}) {
  const moveNoteItemById = useNotePad((state) => state.moveNoteItemById);
  const handle = useNoteItemReorder(listId, moveNoteItemById);
  const setItemText = useNotePad((state) => state.setItemText);
  const toggleItem = useNotePad((state) => state.toggleItem);
  const removeItem = useNotePad((state) => state.removeItem);
  const purgeItem = useNotePad((state) => state.purgeItem);
  const restoreItem = useNotePad((state) => state.restoreItem);
  const insertAfter = useNotePad((state) => state.insertAfter);
  const input = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (editing && input.current) {
      const node = input.current;
      node.focus({ preventScroll: true });
      const end = node.value.length;
      node.setSelectionRange(end, end);
    }
  }, [editing]);

  const softDelete = () => {
    const label = item.text.split("\n")[0]?.trim();
    if (!label) {
      purgeItem(item.id);
      if (editing) onEdit(null);
      return;
    }
    removeItem(item.id);
    if (editing) onEdit(null);
    toast.info(`已移入回收站：${label.slice(0, 24)}`, {
      action: {
        label: "撤销",
        onClick: () => restoreItem(item.id),
      },
    });
  };

  const hasLongContent =
    item.text.includes("\n") || item.text.trim().length > 34;

  return (
    <div
      data-note-item=""
      data-note-item-id={item.id}
      className={`group flex min-w-0 items-start gap-1 rounded-sm px-1 py-1 hover:bg-muted/45 ${
        editing ? "bg-muted/35" : ""
      }`}
    >
      <button
        type="button"
        aria-label="拖拽排序"
        title="拖拽排序（支持跨组）"
        className="mt-0.5 flex size-4 shrink-0 touch-none cursor-grab items-center justify-center text-muted-foreground/55 opacity-0 [@media(hover:none)]:opacity-100 hover:text-foreground group-hover:opacity-100"
        {...handle(item.id)}
      >
        <HugeiconsIcon icon={DragDropVerticalIcon} size={11} />
      </button>
      <button
        type="button"
        aria-label={item.done ? "标记未完成" : "标记完成"}
        className={`mt-[3px] flex size-3.5 shrink-0 items-center justify-center rounded-[3px] border transition-colors ${
          item.done
            ? "border-sky-500/70 bg-sky-500/20"
            : "border-muted-foreground/45 hover:border-foreground/70"
        }`}
        onClick={() => toggleItem(item.id)}
      >
        {item.done && (
          <span className="block size-1.5 rounded-[1px] bg-sky-400" />
        )}
      </button>
      {editing ? (
        <div className="min-w-0 flex-1 rounded border border-border/80 bg-background/50 px-1.5 py-0.5">
          <NoteInput
            value={item.text}
            inputRef={input}
            placeholder="Enter 保存退出 · Ctrl+Enter 保存并新建下一条"
            onChange={(text) => setItemText(item.id, text)}
            onConfirm={() => onFinishEdit(null)}
            onConfirmAndNext={() => {
              if (!item.text.trim()) {
                purgeItem(item.id);
                onEdit(null);
                return;
              }
              onEdit(insertAfter(item.id));
            }}
            onCancel={() => onFinishEdit(null)}
          />
        </div>
      ) : hasLongContent ? (
        <Tooltip delayDuration={260}>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label="编辑待办内容"
              className="min-w-0 flex-1 cursor-text text-left"
              onClick={() => onFinishEdit(item.id)}
            >
              <NoteInlineMarkdown text={item.text} done={item.done} clamp />
            </button>
          </TooltipTrigger>
          <TooltipContent
            data-note-preview=""
            side="left"
            align="start"
            sideOffset={8}
            className="reader-scrollbar z-[45] max-h-64 max-w-80 overflow-auto rounded-md border border-border bg-popover px-2.5 py-2 text-popover-foreground shadow-lg"
          >
            <NoteInlineMarkdown text={item.text} done={item.done} />
          </TooltipContent>
        </Tooltip>
      ) : (
        <button
          type="button"
          aria-label="编辑待办内容"
          className="min-w-0 flex-1 cursor-text text-left"
          onClick={() => onFinishEdit(item.id)}
        >
          <NoteInlineMarkdown text={item.text} done={item.done} clamp />
        </button>
      )}
      <button
        type="button"
        aria-label="复制文本"
        title="复制文本"
        className="mt-0.5 flex size-4 shrink-0 items-center justify-center text-muted-foreground opacity-0 [@media(hover:none)]:opacity-100 hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100"
        onClick={() => void copyToClipboard(item.text)}
      >
        <HugeiconsIcon icon={Copy01Icon} size={11} />
      </button>
      <button
        type="button"
        aria-label="软删除待办"
        title="移入回收站"
        className="mt-0.5 flex size-4 shrink-0 items-center justify-center text-muted-foreground opacity-0 [@media(hover:none)]:opacity-100 hover:text-destructive group-hover:opacity-100"
        onClick={softDelete}
      >
        <HugeiconsIcon icon={Cancel01Icon} size={11} />
      </button>
    </div>
  );
}

export function ProjectBlock({
  project,
  index,
  searchQuery,
  editingId,
  onEdit,
  onFinishEdit,
}: {
  project: NoteProject;
  index: number;
  searchQuery: string;
  editingId: string | null;
  onEdit: (id: string | null) => void;
  onFinishEdit: (nextId: string | null) => void;
}) {
  const reorderProject = useNotePad((state) => state.reorderProject);
  const handle = useNoteReorder(reorderProject);
  const addProjectItem = useNotePad((state) => state.addProjectItem);
  const renameProject = useNotePad((state) => state.renameProject);
  const removeProject = useNotePad((state) => state.removeProject);
  const restoreProject = useNotePad((state) => state.restoreProject);
  const toggleProjectCollapsed = useNotePad(
    (state) => state.toggleProjectCollapsed,
  );
  const toggleDoneCollapsed = useNotePad((state) => state.toggleDoneCollapsed);

  const [draft, setDraft] = useState(project.name);
  useEffect(() => setDraft(project.name), [project.name]);

  const activeItems = useMemo(
    () => project.items.filter(isActiveItem),
    [project.items],
  );
  const query = searchQuery.trim().toLowerCase();
  const filteredItems = useMemo(() => {
    if (!query) return activeItems;
    if (project.name.toLowerCase().includes(query)) return activeItems;
    return activeItems.filter((item) =>
      item.text.toLowerCase().includes(query),
    );
  }, [activeItems, project.name, query]);

  const pendingItems = useMemo(
    () => filteredItems.filter((item) => !item.done),
    [filteredItems],
  );
  const doneItems = useMemo(
    () => filteredItems.filter((item) => item.done),
    [filteredItems],
  );

  const totalCount = activeItems.length;
  const pendingCount = activeItems.filter((i) => !i.done).length;
  const doneCount = totalCount - pendingCount;
  const ratio = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 0;

  if (
    query &&
    filteredItems.length === 0 &&
    !project.name.toLowerCase().includes(query)
  ) {
    return null;
  }

  const isCollapsed = !query && project.collapsed === true;
  const isDoneCollapsed = !query && project.doneCollapsed !== false;

  const commit = () => {
    const title = draft.trim();
    if (title) renameProject(project.id, title);
    else setDraft(project.name);
  };

  return (
    <section
      data-note-project=""
      className="border-b border-border/40 py-1 last:border-b-0"
    >
      <div className="group flex h-7 items-center gap-1 px-0.5">
        <button
          type="button"
          aria-label="拖拽项目"
          title="拖拽排序分组"
          className="flex size-4 shrink-0 touch-none cursor-grab items-center justify-center text-muted-foreground/60 hover:text-foreground"
          {...handle(index)}
        >
          <HugeiconsIcon icon={DragDropVerticalIcon} size={11} />
        </button>
        <button
          type="button"
          aria-label={isCollapsed ? "展开分组" : "折叠分组"}
          className="flex size-4 shrink-0 items-center justify-center text-muted-foreground hover:text-foreground"
          onClick={() => toggleProjectCollapsed(project.id)}
        >
          <HugeiconsIcon
            icon={isCollapsed ? ArrowRight01Icon : ArrowDown01Icon}
            size={11}
          />
        </button>
        {project.locked ? (
          <button
            type="button"
            className="h-6 min-w-0 flex-1 truncate text-left text-[11.5px] font-semibold leading-6 text-foreground/90"
            onClick={() => toggleProjectCollapsed(project.id)}
          >
            {project.name}
          </button>
        ) : (
          <input
            value={draft}
            aria-label="项目名"
            className="h-6 min-w-0 flex-1 bg-transparent text-[11.5px] font-semibold text-foreground/90 outline-none"
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                event.currentTarget.blur();
              }
              if (event.key === "Escape") {
                setDraft(project.name);
                event.currentTarget.blur();
              }
            }}
          />
        )}
        <div
          className="flex shrink-0 items-center gap-1.5 text-[10px] text-muted-foreground"
          title={`未完成 ${pendingCount} · 已完成 ${doneCount} · 共 ${totalCount}`}
        >
          {totalCount > 0 ? (
            <>
              <span className="tabular-nums">
                {pendingCount}/{totalCount}
              </span>
              <span className="h-1 w-8 overflow-hidden rounded-full bg-muted">
                <span
                  className="block h-full rounded-full bg-sky-500/75 transition-all"
                  style={{ width: `${ratio}%` }}
                />
              </span>
            </>
          ) : (
            <span className="opacity-50">0</span>
          )}
        </div>
        <button
          type="button"
          aria-label="新增项目待办"
          title="在此分组新增待办"
          className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted/60 hover:text-foreground"
          onClick={() => onFinishEdit(addProjectItem(project.id))}
        >
          <HugeiconsIcon icon={PlusSignIcon} size={11} />
        </button>
        {project.locked ? (
          <span className="size-5 shrink-0" aria-hidden="true" />
        ) : (
          <button
            type="button"
            aria-label="软删除项目"
            title="移入回收站"
            className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 [@media(hover:none)]:opacity-100 hover:bg-muted/60 hover:text-destructive group-hover:opacity-100"
            onClick={() => {
              removeProject(project.id);
              toast.info(`已将分组「${project.name}」移入回收站`, {
                action: {
                  label: "撤销",
                  onClick: () => restoreProject(project.id),
                },
              });
            }}
          >
            <HugeiconsIcon icon={Cancel01Icon} size={11} />
          </button>
        )}
      </div>

      {!isCollapsed ? (
        <div data-note-list={project.id} className="pl-3.5">
          {pendingItems.map((item) => (
            <NoteRow
              key={item.id}
              item={item}
              listId={project.id}
              editing={editingId === item.id}
              onEdit={onEdit}
              onFinishEdit={onFinishEdit}
            />
          ))}
          {doneItems.length > 0 ? (
            <div className="mt-0.5">
              <button
                type="button"
                className="flex h-6 w-full items-center gap-1 rounded px-1 text-[10.5px] text-muted-foreground hover:bg-muted/40 hover:text-foreground"
                onClick={() => toggleDoneCollapsed(project.id)}
              >
                <HugeiconsIcon
                  icon={isDoneCollapsed ? ArrowRight01Icon : ArrowDown01Icon}
                  size={10}
                />
                <span>已完成（{doneItems.length}）</span>
              </button>
              {!isDoneCollapsed ? (
                <div className="pl-1 opacity-85">
                  {doneItems.map((item) => (
                    <NoteRow
                      key={item.id}
                      item={item}
                      listId={project.id}
                      editing={editingId === item.id}
                      onEdit={onEdit}
                      onFinishEdit={onFinishEdit}
                    />
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
