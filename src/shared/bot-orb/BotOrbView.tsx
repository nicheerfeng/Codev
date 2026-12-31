import { useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { convertFileSrc, isTauri, popupBotOrbMenu, type BotAppearancePack } from "@/shared/ipc";
import {
  BUILTIN_DAOGE_PACK,
  DEFAULT_APPEARANCE_ID,
  findBuiltinAppearance,
} from "./appearance";
import { LivingSpriteRenderer } from "./LivingSpriteRenderer";
import { PlushBuddyRenderer } from "./PlushBuddyRenderer";
import type { BotGestureId } from "./pose/types";
import { QuantumDotsRenderer } from "./QuantumDotsRenderer";
import { SpritePetRenderer } from "./SpritePetRenderer";
import { StellarCoreRenderer } from "./StellarCoreRenderer";
import type { BotOrbMood, LivingSpritePaletteId } from "./types";
import { WidgetSkinRenderer } from "./WidgetSkinRenderer";
import "./orbCore.css";

export const BOT_ORB_DOUBLE_CLICK_MS = 380;
const DRAG_THRESHOLD_PX = 4;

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
  const [gesture, setGesture] = useState<{ id: BotGestureId; seq: number } | null>(null);
  const gestureSeqRef = useRef(0);
  const lastMoodRef = useRef(mood);

  const builtinPreset = findBuiltinAppearance(appearanceId);
  const activePack =
    appearanceId === "builtin:daoge"
      ? BUILTIN_DAOGE_PACK
      : activePackProp ??
        (builtinPreset ? undefined : appearancePacks.find((p) => p.id === appearanceId));
  const isLivingSprite = !activePack && appearanceId === "builtin:living-sprite";
  const isPlushBuddy = !activePack && appearanceId === "builtin:plush-buddy";
  const isQuantumDots = !activePack && appearanceId === "builtin:quantum-dots";
  const isWidgetSkin = activePack?.kind === "widget" && Boolean(activePack.htmlContent);
  const isSpritePet = activePack?.kind === "sprite";
  const isImageAvatar = activePack?.kind === "image";
  const isFrameless =
    isSpritePet || isWidgetSkin || Boolean(builtinPreset?.frameless);
  const isStellarCore = !activePack && appearanceId === "builtin:stellar-core";
  const renderSize =
    isSpritePet || builtinPreset?.sizeKind === "pet"
      ? petSize
      : isWidgetSkin
        ? Math.max(40, orbSize + 10)
        : isStellarCore
          ? Math.max(34, orbSize + 4)
          : isQuantumDots
            ? Math.max(32, orbSize + 2)
            : isImageAvatar
              ? Math.max(32, orbSize)
              : orbSize;
  const pointerAngleDeg =
    hovered && Math.hypot(parallax.x, parallax.y) > 0.25
      ? (Math.atan2(parallax.y, parallax.x) * 180) / Math.PI
      : undefined;

  const triggerGesture = useCallback((id: BotGestureId) => {
    gestureSeqRef.current += 1;
    setGesture({ id, seq: gestureSeqRef.current });
  }, []);

  // Mood changes are announced with a gesture so the pet reacts instead of snapping.
  useEffect(() => {
    if (lastMoodRef.current === mood) return;
    const previous = lastMoodRef.current;
    lastMoodRef.current = mood;
    if (mood === "alert") triggerGesture("startle");
    else if (mood === "working" && previous === "idle") triggerGesture("nod");
    else if (mood === "idle" && previous === "working") triggerGesture("hop");
  }, [mood, triggerGesture]);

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
        triggerGesture("peek");
        onOpen();
      } else {
        lastTapAtRef.current = now;
        triggerGesture(mood === "alert" ? "shake" : "hop");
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
        isFrameless ? "bot-pet-btn" : "bot-orb-btn is-image-avatar"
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
      {!activePack && !isLivingSprite && !isPlushBuddy && !isQuantumDots && (
        <StellarCoreRenderer size={renderSize} mood={mood} paletteId={spritePalette} />
      )}

      {isLivingSprite && (
        <LivingSpriteRenderer
          mood={mood}
          hovered={hovered}
          pressed={pressed}
          size={renderSize}
          parallax={parallax}
          paletteId={spritePalette}
          gesture={gesture}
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
          gesture={gesture}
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
        <>
          <span className="bot-orb-image-clip">
            <img
              src={convertFileSrc(activePack.assetPath)}
              alt={activePack.displayName}
              draggable={false}
              className="bot-orb-image"
            />
          </span>
          {mood !== "idle" && (
            <span className={`bot-pet-status-dot is-${mood}`} aria-hidden="true" />
          )}
        </>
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
