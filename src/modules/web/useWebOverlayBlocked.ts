import { useEffect, useState, type RefObject } from "react";
import { rectsOverlap } from "./childWebview";

const OVERLAY_SELECTOR = [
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
  '[data-slot="context-menu-content"]',
  '[data-slot="dropdown-menu-content"]',
].join(",");

function isOverlayNodeVisible(el: HTMLElement): boolean {
  if (el.getAttribute("aria-hidden") === "true" && !el.matches('[data-web-overlay="true"]')) {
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

function hasBlockingOverlay(bounds: DOMRect | null): boolean {
  if (typeof document === "undefined") return false;
  if (document.hidden) return true;
  if (!bounds) return false;

  const nodes = document.querySelectorAll<HTMLElement>(OVERLAY_SELECTOR);
  for (const node of nodes) {
    if (!isOverlayNodeVisible(node)) continue;
    // 悬停 Tooltip 不遮断网页浏览，避免鼠标经过工具栏图标时整个网页闪烁暂隐。
    if (
      node.hasAttribute("data-radix-popper-content-wrapper") &&
      node.querySelector(':scope > [data-slot="tooltip-content"]') !== null
    ) {
      continue;
    }
    const rect = node.getBoundingClientRect();
    if (rectsOverlap(bounds, rect)) {
      return true;
    }
  }
  return false;
}

/**
 * 参照 VS Code Integrated Browser 的 Overlay 避让机制：
 * 原生子 WebView 在 OS 合成层永远处于 DOM 之上，因此当面板分隔条被拖动，
 * 或菜单/弹窗/命令面板/气泡提示等浮层与网页视口矩形重叠时，返回 `true` 让子 WebView 暂隐，
 * 浮层关闭后立即恢复显示。
 */
export function useWebOverlayBlocked(
  containerRef: RefObject<HTMLElement | null>,
  enabled: boolean,
): boolean {
  const [blocked, setBlocked] = useState(false);

  useEffect(() => {
    if (!enabled) {
      setBlocked(false);
      return;
    }

    let rafId: number | null = null;
    let draggingSeparator = false;

    const evaluate = () => {
      rafId = null;
      if (draggingSeparator || document.hidden) {
        setBlocked(true);
        return;
      }
      const bounds = containerRef.current?.getBoundingClientRect() ?? null;
      const next = hasBlockingOverlay(bounds);
      setBlocked((prev) => (prev === next ? prev : next));
    };

    const scheduleEvaluate = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(evaluate);
    };

    evaluate();

    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        const target = mutation.target;
        if (
          target instanceof Element &&
          target.closest(
            ".cm-editor, .xterm, [data-terminal-pane], [data-agent-viewport-index], [data-agent-virtual-row], [data-agent-message-id]",
          )
        ) {
          continue;
        }
        scheduleEvaluate();
        return;
      }
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style", "class", "data-state", "hidden", "aria-hidden"],
    });

    const onPointerDown = (event: PointerEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest('[role="separator"], [data-separator]')
      ) {
        draggingSeparator = true;
        setBlocked(true);
        return;
      }
      scheduleEvaluate();
    };

    const stopDragging = () => {
      if (draggingSeparator) {
        draggingSeparator = false;
      }
      scheduleEvaluate();
    };

    const onKeyChange = () => {
      scheduleEvaluate();
    };

    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("pointerup", stopDragging, true);
    window.addEventListener("pointercancel", stopDragging, true);
    window.addEventListener("blur", stopDragging);
    document.addEventListener("keydown", onKeyChange, true);
    document.addEventListener("keyup", onKeyChange, true);
    window.addEventListener("resize", scheduleEvaluate);
    document.addEventListener("visibilitychange", scheduleEvaluate);

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      observer.disconnect();
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointerup", stopDragging, true);
      window.removeEventListener("pointercancel", stopDragging, true);
      window.removeEventListener("blur", stopDragging);
      document.removeEventListener("keydown", onKeyChange, true);
      document.removeEventListener("keyup", onKeyChange, true);
      window.removeEventListener("resize", scheduleEvaluate);
      document.removeEventListener("visibilitychange", scheduleEvaluate);
    };
  }, [containerRef, enabled]);

  return blocked;
}
