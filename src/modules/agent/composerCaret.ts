export type ComposerCaret = {
  start: number;
  end: number;
  scrollTop: number;
  height: number;
};

export const COMPOSER_MIN_HEIGHT = 96;
export const COMPOSER_DEFAULT_MAX = Math.round(COMPOSER_MIN_HEIGHT * 2.5);
export const COMPOSER_COMPACT_MIN_HEIGHT = 56;
export const COMPOSER_COMPACT_DEFAULT_MAX = 160;

const carets = new Map<string, ComposerCaret>();
let lastHeight = COMPOSER_DEFAULT_MAX;

/** Compute viewport-adaptive minimum textarea height so short windows and float panels keep transcript room. */
export function composerMinHeight(compact = false): number {
  if (typeof window === "undefined") {
    return compact ? COMPOSER_COMPACT_MIN_HEIGHT : COMPOSER_MIN_HEIGHT;
  }
  const vh = window.innerHeight;
  if (!Number.isFinite(vh) || vh <= 0) {
    return compact ? COMPOSER_COMPACT_MIN_HEIGHT : COMPOSER_MIN_HEIGHT;
  }
  return compact
    ? Math.round(Math.min(72, Math.max(44, vh * 0.075)))
    : Math.round(Math.min(96, Math.max(56, vh * 0.09)));
}

/** Compute viewport-adaptive default max textarea height before internal scrolling kicks in. */
export function composerDefaultMaxHeight(compact = false): number {
  if (typeof window === "undefined") {
    return compact ? COMPOSER_COMPACT_DEFAULT_MAX : COMPOSER_DEFAULT_MAX;
  }
  const vh = window.innerHeight;
  if (!Number.isFinite(vh) || vh <= 0) {
    return compact ? COMPOSER_COMPACT_DEFAULT_MAX : COMPOSER_DEFAULT_MAX;
  }
  return compact
    ? Math.round(Math.min(220, Math.max(110, vh * 0.24)))
    : Math.round(Math.min(320, Math.max(140, vh * 0.28)));
}

/** 输入框可拉高到窗口一半，且不低于默认上限。 */
export function composerMaxHeight(compact = false): number {
  const def = composerDefaultMaxHeight(compact);
  if (typeof window === "undefined") return 480;
  return Math.max(def, Math.floor(window.innerHeight * 0.5));
}

export function clampComposerHeight(
  height: number,
  cap = composerMaxHeight(),
  min = composerMinHeight(),
) {
  return Math.min(cap, Math.max(min, Math.round(height)));
}

export function rememberComposer(
  key: string,
  node: HTMLTextAreaElement,
  height?: number,
) {
  const next = clampComposerHeight(
    height ?? carets.get(key)?.height ?? lastHeight,
  );
  carets.set(key, {
    start: node.selectionStart,
    end: node.selectionEnd,
    scrollTop: node.scrollTop,
    height: next,
  });
  lastHeight = next;
}

export function recallComposer(key: string): ComposerCaret | undefined {
  return carets.get(key);
}

export function composerHeight(key?: string, compact = false) {
  return carets.get(key ?? "")?.height ?? (compact ? composerDefaultMaxHeight(true) : lastHeight);
}

export function resetComposerHeight(key: string, compact = false) {
  const def = compact ? composerDefaultMaxHeight(true) : COMPOSER_DEFAULT_MAX;
  const saved = carets.get(key);
  if (saved) carets.set(key, { ...saved, height: def });
  if (!compact) lastHeight = def;
}

export function applyComposerHeight(node: HTMLTextAreaElement, cap: number, compact?: boolean) {
  const isCompact =
    compact ??
    (typeof node.closest === "function" && Boolean(node.closest(".agent-composer-compact")));
  const minBound = composerMinHeight(isCompact);
  const next = clampComposerHeight(cap, composerMaxHeight(isCompact), minBound);
  node.style.maxHeight = `${next}px`;
  // 先释放旧高度，否则 scrollHeight 至少等于上一次拉伸后的可视高度。
  node.style.height = "auto";
  const singleLine = node.rows === 1;
  if (singleLine && !node.value) return;
  const min = singleLine ? 0 : minBound;
  node.style.height = `${Math.min(next, Math.max(min, node.scrollHeight))}px`;
}

export function restoreComposer(
  node: HTMLTextAreaElement,
  saved?: ComposerCaret,
) {
  const cap = saved?.height ?? lastHeight;
  applyComposerHeight(node, cap);
  if (!saved) return cap;
  const length = node.value.length;
  const start = Math.min(saved.start, length);
  const end = Math.min(saved.end, length);
  node.setSelectionRange(start, end);
  node.scrollTop = saved.scrollTop;
  return cap;
}
