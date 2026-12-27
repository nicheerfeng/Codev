import {
  BotOrbView,
  type BotOrbMood,
  type LivingSpritePaletteId,
} from "@/shared/bot-orb";
import type { BotAppearancePack } from "@/shared/ipc";
import "./orb.css";

export interface FloatOrbProps {
  mood: BotOrbMood;
  needsYouCount: number;
  botName?: string;
  alwaysOnTop: boolean;
  orbSize: number;
  petSize: number;
  idleOpacity: number;
  appearanceId: string;
  spritePalette?: LivingSpritePaletteId;
  activePack?: BotAppearancePack;
  onOrbHoverChange?: (hovered: boolean) => void;
  onOpen: () => void;
  onOpenIsland?: () => void;
}

export function FloatOrb(props: FloatOrbProps) {
  return <BotOrbView mode="float-window" {...props} />;
}
