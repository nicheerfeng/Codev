import {
  type HTMLAttributes,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

export type RootDropPosition = {
  source: string;
  groupId: string;
  gap: number | null;
  mode: "gap" | "header";
  clientX: number;
  clientY: number;
};

/** 从当前指针坐标解析工作区根目录跨分类/同分类拖拽落点。 */
export function resolveRootDropTarget(
  container: HTMLElement,
  clientX: number,
  clientY: number,
): { groupId: string; gap: number | null; mode: "gap" | "header" } | null {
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
  if (groupElements.length === 0) {
    const headers = Array.from(
      container.querySelectorAll<HTMLElement>("[data-root-reorder-header]"),
    );
    const index = headers.findIndex((header) => {
      const rect = header.getBoundingClientRect();
      return clientY < rect.top + rect.height / 2;
    });
    return {
      groupId: "",
      gap: index < 0 ? headers.length : index,
      mode: "gap",
    };
  }

  const hit = document.elementFromPoint(clientX, clientY);
  let targetGroupEl = hit?.closest<HTMLElement>("[data-workspace-group-id]");
  if (!targetGroupEl) {
    const firstRect = groupElements[0].getBoundingClientRect();
    if (clientY < firstRect.top) {
      targetGroupEl = groupElements[0];
    } else {
      targetGroupEl =
        groupElements.find((el) => {
          const rect = el.getBoundingClientRect();
          return clientY >= rect.top && clientY <= rect.bottom;
        }) ?? groupElements[groupElements.length - 1];
    }
  }

  const groupId = targetGroupEl.dataset.workspaceGroupId ?? "";
  const hitHeader = hit?.closest<HTMLElement>("[data-workspace-group-header]");
  const headers = Array.from(
    targetGroupEl.querySelectorAll<HTMLElement>("[data-root-reorder-header]"),
  );

  if (hitHeader && targetGroupEl.contains(hitHeader)) {
    const isExpanded = hitHeader.dataset.workspaceGroupExpanded === "true";
    return {
      groupId,
      gap: isExpanded && headers.length > 0 ? 0 : Number.MAX_SAFE_INTEGER,
      mode: "header",
    };
  }

  if (headers.length === 0) {
    return {
      groupId,
      gap: Number.MAX_SAFE_INTEGER,
      mode: "header",
    };
  }

  const index = headers.findIndex((header) => {
    const rect = header.getBoundingClientRect();
    return clientY < rect.top + rect.height / 2;
  });
  return {
    groupId,
    gap: index < 0 ? headers.length : index,
    mode: "gap",
  };
}

/** 为根目录卡片提供独立的指针排序与跨项目分类拖拽，不进入文件迁移流程。 */
export function useRootReorder(
  container: RefObject<HTMLDivElement | null>,
  onMoveRoot: (
    source: string,
    targetGroupId: string,
    gap: number,
  ) => void | Promise<void>,
) {
  const drag = useRef<{
    source: string;
    pointerId: number;
    startX: number;
    startY: number;
    target: HTMLElement;
    active: boolean;
    drop: {
      groupId: string;
      gap: number | null;
      mode: "gap" | "header";
    } | null;
  } | null>(null);
  const suppressClick = useRef(false);
  const [position, setPosition] = useState<RootDropPosition | null>(null);

  /** 释放指针捕获并清理排序提示。 */
  const cancel = useCallback(() => {
    const current = drag.current;
    drag.current = null;
    if (current?.target.hasPointerCapture(current.pointerId)) {
      current.target.releasePointerCapture(current.pointerId);
    }
    setPosition(null);
  }, []);

  useEffect(() => {
    /** Escape 取消当前拖拽与排序。 */
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && drag.current) {
        suppressClick.current = drag.current.active;
        cancel();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [cancel]);

  /** 生成单个根标题的事件，按钮与改名输入框不参与拖动。 */
  const headerProps = (source: string): HTMLAttributes<HTMLDivElement> => ({
    onDragStart: (event) => event.preventDefault(),
    onPointerDown: (event) => {
      if (
        event.button !== 0 ||
        (event.target as HTMLElement).closest("button, input")
      ) {
        return;
      }
      suppressClick.current = false;
      drag.current = {
        source,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        target: event.currentTarget,
        active: false,
        drop: null,
      };
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove: (event) => {
      const current = drag.current;
      if (!current || current.pointerId !== event.pointerId) return;
      if (
        !current.active &&
        Math.hypot(
          event.clientX - current.startX,
          event.clientY - current.startY,
        ) < 5
      ) {
        return;
      }
      current.active = true;
      event.preventDefault();
      const rootContainer = container.current;
      const drop = rootContainer
        ? resolveRootDropTarget(rootContainer, event.clientX, event.clientY)
        : null;
      current.drop = drop;
      setPosition(
        drop
          ? {
              source: current.source,
              groupId: drop.groupId,
              gap: drop.gap,
              mode: drop.mode,
              clientX: event.clientX,
              clientY: event.clientY,
            }
          : {
              source: current.source,
              groupId: "",
              gap: null,
              mode: "gap",
              clientX: event.clientX,
              clientY: event.clientY,
            },
      );
    },
    onPointerUp: (event) => {
      const current = drag.current;
      if (!current || current.pointerId !== event.pointerId) return;
      suppressClick.current = current.active;
      const drop = current.drop;
      cancel();
      if (current.active && drop && drop.gap !== null) {
        void onMoveRoot(current.source, drop.groupId, drop.gap);
      }
    },
    onPointerCancel: cancel,
    onLostPointerCapture: () => {
      if (drag.current) cancel();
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
