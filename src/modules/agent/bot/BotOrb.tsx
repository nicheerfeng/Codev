import {
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { convertFileSrc, isTauri, popupBotOrbMenu } from "@/shared/ipc";
import { COMPACT_CONTENT, COMPACT_ITEM } from "@/shared/ui-primitives";
import {
  BUILTIN_APPEARANCES,
  DEFAULT_APPEARANCE_ID,
  isBuiltinAppearance,
  type BotAppearancePack,
} from "./appearance";
import { SpritePetRenderer } from "./SpritePetRenderer";
import type { BotOrbMood, BotOrbPosition } from "./types";
import "./bot.css";

interface BotOrbProps {
  mode: "in-app" | "float-window" | "preview";
  mood: BotOrbMood;
  needsYouCount: number;
  orbSize?: number;
  petSize?: number;
  idleOpacity?: number;
  appearanceId?: string;
  appearancePacks?: BotAppearancePack[];
  position?: BotOrbPosition;
  onPositionChange?: (pos: BotOrbPosition) => void;
  onResetPosition?: () => void;
  onPopOutFloat?: () => void;
  onHideOrb?: () => void;
  onOpenSettings?: () => void;
  onSelectAppearance?: (id: string) => void;
  onOpen: () => void;
  title?: string;
}

function clampOrbPosition(
  pos: BotOrbPosition,
  size: number,
  container?: HTMLElement | null,
): BotOrbPosition {
  const w =
    container?.clientWidth ??
    (typeof window !== "undefined" ? window.innerWidth : 900);
  const h =
    container?.clientHeight ??
    (typeof window !== "undefined" ? window.innerHeight : 700);
  return {
    right: Math.max(10, Math.min(pos.right, Math.max(10, w - size - 14))),
    bottom: Math.max(12, Math.min(pos.bottom, Math.max(12, h - size - 14))),
  };
}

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

export function BotOrb({
  mode,
  mood,
  needsYouCount,
  orbSize = 30,
  petSize = 48,
  idleOpacity = 0.78,
  appearanceId = DEFAULT_APPEARANCE_ID,
  appearancePacks = [],
  position = { right: 18, bottom: 108 },
  onPositionChange,
  onResetPosition,
  onPopOutFloat,
  onHideOrb,
  onOpenSettings,
  onSelectAppearance,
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
  const [parallax, setParallax] = useState({ x: 0, y: 0 });
  const [hovered, setHovered] = useState(false);

  const activePack = isBuiltinAppearance(appearanceId)
    ? undefined
    : appearancePacks.find((p) => p.id === appearanceId);
  const isSpritePet = activePack?.kind === "sprite";
  const isImageAvatar = activePack?.kind === "image";
  const renderSize = isSpritePet
    ? petSize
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
    if (event.button !== 0 || mode === "preview") return;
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
          renderSize,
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

  const handleContextMenu = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (mode === "float-window") {
      event.preventDefault();
      event.stopPropagation();
      if (isTauri()) {
        void popupBotOrbMenu(false).catch(() => {});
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
      title={`${label}\n点击打开 · 右键配置 · 拖动移动`}
      className={`${isSpritePet ? "bot-pet-btn" : isImageAvatar ? "bot-orb-btn is-image-avatar" : "bot-orb-btn"} is-${mood}`}
      style={style}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={() => {
        dragRef.current = null;
      }}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => {
        setHovered(false);
        setParallax({ x: 0, y: 0 });
      }}
      onContextMenu={handleContextMenu}
      onClick={(e) => {
        if (mode === "preview") {
          e.preventDefault();
          onOpen();
        }
      }}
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
    return <div className="inline-flex items-center justify-center">{entryButton}</div>;
  }

  if (mode === "float-window") {
    return <div className="bot-orb-float-stage">{entryButton}</div>;
  }

  return (
    <div
      ref={anchorRef}
      className="bot-orb-anchor"
      style={{ right: position.right, bottom: position.bottom }}
    >
      <ContextMenu>
        <ContextMenuTrigger asChild>{entryButton}</ContextMenuTrigger>
        <ContextMenuContent className={COMPACT_CONTENT}>
          <ContextMenuItem className={COMPACT_ITEM} onSelect={onOpen}>
            打开 Bot 工作台
          </ContextMenuItem>
          {isTauri() && onPopOutFloat && (
            <ContextMenuItem className={COMPACT_ITEM} onSelect={onPopOutFloat}>
              弹出桌面悬浮
            </ContextMenuItem>
          )}
          {onSelectAppearance && (
            <ContextMenuSub>
              <ContextMenuSubTrigger className={COMPACT_ITEM}>
                Bot 外观
              </ContextMenuSubTrigger>
              <ContextMenuSubContent className={COMPACT_CONTENT}>
                {BUILTIN_APPEARANCES.map((preset) => (
                  <ContextMenuItem
                    key={preset.id}
                    className={COMPACT_ITEM}
                    onSelect={() => onSelectAppearance(preset.id)}
                  >
                    {appearanceId === preset.id ? `· ${preset.label}` : preset.label}
                  </ContextMenuItem>
                ))}
                {appearancePacks.length > 0 && <ContextMenuSeparator className="my-0.5" />}
                {appearancePacks.map((pack) => (
                  <ContextMenuItem
                    key={pack.id}
                    className={COMPACT_ITEM}
                    onSelect={() => onSelectAppearance(pack.id)}
                  >
                    {appearanceId === pack.id ? `· ${pack.displayName}` : pack.displayName}
                  </ContextMenuItem>
                ))}
              </ContextMenuSubContent>
            </ContextMenuSub>
          )}
          <ContextMenuSeparator className="my-0.5" />
          {onOpenSettings && (
            <ContextMenuItem className={COMPACT_ITEM} onSelect={onOpenSettings}>
              Bot 管家设置…
            </ContextMenuItem>
          )}
          {onResetPosition && (
            <ContextMenuItem className={COMPACT_ITEM} onSelect={onResetPosition}>
              重置位置
            </ContextMenuItem>
          )}
          {onHideOrb && (
            <ContextMenuItem className={COMPACT_ITEM} onSelect={onHideOrb}>
              隐藏悬浮入口
            </ContextMenuItem>
          )}
        </ContextMenuContent>
      </ContextMenu>
    </div>
  );
}
