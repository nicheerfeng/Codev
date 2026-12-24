export {
  type BotAppearancePack,
  BUILTIN_APPEARANCES,
  DEFAULT_APPEARANCE_ID,
  effectiveEntrySize,
  isBuiltinAppearance,
  resolveSpriteCol,
  resolveSpriteRow,
} from "./appearance";
export {
  BOT_ORB_DOUBLE_CLICK_MS,
  BotOrbView,
  type BotOrbViewProps,
} from "./BotOrbView";
export {
  BOT_UI_STORAGE_KEY,
  clampIdleOpacity,
  clampOrbSize,
  clampPetSize,
  DEFAULT_BOT_ORB_UI_CONFIG,
  normalizeBotOrbUiConfig,
  readBotOrbUiConfig,
  writeBotOrbUiPatch,
} from "./botUiStorage";
export { SpritePetRenderer } from "./SpritePetRenderer";
export type {
  BotOrbMood,
  BotOrbUiConfig,
  BuiltinAppearanceId,
  BuiltinAppearancePreset,
} from "./types";
