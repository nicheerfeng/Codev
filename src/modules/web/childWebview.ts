import { invoke } from "@tauri-apps/api/core";

export type ChildWebviewBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
};

/** 判断当前是否运行在 Tauri 桌面原生窗口环境中（测试或浏览器 QA 预览时为 false）。 */
export function isTauriWebRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    "__TAURI_INTERNALS__" in (window as unknown as Record<string, unknown>)
  );
}

/**
 * 计算容器元素相对于主窗口客户区左上角的逻辑像素边界，
 * 并自动兼容 `.zoom-content` 的 CSS `zoom` 缩放偏移。
 */
export function measureElementInWindow(
  element: HTMLElement | null,
): ChildWebviewBounds | null {
  if (!element || typeof window === "undefined") return null;
  const raw = element.getBoundingClientRect();
  let scale = 1;
  const mainEl = document.querySelector<HTMLElement>("main.zoom-content");
  if (mainEl) {
    const mainWidth = mainEl.getBoundingClientRect().width;
    const docWidth = document.documentElement.clientWidth;
    if (mainWidth > 0 && docWidth > 0 && Math.abs(mainWidth - docWidth) > 2) {
      scale = docWidth / mainWidth;
    }
  }

  const vw = document.documentElement.clientWidth || window.innerWidth;
  const vh = document.documentElement.clientHeight || window.innerHeight;
  const left = Math.max(0, Math.round(raw.left * scale));
  const top = Math.max(0, Math.round(raw.top * scale));
  const right = Math.min(vw, Math.round(raw.right * scale));
  const bottom = Math.min(vh, Math.round(raw.bottom * scale));
  const width = right - left;
  const height = bottom - top;

  if (width < 8 || height < 8) return null;
  return { x: left, y: top, width, height };
}

/** 判断两个矩形是否存在真实面积交集（用于判定浮层菜单/弹窗是否会覆盖原生子 WebView）。 */
export function rectsOverlap(
  a: ChildWebviewBounds,
  b: Pick<DOMRect, "left" | "top" | "right" | "bottom" | "width" | "height">,
): boolean {
  if (a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) {
    return false;
  }
  return (
    a.x < b.right &&
    a.x + a.width > b.left &&
    a.y < b.bottom &&
    a.y + a.height > b.top
  );
}

/** 同步指定网页标签的原生子 WebView 实例、几何边界与显隐状态。 */
export async function syncChildWebview(
  tabId: number,
  url: string,
  bounds: ChildWebviewBounds | null,
  visible: boolean,
): Promise<void> {
  if (!isTauriWebRuntime()) return;
  await invoke("web_child_sync", { tabId, url, bounds, visible });
}

/** 驱动已存在的原生子 WebView 导航到新地址。 */
export async function navigateChildWebview(
  tabId: number,
  url: string,
): Promise<void> {
  if (!isTauriWebRuntime()) return;
  await invoke("web_child_navigate", { tabId, url });
}

/** 刷新指定网页标签的原生子 WebView。 */
export async function reloadChildWebview(tabId: number): Promise<void> {
  if (!isTauriWebRuntime()) return;
  await invoke("web_child_reload", { tabId });
}

/** 触发指定原生子 WebView 的历史记录后退或前进。 */
export async function historyChildWebview(
  tabId: number,
  direction: "back" | "forward",
): Promise<void> {
  if (!isTauriWebRuntime()) return;
  await invoke("web_child_history", { tabId, direction });
}

/** 关闭单个网页标签对应的原生子 WebView。 */
export async function closeChildWebview(tabId: number): Promise<void> {
  if (!isTauriWebRuntime()) return;
  await invoke("web_child_close", { tabId });
}

/** 按当前存活的网页标签 ID 列表回收已关闭的原生子 WebView。 */
export async function pruneChildWebviews(
  liveTabIds: number[],
): Promise<void> {
  if (!isTauriWebRuntime()) return;
  await invoke("web_child_prune", { liveTabIds });
}
