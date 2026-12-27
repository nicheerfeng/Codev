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
  { cx: 13.5, cy: 13.5, waveOrder: 0, ringOrder: 0, core: false, alertGlyph: false },
  { cx: 22, cy: 13.5, waveOrder: 1, ringOrder: 1, core: false, alertGlyph: true },
  { cx: 30.5, cy: 13.5, waveOrder: 2, ringOrder: 2, core: false, alertGlyph: false },
  { cx: 13.5, cy: 22, waveOrder: 1, ringOrder: 7, core: false, alertGlyph: false },
  { cx: 22, cy: 22, waveOrder: 2, ringOrder: -1, core: true, alertGlyph: true },
  { cx: 30.5, cy: 22, waveOrder: 3, ringOrder: 3, core: false, alertGlyph: false },
  { cx: 13.5, cy: 30.5, waveOrder: 2, ringOrder: 6, core: false, alertGlyph: false },
  { cx: 22, cy: 30.5, waveOrder: 3, ringOrder: 5, core: false, alertGlyph: true, alertDot: true },
  { cx: 30.5, cy: 30.5, waveOrder: 4, ringOrder: 4, core: false, alertGlyph: false },
] as const;

interface QuantumTheme {
  dot: string;
  dotBright: string;
  glow: string;
  arcA: string;
  arcB: string;
  bgCenter: string;
  bgEdge: string;
  rimTop: string;
}

const QUANTUM_THEMES: Record<LivingSpritePaletteId, QuantumTheme> = {
  graphite: {
    dot: "#cbd5e1",
    dotBright: "#ffffff",
    glow: "rgba(186, 230, 253, 0.34)",
    arcA: "#e2e8f0",
    arcB: "#7dd3fc",
    bgCenter: "rgba(32, 37, 46, 0.96)",
    bgEdge: "rgba(14, 17, 22, 0.98)",
    rimTop: "rgba(255, 255, 255, 0.36)",
  },
  sky: {
    dot: "#38bdf8",
    dotBright: "#e0f2fe",
    glow: "rgba(56, 189, 248, 0.42)",
    arcA: "#7dd3fc",
    arcB: "#818cf8",
    bgCenter: "rgba(21, 38, 66, 0.95)",
    bgEdge: "rgba(10, 17, 30, 0.98)",
    rimTop: "rgba(186, 230, 253, 0.42)",
  },
  peach: {
    dot: "#fb923c",
    dotBright: "#ffedd5",
    glow: "rgba(251, 146, 60, 0.42)",
    arcA: "#fda4af",
    arcB: "#fdba74",
    bgCenter: "rgba(56, 26, 31, 0.95)",
    bgEdge: "rgba(24, 12, 16, 0.98)",
    rimTop: "rgba(254, 215, 170, 0.38)",
  },
  mint: {
    dot: "#34d399",
    dotBright: "#d1fae5",
    glow: "rgba(52, 211, 153, 0.42)",
    arcA: "#6ee7b7",
    arcB: "#2dd4bf",
    bgCenter: "rgba(14, 46, 41, 0.95)",
    bgEdge: "rgba(8, 22, 20, 0.98)",
    rimTop: "rgba(167, 243, 208, 0.4)",
  },
  aurora: {
    dot: "#c084fc",
    dotBright: "#f3e8ff",
    glow: "rgba(192, 132, 252, 0.45)",
    arcA: "#e879f9",
    arcB: "#818cf8",
    bgCenter: "rgba(39, 22, 64, 0.95)",
    bgEdge: "rgba(16, 10, 29, 0.98)",
    rimTop: "rgba(233, 213, 255, 0.4)",
  },
};

function resolveQuantumTheme(mood: BotOrbMood, paletteId?: LivingSpritePaletteId): QuantumTheme {
  if (mood === "working") {
    return {
      dot: "#34d399",
      dotBright: "#ecfdf5",
      glow: "rgba(52, 211, 153, 0.48)",
      arcA: "#6ee7b7",
      arcB: "#38bdf8",
      bgCenter: "rgba(13, 46, 40, 0.96)",
      bgEdge: "rgba(8, 21, 19, 0.98)",
      rimTop: "rgba(167, 243, 208, 0.42)",
    };
  }
  if (mood === "alert") {
    return {
      dot: "#fbbf24",
      dotBright: "#fef9c3",
      glow: "rgba(251, 191, 36, 0.54)",
      arcA: "#fde68a",
      arcB: "#f97316",
      bgCenter: "rgba(54, 34, 14, 0.96)",
      bgEdge: "rgba(24, 15, 7, 0.98)",
      rimTop: "rgba(253, 230, 138, 0.42)",
    };
  }
  return QUANTUM_THEMES[paletteId ?? "graphite"] ?? QUANTUM_THEMES.graphite;
}

