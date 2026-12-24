import {
  useCallback,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";

export interface PointerReorderOptions<TId extends string> {
  /** Minimum pointer travel before starting a drag (prevents accidental reorder on click). */
  thresholdPx?: number;
  /** Resolve the item ID currently hovered at `(clientX, clientY)` (or null if outside). */
  hitTest: (clientX: number, clientY: number, draggingId: TId) => TId | null;
  /** Called once when the drag finishes with a valid target different from the source. */
  onReorder: (fromId: TId, toId: TId) => void;
}

export interface PointerReorderHandlers<TId extends string> {
  draggingId: TId | null;
  overId: TId | null;
  getItemProps: (id: TId) => {
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
  };
}

/**
 * Pointer-capture reorder hook for WebView2 / Tauri windows where native file drag-and-drop
 * blocks HTML5 `draggable` / `dataTransfer`.
 */
export function usePointerReorder<TId extends string>({
  thresholdPx = 4,
  hitTest,
  onReorder,
}: PointerReorderOptions<TId>): PointerReorderHandlers<TId> {
  const dragRef = useRef<{
    pointerId: number;
    id: TId;
    startX: number;
    startY: number;
    active: boolean;
    overId: TId | null;
  } | null>(null);
  const [draggingId, setDraggingId] = useState<TId | null>(null);
  const [overId, setOverId] = useState<TId | null>(null);

  const reset = useCallback((el?: HTMLElement, pointerId?: number) => {
    if (el && pointerId !== undefined && el.hasPointerCapture(pointerId)) {
      el.releasePointerCapture(pointerId);
    }
    dragRef.current = null;
    setDraggingId(null);
    setOverId(null);
  }, []);

  const getItemProps = useCallback(
    (id: TId) => ({
      onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
        if (event.button !== 0) return;
        dragRef.current = {
          pointerId: event.pointerId,
          id,
          startX: event.clientX,
          startY: event.clientY,
          active: false,
          overId: null,
        };
      },
      onPointerMove: (event: ReactPointerEvent<HTMLElement>) => {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== event.pointerId || drag.id !== id) return;
        if (!drag.active) {
          const dist = Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY);
          if (dist < thresholdPx) return;
          drag.active = true;
          event.currentTarget.setPointerCapture(event.pointerId);
          setDraggingId(drag.id);
        }
        event.preventDefault();
        const nextOver = hitTest(event.clientX, event.clientY, drag.id);
        drag.overId = nextOver;
        setOverId(nextOver);
      },
      onPointerUp: (event: ReactPointerEvent<HTMLElement>) => {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== event.pointerId || drag.id !== id) return;
        const { active, id: fromId, overId: targetId } = drag;
        reset(event.currentTarget, event.pointerId);
        if (active && targetId && targetId !== fromId) {
          onReorder(fromId, targetId);
        }
      },
      onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== event.pointerId || drag.id !== id) return;
        reset(event.currentTarget, event.pointerId);
      },
    }),
    [hitTest, onReorder, reset, thresholdPx],
  );

  return { draggingId, overId, getItemProps };
}
