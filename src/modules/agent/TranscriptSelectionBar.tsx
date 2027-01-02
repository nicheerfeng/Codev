import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";

export type TranscriptSelectionAction = {
  text: string;
  entryId?: string;
};

type BarPosition = {
  top: number;
  left: number;
  text: string;
  entryId?: string;
};

function resolveEntryId(node: Node | null, root: HTMLElement): string | undefined {
  let current: Node | null = node;
  while (current && current !== root) {
    if (current instanceof HTMLElement) {
      const id = current.dataset.entryId;
      if (id) return id;
    }
    current = current.parentNode;
  }
  return undefined;
}

function readSelectionInside(root: HTMLElement): BarPosition | null {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const text = sel.toString().trim();
  if (!text) return null;
  const range = sel.getRangeAt(0);
  const common = range.commonAncestorContainer;
  if (!root.contains(common)) return null;
  const rect = range.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null;
  const barWidth = 204;
  const barHeight = 32;
  const margin = 8;
  const preferBelow = rect.bottom + margin + barHeight <= window.innerHeight - margin;
  const top = preferBelow
    ? rect.bottom + 6
    : Math.max(margin, rect.top - barHeight - 6);
  const centerLeft = rect.left + rect.width / 2 - barWidth / 2;
  const left = Math.max(
    margin,
    Math.min(centerLeft, window.innerWidth - barWidth - margin),
  );
  const entryId =
    resolveEntryId(range.endContainer, root) ??
    resolveEntryId(range.startContainer, root);
  return { top, left, text, entryId };
}

/**
 * Floating selection toolbar (`引用 Ctrl+L | 旁路提问 Ctrl+E`) anchored near selected
 * transcript text via a `document.body` portal so it stays crisp over virtualized rows.
 */
export function TranscriptSelectionBar({
  containerRef,
  canSideAsk,
  onQuote,
  onSideAsk,
}: {
  containerRef: RefObject<HTMLElement | null>;
  canSideAsk: boolean;
  onQuote: (action: TranscriptSelectionAction) => void;
  onSideAsk: (action: TranscriptSelectionAction) => void;
}) {
  const [pos, setPos] = useState<BarPosition | null>(null);
  const mouseDownRef = useRef(false);
  const syncTimerRef = useRef<number | null>(null);

  const cancelScheduledSync = useCallback(() => {
    if (syncTimerRef.current !== null) {
      window.clearTimeout(syncTimerRef.current);
      syncTimerRef.current = null;
    }
  }, []);

  const sync = useCallback(() => {
    const root = containerRef.current;
    if (!root) {
      setPos(null);
      return;
    }
    setPos(readSelectionInside(root));
  }, [containerRef]);

  const clearAndRun = useCallback(
    (
      action: BarPosition,
      handler: (payload: TranscriptSelectionAction) => void,
    ) => {
      cancelScheduledSync();
      window.getSelection()?.removeAllRanges();
      setPos(null);
      handler({ text: action.text, entryId: action.entryId });
    },
    [cancelScheduledSync],
  );

  useEffect(() => {
    const onMouseDown = () => {
      mouseDownRef.current = true;
      cancelScheduledSync();
    };
    const onMouseUp = () => {
      mouseDownRef.current = false;
      cancelScheduledSync();
      window.requestAnimationFrame(sync);
    };
    const onWindowBlur = () => {
      mouseDownRef.current = false;
      cancelScheduledSync();
    };
    const onSelectionChange = () => {
      const root = containerRef.current;
      if (!root) {
        cancelScheduledSync();
        setPos(null);
        return;
      }
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.toString().trim()) {
        cancelScheduledSync();
        setPos(null);
        return;
      }
      if (mouseDownRef.current) return;
      cancelScheduledSync();
      syncTimerRef.current = window.setTimeout(() => {
        syncTimerRef.current = null;
        sync();
      }, 120);
    };
    const onScroll = () => {
      cancelScheduledSync();
      setPos(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const root = containerRef.current;
      if (!root) return;
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key !== "l" && key !== "e") return;
      const current = readSelectionInside(root);
      if (!current) return;
      if (key === "e" && !canSideAsk) return;
      event.preventDefault();
      event.stopPropagation();
      if (key === "l") clearAndRun(current, onQuote);
      else clearAndRun(current, onSideAsk);
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("mouseup", onMouseUp);
    document.addEventListener("selectionchange", onSelectionChange);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", onWindowBlur);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    return () => {
      cancelScheduledSync();
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("mouseup", onMouseUp);
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", onWindowBlur);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
    };
  }, [cancelScheduledSync, containerRef, canSideAsk, clearAndRun, onQuote, onSideAsk, sync]);

  if (!pos || typeof document === "undefined") return null;

  return createPortal(
    <div
      role="toolbar"
      aria-label="选中文本操作"
      data-slot="popover-content"
      data-transcript-selection-bar=""
      style={{
        position: "fixed",
        top: pos.top,
        left: pos.left,
        zIndex: 60,
      }}
      className="flex items-center divide-x divide-border/60 overflow-hidden rounded-full border border-border/70 bg-popover px-0.5 py-0.5 text-[11px] text-popover-foreground shadow-lg"
      onMouseDown={(e) => {
        // Keep the browser selection alive until click fires.
        e.preventDefault();
      }}
    >
      <button
        type="button"
        onClick={() => clearAndRun(pos, onQuote)}
        className="flex items-center gap-1 rounded-l-full px-2.5 py-1 transition-colors hover:bg-accent hover:text-accent-foreground"
      >
        <span>引用</span>
        <kbd className="font-mono text-[10px] text-muted-foreground">Ctrl+L</kbd>
      </button>
      {canSideAsk && (
        <button
          type="button"
          onClick={() => clearAndRun(pos, onSideAsk)}
          className="flex items-center gap-1 rounded-r-full px-2.5 py-1 transition-colors hover:bg-accent hover:text-accent-foreground"
        >
          <span>旁路提问</span>
          <kbd className="font-mono text-[10px] text-muted-foreground">Ctrl+E</kbd>
        </button>
      )}
    </div>,
    document.body,
  );
}
