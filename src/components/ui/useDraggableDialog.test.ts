import { describe, expect, it } from "vitest";
import { clampDialogOffset } from "./useDraggableDialog";

describe("clampDialogOffset", () => {
  it("keeps top edge within reachable viewport bounds", () => {
    const viewport = { width: 1280, height: 800 };
    const rect = { width: 900, height: 600 };

    // Top edge at centered position is 100px; dragging up by 300px clamps top to 8px (dy = -92).
    const up = clampDialogOffset(0, -300, rect, viewport);
    expect(up.y).toBe(-92);

    // Dragging down far clamps top to height - 56 = 744px (dy = 644).
    const down = clampDialogOffset(0, 1000, rect, viewport);
    expect(down.y).toBe(644);
  });

  it("keeps enough horizontal width visible inside the viewport", () => {
    const viewport = { width: 1280, height: 800 };
    const rect = { width: 900, height: 600 };
    // keepX = min(160, max(64, 315)) = 160
    const left = clampDialogOffset(-2000, 0, rect, viewport);
    expect(viewport.width / 2 + left.x + rect.width / 2).toBe(160);

    const right = clampDialogOffset(2000, 0, rect, viewport);
    expect(viewport.width / 2 + right.x - rect.width / 2).toBe(viewport.width - 160);
  });

  it("handles small viewports safely without inversion or NaN", () => {
    const result = clampDialogOffset(Number.NaN, 500, { width: 800, height: 600 }, { width: 200, height: 50 });
    expect(Number.isFinite(result.x)).toBe(true);
    expect(Number.isFinite(result.y)).toBe(true);
    expect(result.y).toBe(283);
  });
});
