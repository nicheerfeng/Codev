import { readJson, STORAGE_KEYS, writeJson } from "@/lib/clientStorage";
import {
  DEFAULT_APPEARANCE_ID,
  DEFAULT_SPRITE_PALETTE,
  LIVING_SPRITE_PALETTES,
} from "./appearance";
import type { BotOrbUiConfig, LivingSpritePaletteId } from "./types";

export const BOT_UI_STORAGE_KEY = STORAGE_KEYS.botUi;
/**
 * Bump when changing persisted UI defaults so legacy profiles migrate once.
 * v2: migrate legacy `alwaysOnTop: true` default to `false` (explicit user pin on v2 is preserved).
 */
export const BOT_UI_SCHEMA_VERSION = 2;

export const DEFAULT_BOT_ORB_UI_CONFIG: BotOrbUiConfig = {
  orbVisible: true,
  alwaysOnTop: false,
  appearanceId: DEFAULT_APPEARANCE_ID,
  spritePalette: DEFAULT_SPRITE_PALETTE,
  orbSize: 30,
  petSize: 44,
  idleOpacity: 0.88,
  includeCodexPets: true,
};

function clampNumber(n: unknown, min: number, max: number, fallback: number): number {
  return typeof n === "number" && Number.isFinite(n)
    ? Math.max(min, Math.min(max, n))
    : fallback;
}

export function clampOrbSize(value: unknown, fallback = DEFAULT_BOT_ORB_UI_CONFIG.orbSize): number {
  return Math.round(clampNumber(value, 26, 44, fallback));
}

export function clampPetSize(value: unknown, fallback = DEFAULT_BOT_ORB_UI_CONFIG.petSize): number {
  return Math.round(clampNumber(value, 25, 100, fallback));
}

export function clampIdleOpacity(
  value: unknown,
  fallback = DEFAULT_BOT_ORB_UI_CONFIG.idleOpacity,
): number {
  return Math.round(clampNumber(value, 0.35, 1, fallback) * 100) / 100;
}

export function normalizeBotOrbUiConfig(
  ui: Partial<BotOrbUiConfig> | undefined,
  fallback: BotOrbUiConfig = DEFAULT_BOT_ORB_UI_CONFIG,
): BotOrbUiConfig {
  const rawAppearance =
    typeof ui?.appearanceId === "string" && ui.appearanceId.trim()
      ? ui.appearanceId.trim()
      : fallback.appearanceId;
  // Migrate removed `builtin:minimal-dot` cleanly to the upgraded holographic stellar-core.
  const appearanceId =
    rawAppearance === "builtin:minimal-dot" ? DEFAULT_APPEARANCE_ID : rawAppearance;
  const spritePalette: LivingSpritePaletteId = LIVING_SPRITE_PALETTES.some(
    (p) => p.id === ui?.spritePalette,
  )
    ? (ui?.spritePalette as LivingSpritePaletteId)
    : (fallback.spritePalette ?? DEFAULT_SPRITE_PALETTE);
  return {
    orbVisible: typeof ui?.orbVisible === "boolean" ? ui.orbVisible : fallback.orbVisible,
    alwaysOnTop: typeof ui?.alwaysOnTop === "boolean" ? ui.alwaysOnTop : fallback.alwaysOnTop,
    appearanceId,
    spritePalette,
    orbSize: clampOrbSize(ui?.orbSize, fallback.orbSize),
    petSize: clampPetSize(ui?.petSize, fallback.petSize),
    idleOpacity: clampIdleOpacity(ui?.idleOpacity, fallback.idleOpacity),
    includeCodexPets:
      typeof ui?.includeCodexPets === "boolean"
        ? ui.includeCodexPets
        : fallback.includeCodexPets,
  };
}

export function migratePersistedBotUi(
  parsed: { ui?: Partial<BotOrbUiConfig>; uiSchemaVersion?: number } | null | undefined,
  fallback: BotOrbUiConfig = DEFAULT_BOT_ORB_UI_CONFIG,
): { ui: BotOrbUiConfig; migrated: boolean } {
  const version = typeof parsed?.uiSchemaVersion === "number" ? parsed.uiSchemaVersion : 1;
  const normalized = normalizeBotOrbUiConfig(parsed?.ui, fallback);
  if (version < BOT_UI_SCHEMA_VERSION) {
    return {
      ui: { ...normalized, alwaysOnTop: false },
      migrated: true,
    };
  }
  return { ui: normalized, migrated: false };
}

export function readBotOrbUiConfig(
  fallback: BotOrbUiConfig = DEFAULT_BOT_ORB_UI_CONFIG,
): BotOrbUiConfig {
  const parsed = readJson<{
    ui?: Partial<BotOrbUiConfig>;
    uiSchemaVersion?: number;
  } | null>(BOT_UI_STORAGE_KEY, null);
  if (!parsed || typeof parsed !== "object") return fallback;
  const { ui, migrated } = migratePersistedBotUi(parsed, fallback);
  if (migrated) {
    writeJson(BOT_UI_STORAGE_KEY, {
      ...parsed,
      uiSchemaVersion: BOT_UI_SCHEMA_VERSION,
      ui,
    });
  }
  return ui;
}

export function writeBotOrbUiPatch(patch: Partial<BotOrbUiConfig>): void {
  const parsed = readJson<{
    ui?: Record<string, unknown>;
    uiSchemaVersion?: number;
  }>(BOT_UI_STORAGE_KEY, {});
  const next = {
    ...parsed,
    uiSchemaVersion: BOT_UI_SCHEMA_VERSION,
    ui: { ...(parsed.ui ?? {}), ...patch },
  };
  writeJson(BOT_UI_STORAGE_KEY, next);
}
