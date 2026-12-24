import type { BotAvatarKey } from "./types";

const AVATAR_STROKE: Record<BotAvatarKey, string> = {
  orbit: "#8ec2e2",
  beacon: "#6aab8b",
  sprout: "#86b89a",
  compass: "#93a8cf",
  crystal: "#aba3cc",
  shield: "#c79e6e",
};

export const BOT_AVATAR_KEYS: BotAvatarKey[] = [
  "orbit",
  "beacon",
  "sprout",
  "compass",
  "crystal",
  "shield",
];

/** Understated framed geometric glyph matching Codev's linear icon weight. */
export function BotAvatar({
  avatar = "orbit",
  size = 16,
  className = "",
  title,
}: {
  avatar?: BotAvatarKey;
  size?: number;
  className?: string;
  title?: string;
}) {
  const stroke = AVATAR_STROKE[avatar] ?? AVATAR_STROKE.orbit;
  return (
    <span
      className={`bot-avatar-frame ${className}`}
      style={{ width: size, height: size, color: stroke }}
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
    >
      <svg
        width={Math.max(10, Math.round(size * 0.72))}
        height={Math.max(10, Math.round(size * 0.72))}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        {avatar === "orbit" && (
          <>
            <ellipse cx="12" cy="12" rx="8.5" ry="3.4" transform="rotate(-28 12 12)" />
            <ellipse cx="12" cy="12" rx="8.5" ry="3.4" transform="rotate(32 12 12)" opacity="0.55" />
            <circle cx="12" cy="12" r="2" fill="currentColor" stroke="none" />
          </>
        )}
        {avatar === "beacon" && (
          <>
            <circle cx="12" cy="12" r="7.5" opacity="0.45" />
            <circle cx="12" cy="12" r="3.4" />
            <circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" />
          </>
        )}
        {avatar === "sprout" && (
          <>
            <path d="M12 19V11" />
            <path d="M12 12.5c0-3 2.5-5 5.5-5 0 3-2 5-5.5 5Z" />
            <path d="M12 14.5c0-2.6-2.2-4.2-4.8-4.2 0 2.5 1.8 4.2 4.8 4.2Z" />
          </>
        )}
        {avatar === "compass" && (
          <>
            <circle cx="12" cy="12" r="7.5" opacity="0.6" />
            <path d="M15.4 8.6l-2.1 4.7-4.7 2.1 2.1-4.7 4.7-2.1Z" />
          </>
        )}
        {avatar === "crystal" && (
          <>
            <path d="M12 4.5l6.5 7.5-6.5 7.5-6.5-7.5L12 4.5Z" />
            <path d="M12 4.5v15" opacity="0.4" />
          </>
        )}
        {avatar === "shield" && (
          <path d="M12 4.5l6.5 2.7v4.6c0 3.7-2.7 6.5-6.5 7.7-3.8-1.2-6.5-4-6.5-7.7V7.2L12 4.5Z" />
        )}
      </svg>
    </span>
  );
}
