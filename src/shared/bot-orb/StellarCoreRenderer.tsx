import { useId } from "react";
import type { BotOrbMood, LivingSpritePaletteId } from "./types";

interface StellarTheme {
  nebulaA: string;
  nebulaB: string;
  core: string;
  arc: string;
}

const STELLAR_PALETTES: Record<LivingSpritePaletteId, StellarTheme> = {
  graphite: {
    nebulaA: "#94b8de",
    nebulaB: "#60a5fa",
    core: "#f8fbff",
    arc: "#cbdcf0",
  },
  peach: {
    nebulaA: "#f2a094",
    nebulaB: "#fb7185",
    core: "#fff7f4",
    arc: "#fbd1c9",
  },
  mint: {
    nebulaA: "#5ee0b0",
    nebulaB: "#38bdf8",
    core: "#f0fdf9",
    arc: "#a7f3d0",
  },
  aurora: {
    nebulaA: "#c084fc",
    nebulaB: "#818cf8",
    core: "#f7f3ff",
    arc: "#ddd6fe",
  },
};

function resolveStellarTheme(mood: BotOrbMood, paletteId?: LivingSpritePaletteId): StellarTheme {
  if (mood === "working") {
    return {
      nebulaA: "#34d399",
      nebulaB: "#38bdf8",
      core: "#ecfdf5",
      arc: "#6ee7b7",
    };
  }
  if (mood === "alert") {
    return {
      nebulaA: "#fbbf24",
      nebulaB: "#fb923c",
      core: "#fefce8",
      arc: "#fde68a",
    };
  }
  return STELLAR_PALETTES[paletteId ?? "graphite"] ?? STELLAR_PALETTES.graphite;
}

/**
 * Borderless feathered aurora Stellar Core:
 * no enclosing circle, no clipPath hard edge, no box-shadow rim.
 * Soft drifting nebula clouds dissolve cleanly into transparency around a crisp
 * four-point star singularity and one whisper-thin floating orbit arc.
 */
export function StellarCoreRenderer({
  size,
  mood,
  paletteId,
}: {
  size: number;
  mood: BotOrbMood;
  paletteId?: LivingSpritePaletteId;
}) {
  const uid = useId().replace(/:/g, "");
  const theme = resolveStellarTheme(mood, paletteId);

  const veilId = `stellar-veil-${uid}`;
  const nebAId = `stellar-neba-${uid}`;
  const nebBId = `stellar-nebb-${uid}`;
  const coreId = `stellar-core-${uid}`;
  const arcGradId = `stellar-arc-${uid}`;
  const arcBlurId = `stellar-arc-blur-${uid}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 40 40"
      className={`bot-stellar-svg is-${mood}`}
      aria-hidden="true"
    >
      <defs>
        <radialGradient id={veilId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={theme.nebulaA} stopOpacity="0.46" />
          <stop offset="48%" stopColor={theme.nebulaB} stopOpacity="0.18" />
          <stop offset="100%" stopColor={theme.nebulaB} stopOpacity="0" />
        </radialGradient>
        <radialGradient id={nebAId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={theme.nebulaA} stopOpacity="0.72" />
          <stop offset="52%" stopColor={theme.nebulaA} stopOpacity="0.22" />
          <stop offset="100%" stopColor={theme.nebulaA} stopOpacity="0" />
        </radialGradient>
        <radialGradient id={nebBId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={theme.nebulaB} stopOpacity="0.68" />
          <stop offset="52%" stopColor={theme.nebulaB} stopOpacity="0.2" />
          <stop offset="100%" stopColor={theme.nebulaB} stopOpacity="0" />
        </radialGradient>
        <radialGradient id={coreId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="1" />
          <stop offset="32%" stopColor={theme.core} stopOpacity="0.92" />
          <stop offset="66%" stopColor={theme.nebulaA} stopOpacity="0.34" />
          <stop offset="100%" stopColor={theme.nebulaA} stopOpacity="0" />
        </radialGradient>
        <linearGradient
          id={arcGradId}
          gradientUnits="userSpaceOnUse"
          x1="9.5"
          y1="14"
          x2="30.5"
          y2="14"
        >
          <stop offset="0%" stopColor={theme.arc} stopOpacity="0" />
          <stop offset="28%" stopColor={theme.arc} stopOpacity="0.28" />
          <stop offset="50%" stopColor="#ffffff" stopOpacity="0.5" />
          <stop offset="72%" stopColor={theme.arc} stopOpacity="0.28" />
          <stop offset="100%" stopColor={theme.arc} stopOpacity="0" />
        </linearGradient>
        <filter id={arcBlurId} x="-25%" y="-25%" width="150%" height="150%">
          <feGaussianBlur stdDeviation="0.5" />
        </filter>
      </defs>

      {/* Seamless outer aurora veil fading smoothly to zero alpha */}
      <circle cx="20" cy="20" r="19" fill={`url(#${veilId})`} />

      {/* Gently orbiting soft aurora clouds (zero clipPath hard border) */}
      <g className="bot-stellar-nebula-a">
        <ellipse cx="16.4" cy="17.2" rx="12.2" ry="9.8" fill={`url(#${nebAId})`} />
      </g>
      <g className="bot-stellar-nebula-b">
        <ellipse cx="23.8" cy="22.8" rx="11.5" ry="9.2" fill={`url(#${nebBId})`} />
      </g>

      {/* Feathered comet-trail orbital arc: fades 0 → 0.5 → 0 with no hard endpoints */}
      <g className="bot-stellar-arc-spin" filter={`url(#${arcBlurId})`}>
        <path
          d="M9.5 14 A12.2 12.2 0 0 1 30.5 14"
          fill="none"
          stroke={`url(#${arcGradId})`}
          strokeWidth="1.2"
          strokeLinecap="round"
        />
      </g>

      {/* Feathered halo + crisp four-point star singularity core */}
      <circle cx="20" cy="20" r="10.4" fill={`url(#${coreId})`} className="bot-stellar-core-breath" />
      <path
        d="M20 13.8 C20.45 17.6, 22.4 19.55, 26.2 20 C22.4 20.45, 20.45 22.4, 20 26.2 C19.55 22.4, 17.6 20.45, 13.8 20 C17.6 19.55, 19.55 17.6, 20 13.8 Z"
        fill="#ffffff"
        opacity="0.96"
        className="bot-stellar-core-breath"
      />
      <circle cx="20" cy="20" r="2.2" fill="#ffffff" />
    </svg>
  );
}
