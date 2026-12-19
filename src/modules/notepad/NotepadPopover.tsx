import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import CheckListIcon from "@hugeicons/core-free-icons/CheckListIcon";
import { HugeiconsIcon } from "@hugeicons/react";
import { uiState } from "@/lib/uiState";
import { useOverlayLock } from "@/shared/overlay-lock";
import { isActiveItem, isActiveProject } from "./model";
import type { NoteProject } from "./types";
import { NotepadPanel } from "./NotepadPanel";
import { useNotePad, notepadSync } from "./store";
const BUBBLE = 28;
const POSITION_KEY = "codev.notepad.bubble";
const PANEL_KEY = "codev.notepad.panel";
const MIN_PANEL_WIDTH = 300;
const MIN_PANEL_HEIGHT = 240;
type PanelBox = { x: number; y: number; w: number; h: number };
type Edge = "n" | "s" | "e" | "w";
function readBubble() {
  try {
    const saved = JSON.parse(uiState.getItem(POSITION_KEY) ?? "null") as {
      x?: number;
      y?: number;
    } | null;
    if (typeof saved?.x === "number" && typeof saved?.y === "number") {
      return { x: saved.x, y: saved.y };
    }
  } catch {
    /* 首次使用放在右下角附近。 */
  }
  return {
    x: Math.max(16, window.innerWidth - 72),
    y: Math.max(72, window.innerHeight - 96),
  };
}

function clampBubble(x: number, y: number) {
  return {
    x: Math.max(8, Math.min(x, window.innerWidth - BUBBLE - 8)),
    y: Math.max(40, Math.min(y, window.innerHeight - BUBBLE - 8)),
  };
}

function defaultPanel(bubble: { x: number; y: number }): PanelBox {
  const w = 360;
  const h = 420;
  return {
    x: Math.max(8, bubble.x + BUBBLE - w),
    y: Math.max(48, bubble.y - h - 8),
    w,
    h,
  };
}

function readPanel(bubble: { x: number; y: number }): PanelBox {
  try {
    const saved = JSON.parse(
      uiState.getItem(PANEL_KEY) ?? "null",
    ) as Partial<PanelBox> | null;
    if (
      typeof saved?.x === "number" &&
      typeof saved?.y === "number" &&
      typeof saved?.w === "number" &&
      typeof saved?.h === "number"
    ) {
      return clampPanel({ x: saved.x, y: saved.y, w: saved.w, h: saved.h });
    }
  } catch {
    /* 首次打开用默认尺寸。 */
  }
  return clampPanel(defaultPanel(bubble));
}

function clampPanel(box: PanelBox): PanelBox {
  const w = Math.min(
    window.innerWidth - 16,
    Math.max(MIN_PANEL_WIDTH, Math.round(box.w)),
  );
  const h = Math.min(
    window.innerHeight - 24,
    Math.max(MIN_PANEL_HEIGHT, Math.round(box.h)),
  );
  return {
    w,
    h,
    x: Math.max(8, Math.min(box.x, window.innerWidth - w - 8)),
    y: Math.max(8, Math.min(box.y, window.innerHeight - h - 8)),
  };
}

function resizePanel(origin: PanelBox, edge: Edge, dx: number, dy: number) {
  const next = { ...origin };
  if (edge === "e") next.w = origin.w + dx;
  if (edge === "w") {
    next.x = origin.x + dx;
    next.w = origin.w - dx;
  }
  if (edge === "s") next.h = origin.h + dy;
  if (edge === "n") {
    next.y = origin.y + dy;
    next.h = origin.h - dy;
  }
  return clampPanel(next);
}

function countPendingNotes(projects: NoteProject[]): number {
  let pending = 0;
  for (const project of projects) {
    if (!isActiveProject(project)) continue;
    for (const item of project.items) {
      if (isActiveItem(item) && !item.done) {
        pending += 1;
      }
    }
  }
  return pending;
}

function NotepadTriggerIcon({ pending }: { pending: number }) {
  return (
    <>
      <HugeiconsIcon icon={CheckListIcon} size={14} />
      {pending > 0 && (
        <span data-web-overlay="true" className="absolute -top-1 -right-1 min-w-3 rounded-sm bg-muted px-0.5 text-center text-[9px] leading-3 text-muted-foreground">
          {pending > 99 ? "99+" : pending}
        </span>
      )}
    </>
  );
}

