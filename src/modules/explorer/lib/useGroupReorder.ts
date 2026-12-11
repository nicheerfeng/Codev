import {
  type HTMLAttributes,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

export type GroupDropPosition = {
  sourceId: string;
  gap: number | null;
};

/** 从当前指针坐标解析工作区项目分类的垂直插入隙位置。 */
export function resolveGroupDropGap(
  container: HTMLElement,
  clientX: number,
  clientY: number,
): number | null {
  const viewport = container.querySelector<HTMLElement>(
    '[data-slot="scroll-area-viewport"]',
  );
  const bounds = viewport?.getBoundingClientRect();
  if (
    !viewport ||
    !bounds ||
    clientX < bounds.left ||
    clientX > bounds.right ||
    clientY < bounds.top ||
    clientY > bounds.bottom
  ) {
    return null;
  }

  if (clientY < bounds.top + 24) viewport.scrollTop -= 16;
  if (clientY > bounds.bottom - 24) viewport.scrollTop += 16;

  const groupElements = Array.from(
    container.querySelectorAll<HTMLElement>("[data-workspace-group-id]"),
  );
  if (groupElements.length === 0) return null;

  const index = groupElements.findIndex((el) => {
    const rect = el.getBoundingClientRect();
    return clientY < rect.top + rect.height / 2;
  });
  return index < 0 ? groupElements.length : index;
}

/** 为工作区分类头提供克制的指针捕获拖拽排序，不干扰点击折叠、双击改名与右键菜单。 */
export function useGroupReorder(
  container: RefObject<HTMLDivElement | null>,
  onReorderGroup: (sourceGroupId: string, gap: number) => void,
) {
  const drag = useRef<{
    sourceId: string;
    pointerId: number;
    startX: number;
    startY: number;
    target: HTMLElement;
    active: boolean;
    gap: number | null;
  } | null>(null);
  const suppressClick = useRef(false);
  const cleanupRef = useRef<(() => void) | null>(null);
  const onReorderRef = useRef(onReorderGroup);
  onReorderRef.current = onReorderGroup;
  const [position, setPosition] = useState<GroupDropPosition | null>(null);

  const cancel = useCallback(() => {
    cleanupRef.current?.();
    cleanupRef.current = null;
    const current = drag.current;
    drag.current = null;
    if (current?.target.hasPointerCapture(current.pointerId)) {
      current.target.releasePointerCapture(current.pointerId);
    }
    setPosition(null);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && drag.current) {
        suppressClick.current = drag.current.active;
        cancel();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      cancel();
    };
  }, [cancel]);

  const headerProps = (groupId: string): HTMLAttributes<HTMLDivElement> => ({
    onDragStart: (event) => event.preventDefault(),
    onPointerDown: (event) => {
      if (
        event.button !== 0 ||
        (event.target as HTMLElement).closest("[data-workspace-group-add], input")
      ) {
        return;
      }
      cancel();
      suppressClick.current = false;
      const target = event.currentTarget;
      const pointerId = event.pointerId;
      drag.current = {
        sourceId: groupId,
        pointerId,
        startX: event.clientX,
        startY: event.clientY,
        target,
        active: false,
        gap: null,
      };

      const onMove = (moveEvent: PointerEvent) => {
        const current = drag.current;
        if (!current || current.pointerId !== moveEvent.pointerId) return;
        if (
          !current.active &&
          Math.hypot(
            moveEvent.clientX - current.startX,
            moveEvent.clientY - current.startY,
          ) < 5
        ) {
          return;
        }
        if (!current.active) {
          current.active = true;
          suppressClick.current = true;
          if (!current.target.hasPointerCapture(current.pointerId)) {
            current.target.setPointerCapture(current.pointerId);
          }
        }
        moveEvent.preventDefault();
        const rootContainer = container.current;
        const gap = rootContainer
          ? resolveGroupDropGap(rootContainer, moveEvent.clientX, moveEvent.clientY)
          : null;
        current.gap = gap;
        setPosition({ sourceId: current.sourceId, gap });
      };

      const onUp = (upEvent: PointerEvent) => {
        const current = drag.current;
        if (!current || current.pointerId !== upEvent.pointerId) return;
        const wasActive = current.active;
        const sourceId = current.sourceId;
        const gap = current.gap;
        suppressClick.current = wasActive;
        if (wasActive) {
          setTimeout(() => {
            suppressClick.current = false;
          }, 0);
        }
        cancel();
        if (wasActive && gap !== null) {
          onReorderRef.current(sourceId, gap);
        }
      };

      const onCancel = () => {
        if (drag.current?.active) suppressClick.current = true;
        cancel();
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
      cleanupRef.current = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
      };
    },
    onClickCapture: (event) => {
      if (!suppressClick.current) return;
      suppressClick.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
  });

  return { position, headerProps };
}
