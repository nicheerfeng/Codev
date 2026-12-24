import {
  useMemo,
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
import { isTauri, popupBotOrbMenu } from "@/shared/ipc";
import { COMPACT_CONTENT, COMPACT_ITEM } from "@/shared/ui-primitives";
import {
  BOT_ORB_SKINS,
  DEFAULT_CUSTOM_SKIN,
  sanitizeCustomSvg,
  type BotOrbSkinId,
  type CustomOrbSkinConfig,
} from "./skins";
import type { BotOrbMood, BotOrbPosition } from "./types";
import "./bot.css";

interface BotOrbProps {
  mode: "in-app" | "float-window" | "preview";
  mood: BotOrbMood;
  needsYouCount: number;
  size?: number;
  idleOpacity?: number;
  skinId?: BotOrbSkinId;
  customSkin?: CustomOrbSkinConfig;
  position?: BotOrbPosition;
  onPositionChange?: (pos: BotOrbPosition) => void;
  onResetPosition?: () => void;
  onPopOutFloat?: () => void;
  onHideOrb?: () => void;
  onOpenSettings?: () => void;
  onSelectSkin?: (skinId: BotOrbSkinId) => void;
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

function OrbGlyph({
  skinId,
  customSvg,
  glyphSize,
}: {
  skinId: BotOrbSkinId;
  customSvg?: string;
  glyphSize: number;
}) {
  const safeCustom = useMemo(
    () => (skinId === "custom" ? sanitizeCustomSvg(customSvg ?? "") : ""),
    [skinId, customSvg],
  );

  if (skinId === "custom" && safeCustom) {
    return (
      <svg
        width={glyphSize}
        height={glyphSize}
        viewBox="0 0 24 24"
        className="bot-orb-glyph"
        aria-hidden="true"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitized SVG fragment for user skin studio
        dangerouslySetInnerHTML={{ __html: safeCustom }}
      />
    );
  }

  return (
    <svg
      width={glyphSize}
      height={glyphSize}
      viewBox="0 0 24 24"
      className="bot-orb-glyph"
      aria-hidden="true"
    >
      {skinId === "obsidian-ring" && (
        <>
          <circle
            cx="12"
            cy="12"
            r="6.6"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeOpacity="0.65"
          />
          <circle cx="12" cy="12" r="1.8" fill="currentColor" />
        </>
      )}
      {skinId === "glass-prism" && (
        <>
          <path
            d="M12 4.4l6.2 7.6-6.2 7.6-6.2-7.6L12 4.4Z"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          <path
            d="M12 4.4v15.2M5.8 12h12.4"
            fill="none"
            stroke="currentColor"
            strokeWidth="0.9"
            strokeOpacity="0.45"
          />
          <circle cx="12" cy="12" r="1.45" fill="currentColor" />
        </>
      )}
      {skinId === "minimal-dot" && (
        <circle cx="12" cy="12" r="2.6" fill="currentColor" />
      )}
      {(skinId === "stellar-core" || skinId === "custom") && (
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
  size = 30,
  idleOpacity = 0.78,
  skinId = "stellar-core",
  customSkin = DEFAULT_CUSTOM_SKIN,
  position = { right: 18, bottom: 108 },
  onPositionChange,
  onResetPosition,
  onPopOutFloat,
  onHideOrb,
  onOpenSettings,
  onSelectSkin,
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

  const glyphSize = Math.max(12, Math.round(size * 0.54));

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
          size,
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

  const handlePointerLeave = () => {
    setParallax({ x: 0, y: 0 });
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

  const orbStyle = {
    "--bot-orb-size": `${size}px`,
    "--bot-orb-idle-opacity": String(idleOpacity),
    "--orb-px": parallax.x.toFixed(2),
    "--orb-py": parallax.y.toFixed(2),
    ...(skinId === "custom"
      ? {
          "--bot-orb-accent": customSkin.accentColor,
          "--bot-orb-ring": customSkin.ringColor,
          "--bot-orb-surface": customSkin.surfaceColor,
        }
      : {}),
  } as CSSProperties;

  const orbButton = (
    <button
      type="button"
      data-bot-orb=""
      data-bot-skin={skinId}
      data-no-drag
      aria-label={label}
      title={`${label}\n点击打开 · 右键配置 · 拖动移动`}
      className={`bot-orb-btn is-${mood} ${skinId === "custom" ? "is-custom" : ""}`}
      style={orbStyle}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={() => {
        dragRef.current = null;
      }}
      onPointerLeave={handlePointerLeave}
      onContextMenu={handleContextMenu}
      onClick={(e) => {
        if (mode === "preview") {
          e.preventDefault();
          onOpen();
        }
      }}
    >
      <span className="bot-orb-sheen" aria-hidden="true" />
      <svg className="bot-orb-ring" viewBox="0 0 40 40" aria-hidden="true">
        <circle
          cx="20"
          cy="20"
          r="18.2"
          fill="none"
          stroke="currentColor"
          strokeOpacity="0.2"
          strokeWidth="1.1"
        />
        <circle
          cx="20"
          cy="20"
          r="18.2"
          fill="none"
          stroke="currentColor"
          strokeOpacity={mood === "idle" ? "0.42" : "0.92"}
          strokeWidth="1.3"
          strokeLinecap="round"
          strokeDasharray={mood === "working" ? "24 90" : "18 96"}
        />
      </svg>
      <OrbGlyph
        skinId={skinId}
        customSvg={customSkin.customSvg}
        glyphSize={glyphSize}
      />
      {needsYouCount > 0 && (
        <span className="bot-orb-badge" aria-hidden="true">
          {needsYouCount > 99 ? "99+" : needsYouCount}
        </span>
      )}
    </button>
  );

  if (mode === "preview") {
    return <div className="inline-flex items-center justify-center">{orbButton}</div>;
  }

  if (mode === "float-window") {
    return <div className="bot-orb-float-stage">{orbButton}</div>;
  }

  return (
    <div
      ref={anchorRef}
      className="bot-orb-anchor"
      style={{ right: position.right, bottom: position.bottom }}
    >
      <ContextMenu>
        <ContextMenuTrigger asChild>{orbButton}</ContextMenuTrigger>
        <ContextMenuContent className={COMPACT_CONTENT}>
          <ContextMenuItem className={COMPACT_ITEM} onSelect={onOpen}>
            打开 Bot 工作台
          </ContextMenuItem>
          {isTauri() && onPopOutFloat && (
            <ContextMenuItem className={COMPACT_ITEM} onSelect={onPopOutFloat}>
              弹出独立桌面球
            </ContextMenuItem>
          )}
          {onSelectSkin && (
            <ContextMenuSub>
              <ContextMenuSubTrigger className={COMPACT_ITEM}>
                外观样式
              </ContextMenuSubTrigger>
              <ContextMenuSubContent className={COMPACT_CONTENT}>
                {BOT_ORB_SKINS.map((preset) => (
                  <ContextMenuItem
                    key={preset.id}
                    className={COMPACT_ITEM}
                    onSelect={() => onSelectSkin(preset.id)}
                  >
                    {skinId === preset.id ? `· ${preset.label}` : preset.label}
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
              重置悬浮位置
            </ContextMenuItem>
          )}
          {onHideOrb && (
            <ContextMenuItem className={COMPACT_ITEM} onSelect={onHideOrb}>
              隐藏悬浮球
            </ContextMenuItem>
          )}
        </ContextMenuContent>
      </ContextMenu>
    </div>
  );
}
