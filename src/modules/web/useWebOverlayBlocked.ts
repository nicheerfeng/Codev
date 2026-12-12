import { useOverlayLockCount } from "@/shared/overlay-lock";
import { useEffect, useState, type RefObject } from "react";

/**
 * 参照 VS Code Integrated Browser 的 Overlay 避让机制：
 * 原生子 WebView 在 OS 合成层永远处于 DOM 之上，因此当面板分隔条被拖动、
 * 标签页不可见或任意弹窗/菜单/浮层持有 OverlayLock 时，返回 `true` 让子 WebView 暂隐，
 * 并在所有锁释放或拖动结束后立即恢复显示。
 */
export function useWebOverlayBlocked(
  _containerRef: RefObject<HTMLElement | null>,
  enabled: boolean,
): boolean {
  const overlayLockCount = useOverlayLockCount();
  const [draggingSeparator, setDraggingSeparator] = useState(false);
  const [documentHidden, setDocumentHidden] = useState(
    typeof document !== "undefined" ? document.hidden : false,
  );

  useEffect(() => {
    if (!enabled) {
      setDraggingSeparator(false);
      return;
    }

    setDocumentHidden(document.hidden);

    const onPointerDown = (event: PointerEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest('[role="separator"], [data-separator]')
      ) {
        setDraggingSeparator(true);
      }
    };

    const stopDragging = () => {
      setDraggingSeparator(false);
    };

    const onVisibilityChange = () => {
      setDocumentHidden(document.hidden);
    };

    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("pointerup", stopDragging, true);
    window.addEventListener("pointercancel", stopDragging, true);
    window.addEventListener("blur", stopDragging);
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointerup", stopDragging, true);
      window.removeEventListener("pointercancel", stopDragging, true);
      window.removeEventListener("blur", stopDragging);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [enabled]);

  return enabled && (overlayLockCount > 0 || draggingSeparator || documentHidden);
}
