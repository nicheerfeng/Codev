import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import CheckListIcon from "@hugeicons/core-free-icons/CheckListIcon";
import { HugeiconsIcon } from "@hugeicons/react";
import { uiState } from "@/lib/uiState";
import { useOverlayLock } from "@/shared/overlay-lock";
import { isActiveItem, isActiveProject } from "./model";
import type { NoteProject } from "./types";
import { NotepadPanel } from "./NotepadPanel";
import { useNotePad, notepadSync } from "./store";
const PANEL_KEY = "codev.notepad.panel";
const MIN_PANEL_WIDTH = 300;
const MIN_PANEL_HEIGHT = 240;
type PanelBox = { x: number; y: number; w: number; h: number };
type Edge = "n" | "s" | "e" | "w";

function defaultPanel(): PanelBox {
  return {
    x: 12,
    y: 46,
    w: 360,
    h: 440,
  };
}

function readPanel(): PanelBox {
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
  return clampPanel(defaultPanel());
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

/** 顶栏固定记事本按钮：常驻于左侧文件树开关图标右侧。 */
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
      title="记事本"
      aria-expanded={open}
      className="relative flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground"
      onClick={togglePanelOpen}
    >
      <NotepadTriggerIcon pending={pending} />
    </button>
  );
}

export function NotepadPopover() {
  const open = useNotePad((state) => state.panelOpen);
  useOverlayLock(open, "notepad");
  useEffect(notepadSync.subscribe, []);
  const [panel, setPanel] = useState(readPanel);
  const panelElement = useRef<HTMLDivElement>(null);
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

  if (!open || typeof document === "undefined") return null;

  return createPortal(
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
        </div>,
        document.body,
  );
}
