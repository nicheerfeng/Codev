export type BotOrbMood = "idle" | "working" | "alert";

export type BuiltinAppearanceId =
  | "builtin:living-sprite"
  | "builtin:plush-buddy"
  | "builtin:stellar-core"
  | "builtin:quantum-dots"
  | "builtin:daoge";

export type LivingSpritePaletteId = "graphite" | "peach" | "mint" | "aurora";

export interface BuiltinAppearancePreset {
  id: BuiltinAppearanceId;
  label: string;
  description: string;
  sizeKind: "pet" | "orb";
  frameless: boolean;
  supportsPalette: boolean;
  paletteKind?: "matte" | "standard";
}

export interface LivingSpritePalette {
  id: LivingSpritePaletteId;
  label: string;
  swatch: string;
  bodyHi: string;
  bodyMid: string;
  bodyLo: string;
  stroke: string;
  eye: string;
  eyeRing: string;
  cheek: string;
  mouth: string;
}

export interface BotOrbUiConfig {
  orbVisible: boolean;
  alwaysOnTop: boolean;
  appearanceId: string;
  spritePalette?: LivingSpritePaletteId;
  orbSize: number;
  petSize: number;
  idleOpacity: number;
  includeCodexPets: boolean;
}
