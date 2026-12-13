import { useOverlayLockCount } from "@/shared/overlay-lock";
import { useEffect, useState, type RefObject } from "react";
import { rectsOverlap } from "./childWebview";

const SPATIAL_OVERLAY_SELECTOR = [
  '[data-web-overlay="true"]',
  "[data-radix-popper-content-wrapper]",
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  '[data-slot="dialog-content"]',
  '[data-slot="alert-dialog-content"]',
  '[data-slot="sheet-content"]',
  '[data-slot="popover-content"]',
  '[data-slot="select-content"]',
  '[data-slot="context-menu-content"]',
  '[data-slot="dropdown-menu-content"]',
  '[data-slot="menubar-content"]',
  "[data-sonner-toast]",
].join(",");

function isOverlayNodeVisible(el: HTMLElement): boolean {
  if (
    el.getAttribute("aria-hidden") === "true" &&
    !el.matches('[data-web-overlay="true"]')
  ) {
    return false;
  }
  const style = window.getComputedStyle(el);
  if (
    style.display === "none" ||
    style.visibility === "hidden" ||
    Number.parseFloat(style.opacity) === 0
  ) {
    return false;
  }
  return true;
}

function hasOverlappingDomOverlay(container: HTMLElement | null): boolean {
  if (typeof document === "undefined" || !container) return false;
  const bounds = container.getBoundingClientRect();
  if (bounds.width <= 0 || bounds.height <= 0) return false;

  const target = {
    x: bounds.left,
    y: bounds.top,
    width: bounds.width,
    height: bounds.height,
  };
  const nodes = document.querySelectorAll<HTMLElement>(SPATIAL_OVERLAY_SELECTOR);
  for (const node of nodes) {
    if (!isOverlayNodeVisible(node)) continue;
    // 悬停 Tooltip 不遮断网页浏览，避免鼠标经过工具栏图标时网页闪烁暂隐。
    if (
      node.hasAttribute("data-radix-popper-content-wrapper") &&
      node.querySelector(':scope > [data-slot="tooltip-content"]') !== null
    ) {
      continue;
    }
    const rect = node.getBoundingClientRect();
    if (rectsOverlap(target, rect)) {
      return true;
    }
  }
  return false;
}

function hasAnyVisibleDomOverlay(): boolean {
  if (typeof document === "undefined") return false;
  const nodes = document.querySelectorAll<HTMLElement>(SPATIAL_OVERLAY_SELECTOR);
  for (const node of nodes) {
    if (!isOverlayNodeVisible(node)) continue;
    if (
      node.hasAttribute("data-radix-popper-content-wrapper") &&
      node.querySelector(':scope > [data-slot="tooltip-content"]') !== null
    ) {
      continue;
    }
    const rect = node.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) return true;
  }
  return false;
}

/**
 * 参照 VS Code Integrated Browser 的 Overlay 避让机制：
 * 原生子 WebView 在 OS 合成层永远处于 DOM 之上，因此结合 OverlayLock 与空间碰撞检测
 * （rectsOverlap），仅当浮层/菜单/弹窗/Toast/拖拽幽灵实际遮挡网页视口区域、
 * 分隔条拖动或标签页不可见时，返回 `true` 让子 WebView 暂隐，避免侧栏不重叠菜单导致网页闪烁。
 */
export function useWebOverlayBlocked(
  containerRef: RefObject<HTMLElement | null>,
  enabled: boolean,
): boolean {
  const overlayLockCount = useOverlayLockCount();
  const [draggingSeparator, setDraggingSeparator] = useState(false);
  const [documentHidden, setDocumentHidden] = useState(
    typeof document !== "undefined" ? document.hidden : false,
  );
  const [spatialBlocked, setSpatialBlocked] = useState(false);

  useEffect(() => {
    if (!enabled) {
      setDraggingSeparator(false);
      setSpatialBlocked(false);
      return;
    }

    setDocumentHidden(document.hidden);

    let rafId = 0;
    const evaluate = () => {
      rafId = 0;
      const container = containerRef.current;
      if (hasOverlappingDomOverlay(container)) {
        setSpatialBlocked(true);
        return;
      }
      // If an overlay lock is held by a component without a measurable DOM rect
      // (e.g. during initial portal mount before layout or a lock-only guard),
      // fall back to blocking when no measurable DOM overlay exists yet.
      if (overlayLockCount > 0 && !hasAnyVisibleDomOverlay()) {
        setSpatialBlocked(true);
        return;
      }
      setSpatialBlocked(false);
    };

    const scheduleEvaluate = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(evaluate);
    };

    evaluate();
    // Re-check on next animation frame to capture Radix popper placement after mount.
    scheduleEvaluate();

    const observer = new MutationObserver(scheduleEvaluate);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style", "class", "data-state", "aria-hidden"],
    });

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
      if (!document.hidden) scheduleEvaluate();
    };

    const onWindowFocus = () => {
      setDocumentHidden(document.hidden);
      scheduleEvaluate();
    };

    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("pointerup", stopDragging, true);
    window.addEventListener("pointercancel", stopDragging, true);
    window.addEventListener("blur", stopDragging);
    window.addEventListener("focus", onWindowFocus);
    window.addEventListener("resize", scheduleEvaluate);
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      observer.disconnect();
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointerup", stopDragging, true);
      window.removeEventListener("pointercancel", stopDragging, true);
      window.removeEventListener("blur", stopDragging);
      window.removeEventListener("focus", onWindowFocus);
      window.removeEventListener("resize", scheduleEvaluate);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [containerRef, enabled, overlayLockCount]);

  return enabled && (spatialBlocked || draggingSeparator || documentHidden);
}
