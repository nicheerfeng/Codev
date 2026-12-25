import { STORAGE_KEYS } from "@/lib/clientStorage";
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
  return Math.round(clampNumber(value, 36, 64, fallback));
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
  try {
    if (typeof window === "undefined" || typeof window.localStorage === "undefined") {
      return fallback;
    }
    const raw = window.localStorage.getItem(BOT_UI_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as {
      ui?: Partial<BotOrbUiConfig>;
      uiSchemaVersion?: number;
    };
    const { ui, migrated } = migratePersistedBotUi(parsed, fallback);
    if (migrated) {
      window.localStorage.setItem(
        BOT_UI_STORAGE_KEY,
        JSON.stringify({ ...parsed, uiSchemaVersion: BOT_UI_SCHEMA_VERSION, ui }),
      );
    }
    return ui;
  } catch {
    return fallback;
  }
}

export function writeBotOrbUiPatch(patch: Partial<BotOrbUiConfig>): void {
  try {
    if (typeof window === "undefined" || typeof window.localStorage === "undefined") {
      return;
    }
    const raw = window.localStorage.getItem(BOT_UI_STORAGE_KEY);
    const parsed = raw
      ? (JSON.parse(raw) as { ui?: Record<string, unknown>; uiSchemaVersion?: number })
      : {};
    const next = {
      ...parsed,
      uiSchemaVersion: BOT_UI_SCHEMA_VERSION,
      ui: { ...(parsed.ui ?? {}), ...patch },
    };
    window.localStorage.setItem(BOT_UI_STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* ignore quota / restricted storage errors */
  }
}
