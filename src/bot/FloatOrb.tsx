import { BotOrbView, type BotOrbMood } from "@/shared/bot-orb";
import type { BotAppearancePack } from "@/shared/ipc";
import "./orb.css";

export interface FloatOrbProps {
  mood: BotOrbMood;
  needsYouCount: number;
  alwaysOnTop: boolean;
  orbSize: number;
  petSize: number;
  idleOpacity: number;
  appearanceId: string;
  activePack?: BotAppearancePack;
  onOpen: () => void;
}

export function FloatOrb(props: FloatOrbProps) {
  return <BotOrbView mode="float-window" {...props} />;
}
