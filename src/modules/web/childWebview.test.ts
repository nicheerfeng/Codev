import { describe, expect, it } from "vitest";
import { rectsOverlap } from "./childWebview";
import { overlayHole } from "./webOverlays";

describe("childWebview geometry helpers", () => {
  it("keeps a floating button circular across the pane edge at scaled layout", () => {
    const pane = { x: 240, y: 100, width: 800, height: 600 };
    const bubble = { left: 180, top: 88, right: 208, bottom: 116, width: 28, height: 28 };
    expect(overlayHole(pane, bubble, 999, 1.25)).toEqual({
      x: -15, y: 10, width: 35, height: 35, radius: 17.5,
    });
    expect(overlayHole(pane, bubble, 999, 1)).toBeNull();
  });

  it("detects overlapping overlay rectangles accurately", () => {
    const webRect = { x: 240, y: 100, width: 800, height: 600 };

    // Overlaps in the center (CommandPalette / Dialog)
    expect(
      rectsOverlap(webRect, {
        left: 420,
        top: 180,
        right: 820,
        bottom: 500,
        width: 400,
        height: 320,
      }),
    ).toBe(true);

    // Strictly above toolbar (Header tooltip / button hover)
    expect(
      rectsOverlap(webRect, {
        left: 300,
        top: 20,
        right: 450,
        bottom: 90,
        width: 150,
        height: 70,
      }),
    ).toBe(false);

    // Strictly to the left (Explorer context menu)
    expect(
      rectsOverlap(webRect, {
        left: 40,
        top: 200,
        right: 240,
        bottom: 420,
        width: 200,
        height: 220,
      }),
    ).toBe(false);

    // Strictly to the right (Right dock tooltip / toast)
    expect(
      rectsOverlap(webRect, {
        left: 1040,
        top: 300,
        right: 1280,
        bottom: 400,
        width: 240,
        height: 100,
      }),
    ).toBe(false);

    // Zero-size hidden overlay does not block
    expect(
      rectsOverlap(webRect, {
        left: 300,
        top: 200,
        right: 300,
        bottom: 200,
        width: 0,
        height: 0,
      }),
    ).toBe(false);
  });
});
