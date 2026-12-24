import * as React from "react";

export interface DialogRectSize {
  width: number;
  height: number;
}

export interface DialogOffset {
  x: number;
  y: number;
}

const INTERACTIVE_SELECTOR =
  'button, a, input, textarea, select, label, [role="tab"], [role="button"], [role="switch"], [role="combobox"], [contenteditable="true"], [data-no-drag]';

/** Returns true when a pointer event originates from an interactive control that must not trigger drag. */
export function isInteractiveDragTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(INTERACTIVE_SELECTOR) !== null;
}

/** Clamps dialog translate offsets so the drag header stays reachable inside the viewport. */
export function clampDialogOffset(
  dx: number,
  dy: number,
  rect: DialogRectSize,
  viewport: DialogRectSize,
): DialogOffset {
  const safeW = Number.isFinite(rect.width) && rect.width > 0 ? rect.width : 0;
  const safeH = Number.isFinite(rect.height) && rect.height > 0 ? rect.height : 0;
  const viewW = Number.isFinite(viewport.width) && viewport.width > 0 ? viewport.width : safeW;
  const viewH = Number.isFinite(viewport.height) && viewport.height > 0 ? viewport.height : safeH;
  const rawX = Number.isFinite(dx) ? dx : 0;
  const rawY = Number.isFinite(dy) ? dy : 0;

  const minTop = 8;
  const maxTop = Math.max(minTop, viewH - 56);
  const minY = minTop + safeH / 2 - viewH / 2;
  const maxY = maxTop + safeH / 2 - viewH / 2;
  const y = minY > maxY ? 0 : Math.min(maxY, Math.max(minY, rawY));

  const keepX = Math.min(160, Math.max(64, safeW * 0.35));
  const minX = keepX - safeW / 2 - viewW / 2;
  const maxX = viewW - keepX + safeW / 2 - viewW / 2;
  const x = minX > maxX ? 0 : Math.min(maxX, Math.max(minX, rawX));

  return { x, y };
}

function isInsideDragHandle(container: HTMLElement, target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (container.querySelector("[data-dialog-drag-handle]")) {
    return target.closest("[data-dialog-drag-handle]") !== null;
  }
  return target.closest('[data-slot="dialog-header"]') !== null;
}

type DragSession = {
  pointerId: number;
  startX: number;
  startY: number;
  originX: number;
  originY: number;
  active: boolean;
  width: number;
  height: number;
};

/** Pointer-capture drag hook for centered Radix dialogs (avoids HTML5 drag conflicts with WebView2). */
export function useDraggableDialog(enabled: boolean) {
  const contentRef = React.useRef<HTMLDivElement | null>(null);
  const offsetRef = React.useRef<DialogOffset>({ x: 0, y: 0 });
  const dragRef = React.useRef<DragSession | null>(null);

  const applyOffset = React.useCallback((next: DialogOffset) => {
    const el = contentRef.current;
    offsetRef.current = next;
    if (!el) return;
    if (next.x === 0 && next.y === 0) {
      el.style.left = "";
      el.style.top = "";
      return;
    }
    el.style.left = `calc(50% + ${next.x}px)`;
    el.style.top = `calc(50% + ${next.y}px)`;
  }, []);

  React.useEffect(() => {
    if (!enabled) return;
    const onResize = () => {
      const el = contentRef.current;
      const current = offsetRef.current;
      if (!el || (current.x === 0 && current.y === 0)) return;
      const rect = el.getBoundingClientRect();
      const clamped = clampDialogOffset(
        current.x,
        current.y,
        { width: rect.width, height: rect.height },
        { width: window.innerWidth, height: window.innerHeight },
      );
      applyOffset(clamped);
    };
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      document.body.style.userSelect = "";
    };
  }, [enabled, applyOffset]);

  const endDrag = React.useCallback((target: HTMLElement | null, pointerId?: number) => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (target && typeof pointerId === "number" && target.hasPointerCapture(pointerId)) {
      target.releasePointerCapture(pointerId);
    }
    if (contentRef.current) {
      delete contentRef.current.dataset.dragging;
    }
    if (drag?.active) {
      document.body.style.userSelect = "";
    }
  }, []);

  const dragHandlers = React.useMemo(
    () => ({
      onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => {
        if (!enabled || event.button !== 0) return;
        const container = event.currentTarget;
        if (isInteractiveDragTarget(event.target)) return;
        if (!isInsideDragHandle(container, event.target)) return;
        const rect = container.getBoundingClientRect();
        dragRef.current = {
          pointerId: event.pointerId,
          startX: event.clientX,
          startY: event.clientY,
          originX: offsetRef.current.x,
          originY: offsetRef.current.y,
          active: false,
          width: rect.width,
          height: rect.height,
        };
        container.setPointerCapture(event.pointerId);
      },
      onPointerMove: (event: React.PointerEvent<HTMLDivElement>) => {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        const dx = event.clientX - drag.startX;
        const dy = event.clientY - drag.startY;
        if (!drag.active) {
          if (Math.hypot(dx, dy) < 3) return;
          drag.active = true;
          event.currentTarget.dataset.dragging = "true";
          document.body.style.userSelect = "none";
        }
        event.preventDefault();
        const clamped = clampDialogOffset(
          drag.originX + dx,
          drag.originY + dy,
          { width: drag.width, height: drag.height },
          { width: window.innerWidth, height: window.innerHeight },
        );
        applyOffset(clamped);
      },
      onPointerUp: (event: React.PointerEvent<HTMLDivElement>) => {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        endDrag(event.currentTarget, event.pointerId);
      },
      onPointerCancel: (event: React.PointerEvent<HTMLDivElement>) => {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        endDrag(event.currentTarget, event.pointerId);
      },
      onDoubleClick: (event: React.MouseEvent<HTMLDivElement>) => {
        if (!enabled) return;
        if (isInteractiveDragTarget(event.target)) return;
        if (!isInsideDragHandle(event.currentTarget, event.target)) return;
        applyOffset({ x: 0, y: 0 });
      },
    }),
    [enabled, applyOffset, endDrag],
  );

  return { contentRef, dragHandlers };
}
