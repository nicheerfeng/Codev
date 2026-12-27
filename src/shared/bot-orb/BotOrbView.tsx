import {
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { convertFileSrc, isTauri, popupBotOrbMenu, type BotAppearancePack } from "@/shared/ipc";
import {
  BUILTIN_DAOGE_PACK,
  DEFAULT_APPEARANCE_ID,
  isBuiltinAppearance,
} from "./appearance";
import { LivingSpriteRenderer } from "./LivingSpriteRenderer";
import { PlushBuddyRenderer } from "./PlushBuddyRenderer";
import { QuantumDotsRenderer } from "./QuantumDotsRenderer";
import { SpritePetRenderer } from "./SpritePetRenderer";
import type { BotOrbMood, LivingSpritePaletteId } from "./types";
import { WidgetSkinRenderer } from "./WidgetSkinRenderer";
import "./orbCore.css";

export const BOT_ORB_DOUBLE_CLICK_MS = 380;
const DRAG_THRESHOLD_PX = 4;

const STELLAR_PALETTES: Record<
  LivingSpritePaletteId,
  { nebulaA: string; nebulaB: string; core: string; arc: string }
> = {
  graphite: { nebulaA: "#94a3b8", nebulaB: "#38bdf8", core: "#f8fafc", arc: "#cbd5e1" },
  sky: { nebulaA: "#38bdf8", nebulaB: "#818cf8", core: "#e0f2fe", arc: "#7dd3fc" },
  peach: { nebulaA: "#fb923c", nebulaB: "#f43f5e", core: "#fff7ed", arc: "#fda4af" },
  mint: { nebulaA: "#34d399", nebulaB: "#2dd4bf", core: "#ecfdf5", arc: "#6ee7b7" },
  aurora: { nebulaA: "#c084fc", nebulaB: "#6366f1", core: "#f5f3ff", arc: "#d8b4fe" },
};

/**
 * Deep-space obsidian liquid-nebula Stellar Core:
 * multi-layered off-center aurora fluid glow, precision crescent arc, specular star core,
 * and curved glass dome reflection (crisp at 30px without dated atom ellipses).
 */
function StellarCoreGlyph({
  size,
  mood,
  paletteId,
}: {
  size: number;
  mood: BotOrbMood;
  paletteId?: LivingSpritePaletteId;
}) {
  const uid = useId().replace(/:/g, "");
  const base =
    mood === "working"
      ? { nebulaA: "#34d399", nebulaB: "#38bdf8", core: "#ecfdf5", arc: "#6ee7b7" }
      : mood === "alert"
        ? { nebulaA: "#fbbf24", nebulaB: "#f97316", core: "#fef9c3", arc: "#fde68a" }
        : STELLAR_PALETTES[paletteId ?? "graphite"] ?? STELLAR_PALETTES.graphite;

  const nebA = `stellar-neba-${uid}`;
  const nebB = `stellar-nebb-${uid}`;
  const coreId = `stellar-core-${uid}`;
  const clipId = `stellar-clip-${uid}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 36 36"
      className={`bot-orb-glyph bot-stellar-svg is-${mood}`}
      aria-hidden="true"
    >
      <defs>
        <clipPath id={clipId}>
          <circle cx="18" cy="18" r="16.2" />
        </clipPath>
        <radialGradient id={nebA} cx="38%" cy="36%" r="58%">
          <stop offset="0%" stopColor={base.nebulaA} stopOpacity="0.86" />
          <stop offset="62%" stopColor={base.nebulaA} stopOpacity="0.22" />
          <stop offset="100%" stopColor={base.nebulaA} stopOpacity="0" />
        </radialGradient>
        <radialGradient id={nebB} cx="66%" cy="64%" r="56%">
          <stop offset="0%" stopColor={base.nebulaB} stopOpacity="0.82" />
          <stop offset="60%" stopColor={base.nebulaB} stopOpacity="0.2" />
          <stop offset="100%" stopColor={base.nebulaB} stopOpacity="0" />
        </radialGradient>
        <radialGradient id={coreId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="45%" stopColor={base.core} stopOpacity="0.92" />
          <stop offset="100%" stopColor={base.nebulaA} stopOpacity="0" />
        </radialGradient>

      </defs>

      <g clipPath={`url(#${clipId})`}>
        {/* Off-center fluid aurora clouds with slow differential rotation */}
        <g className="bot-stellar-nebula-a">
          <ellipse cx="14.5" cy="14.8" rx="11.5" ry="9.2" fill={`url(#${nebA})`} />
        </g>
        <g className="bot-stellar-nebula-b">
          <ellipse cx="21.8" cy="21.2" rx="10.8" ry="8.8" fill={`url(#${nebB})`} />
        </g>

        {/* Luminous star-point singularity core */}
        <circle cx="18" cy="18" r="7.4" fill={`url(#${coreId})`} />
        <circle cx="18" cy="18" r="2.2" fill="#ffffff" />

        {/* Curved upper glass dome reflection */}
        <path
          d="M8.5 11.2 C11.4 6.8, 17.8 5.4, 24.4 7.6"
          fill="none"
          stroke="#ffffff"
          strokeOpacity="0.38"
          strokeWidth="1.35"
          strokeLinecap="round"
        />
      </g>
    </svg>
  );
}

export interface BotOrbViewProps {
  mode: "float-window" | "preview";
  mood: BotOrbMood;
  needsYouCount: number;
  botName?: string;
  alwaysOnTop?: boolean;
  orbSize?: number;
  petSize?: number;
  idleOpacity?: number;
  appearanceId?: string;
  spritePalette?: LivingSpritePaletteId;
  activePack?: BotAppearancePack;
  appearancePacks?: BotAppearancePack[];
  onOpen: () => void;
  onOpenIsland?: () => void;
  onOrbHoverChange?: (hovered: boolean) => void;
  title?: string;
}

/**
 * Zero-dependency Bot Orb view shared by the standalone `bot.html` float window
 * and the main window settings preview. In `float-window` mode, native HTML
 * `title` is omitted so hover hints render in the dedicated `bot-overlay` window.
 */
export function BotOrbView({
  mode,
  mood,
  needsYouCount,
  botName,
  alwaysOnTop = true,
  orbSize = 30,
  petSize = 44,
  idleOpacity = 0.88,
  appearanceId = DEFAULT_APPEARANCE_ID,
  spritePalette,
  activePack: activePackProp,
  appearancePacks = [],
  onOpen,
  onOpenIsland,
  onOrbHoverChange,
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
    appearanceId === "builtin:daoge"
      ? BUILTIN_DAOGE_PACK
      : activePackProp ??
        (isBuiltinAppearance(appearanceId)
          ? undefined
          : appearancePacks.find((p) => p.id === appearanceId));
  const isLivingSprite = !activePack && appearanceId === "builtin:living-sprite";
  const isPlushBuddy = !activePack && appearanceId === "builtin:plush-buddy";
  const isQuantumDots = !activePack && appearanceId === "builtin:quantum-dots";
  const isWidgetSkin = activePack?.kind === "widget" && Boolean(activePack.htmlContent);
  const isSpritePet = activePack?.kind === "sprite";
  const isImageAvatar = activePack?.kind === "image";
  const isFrameless =
    isSpritePet || isLivingSprite || isPlushBuddy || isQuantumDots || isWidgetSkin;
  const renderSize =
    isSpritePet || appearanceId === "builtin:daoge"
      ? petSize
      : isLivingSprite || isPlushBuddy || isWidgetSkin
        ? Math.max(40, orbSize + 10)
        : isQuantumDots
          ? Math.max(32, orbSize + 2)
          : isImageAvatar
            ? Math.max(32, orbSize)
            : orbSize;
  const pointerAngleDeg =
    hovered && Math.hypot(parallax.x, parallax.y) > 0.25
      ? (Math.atan2(parallax.y, parallax.x) * 180) / Math.PI
      : undefined;

  const displayName = botName?.trim() || "总管家";
  const label =
    title ??
    (needsYouCount > 0
      ? `${displayName} · ${needsYouCount} 项待拍板`
      : mood === "working"
        ? `${displayName} · 运行中`
        : displayName);

  const handlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    setPressed(true);
    if (mode === "preview") return;
    onOrbHoverChange?.(false);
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
      onOrbHoverChange?.(false);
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
      title={mode === "preview" ? `${label}\n双击或点击预览` : undefined}
      className={`${
        isFrameless
          ? "bot-pet-btn"
          : isImageAvatar
            ? "bot-orb-btn is-image-avatar"
            : "bot-orb-btn is-stellar-tech"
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
      onPointerEnter={() => {
        setHovered(true);
        onOrbHoverChange?.(true);
      }}
      onPointerLeave={() => {
        setPressed(false);
        setHovered(false);
        setParallax({ x: 0, y: 0 });
        onOrbHoverChange?.(false);
      }}
      onContextMenu={handleContextMenu}
      onClick={(event) => {
        if (mode === "preview") {
          event.preventDefault();
          onOpen();
        }
      }}
    >
      {isImageAvatar && (
        <svg className="bot-orb-ring" viewBox="0 0 40 40" aria-hidden="true">
          <circle
            cx="20"
            cy="20"
            r="18.2"
            fill="none"
            stroke="currentColor"
            strokeOpacity="0.28"
            strokeWidth="1.2"
          />
          <circle
            cx="20"
            cy="20"
            r="18.2"
            fill="none"
            stroke="currentColor"
            strokeOpacity={mood === "idle" ? "0.9" : "1"}
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeDasharray={mood === "working" ? "26 88" : "20 34 10 50"}
          />
        </svg>
      )}

      {!activePack && !isLivingSprite && !isPlushBuddy && !isQuantumDots && (
        <>
          <span className="bot-orb-sheen" aria-hidden="true" />
          <StellarCoreGlyph size={renderSize} mood={mood} paletteId={spritePalette} />
        </>
      )}

      {isLivingSprite && (
        <LivingSpriteRenderer
          mood={mood}
          hovered={hovered}
          pressed={pressed}
          size={renderSize}
          parallax={parallax}
          paletteId={spritePalette}
        />
      )}

      {isPlushBuddy && (
        <PlushBuddyRenderer
          mood={mood}
          hovered={hovered}
          pressed={pressed}
          size={renderSize}
          parallax={parallax}
          paletteId={spritePalette}
        />
      )}

      {isQuantumDots && (
        <QuantumDotsRenderer
          mood={mood}
          size={renderSize}
          paletteId={spritePalette}
          parallax={parallax}
          hovered={hovered}
        />
      )}

      {isWidgetSkin && activePack?.htmlContent && (
        <WidgetSkinRenderer
          htmlContent={activePack.htmlContent}
          mood={mood}
          hovered={hovered}
          pressed={pressed}
          needsYouCount={needsYouCount}
          parallax={parallax}
          size={renderSize}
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
          {mood !== "idle" && (
            <span className={`bot-pet-status-dot is-${mood}`} aria-hidden="true" />
          )}
        </>
      )}

      {needsYouCount > 0 && (
        <span
          className="bot-orb-badge"
          role={onOpenIsland ? "button" : undefined}
          title={onOpenIsland ? `点击快速处理 ${needsYouCount} 项待拍板` : undefined}
          onPointerDown={(event) => {
            if (!onOpenIsland) return;
            event.stopPropagation();
          }}
          onClick={(event) => {
            if (!onOpenIsland) return;
            event.preventDefault();
            event.stopPropagation();
            onOpenIsland();
          }}
        >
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
