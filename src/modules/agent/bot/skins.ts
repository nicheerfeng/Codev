export type BotOrbSkinId =
  | "stellar-core"
  | "obsidian-ring"
  | "glass-prism"
  | "minimal-dot"
  | "custom";

export interface CustomOrbSkinConfig {
  accentColor: string;
  ringColor: string;
  surfaceColor: string;
  customSvg: string;
}

export interface BotOrbSkinPreset {
  id: BotOrbSkinId;
  label: string;
  description: string;
}

export const DEFAULT_CUSTOM_SVG = `<ellipse cx="12" cy="12" rx="8.2" ry="3.2" fill="none" stroke="currentColor" stroke-width="1.25" transform="rotate(-28 12 12)" />
<ellipse cx="12" cy="12" rx="8.2" ry="3.2" fill="none" stroke="currentColor" stroke-width="1.1" stroke-opacity="0.55" transform="rotate(32 12 12)" />
<circle cx="12" cy="12" r="1.9" fill="currentColor" />`;

export const DEFAULT_CUSTOM_SKIN: CustomOrbSkinConfig = {
  accentColor: "#8ec2e2",
  ringColor: "#8ec2e2",
  surfaceColor: "#1b1f26",
  customSvg: DEFAULT_CUSTOM_SVG,
};

export const BOT_ORB_SKINS: BotOrbSkinPreset[] = [
  {
    id: "stellar-core",
    label: "星核双轨",
    description: "极简双轨星核细线（默认 · Cursor / Linear 风格）",
  },
  {
    id: "obsidian-ring",
    label: "黑曜微环",
    description: "冷静同心轨道与单点高光，最低视觉噪音",
  },
  {
    id: "glass-prism",
    label: "棱镜折光",
    description: "几何八面折线星芒，锐利克制",
  },
  {
    id: "minimal-dot",
    label: "极简微点",
    description: "仅保留单核呼吸微点与细边框，近似隐形",
  },
  {
    id: "custom",
    label: "自定义开发",
    description: "自由定制主题色、轨道色、表面底色与内嵌 SVG",
  },
];

/** Sanitize user-provided inline SVG fragment for custom orb skins. */
export function sanitizeCustomSvg(raw: string): string {
  if (!raw || typeof raw !== "string") return "";
  return raw
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, "")
    .replace(/<foreignObject[\s\S]*?>[\s\S]*?<\/foreignObject>/gi, "")
    .replace(/<iframe[\s\S]*?>[\s\S]*?<\/iframe>/gi, "")
    .replace(/<object[\s\S]*?>[\s\S]*?<\/object>/gi, "")
    .replace(/<embed[^>]*\/?>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\s(?:href|xlink:href)\s*=\s*(?:"\s*javascript:[^"]*"|'\s*javascript:[^']*')/gi, "")
    .trim();
}
