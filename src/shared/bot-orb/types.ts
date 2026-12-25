export type BotOrbMood = "idle" | "working" | "alert";

export type BuiltinAppearanceId =
  | "builtin:living-sprite"
  | "builtin:stellar-core"
  | "builtin:minimal-dot";

export interface BuiltinAppearancePreset {
  id: BuiltinAppearanceId;
  label: string;
  description: string;
}

export interface BotOrbUiConfig {
  orbVisible: boolean;
  alwaysOnTop: boolean;
  appearanceId: string;
  orbSize: number;
  petSize: number;
  idleOpacity: number;
  includeCodexPets: boolean;
}