/**
 * Squircle optical-prism 3×3 Quantum Dots with squircle-conforming perimeter light-trace,
 * curved glass dome highlight, and state-driven matrix choreography:
 * - idle: gentle diagonal tidal breath + pointer-reactive focal glow
 * - working: crisp clockwise perimeter scan + active center core pulse
 * - alert: luminous vertical "!" exclamation pattern on the 3×3 matrix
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
  const bgId = `qdots-bg-${uid}`;
  const rimId = `qdots-rim-${uid}`;
  const sheenId = `qdots-sheen-${uid}`;
  const glowId = `qdots-glow-${uid}`;
  const clipId = `qdots-clip-${uid}`;

  const px = (parallax.x * 1.15).toFixed(2);
  const py = (parallax.y * 1.15).toFixed(2);
  const focusX = 22 + parallax.x * 8.5;
  const focusY = 22 + parallax.y * 8.5;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 44 44"
      className={`bot-qdots-svg is-${mood}`}
      aria-hidden="true"
    >
      <defs>
        <radialGradient id={bgId} cx="35%" cy="24%" r="82%">
          <stop offset="0%" stopColor={theme.bgCenter} />
          <stop offset="100%" stopColor={theme.bgEdge} />
        </radialGradient>
        <linearGradient id={rimId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor={theme.rimTop} />
          <stop offset="48%" stopColor={theme.arcA} stopOpacity="0.28" />
          <stop offset="100%" stopColor={theme.arcB} stopOpacity="0.16" />
        </linearGradient>

        <linearGradient id={sheenId} x1="50%" y1="0%" x2="50%" y2="100%">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.18" />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
        </linearGradient>
        <radialGradient id={glowId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={theme.dot} stopOpacity="0.28" />
          <stop offset="100%" stopColor={theme.dot} stopOpacity="0" />
        </radialGradient>
        {/* Concentric inner squircle clip (inset 0.55px from 1.1px stroke) so glass reflection never overhangs or leaves a gap */}
        <clipPath id={clipId}>
          <rect x="3.55" y="3.55" width="36.9" height="36.9" rx="10.95" />
        </clipPath>
      </defs>

      {/* Main optical-prism squircle chassis */}
      <rect
        x="3"
        y="3"
        width="38"
        height="38"
        rx="11.5"
        fill={`url(#${bgId})`}
        stroke={`url(#${rimId})`}
        strokeWidth="1.1"
      />

      {/* Clipped inner top dome glass reflection */}
      <g clipPath={`url(#${clipId})`}>
        <ellipse cx="22" cy="5.5" rx="23" ry="11" fill={`url(#${sheenId})`} />
      </g>

      {/* Subtle ambient core energy */}
      <circle cx={hovered ? focusX : 22} cy={hovered ? focusY : 22} r="13.5" fill={`url(#${glowId})`} />

      {/* State-driven 3×3 quantum dot matrix */}
      <g style={{ transform: `translate(${px}px, ${py}px)`, transition: "transform 140ms ease" }}>
        {DOTS.map((dot, idx) => {
          const isAlertMuted = mood === "alert" && !dot.alertGlyph;
          const distToFocus = hovered ? Math.hypot(dot.cx - focusX, dot.cy - focusY) : 99;
          const hoverBoost = hovered && distToFocus < 9 ? 1.16 : 1;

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

          const baseRadius = dot.core ? 2.35 : 1.95;
          const glowRadius = dot.core ? 4.2 : 3.4;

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
                fill={isAlertMuted ? theme.dot : dot.alertGlyph && mood === "alert" ? theme.dotBright : theme.dot}
              />
              {!isAlertMuted && (
                <circle
                  cx={dot.cx - 0.5}
                  cy={dot.cy - 0.5}
                  r={dot.core ? 0.85 : 0.68}
                  fill={theme.dotBright}
                  opacity="0.95"
                />
              )}
            </g>
          );
        })}
      </g>
    </svg>
  );
}
