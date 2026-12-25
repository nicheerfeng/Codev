import type { BotOrbMood } from "./types";

const DOTS = [
  { cx: 11, cy: 11, delay: 0 },
  { cx: 20, cy: 11, delay: 1 },
  { cx: 29, cy: 11, delay: 2 },
  { cx: 11, cy: 20, delay: 1 },
  { cx: 20, cy: 20, delay: 2 },
  { cx: 29, cy: 20, delay: 3 },
  { cx: 11, cy: 29, delay: 2 },
  { cx: 20, cy: 29, delay: 3 },
  { cx: 29, cy: 29, delay: 4 },
] as const;

/**
 * Luminous 3×3 Codex Dots inspired matrix with tidal breathing,
 * high-speed compute waves when working, and warm amber focus on alert.
 */
export function QuantumDotsRenderer({
  mood,
  size,
}: {
  mood: BotOrbMood;
  size: number;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 40 40"
      className={`bot-qdots-svg is-${mood}`}
      aria-hidden="true"
    >
      <circle cx="20" cy="20" r="18.5" className="bot-qdots-shell" />
      {DOTS.map((dot, idx) => (
        <circle
          key={idx}
          cx={dot.cx}
          cy={dot.cy}
          r={idx === 4 ? 2.55 : 2.15}
          className="bot-qdots-dot"
          style={{
            animationDelay: `${dot.delay * (mood === "working" ? 0.11 : 0.28)}s`,
          }}
        />
      ))}
    </svg>
  );
}
