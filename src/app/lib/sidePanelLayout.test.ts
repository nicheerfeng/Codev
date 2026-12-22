import { describe, expect, it } from "vitest";
import { resolveSidePanels } from "./sidePanelLayout";

describe("resolveSidePanels", () => {
  const workspace = {
    panel: "workspace-panel",
    toggle: { kind: "workspace" as const, onToggle: () => {} },
  };
  const dock = {
    panel: "dock-panel",
    toggle: { kind: "dock" as const, collapsed: true, onToggle: () => {} },
  };

  it("places workspace on left and dock on right by default", () => {
    const resolved = resolveSidePanels("right", workspace, dock);
    expect(resolved.left).toBe(workspace);
    expect(resolved.right).toBe(dock);
  });

  it("swaps both panels and header toggles atomically when dock moves left", () => {
    const resolved = resolveSidePanels("left", workspace, dock);
    expect(resolved.left).toBe(dock);
    expect(resolved.right).toBe(workspace);
  });
});
