import type { ReactNode } from "react";
import type { HeaderPanelToggle } from "@/modules/header";

export type DockSide = "left" | "right";

export interface SidePanelSlot {
  panel: ReactNode;
  toggle: HeaderPanelToggle;
}

export interface ResolvedSidePanels {
  left: SidePanelSlot;
  right: SidePanelSlot;
}

/**
 * Single source of truth pairing each side panel with its corresponding Header edge toggle.
 * Changing `dockSide` swaps both the physical panel and its top toggle atomically.
 */
export function resolveSidePanels(
  dockSide: DockSide,
  workspace: SidePanelSlot,
  dock: SidePanelSlot,
): ResolvedSidePanels {
  return dockSide === "left"
    ? { left: dock, right: workspace }
    : { left: workspace, right: dock };
}
