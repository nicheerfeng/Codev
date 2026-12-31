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
    label: "量子点",
    description: "无框悬浮 3×3 光点矩阵，待机潮汐、运行扫描、告警叹号",
    sizeKind: "orb",
    frameless: true,
    supportsPalette: true,
    paletteKind: "standard",
  },
  {
    id: "builtin:living-sprite",
    label: "精灵",
    description: "极简扁平卵石精灵，视线跟随、眨眼与头顶冒泡",
    sizeKind: "pet",
    frameless: true,
    supportsPalette: true,
    paletteKind: "matte",
  },
  {
    id: "builtin:plush-buddy",
    label: "毛绒",
    description: "预烘焙云朵毛绒软团，视线跟随、眨眼与柔和短灯珠",
    sizeKind: "pet",
    frameless: true,
    supportsPalette: true,
    paletteKind: "standard",
  },
  {
    id: "builtin:stellar-core",
    label: "星核",
    description: "无框羽化极光流体与微光四角星核",
    sizeKind: "orb",
    frameless: true,
    supportsPalette: true,
    paletteKind: "standard",
  },
  {
    id: "builtin:daoge",
    label: "刀哥",
    description: "花园猫桌宠与极简状态微点",
    sizeKind: "pet",
    frameless: true,
    supportsPalette: false,
  },
];

export function findBuiltinAppearance(id: string): BuiltinAppearancePreset | undefined {
  return BUILTIN_APPEARANCES.find((preset) => preset.id === id);
}

export function resolvePaletteOptions(
  preset: BuiltinAppearancePreset | undefined,
): LivingSpritePalette[] {
  if (!preset?.supportsPalette) return [];
  return preset.paletteKind === "matte" ? MATTE_SPRITE_PALETTES : LIVING_SPRITE_PALETTES;
}

export const LIVING_SPRITE_PALETTES: LivingSpritePalette[] = [
  {
    id: "graphite",
    label: "雾蓝",
    swatch: "#8fb0d3",
    bodyHi: "#ddeaf8",
    bodyMid: "#6f92ba",
    bodyLo: "#22364f",
    stroke: "rgba(111, 146, 186, 0.56)",
    eye: "#0f172a",
    eyeRing: "#38bdf8",
    cheek: "rgba(148, 163, 184, 0.34)",
    mouth: "#1e293b",
  },
  {
    id: "peach",
    label: "雾粉",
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
    label: "雾绿",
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
    label: "雾紫",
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

/**
 * Matte silicone palettes used only by the jelly sprite: low saturation, high
 * value and low contrast so the skin reads as soft clay instead of glossy plastic.
 * Other skins keep using LIVING_SPRITE_PALETTES.
 */
export const MATTE_SPRITE_PALETTES: LivingSpritePalette[] = [
  {
    id: "graphite",
    label: "雾蓝",
    swatch: "#89aed6",
    bodyHi: "#9dc0e3",
    bodyMid: "#89aed6",
    bodyLo: "#769cc6",
    stroke: "rgba(190, 214, 240, 0.52)",
    eye: "#ffffff",
    eyeRing: "#ffffff",
    cheek: "transparent",
    mouth: "#ffffff",
  },
  {
    id: "peach",
    label: "雾粉",
    swatch: "#eaaba0",
    bodyHi: "#f2bfb6",
    bodyMid: "#eaaba0",
    bodyLo: "#df978b",
    stroke: "rgba(255, 255, 255, 0.62)",
    eye: "#ffffff",
    eyeRing: "#ffffff",
    cheek: "transparent",
    mouth: "#ffffff",
  },
  {
    id: "mint",
    label: "雾绿",
    swatch: "#84cbb0",
    bodyHi: "#9bd8c1",
    bodyMid: "#84cbb0",
    bodyLo: "#71ba9e",
    stroke: "rgba(255, 255, 255, 0.62)",
    eye: "#ffffff",
    eyeRing: "#ffffff",
    cheek: "transparent",
    mouth: "#ffffff",
  },
  {
    id: "aurora",
    label: "雾紫",
    swatch: "#b5a0e4",
    bodyHi: "#c5b4ec",
    bodyMid: "#b5a0e4",
    bodyLo: "#a48dd8",
    stroke: "rgba(255, 255, 255, 0.62)",
    eye: "#ffffff",
    eyeRing: "#ffffff",
    cheek: "transparent",
    mouth: "#ffffff",
  },
];

export function resolveMatteSpritePalette(id?: string): LivingSpritePalette {
  return MATTE_SPRITE_PALETTES.find((p) => p.id === id) ?? MATTE_SPRITE_PALETTES[0];
}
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
  return findBuiltinAppearance(id) !== undefined;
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
  const preset = findBuiltinAppearance(appearanceId);
  if (preset) {
    return preset.sizeKind === "pet" ? petSize : orbSize;
  }
  const pack = packs.find((p) => p.id === appearanceId);
  if (!pack) return orbSize;
  if (pack.kind === "sprite") return petSize;
  if (pack.kind === "widget") return Math.max(40, orbSize + 10);
  return Math.max(32, orbSize);
}
