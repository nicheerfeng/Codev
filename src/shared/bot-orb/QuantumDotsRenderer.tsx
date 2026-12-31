import { useId } from "react";
import type { BotOrbMood, LivingSpritePaletteId } from "./types";

interface DotCell {
  cx: number;
  cy: number;
  /** Diagonal tidal delay index (0..4) used in idle mode */
  waveOrder: number;
  /** Clockwise perimeter scan order (0..7) used in working mode; -1 for center core */
  ringOrder: number;
  core: boolean;
  /** Whether this dot forms the luminous "!" glyph in alert mode */
  alertGlyph: boolean;
  alertDot?: boolean;
}

const DOTS: readonly DotCell[] = [
  { cx: 11, cy: 11, waveOrder: 0, ringOrder: 0, core: false, alertGlyph: false },
  { cx: 22, cy: 11, waveOrder: 1, ringOrder: 1, core: false, alertGlyph: true },
  { cx: 33, cy: 11, waveOrder: 2, ringOrder: 2, core: false, alertGlyph: false },
  { cx: 11, cy: 22, waveOrder: 1, ringOrder: 7, core: false, alertGlyph: false },
  { cx: 22, cy: 22, waveOrder: 2, ringOrder: -1, core: true, alertGlyph: true },
  { cx: 33, cy: 22, waveOrder: 3, ringOrder: 3, core: false, alertGlyph: false },
  { cx: 11, cy: 33, waveOrder: 2, ringOrder: 6, core: false, alertGlyph: false },
  { cx: 22, cy: 33, waveOrder: 3, ringOrder: 5, core: false, alertGlyph: true, alertDot: true },
  { cx: 33, cy: 33, waveOrder: 4, ringOrder: 4, core: false, alertGlyph: false },
] as const;

interface QuantumTheme {
  dot: string;
  dotBright: string;
  glow: string;
}

const QUANTUM_THEMES: Record<LivingSpritePaletteId, QuantumTheme> = {
  graphite: {
    dot: "#9cc0e6",
    dotBright: "#f1f7ff",
    glow: "rgba(148, 194, 240, 0.42)",
  },
  peach: {
    dot: "#f2a296",
    dotBright: "#fff3ef",
    glow: "rgba(242, 162, 150, 0.44)",
  },
  mint: {
    dot: "#74d4b0",
    dotBright: "#ecfdf5",
    glow: "rgba(110, 212, 174, 0.46)",
  },
  aurora: {
    dot: "#b89cf0",
    dotBright: "#f5f0ff",
    glow: "rgba(184, 156, 240, 0.48)",
  },
};

function resolveQuantumTheme(mood: BotOrbMood, paletteId?: LivingSpritePaletteId): QuantumTheme {
  if (mood === "working") {
    return {
      dot: "#5ed6a8",
      dotBright: "#ecfdf5",
      glow: "rgba(52, 211, 153, 0.5)",
    };
  }
  if (mood === "alert") {
    return {
      dot: "#fbbf24",
      dotBright: "#fef9c3",
      glow: "rgba(251, 191, 36, 0.54)",
    };
  }
  return QUANTUM_THEMES[paletteId ?? "graphite"] ?? QUANTUM_THEMES.graphite;
}

/**
 * Frameless floating 3×3 optical dot matrix — no box, no border, no hard edges:
 * - idle: gentle diagonal tidal breath + subtle pointer focal boost
 * - working: clockwise perimeter scan + active center core pulse
 * - alert: luminous vertical "!" glyph across the center column
 */
export function QuantumDotsRenderer({
  mood,
  size,
  paletteId,
  parallax = { x: 0, y: 0 },
  hovered = false,
}: {
  mood: BotOrbMood;
  size: number;
  paletteId?: LivingSpritePaletteId;
  parallax?: { x: number; y: number };
  hovered?: boolean;
}) {
  const uid = useId().replace(/:/g, "");
  const theme = resolveQuantumTheme(mood, paletteId);
  const auraId = `qdots-aura-${uid}`;

  const px = (parallax.x * 1.2).toFixed(2);
  const py = (parallax.y * 1.2).toFixed(2);
  const focusX = 22 + parallax.x * 9;
  const focusY = 22 + parallax.y * 9;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 44 44"
      className={`bot-qdots-svg is-${mood}`}
      aria-hidden="true"
    >
      <defs>
        <radialGradient id={auraId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={theme.dot} stopOpacity="0.22" />
          <stop offset="65%" stopColor={theme.dot} stopOpacity="0.06" />
          <stop offset="100%" stopColor={theme.dot} stopOpacity="0" />
        </radialGradient>
      </defs>

      {/* Soft borderless ambient halo tracking pointer */}
      <circle cx={hovered ? focusX : 22} cy={hovered ? focusY : 22} r="18" fill={`url(#${auraId})`} />

      {/* State-driven floating 3×3 dot matrix */}
      <g style={{ transform: `translate(${px}px, ${py}px)`, transition: "transform 140ms ease" }}>
        {DOTS.map((dot, idx) => {
          const isAlertMuted = mood === "alert" && !dot.alertGlyph;
          const distToFocus = hovered ? Math.hypot(dot.cx - focusX, dot.cy - focusY) : 99;
          const hoverBoost = hovered && distToFocus < 10 ? 1.15 : 1;

          let delay = `${dot.waveOrder * 0.28}s`;
          let nodeClass = "bot-qdots-node";

          if (mood === "working") {
            if (dot.core) {
              delay = "0s";
              nodeClass = "bot-qdots-node is-core-work";
            } else {
              delay = `${dot.ringOrder * 0.11}s`;
              nodeClass = "bot-qdots-node is-scan-work";
            }
          } else if (mood === "alert") {
            if (dot.alertGlyph) {
              delay = dot.alertDot ? "0.18s" : "0s";
              nodeClass = "bot-qdots-node is-alert-glyph";
            } else {
              nodeClass = "bot-qdots-node-muted";
            }
          }

          const baseRadius = dot.core ? 2.95 : 2.45;
          const glowRadius = dot.core ? 5.6 : 4.6;

          return (
            <g
              key={idx}
              className={nodeClass}
              style={{
                animationDelay: delay,
                opacity: isAlertMuted ? 0.16 : undefined,
              }}
            >
              {!isAlertMuted && (
                <circle
                  cx={dot.cx}
                  cy={dot.cy}
                  r={glowRadius * hoverBoost}
                  fill={theme.glow}
                />
              )}
              <circle
                cx={dot.cx}
                cy={dot.cy}
                r={baseRadius * hoverBoost}
                fill={
                  isAlertMuted
                    ? theme.dot
                    : dot.alertGlyph && mood === "alert"
                      ? theme.dotBright
                      : theme.dot
                }
              />
              {!isAlertMuted && (
                <circle
                  cx={dot.cx - 0.55}
                  cy={dot.cy - 0.55}
                  r={dot.core ? 0.95 : 0.78}
                  fill={theme.dotBright}
                  opacity="0.92"
                />
              )}
            </g>
          );
        })}
      </g>
    </svg>
  );
}
