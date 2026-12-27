import { createContext, useContext } from "react";
import type { ThemePref } from "@/modules/settings";
import type { Theme } from "./types";

export type ThemeProviderState = {
  mode: ThemePref;
  resolvedMode: "dark" | "light";
  themeId: string;
  glassOpacity: number;
  activeTheme: Theme;
  customThemes: Theme[];
  setMode: (mode: ThemePref) => void;
  setThemeId: (id: string) => void;
  setGlassOpacity: (opacity: number) => void;
  /** Apply a theme transiently without persisting; null reverts to committed. */
  previewThemeId: (id: string | null) => void;
};

// Keep the context independent of the provider's hot-reloaded settings and storage imports.
export const ThemeProviderContext = createContext<ThemeProviderState | null>(null);

export function useTheme(): ThemeProviderState {
  const ctx = useContext(ThemeProviderContext);
  if (!ctx) throw new Error("useTheme must be used within a <ThemeProvider>");
  return ctx;
}
