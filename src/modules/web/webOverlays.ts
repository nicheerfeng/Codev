import { IS_WINDOWS } from "@/lib/platform";
import type { WebChildOverlay } from "@/shared/ipc";
import { rectsOverlap, type ChildWebviewBounds } from "./childWebview";

const SELECTOR = [
  '[data-web-overlay="true"]',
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
  '[data-slot="hover-card-content"]',
  '[data-sonner-toast]',
  ...(IS_WINDOWS ? ['[data-slot="tooltip-content"]'] : []),
].join(",");

export function overlayHole(
  bounds: ChildWebviewBounds,
  rect: Pick<DOMRect, "left" | "top" | "right" | "bottom" | "width" | "height">,
  radius: number,
  scale: number,
) {
  const left = rect.left * scale;
  const top = rect.top * scale;
  const width = rect.width * scale;
  const height = rect.height * scale;
  if (!rectsOverlap(bounds, { left, top, width, height, right: left + width, bottom: top + height })) return null;
  // Preserve negative origins: GDI clips the shape, not its bounding box, at pane edges.
  return {
    x: left - bounds.x,
    y: top - bounds.y,
    width,
    height,
    radius: Math.min(radius * scale, width / 2, height / 2),
  };
}

/** Share WebPane's layout frame and deduplication; do not re-render React on every drag. */
export function observeWebOverlays(schedule: () => void) {
  const observed = new Set<HTMLElement>();
  const resize = new ResizeObserver(schedule);
  const mutations = new MutationObserver(schedule);
  mutations.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["style", "class", "data-state", "aria-hidden"],
  });

  function measure(bounds: ChildWebviewBounds, scale: number): WebChildOverlay {
    const holes: WebChildOverlay["holes"] = [];
    const nodes = new Set(document.querySelectorAll<HTMLElement>(SELECTOR));
    for (const node of observed) {
      if (nodes.has(node)) continue;
      resize.unobserve(node);
      observed.delete(node);
    }
    for (const node of nodes) {
      if (node.hasAttribute("data-web-backdrop")) continue;
      if (!observed.has(node)) {
        resize.observe(node);
        observed.add(node);
      }
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden") continue;
      const radius = Number.parseFloat(style.borderTopLeftRadius) || 0;
      const hole = overlayHole(bounds, node.getBoundingClientRect(), radius, scale);
      if (hole) holes.push(hole);
      // Radix animates transform after portal placement without a DOM mutation.
      if (node.getAnimations().some((a) => a.playState === "running" && a.effect?.getTiming().iterations !== Infinity)) schedule();
    }
    const modal = document.body.style.pointerEvents === "none" || !!document.querySelector(
      '[aria-modal="true"], [data-slot="dialog-overlay"], [data-slot="alert-dialog-overlay"], [data-slot="sheet-overlay"]',
    );
    return { holes, modal };
  }

  return {
    measure,
    disconnect() {
      mutations.disconnect();
      resize.disconnect();
    },
  };
}
