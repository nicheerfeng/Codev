import {
  BotOrbView,
  type BotOrbMood,
  type LivingSpritePaletteId,
} from "@/shared/bot-orb";
import type { BotAppearancePack } from "@/shared/ipc";
import "./orb.css";

export interface FloatOrbToast {
  id: string;
  title: string;
  text: string;
}

export interface FloatOrbProps {
  mood: BotOrbMood;
  needsYouCount: number;
  alwaysOnTop: boolean;
  orbSize: number;
  petSize: number;
  idleOpacity: number;
  appearanceId: string;
  spritePalette?: LivingSpritePaletteId;
  activePack?: BotAppearancePack;
  toast?: FloatOrbToast | null;
  onDismissToast?: () => void;
  onOpen: () => void;
}

export function FloatOrb({ toast, onDismissToast, ...orbProps }: FloatOrbProps) {
  if (!toast) {
    return <BotOrbView mode="float-window" {...orbProps} />;
  }
  return (
    <div className="bot-float-toast-stage">
      <div
        role="status"
        className="bot-float-toast-bubble"
        onClick={() => {
          onDismissToast?.();
          orbProps.onOpen();
        }}
      >
        <div className="bot-float-toast-head">
          <span className="truncate">{toast.title}</span>
          <button
            type="button"
            aria-label="关闭提醒"
            className="bot-float-toast-close"
            onClick={(e) => {
              e.stopPropagation();
              onDismissToast?.();
            }}
          >
            ×
          </button>
        </div>
        <div className="bot-float-toast-text">{toast.text}</div>
      </div>
      <div style={{ display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
        <BotOrbView mode="preview" {...orbProps} />
      </div>
    </div>
  );
}
