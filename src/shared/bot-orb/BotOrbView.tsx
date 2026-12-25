import {
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { convertFileSrc, isTauri, popupBotOrbMenu, type BotAppearancePack } from "@/shared/ipc";
import { DEFAULT_APPEARANCE_ID, isBuiltinAppearance } from "./appearance";
import { LivingSpriteRenderer } from "./LivingSpriteRenderer";
import { SpritePetRenderer } from "./SpritePetRenderer";
import type { BotOrbMood } from "./types";
import "./orbCore.css";

export const BOT_ORB_DOUBLE_CLICK_MS = 380;
const DRAG_THRESHOLD_PX = 4;

function BuiltinGlyph({
  appearanceId,
  glyphSize,
}: {
  appearanceId: string;
  glyphSize: number;
}) {
  return (
    <svg
      width={glyphSize}
      height={glyphSize}
      viewBox="0 0 24 24"
      className="bot-orb-glyph"
      aria-hidden="true"
    >
      {appearanceId === "builtin:minimal-dot" ? (
        <circle cx="12" cy="12" r="2.6" fill="currentColor" />
      ) : (
        <>
          <ellipse
            cx="12"
            cy="12"
            rx="8.4"
            ry="3.1"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.2"
            transform="rotate(-28 12 12)"
          />
          <ellipse
            cx="12"
            cy="12"
            rx="8.4"
            ry="3.1"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.05"
            strokeOpacity="0.52"
            transform="rotate(32 12 12)"
          />
          <circle cx="12" cy="12" r="1.95" fill="currentColor" />
        </>
      )}
    </svg>
  );
}

export interface BotOrbViewProps {
  mode: "float-window" | "preview";
  mood: BotOrbMood;
  needsYouCount: number;
  alwaysOnTop?: boolean;
  orbSize?: number;
  petSize?: number;
  idleOpacity?: number;
  appearanceId?: string;
  activePack?: BotAppearancePack;
  appearancePacks?: BotAppearancePack[];
  onOpen: () => void;
  title?: string;
}

/**
 * Zero-dependency Bot Orb view shared by the standalone `bot.html` float window
 * and the main window settings preview. In `float-window` mode, opening uses
 * double-click (380ms) or keyboard Enter/Space, matching the tooltip contract.
 */
export function BotOrbView({
  mode,
  mood,
  needsYouCount,
  alwaysOnTop = true,
  orbSize = 30,
  petSize = 44,
  idleOpacity = 0.88,
  appearanceId = DEFAULT_APPEARANCE_ID,
  activePack: activePackProp,
  appearancePacks = [],
  onOpen,
  title,
}: BotOrbViewProps) {
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    moved: boolean;
    nativeDragStarted: boolean;
  } | null>(null);
  const lastTapAtRef = useRef(0);
  const [parallax, setParallax] = useState({ x: 0, y: 0 });
  const [hovered, setHovered] = useState(false);
  const [pressed, setPressed] = useState(false);

  const activePack =
    activePackProp ??
    (isBuiltinAppearance(appearanceId)
      ? undefined
      : appearancePacks.find((p) => p.id === appearanceId));
  const isLivingSprite = !activePack && appearanceId === "builtin:living-sprite";
  const isSpritePet = activePack?.kind === "sprite";
  const isImageAvatar = activePack?.kind === "image";
  const renderSize = isSpritePet
    ? petSize
    : isLivingSprite
      ? Math.max(38, orbSize + 10)
      : isImageAvatar
        ? Math.max(32, orbSize)
        : orbSize;
  const glyphSize = Math.max(12, Math.round(orbSize * 0.54));
  const pointerAngleDeg =
    hovered && Math.hypot(parallax.x, parallax.y) > 0.25
      ? (Math.atan2(parallax.y, parallax.x) * 180) / Math.PI
      : undefined;

  const label =
    title ??
    (needsYouCount > 0
      ? `Bot 管家（${needsYouCount} 项待拍板）`
      : mood === "working"
        ? "Bot 管家（运行中）"
        : "Bot 管家");

  const handlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    setPressed(true);
    if (mode === "preview") return;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
      nativeDragStarted: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      const nx = ((event.clientX - rect.left) / rect.width - 0.5) * 2;
      const ny = ((event.clientY - rect.top) / rect.height - 0.5) * 2;
      setParallax({
        x: Math.max(-1, Math.min(1, nx)),
        y: Math.max(-1, Math.min(1, ny)),
      });
    }

    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
    drag.moved = true;
    lastTapAtRef.current = 0;

    if (mode === "float-window" && !drag.nativeDragStarted && isTauri()) {
      drag.nativeDragStarted = true;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      dragRef.current = null;
      void getCurrentWindow().startDragging().catch(() => {});
    }
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    setPressed(false);
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    dragRef.current = null;
    if (!drag.moved) {
      const now = performance.now();
      if (lastTapAtRef.current > 0 && now - lastTapAtRef.current <= BOT_ORB_DOUBLE_CLICK_MS) {
        lastTapAtRef.current = 0;
        onOpen();
      } else {
        lastTapAtRef.current = now;
      }
    }
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      lastTapAtRef.current = 0;
      onOpen();
    }
  };

  const handleContextMenu = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (mode === "float-window") {
      event.preventDefault();
      event.stopPropagation();
      lastTapAtRef.current = 0;
      if (isTauri()) {
        void popupBotOrbMenu(false, alwaysOnTop).catch(() => {});
      }
    }
  };

  const style = {
    "--bot-orb-size": `${renderSize}px`,
    "--bot-orb-idle-opacity": String(idleOpacity),
    "--orb-px": parallax.x.toFixed(2),
    "--orb-py": parallax.y.toFixed(2),
  } as CSSProperties;

  const entryButton = (
    <button
      type="button"
      data-bot-orb=""
      data-bot-appearance={activePack ? activePack.kind : appearanceId}
      data-no-drag
      aria-label={label}
      title={
        mode === "float-window"
          ? `${label}\n双击打开 · 按住拖动 · 右键菜单`
          : `${label}\n双击或点击预览`
      }
      className={`${
        isSpritePet || isLivingSprite
          ? "bot-pet-btn"
          : isImageAvatar
            ? "bot-orb-btn is-image-avatar"
            : "bot-orb-btn"
      } is-${mood}`}
      style={style}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={() => {
        setPressed(false);
        dragRef.current = null;
      }}
      onKeyDown={handleKeyDown}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => {
        setPressed(false);
        setHovered(false);
        setParallax({ x: 0, y: 0 });
      }}
      onContextMenu={handleContextMenu}
      onClick={(event) => {
        if (mode === "preview") {
          event.preventDefault();
          onOpen();
        }
      }}
    >
      {!isSpritePet && !isLivingSprite && (
        <svg className="bot-orb-ring" viewBox="0 0 40 40" aria-hidden="true">
          <circle
            cx="20"
            cy="20"
            r="18.2"
            fill="none"
            stroke="currentColor"
            strokeOpacity="0.34"
            strokeWidth="1.2"
          />
          <circle
            cx="20"
            cy="20"
            r="18.2"
            fill="none"
            stroke="currentColor"
            strokeOpacity={mood === "idle" ? "0.82" : "0.98"}
            strokeWidth="1.45"
            strokeLinecap="round"
            strokeDasharray={mood === "working" ? "24 90" : "22 92"}
          />
        </svg>
      )}

      {!activePack && !isLivingSprite && (
        <>
          <span className="bot-orb-sheen" aria-hidden="true" />
          <BuiltinGlyph appearanceId={appearanceId} glyphSize={glyphSize} />
        </>
      )}

      {isLivingSprite && (
        <LivingSpriteRenderer
          mood={mood}
          hovered={hovered}
          pressed={pressed}
          size={renderSize}
          parallax={parallax}
        />
      )}

      {isImageAvatar && activePack && (
        <span className="bot-orb-image-clip">
          <img
            src={convertFileSrc(activePack.assetPath)}
            alt={activePack.displayName}
            draggable={false}
            className="bot-orb-image"
          />
        </span>
      )}

      {isSpritePet && activePack && (
        <>
          <SpritePetRenderer
            pack={activePack}
            mood={mood}
            hovered={hovered}
            size={renderSize}
            pointerAngleDeg={pointerAngleDeg}
          />
          <span className={`bot-pet-status-ring is-${mood}`} aria-hidden="true" />
        </>
      )}

      {needsYouCount > 0 && (
        <span className="bot-orb-badge" aria-hidden="true">
          {needsYouCount > 99 ? "99+" : needsYouCount}
        </span>
      )}
    </button>
  );

  if (mode === "preview") {
    return (
      <div style={{ display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
        {entryButton}
      </div>
    );
  }

  return <div className="bot-orb-float-stage">{entryButton}</div>;
}
