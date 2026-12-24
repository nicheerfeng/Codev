import type { BotAvatarKey } from "./types";

const AVATAR_PALETTE: Record<BotAvatarKey, { from: string; to: string; accent: string }> = {
  orbit: { from: "#38bdf8", to: "#4f46e5", accent: "#e0f2fe" },
  beacon: { from: "#f59e0b", to: "#ea580c", accent: "#fef3c7" },
  sprout: { from: "#34d399", to: "#0d9488", accent: "#d1fae5" },
  compass: { from: "#60a5fa", to: "#2563eb", accent: "#dbeafe" },
  crystal: { from: "#c084fc", to: "#7c3aed", accent: "#f3e8ff" },
  shield: { from: "#fb7185", to: "#e11d48", accent: "#ffe4e6" },
};

export const BOT_AVATAR_KEYS: BotAvatarKey[] = [
  "orbit",
  "beacon",
  "sprout",
  "compass",
  "crystal",
  "shield",
];

export function BotAvatar({
  avatar = "orbit",
  size = 18,
  className = "",
  title,
}: {
  avatar?: BotAvatarKey;
  size?: number;
  className?: string;
  title?: string;
}) {
  const palette = AVATAR_PALETTE[avatar] ?? AVATAR_PALETTE.orbit;
  const gradId = `bot-av-${avatar}`;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      className={`shrink-0 rounded-full ${className}`}
      aria-hidden={title ? undefined : true}
      role={title ? "img" : undefined}
      aria-label={title}
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor={palette.from} />
          <stop offset="100%" stopColor={palette.to} />
        </linearGradient>
      </defs>
      <circle cx="12" cy="12" r="11" fill={`url(#${gradId})`} />
      <circle cx="9" cy="7.5" r="3.5" fill="white" fillOpacity="0.24" />
      {avatar === "orbit" && (
        <>
          <ellipse
            cx="12"
            cy="12"
            rx="7.5"
            ry="3.1"
            fill="none"
            stroke={palette.accent}
            strokeWidth="1.4"
            transform="rotate(-24 12 12)"
          />
          <circle cx="12" cy="12" r="2.7" fill={palette.accent} />
        </>
      )}
      {avatar === "beacon" && (
        <>
          <circle cx="12" cy="12" r="4.6" fill="none" stroke={palette.accent} strokeWidth="1.4" />
          <circle cx="12" cy="12" r="2.2" fill={palette.accent} />
        </>
      )}
      {avatar === "sprout" && (
        <path
          d="M12 17V10.5M12 11.5c0-3 2.6-4.5 5-4.5 0 2.8-1.9 4.5-5 4.5ZM12 13c0-2.6-2.3-4-4.5-4 0 2.5 1.7 4 4.5 4Z"
          fill="none"
          stroke={palette.accent}
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      {avatar === "compass" && (
        <>
          <circle cx="12" cy="12" r="6" fill="none" stroke={palette.accent} strokeWidth="1.3" />
          <path d="M14.8 9.2l-1.6 4.2-4 1.4 1.6-4.2 4-1.4Z" fill={palette.accent} />
        </>
      )}
      {avatar === "crystal" && (
        <path
          d="M12 5.8l5 6.2-5 6.2-5-6.2 5-6.2Z"
          fill={palette.accent}
          fillOpacity="0.92"
        />
      )}
      {avatar === "shield" && (
        <path
          d="M12 6.2l5 2.1v3.8c0 3.1-2.1 5.4-5 6.2-2.9-.8-5-3.1-5-6.2V8.3l5-2.1Z"
          fill="none"
          stroke={palette.accent}
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}
