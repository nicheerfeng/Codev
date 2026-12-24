import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  convertFileSrc,
  isTauri,
  popupBotOrbMenu,
  type BotAppearancePack,
} from "@/shared/ipc";
import "./orb.css";

type OrbMood = "idle" | "working" | "alert";

const DOUBLE_CLICK_MS = 380;

function resolveSpriteRow(
  mood: OrbMood,
  hovered: boolean,
  spriteVersion = 2,
  pointerActive = false,
): number {
  if (mood === "alert") return 6;
  if (mood === "working") return 7;
  if (hovered) return spriteVersion >= 2 && pointerActive ? 9 : 3;
  return 0;
}

function resolveSpriteCol(
  frame: number,
  cols: number,
  pointerAngleDeg?: number,
  lookRow = false,
): number {
  if (lookRow && typeof pointerAngleDeg === "number" && Number.isFinite(pointerAngleDeg)) {
    const normalized = ((pointerAngleDeg % 360) + 360) % 360;
    return Math.floor((normalized / 360) * cols) % cols;
  }
  return frame % Math.max(1, cols);
}

function FloatSprite({
  pack,
  mood,
  hovered,
  size,
  pointerAngleDeg,
}: {
  pack: BotAppearancePack;
  mood: OrbMood;
  hovered: boolean;
  size: number;
  pointerAngleDeg?: number;
}) {
  const cols = Math.max(1, pack.cols ?? 8);
  const spriteVersion = pack.spriteVersion ?? 2;
  const rows = Math.max(1, pack.rows ?? (spriteVersion >= 2 ? 11 : 9));
  const fps = Math.max(1, Math.min(24, pack.fps ?? 8));
  const [frame, setFrame] = useState(0);
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReducedMotion(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    if (reducedMotion) {
      setFrame(0);
      return;
    }
    const intervalMs = Math.round(1000 / (mood === "working" ? Math.min(24, fps + 2) : fps));
    const timer = window.setInterval(() => {
      setFrame((cur) => (cur + 1) % cols);
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [cols, fps, mood, reducedMotion]);

  const row = resolveSpriteRow(mood, hovered, spriteVersion, typeof pointerAngleDeg === "number");
  const safeRow = Math.min(rows - 1, Math.max(0, row));
  const col = resolveSpriteCol(frame, cols, pointerAngleDeg, safeRow >= 9);
  const posX = cols > 1 ? (col / (cols - 1)) * 100 : 0;
  const posY = rows > 1 ? (safeRow / (rows - 1)) * 100 : 0;

  return (
    <span
      aria-hidden="true"
      className="bot-sprite-frame"
      style={{
        width: size,
        height: size,
        backgroundImage: `url("${convertFileSrc(pack.assetPath)}")`,
        backgroundSize: `${cols * 100}% ${rows * 100}%`,
        backgroundPosition: `${posX}% ${posY}%`,
        imageRendering: pack.pixelated ? "pixelated" : "auto",
      }}
    />
  );
}

function BuiltinGlyph({ appearanceId, glyphSize }: { appearanceId: string; glyphSize: number }) {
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

export interface FloatOrbProps {
  mood: OrbMood;
  needsYouCount: number;
  alwaysOnTop: boolean;
  orbSize: number;
  petSize: number;
  idleOpacity: number;
  appearanceId: string;
  activePack?: BotAppearancePack;
  onOpen: () => void;
}

export function FloatOrb({
  mood,
  needsYouCount,
  alwaysOnTop,
  orbSize,
  petSize,
  idleOpacity,
  appearanceId,
  activePack,
  onOpen,
}: FloatOrbProps) {
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    moved: boolean;
    nativeDragStarted: boolean;
  } | null>(null);
  const lastTapAtRef = useRef<number>(0);
  const [parallax, setParallax] = useState({ x: 0, y: 0 });
  const [hovered, setHovered] = useState(false);

  const isSpritePet = activePack?.kind === "sprite";
  const isImageAvatar = activePack?.kind === "image";
  const renderSize = isSpritePet ? petSize : isImageAvatar ? Math.max(32, orbSize) : orbSize;
  const glyphSize = Math.max(12, Math.round(orbSize * 0.54));
  const pointerAngleDeg =
    hovered && Math.hypot(parallax.x, parallax.y) > 0.25
      ? (Math.atan2(parallax.y, parallax.x) * 180) / Math.PI
      : undefined;

  const label =
    needsYouCount > 0
      ? `Bot 管家（${needsYouCount} 项待拍板）`
      : mood === "working"
        ? "Bot 管家（运行中）"
        : "Bot 管家";

  const handlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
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
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true;
    lastTapAtRef.current = 0;

    if (!drag.nativeDragStarted && isTauri()) {
      drag.nativeDragStarted = true;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      dragRef.current = null;
      void getCurrentWindow().startDragging().catch(() => {});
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
      const now = performance.now();
      if (lastTapAtRef.current > 0 && now - lastTapAtRef.current <= DOUBLE_CLICK_MS) {
        lastTapAtRef.current = 0;
        onOpen();
      } else {
        lastTapAtRef.current = now;
      }
    }
  };

  const handleContextMenu = (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    lastTapAtRef.current = 0;
    if (isTauri()) {
      void popupBotOrbMenu(false, alwaysOnTop).catch(() => {});
    }
  };

  const style = {
    "--bot-orb-size": `${renderSize}px`,
    "--bot-orb-idle-opacity": String(idleOpacity),
    "--orb-px": parallax.x.toFixed(2),
    "--orb-py": parallax.y.toFixed(2),
  } as CSSProperties;

  return (
    <div className="bot-orb-float-stage">
      <button
        type="button"
        data-bot-orb=""
        data-bot-appearance={activePack ? activePack.kind : appearanceId}
        data-no-drag
        aria-label={label}
        title={`${label}\n双击打开 · 按住拖动 · 右键菜单`}
        className={`${isSpritePet ? "bot-pet-btn" : isImageAvatar ? "bot-orb-btn is-image-avatar" : "bot-orb-btn"} is-${mood}`}
        style={style}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={() => {
          dragRef.current = null;
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            lastTapAtRef.current = 0;
            onOpen();
          }
        }}
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => {
          setHovered(false);
          setParallax({ x: 0, y: 0 });
        }}
        onContextMenu={handleContextMenu}
      >
        {!isSpritePet && (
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

        {!activePack && (
          <>
            <span className="bot-orb-sheen" aria-hidden="true" />
            <BuiltinGlyph appearanceId={appearanceId} glyphSize={glyphSize} />
          </>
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
            <FloatSprite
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
    </div>
  );
}
