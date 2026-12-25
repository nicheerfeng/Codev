import { useId } from "react";
import type { BotOrbMood, LivingSpritePaletteId } from "./types";

const DOTS = [
  { cx: 13.5, cy: 13.5, delay: 0, core: false },
  { cx: 22, cy: 13.5, delay: 1, core: false },
  { cx: 30.5, cy: 13.5, delay: 2, core: false },
  { cx: 13.5, cy: 22, delay: 1, core: false },
  { cx: 22, cy: 22, delay: 2, core: true },
  { cx: 30.5, cy: 22, delay: 3, core: false },
  { cx: 13.5, cy: 30.5, delay: 2, core: false },
  { cx: 22, cy: 30.5, delay: 3, core: false },
  { cx: 30.5, cy: 30.5, delay: 4, core: false },
] as const;

interface QuantumTheme {
  dot: string;
  dotBright: string;
  glow: string;
  arcA: string;
  arcB: string;
  bgCenter: string;
  bgEdge: string;
}

const QUANTUM_THEMES: Record<LivingSpritePaletteId, QuantumTheme> = {
  sky: {
    dot: "#38bdf8",
    dotBright: "#e0f2fe",
    glow: "rgba(56, 189, 248, 0.42)",
    arcA: "#7dd3fc",
    arcB: "#818cf8",
    bgCenter: "rgba(23, 44, 78, 0.92)",
    bgEdge: "rgba(10, 18, 34, 0.96)",
  },
  peach: {
    dot: "#fb923c",
    dotBright: "#ffedd5",
    glow: "rgba(251, 146, 60, 0.45)",
    arcA: "#fda4af",
    arcB: "#fdba74",
    bgCenter: "rgba(68, 30, 36, 0.92)",
    bgEdge: "rgba(28, 13, 18, 0.96)",
  },
  mint: {
    dot: "#34d399",
    dotBright: "#d1fae5",
    glow: "rgba(52, 211, 153, 0.45)",
    arcA: "#6ee7b7",
    arcB: "#2dd4bf",
    bgCenter: "rgba(15, 52, 46, 0.92)",
    bgEdge: "rgba(8, 24, 22, 0.96)",
  },
  aurora: {
    dot: "#c084fc",
    dotBright: "#f3e8ff",
    glow: "rgba(192, 132, 252, 0.48)",
    arcA: "#e879f9",
    arcB: "#818cf8",
    bgCenter: "rgba(44, 24, 74, 0.92)",
    bgEdge: "rgba(18, 11, 34, 0.96)",
  },
};

function resolveQuantumTheme(mood: BotOrbMood, paletteId?: LivingSpritePaletteId): QuantumTheme {
  if (mood === "working") {
    return {
      dot: "#34d399",
      dotBright: "#ecfdf5",
      glow: "rgba(52, 211, 153, 0.52)",
      arcA: "#6ee7b7",
      arcB: "#38bdf8",
      bgCenter: "rgba(12, 54, 46, 0.94)",
      bgEdge: "rgba(7, 24, 22, 0.97)",
    };
  }
  if (mood === "alert") {
    return {
      dot: "#fbbf24",
      dotBright: "#fef3c7",
      glow: "rgba(251, 191, 36, 0.52)",
      arcA: "#fde68a",
      arcB: "#fb923c",
      bgCenter: "rgba(68, 42, 14, 0.94)",
      bgEdge: "rgba(28, 17, 7, 0.97)",
    };
  }
  return QUANTUM_THEMES[paletteId ?? "sky"] ?? QUANTUM_THEMES.sky;
}

/**
 * Squircle optical-prism 3×3 Quantum Dots (Codex Dots style) with
 * customizable luminous palettes, specular glass rim, rotating light arcs,
 * and subtle pointer parallax.
 */
export function QuantumDotsRenderer({
  mood,
  size,
  paletteId,
  parallax = { x: 0, y: 0 },
}: {
  mood: BotOrbMood;
  size: number;
  paletteId?: LivingSpritePaletteId;
  parallax?: { x: number; y: number };
}) {
  const uid = useId().replace(/:/g, "");
  const theme = resolveQuantumTheme(mood, paletteId);
  const bgId = `qdots-bg-${uid}`;
  const rimId = `qdots-rim-${uid}`;
  const arcId = `qdots-arc-${uid}`;
  const glowId = `qdots-glow-${uid}`;
  const px = (parallax.x * 1.1).toFixed(2);
  const py = (parallax.y * 1.1).toFixed(2);

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 44 44"
      className={`bot-qdots-svg is-${mood}`}
      aria-hidden="true"
    >
      <defs>
        <radialGradient id={bgId} cx="35%" cy="28%" r="78%">
          <stop offset="0%" stopColor={theme.bgCenter} />
          <stop offset="100%" stopColor={theme.bgEdge} />
        </radialGradient>
        <linearGradient id={rimId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.48" />
          <stop offset="42%" stopColor={theme.arcA} stopOpacity="0.42" />
          <stop offset="100%" stopColor={theme.arcB} stopOpacity="0.22" />
        </linearGradient>
        <linearGradient id={arcId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor={theme.arcA} stopOpacity="0.95" />
          <stop offset="55%" stopColor={theme.arcB} stopOpacity="0.55" />
          <stop offset="100%" stopColor={theme.arcA} stopOpacity="0" />
        </linearGradient>
        <radialGradient id={glowId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={theme.dot} stopOpacity="0.32" />
          <stop offset="100%" stopColor={theme.dot} stopOpacity="0" />
        </radialGradient>
      </defs>

      {/* Squircle optical-prism chassis (matches 3×3 matrix geometry) */}
      <rect
        x="3"
        y="3"
        width="38"
        height="38"
        rx="12.5"
        fill={`url(#${bgId})`}
        stroke={`url(#${rimId})`}
        strokeWidth="1.15"
      />

      {/* Ambient inner energy glow */}
      <circle cx="22" cy="22" r="15" fill={`url(#${glowId})`} />

      {/* Top specular glass glint */}
      <path
        d="M11 5.6 H33"
        stroke="#ffffff"
        strokeOpacity="0.34"
        strokeWidth="1"
        strokeLinecap="round"
      />

      {/* Slow orbiting holographic light arcs */}
      <g className="bot-qdots-orbit">
        <circle
          cx="22"
          cy="22"
          r="19.6"
          fill="none"
          stroke={`url(#${arcId})`}
          strokeWidth="1.3"
          strokeLinecap="round"
          strokeDasharray="20 42 12 49"
        />
      </g>

      {/* Luminous 3×3 quantum dots with dual-layer glow & subtle cursor parallax */}
      <g style={{ transform: `translate(${px}px, ${py}px)`, transition: "transform 140ms ease" }}>
        {DOTS.map((dot, idx) => {
          const delay = `${dot.delay * (mood === "working" ? 0.1 : 0.26)}s`;
          return (
            <g key={idx} className="bot-qdots-node" style={{ animationDelay: delay }}>
              <circle
                cx={dot.cx}
                cy={dot.cy}
                r={dot.core ? 4.1 : 3.4}
                fill={theme.glow}
              />
              <circle
                cx={dot.cx}
                cy={dot.cy}
                r={dot.core ? 2.45 : 2.05}
                fill={theme.dot}
              />
              <circle
                cx={dot.cx - 0.55}
                cy={dot.cy - 0.55}
                r={dot.core ? 0.9 : 0.72}
                fill={theme.dotBright}
                opacity="0.95"
              />
            </g>
          );
        })}
      </g>
    </svg>
  );
}
