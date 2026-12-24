import { describe, expect, it } from "vitest";
import { usePointerReorder, usePointerResize } from "./index";

describe("shared pointer hooks exports", () => {
  it("exports usePointerReorder and usePointerResize from ui-primitives barrel", () => {
    expect(typeof usePointerReorder).toBe("function");
    expect(typeof usePointerResize).toBe("function");
  });
});
