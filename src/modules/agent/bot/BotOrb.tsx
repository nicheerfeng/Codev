import { useRef, type PointerEvent as ReactPointerEvent } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri } from "@/shared/ipc";
import type { BotOrbMood, BotOrbPosition } from "./types";
import "./bot.css";

interface BotOrbProps {
  mode: "in-app" | "float-window";
  mood: BotOrbMood;
  needsYouCount: number;
  position?: BotOrbPosition;
  onPositionChange?: (pos: BotOrbPosition) => void;
  onOpen: () => void;
  title?: string;
}

function clampOrbPosition(
  pos: BotOrbPosition,
  container?: HTMLElement | null,
): BotOrbPosition {
  const w = container?.clientWidth ?? (typeof window !== "undefined" ? window.innerWidth : 900);
  const h = container?.clientHeight ?? (typeof window !== "undefined" ? window.innerHeight : 700);
  return {
    right: Math.max(12, Math.min(pos.right, Math.max(12, w - 68))),
    bottom: Math.max(16, Math.min(pos.bottom, Math.max(16, h - 72))),
  };
}

export function BotOrb({
  mode,
  mood,
  needsYouCount,
  position = { right: 20, bottom: 112 },
  onPositionChange,
  onOpen,
  title,
}: BotOrbProps) {
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originRight: number;
    originBottom: number;
    moved: boolean;
    nativeDragStarted: boolean;
  } | null>(null);
  const anchorRef = useRef<HTMLDivElement>(null);

  const label =
    title ??
    (needsYouCount > 0
      ? `Bot 管家（${needsYouCount} 项待你拍板）`
      : mood === "working"
        ? "Bot 管家（运行中）"
        : "打开 Bot 管家工作台");

  const handlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originRight: position.right,
      originBottom: position.bottom,
      moved: false,
      nativeDragStarted: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < 5) return;
    drag.moved = true;

    if (mode === "float-window") {
      if (!drag.nativeDragStarted && isTauri()) {
        drag.nativeDragStarted = true;
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
        dragRef.current = null;
        void getCurrentWindow().startDragging().catch(() => {});
      }
      return;
    }

    if (onPositionChange) {
      const container = anchorRef.current?.offsetParent as HTMLElement | null;
      onPositionChange(
        clampOrbPosition(
          {
            right: drag.originRight - dx,
            bottom: drag.originBottom - dy,
          },
          container,
        ),
      );
    }
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    dragRef.current = null;
    if (!drag.moved) {
      onOpen();
    }
  };

  const handlePointerCancel = () => {
    dragRef.current = null;
  };

  const orbButton = (
    <button
      type="button"
      data-bot-orb=""
      data-no-drag
      aria-label={label}
      title={`${label}${mode === "float-window" ? "\n拖动可移动悬浮球位置" : "\n可拖拽避让输入框"}`}
      className={`bot-orb-btn is-${mood}`}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
    >
      <span className="bot-orb-gloss" aria-hidden="true" />
      <svg className="bot-orb-ring" viewBox="0 0 64 64" aria-hidden="true">
        <ellipse
          cx="32"
          cy="32"
          rx="29"
          ry="13"
          fill="none"
          stroke="rgba(255,255,255,0.45)"
          strokeWidth="1.5"
          strokeDasharray="18 22"
          strokeLinecap="round"
        />
      </svg>
      <svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true">
        <rect
          x="5"
          y="7"
          width="14"
          height="11"
          rx="5"
          fill="rgba(255,255,255,0.92)"
        />
        <line
          x1="12"
          y1="3.5"
          x2="12"
          y2="7"
          stroke="rgba(255,255,255,0.92)"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
        <circle cx="12" cy="3" r="1.4" fill="rgba(255,255,255,0.95)" />
        <circle cx="9.2" cy="12.5" r="1.55" fill={mood === "alert" ? "#be123c" : "#0f172a"} />
        <circle cx="14.8" cy="12.5" r="1.55" fill={mood === "alert" ? "#be123c" : "#0f172a"} />
        <path
          d={mood === "alert" ? "M9.5 15.6c.8-.9 4.2-.9 5 0" : "M9.5 15.2c.8.8 4.2.8 5 0"}
          fill="none"
          stroke={mood === "alert" ? "#be123c" : "#334155"}
          strokeWidth="1.35"
          strokeLinecap="round"
        />
      </svg>
      {needsYouCount > 0 && (
        <span className="bot-orb-badge" aria-hidden="true">
          {needsYouCount > 99 ? "99+" : needsYouCount}
        </span>
      )}
    </button>
  );

  if (mode === "float-window") {
    return <div className="bot-orb-float-stage">{orbButton}</div>;
  }

  return (
    <div
      ref={anchorRef}
      className="bot-orb-anchor"
      style={{ right: position.right, bottom: position.bottom }}
    >
      {orbButton}
    </div>
  );
}
