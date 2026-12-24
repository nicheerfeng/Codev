import type { BotAppearancePack } from "@/shared/ipc";
import type { BotOrbMood } from "./types";

export type { BotAppearancePack };

export type BuiltinAppearanceId = "builtin:stellar-core" | "builtin:minimal-dot";

export interface BuiltinAppearancePreset {
  id: BuiltinAppearanceId;
  label: string;
  description: string;
}

export const BUILTIN_APPEARANCES: BuiltinAppearancePreset[] = [
  {
    id: "builtin:stellar-core",
    label: "星核（默认）",
    description: "极简双轨星核细线，低存在感",
  },
  {
    id: "builtin:minimal-dot",
    label: "极简微点",
    description: "仅保留单核呼吸微点与细描边",
  },
];

export const DEFAULT_APPEARANCE_ID: BuiltinAppearanceId = "builtin:stellar-core";

export function isBuiltinAppearance(id: string): id is BuiltinAppearanceId {
  return id === "builtin:stellar-core" || id === "builtin:minimal-dot";
}

/**
 * Resolve Codex Pets v1/v2 sprite sheet row from Bot state machine.
 * Rows 0–8 follow the standard 9-state layout:
 * 0 idle, 1 run right, 2 run left, 3 waving, 4 jump, 5 failed, 6 waiting, 7 running, 8 review.
 * Rows 9–10 (v2) hold optional clockwise look-direction frames.
 */
export function resolveSpriteRow(
  mood: BotOrbMood,
  hovered: boolean,
  spriteVersion = 2,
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
  if (isBuiltinAppearance(appearanceId)) return orbSize;
  const pack = packs.find((p) => p.id === appearanceId);
  if (!pack) return orbSize;
  return pack.kind === "image" ? Math.max(32, orbSize) : petSize;
}
