import { describe, expect, it } from "vitest";
import {
  BOT_ORB_DOUBLE_CLICK_MS,
  BOT_UI_SCHEMA_VERSION,
  clampIdleOpacity,
  clampOrbSize,
  clampPetSize,
  DEFAULT_APPEARANCE_ID,
  DEFAULT_BOT_ORB_UI_CONFIG,
  effectiveEntrySize,
  isBuiltinAppearance,
  migratePersistedBotUi,
  normalizeBotOrbUiConfig,
  resolveRowFrameCount,
  resolveSpriteCol,
  resolveSpriteRow,
} from "./index";

describe("shared bot-orb helpers", () => {
  it("resolves sprite rows and directional look columns", () => {
    expect(resolveSpriteRow("alert", false, 2, false)).toBe(6);
    expect(resolveSpriteRow("working", false, 2, false)).toBe(7);
    expect(resolveSpriteRow("idle", true, 2, true)).toBe(9);
    expect(resolveSpriteRow("idle", true, 1, true)).toBe(3);
    expect(resolveSpriteRow("idle", false, 2, false)).toBe(0);

    expect(resolveSpriteCol(3, 8, undefined, false)).toBe(3);
    expect(resolveSpriteCol(0, 8, 90, true)).toBe(2);
    expect(resolveSpriteCol(0, 8, -90, true)).toBe(6);
  });

  it("clamps and normalizes persisted orb UI configuration", () => {
    expect(BOT_ORB_DOUBLE_CLICK_MS).toBe(380);
    expect(isBuiltinAppearance(DEFAULT_APPEARANCE_ID)).toBe(true);
    expect(isBuiltinAppearance("custom:cat")).toBe(false);

    expect(clampOrbSize(10)).toBe(26);
    expect(clampOrbSize(99)).toBe(44);
    expect(clampPetSize(20)).toBe(25);
    expect(clampPetSize(120)).toBe(100);
    expect(clampIdleOpacity(0.1)).toBe(0.35);
    expect(clampIdleOpacity(2)).toBe(1);

    const normalized = normalizeBotOrbUiConfig({
      appearanceId: "  ",
      orbSize: 100,
      petSize: 10,
      idleOpacity: 0.5,
      alwaysOnTop: false,
    });
    expect(normalized).toEqual({
      ...DEFAULT_BOT_ORB_UI_CONFIG,
      appearanceId: DEFAULT_APPEARANCE_ID,
      orbSize: 44,
      petSize: 25,
      idleOpacity: 0.5,
      alwaysOnTop: false,
    });
  });

  it("computes effective entry size across builtin, image, and sprite packs", () => {
    const packs = [
      { id: "img:1", kind: "image" as const, displayName: "Avatar", assetPath: "/a.png", source: "managed" as const },
      { id: "pet:1", kind: "sprite" as const, displayName: "Cat", assetPath: "/cat.png", source: "codex" as const },
    ];
    expect(effectiveEntrySize(DEFAULT_APPEARANCE_ID, 30, 48, packs)).toBe(30);
    expect(effectiveEntrySize("builtin:living-sprite", 30, 48, packs)).toBe(48);
    expect(effectiveEntrySize("builtin:daoge", 30, 48, packs)).toBe(48);
    expect(effectiveEntrySize("builtin:quantum-dots", 30, 48, packs)).toBe(30);
    expect(effectiveEntrySize("img:1", 28, 48, packs)).toBe(32);
    expect(effectiveEntrySize("pet:1", 30, 52, packs)).toBe(52);
    expect(effectiveEntrySize("missing", 30, 52, packs)).toBe(30);
    expect(normalizeBotOrbUiConfig({ appearanceId: "builtin:minimal-dot" }).appearanceId).toBe(
      DEFAULT_APPEARANCE_ID,
    );
  });

  it("migrates legacy unversioned alwaysOnTop=true to false while preserving v2 pin", () => {
    const legacy = migratePersistedBotUi({ ui: { alwaysOnTop: true, orbSize: 36 } });
    expect(legacy.migrated).toBe(true);
    expect(legacy.ui.alwaysOnTop).toBe(false);
    expect(legacy.ui.orbSize).toBe(36);

    const v2Pinned = migratePersistedBotUi({
      uiSchemaVersion: BOT_UI_SCHEMA_VERSION,
      ui: { alwaysOnTop: true },
    });
    expect(v2Pinned.migrated).toBe(false);
    expect(v2Pinned.ui.alwaysOnTop).toBe(true);
  });

  it("resolves non-empty row frame counts for Codex sprite sheets without flicker", () => {
    expect(resolveRowFrameCount(0, 8)).toBe(6);
    expect(resolveRowFrameCount(3, 8)).toBe(4);
    expect(resolveRowFrameCount(1, 8)).toBe(8);
    expect(resolveRowFrameCount(0, 8, [5, 8, 8])).toBe(5);
    expect(isBuiltinAppearance("builtin:living-sprite")).toBe(true);
  });
});