/** 顶栏收靠记事本按钮：网页展示期间替代悬浮气泡触发记事本面板。 */
export function NotepadHeaderButton() {
  const open = useNotePad((state) => state.panelOpen);
  const togglePanelOpen = useNotePad((state) => state.togglePanelOpen);
  const projects = useNotePad((state) => state.projects);
  const pending = useMemo(() => countPendingNotes(projects), [projects]);

  return (
    <button
      type="button"
      data-no-drag
      data-note-trigger="true"
      aria-label="记事本"
      title={
        "记事本（已暂靠顶栏）\n网页展示期间自动收靠至此以防遮挡，切回文件后恢复悬浮。"
      }
      aria-expanded={open}
      className="relative flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground"
      onClick={togglePanelOpen}
    >
      <NotepadTriggerIcon pending={pending} />
    </button>
  );
}

export function NotepadPopover({
  dockedToHeader = false,
}: {
  dockedToHeader?: boolean;
}) {
  const open = useNotePad((state) => state.panelOpen);
  const setOpen = useNotePad((state) => state.setPanelOpen);
  useOverlayLock(open, "notepad");
  useEffect(notepadSync.subscribe, []);
  const projects = useNotePad((s) => s.projects);
  const pending = useMemo(() => countPendingNotes(projects), [projects]);
  const [position, setPosition] = useState(readBubble);
  const [panel, setPanel] = useState(() => readPanel(readBubble()));
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelElement = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);
  const panelDrag = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origin: PanelBox;
    moved: boolean;
  } | null>(null);
  const edgeDrag = useRef<{
    pointerId: number;
    edge: Edge;
    origin: PanelBox;
    startX: number;
    startY: number;
  } | null>(null);

  useEffect(() => {
    const onResize = () => {
      setPosition((current) => clampBubble(current.x, current.y));
      setPanel((current) => clampPanel(current));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const persistPanel = (next: PanelBox) => {
    const box = clampPanel(next);
    setPanel(box);
    uiState.setItem(PANEL_KEY, JSON.stringify(box));
  };

  const startEdgeDrag = (
    edge: Edge,
    event: ReactPointerEvent<HTMLButtonElement>,
  ) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    const bounds = panelElement.current?.getBoundingClientRect();
    edgeDrag.current = {
      pointerId: event.pointerId,
      edge,
      origin: bounds
        ? { x: bounds.x, y: bounds.y, w: bounds.width, h: bounds.height }
        : { ...panel },
      startX: event.clientX,
      startY: event.clientY,
    };
  };
  const onEdgeMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const current = edgeDrag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    persistPanel(
      resizePanel(
        current.origin,
        current.edge,
        event.clientX - current.startX,
        event.clientY - current.startY,
      ),
    );
  };
  const stopEdge = () => {
    edgeDrag.current = null;
  };

  const startPanelDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if ((event.target as Element).closest("button, input")) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const bounds = panelElement.current?.getBoundingClientRect();
    panelDrag.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origin: bounds
        ? { x: bounds.x, y: bounds.y, w: bounds.width, h: bounds.height }
        : { ...panel },
      moved: false,
    };
  };
  const onPanelMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = panelDrag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const dx = event.clientX - current.startX;
    const dy = event.clientY - current.startY;
    if (!current.moved && Math.hypot(dx, dy) < 4) return;
    current.moved = true;
    persistPanel({
      ...current.origin,
      x: current.origin.x + dx,
      y: current.origin.y + dy,
    });
  };
  const stopPanelDrag = () => {
    panelDrag.current = null;
  };

  const edgeClass = (cursor: string, extra: string) =>
    `pointer-events-auto absolute z-10 border-0 bg-transparent p-0 ${cursor} ${extra}`;

  const trigger = dockedToHeader ? null : (
    <div
      className="pointer-events-none fixed z-40"
      style={{ left: position.x, top: position.y }}
    >
      <button
        ref={triggerRef}
        data-web-overlay="true"
        type="button"
        data-note-trigger="true"
        aria-label="记事本"
        title="记事本"
        aria-expanded={open}
        className="notepad-fab pointer-events-auto relative flex size-7 cursor-grab items-center justify-center rounded-full border border-border/65 bg-popover text-[#8ec2e2] shadow-md hover:text-[#a8d4ef] active:cursor-grabbing dark:text-[#9ed0f0] dark:hover:text-[#bce2fa]"
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          drag.current = {
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            originX: position.x,
            originY: position.y,
            moved: false,
          };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const current = drag.current;
          if (!current || current.pointerId !== event.pointerId) return;
          const dx = event.clientX - current.startX;
          const dy = event.clientY - current.startY;
          if (!current.moved && Math.hypot(dx, dy) < 4) return;
          current.moved = true;
          setPosition(clampBubble(current.originX + dx, current.originY + dy));
        }}
        onPointerUp={(event) => {
          const current = drag.current;
          if (!current || current.pointerId !== event.pointerId) return;
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
          }
          if (current.moved) {
            const next = clampBubble(position.x, position.y);
            setPosition(next);
            uiState.setItem(POSITION_KEY, JSON.stringify(next));
          } else {
            setOpen(!open);
          }
          drag.current = null;
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 32 32"
          className="notepad-fab-orbit pointer-events-none absolute -inset-[2px] size-[calc(100%+4px)]"
        >
          <circle
            cx="16"
            cy="16"
            r="14.2"
            fill="none"
            stroke="currentColor"
            strokeOpacity="0.22"
            strokeWidth="1.4"
          />
          <circle
            cx="16"
            cy="16"
            r="14.2"
            fill="none"
            stroke="currentColor"
            strokeOpacity="0.72"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeDasharray="16 74"
          />
        </svg>
        <NotepadTriggerIcon pending={pending} />
      </button>
    </div>
  );

  return (
    <>
      {trigger}
      {open && (
        <div
          ref={panelElement}
          data-note-panel=""
          data-web-overlay="true"
          className="pointer-events-auto fixed z-40 flex flex-col has-[textarea[data-note-markdown]]:h-[var(--notepad-height)] rounded-md border border-border bg-popover p-2 shadow-lg"
          style={
            {
              left: panel.x,
              top: panel.y,
              width: panel.w,
              "--notepad-height": `${panel.h}px`,
              maxHeight: panel.h,
            } as React.CSSProperties
          }
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            aria-label="向上拉伸"
            className={edgeClass(
              "cursor-ns-resize",
              "top-0 right-2 left-2 h-1.5",
            )}
            onPointerDown={(event) => startEdgeDrag("n", event)}
            onPointerMove={onEdgeMove}
            onPointerUp={stopEdge}
            onPointerCancel={stopEdge}
          />
          <button
            type="button"
            aria-label="向下拉伸"
            className={edgeClass(
              "cursor-ns-resize",
              "right-2 bottom-0 left-2 h-1.5",
            )}
            onPointerDown={(event) => startEdgeDrag("s", event)}
            onPointerMove={onEdgeMove}
            onPointerUp={stopEdge}
            onPointerCancel={stopEdge}
          />
          <button
            type="button"
            aria-label="向左拉伸"
            className={edgeClass(
              "cursor-ew-resize",
              "top-2 bottom-2 left-0 w-1.5",
            )}
            onPointerDown={(event) => startEdgeDrag("w", event)}
            onPointerMove={onEdgeMove}
            onPointerUp={stopEdge}
            onPointerCancel={stopEdge}
          />
          <button
            type="button"
            aria-label="向右拉伸"
            className={edgeClass(
              "cursor-ew-resize",
              "top-2 right-0 bottom-2 w-1.5",
            )}
            onPointerDown={(event) => startEdgeDrag("e", event)}
            onPointerMove={onEdgeMove}
            onPointerUp={stopEdge}
            onPointerCancel={stopEdge}
          />

          <NotepadPanel
            dragProps={{
              onPointerDown: startPanelDrag,
              onPointerMove: onPanelMove,
              onPointerUp: stopPanelDrag,
              onPointerCancel: stopPanelDrag,
            }}
          />
        </div>
      )}
    </>
  );
}
