import milkyWayUrl from "@/assets/glass-wallpapers/milky-way.webp";
import { DEFAULT_GLASS_PRESET_ID } from "@/modules/settings";

export type GlassPreset = {
  id: string;
  label: string;
  imageUrl: string;
};

export const GLASS_PRESETS: readonly GlassPreset[] = [
  {
    id: DEFAULT_GLASS_PRESET_ID,
    label: "Milky Way",
    imageUrl: milkyWayUrl,
  },
];

export function resolveGlassPreset(id: string | null | undefined): GlassPreset {
  return GLASS_PRESETS.find((preset) => preset.id === id) ?? GLASS_PRESETS[0];
}
