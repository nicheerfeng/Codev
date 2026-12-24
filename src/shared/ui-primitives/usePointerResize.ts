import {
  useCallback,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";

export interface PointerResizeOptions {
  axis?: "x" | "y";
  cursor?: string;
  getStartSize: () => number;
  onMove: (deltaPx: number, startSize: number) => void;
  onEnd?: () => void;
}

export interface PointerResizeHandlers {
  resizing: boolean;
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
}

/**
 * Pointer-capture resize handle hook that locks cursor and text selection during drag.
 */
export function usePointerResize({
  axis = "x",
  cursor,
  getStartSize,
  onMove,
  onEnd,
}: PointerResizeOptions): PointerResizeHandlers {
  const dragRef = useRef<{
    pointerId: number;
    startPos: number;
    startSize: number;
  } | null>(null);
  const [resizing, setResizing] = useState(false);

  const finish = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      dragRef.current = null;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      setResizing(false);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
      onEnd?.();
    },
    [onEnd],
  );

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      dragRef.current = {
        pointerId: event.pointerId,
        startPos: axis === "x" ? event.clientX : event.clientY,
        startSize: getStartSize(),
      };
      event.currentTarget.setPointerCapture(event.pointerId);
      setResizing(true);
      document.body.style.userSelect = "none";
      document.body.style.cursor = cursor ?? (axis === "x" ? "col-resize" : "row-resize");
    },
    [axis, cursor, getStartSize],
  );

  const onPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      event.preventDefault();
      const pos = axis === "x" ? event.clientX : event.clientY;
      onMove(pos - drag.startPos, drag.startSize);
    },
    [axis, onMove],
  );

  return {
    resizing,
    onPointerDown,
    onPointerMove,
    onPointerUp: finish,
    onPointerCancel: finish,
  };
}
