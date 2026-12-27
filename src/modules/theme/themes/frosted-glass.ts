import type { Theme, ThemeVariant } from "../types";

/**
 * Zoes-inspired optical glass palette:
 * - Zero blue cast, zero muddy opaque grays.
 * - Text & icons use translucent white ink (`#ebebeb` alpha scale) so they breathe with blurred light.
 * - Elevated surfaces lift softly with low-alpha white washes rather than stacking dark gray layers.
 */
const GLASS_VARIANT: ThemeVariant = {
  colors: {
    background: "transparent",
    foreground: "#f0f0f2",
    card: "rgba(235, 235, 235, 0.05)",
    cardForeground: "#f0f0f2",
    popover: "rgba(20, 20, 22, 0.86)",
    popoverForeground: "#f0f0f2",
    primary: "#f4f4f5",
    primaryForeground: "#141416",
    secondary: "rgba(235, 235, 235, 0.075)",
    secondaryForeground: "#f0f0f2",
    muted: "rgba(235, 235, 235, 0.055)",
    mutedForeground: "rgba(235, 235, 235, 0.72)",
    accent: "rgba(235, 235, 235, 0.11)",
    accentForeground: "#ffffff",
    destructive: "#f87171",
    border: "rgba(235, 235, 235, 0.10)",
    input: "rgba(0, 0, 0, 0.24)",
    ring: "rgba(255, 255, 255, 0.34)",
    sidebar: "transparent",
    sidebarForeground: "#f0f0f2",
    sidebarPrimary: "#f4f4f5",
    sidebarPrimaryForeground: "#141416",
    sidebarAccent: "rgba(235, 235, 235, 0.10)",
    sidebarAccentForeground: "#ffffff",
    sidebarBorder: "rgba(235, 235, 235, 0.09)",
    sidebarRing: "rgba(255, 255, 255, 0.34)",
  },
  terminal: {
    background: "transparent",
    foreground: "#f0f0f2",
    cursor: "#f4f4f5",
    cursorAccent: "#141416",
    selection: "rgba(235, 235, 235, 0.22)",
    ansi: [
      "#2c2c30",
      "#ff8a8a",
      "#5ee6a8",
      "#ffd666",
      "#7cb8ff",
      "#d4a8ff",
      "#67e8f9",
      "#ebebeb",
      "#7a7a82",
      "#ffa8a8",
      "#86efac",
      "#fde047",
      "#93c5fd",
      "#e2c4ff",
      "#a5f3fc",
      "#ffffff",
    ],
  },
};

export const frostedGlass: Theme = {
  id: "frosted-glass",
  name: "Frosted Glass",
  description:
    "True translucent glass with translucent white ink hierarchy and subtle specular depth.",
  author: "Codev",
  material: "frosted-glass",
  editorTheme: { dark: "codium-dark", light: "codium-dark" },
  variants: {
    dark: GLASS_VARIANT,
    light: GLASS_VARIANT,
  },
};
