import type { BotAppearancePack } from "@/shared/ipc";
import type {
  BotOrbMood,
  BuiltinAppearanceId,
  BuiltinAppearancePreset,
  LivingSpritePalette,
  LivingSpritePaletteId,
} from "./types";

export type { BotAppearancePack };

export const BUILTIN_APPEARANCES: BuiltinAppearancePreset[] = [
  {
    id: "builtin:quantum-dots",
    label: "量子点阵",
    description: "光学棱镜 3×3 点阵，沿边流光巡航，待机潮汐、运行波纹、告警叹号",
  },
  {
    id: "builtin:living-sprite",
    label: "灵动精灵",
    description: "3D 果冻小精灵，立体光影与耳蜗层次、随机眨眼、视线追鼠标、头顶状态微件",
  },
  {
    id: "builtin:plush-buddy",
    label: "毛绒伙伴",
    description: "细腻柔边毛绒底图 + 5 档色表重着色 + 呼吸起伏 + 自主视线与声呐微灯",
  },
  {
    id: "builtin:stellar-core",
    label: "星核",
    description: "黑曜石玻璃深空能量核，多层偏心极光流体与折射弧光",
  },
  {
    id: "builtin:daoge",
    label: "刀哥",
    description: "无框花园猫桌宠（接地投影与极简状态微点）",
  },
];

export const LIVING_SPRITE_PALETTES: LivingSpritePalette[] = [
  {
    id: "graphite",
    label: "石墨冷白",
    swatch: "#cbd5e1",
    bodyHi: "#f8fafc",
    bodyMid: "#94a3b8",
    bodyLo: "#334155",
    stroke: "rgba(148, 163, 184, 0.56)",
    eye: "#0f172a",
    eyeRing: "#38bdf8",
    cheek: "rgba(148, 163, 184, 0.34)",
    mouth: "#1e293b",
  },
  {
    id: "sky",
    label: "晴空冰蓝",
    swatch: "#7dd3fc",
    bodyHi: "#f0f9ff",
    bodyMid: "#7dd3fc",
    bodyLo: "#2563eb",
    stroke: "rgba(56, 189, 248, 0.55)",
    eye: "#172554",
    eyeRing: "#38bdf8",
    cheek: "rgba(251, 113, 133, 0.42)",
    mouth: "#1e3a8a",
  },
  {
    id: "peach",
    label: "蜜桃奶油",
    swatch: "#fda4af",
    bodyHi: "#fff7ed",
    bodyMid: "#fdba74",
    bodyLo: "#ea580c",
    stroke: "rgba(251, 146, 60, 0.52)",
    eye: "#431407",
    eyeRing: "#fb7185",
    cheek: "rgba(244, 63, 94, 0.38)",
    mouth: "#7c2d12",
  },
  {
    id: "mint",
    label: "薄荷青柠",
    swatch: "#6ee7b7",
    bodyHi: "#ecfdf5",
    bodyMid: "#6ee7b7",
    bodyLo: "#059669",
    stroke: "rgba(16, 185, 129, 0.52)",
    eye: "#064e3b",
    eyeRing: "#10b981",
    cheek: "rgba(251, 146, 60, 0.36)",
    mouth: "#065f46",
  },
  {
    id: "aurora",
    label: "极光紫晶",
    swatch: "#c4b5fd",
    bodyHi: "#f5f3ff",
    bodyMid: "#c4b5fd",
    bodyLo: "#6d28d9",
    stroke: "rgba(167, 139, 250, 0.58)",
    eye: "#2e1065",
    eyeRing: "#a78bfa",
    cheek: "rgba(244, 114, 182, 0.42)",
    mouth: "#4c1d95",
  },
];

export const DEFAULT_SPRITE_PALETTE: LivingSpritePaletteId = "graphite";

export function resolveLivingSpritePalette(id?: string): LivingSpritePalette {
  return (
    LIVING_SPRITE_PALETTES.find((p) => p.id === id) ?? LIVING_SPRITE_PALETTES[0]
  );
}

export const BUILTIN_DAOGE_PACK: BotAppearancePack = {
  id: "builtin:daoge",
  displayName: "刀哥",
  description: "内置花园猫桌宠",
  kind: "sprite",
  source: "managed",
  assetPath: "/bot-pets/daoge.webp",
  spriteVersion: 1,
  cols: 8,
  rows: 9,
  fps: 4,
  pixelated: false,
};

export const DEFAULT_APPEARANCE_ID: BuiltinAppearanceId = "builtin:quantum-dots";

export function isBuiltinAppearance(id: string): id is BuiltinAppearanceId {
  return (
    id === "builtin:living-sprite" ||
    id === "builtin:plush-buddy" ||
    id === "builtin:stellar-core" ||
    id === "builtin:quantum-dots" ||
    id === "builtin:daoge"
  );
}

const CODEX_DEFAULT_ROW_FRAMES = [6, 8, 8, 4, 5, 8, 6, 6, 6, 8, 8] as const;

export function resolveRowFrameCount(
  row: number,
  cols: number,
  detectedCounts?: readonly number[],
): number {
  const safeCols = Math.max(1, cols);
  if (detectedCounts && row >= 0 && row < detectedCounts.length) {
    return Math.max(1, Math.min(safeCols, detectedCounts[row]));
  }
  if (safeCols === 8 && row >= 0 && row < CODEX_DEFAULT_ROW_FRAMES.length) {
    return CODEX_DEFAULT_ROW_FRAMES[row];
  }
  return safeCols;
}

export function resolveSpriteRow(
  mood: BotOrbMood,
  hovered: boolean,
  spriteVersion = 1,
  pointerActive = false,
): number {
  if (mood === "alert") return 6;
  if (mood === "working") return 7;
  if (hovered) return spriteVersion >= 2 && pointerActive ? 9 : 3;
  return 0;
}

export function resolveSpriteCol(
  frame: number,
  cols: number,
  pointerAngleDeg?: number,
  lookRow = false,
): number {
  if (lookRow && typeof pointerAngleDeg === "number" && Number.isFinite(pointerAngleDeg)) {
    const normalized = ((pointerAngleDeg % 360) + 360) % 360;
    return Math.floor((normalized / 360) * cols) % cols;
  }
  return frame % Math.max(1, cols);
}

export function effectiveEntrySize(
  appearanceId: string,
  orbSize: number,
  petSize: number,
  packs: BotAppearancePack[],
): number {
  if (appearanceId === "builtin:daoge") return petSize;
  if (
    appearanceId === "builtin:living-sprite" ||
    appearanceId === "builtin:plush-buddy"
  ) {
    return Math.max(40, orbSize + 10);
  }
  if (isBuiltinAppearance(appearanceId)) return orbSize;
  const pack = packs.find((p) => p.id === appearanceId);
  if (!pack) return orbSize;
  if (pack.kind === "sprite") return petSize;
  if (pack.kind === "widget") return Math.max(40, orbSize + 10);
  return Math.max(32, orbSize);
}
