import { useEffect, useState } from "react";
import { convertFileSrc } from "@/shared/ipc";
import {
  resolveSpriteCol,
  resolveSpriteRow,
  type BotAppearancePack,
} from "./appearance";
import type { BotOrbMood } from "./types";

export function SpritePetRenderer({
  pack,
  mood,
  hovered,
  size,
  pointerAngleDeg,
}: {
  pack: BotAppearancePack;
  mood: BotOrbMood;
  hovered: boolean;
  size: number;
  pointerAngleDeg?: number;
}) {
  const cols = Math.max(1, pack.cols ?? 8);
  const spriteVersion = pack.spriteVersion ?? 2;
  const rows = Math.max(1, pack.rows ?? (spriteVersion >= 2 ? 11 : 9));
  const fps = Math.max(1, Math.min(24, pack.fps ?? 8));
  const [frame, setFrame] = useState(0);
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReducedMotion(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    if (reducedMotion) {
      setFrame(0);
      return;
    }
    const intervalMs = Math.round(1000 / (mood === "working" ? Math.min(24, fps + 2) : fps));
    const timer = window.setInterval(() => {
      setFrame((cur) => (cur + 1) % cols);
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [cols, fps, mood, reducedMotion]);

  const row = resolveSpriteRow(
    mood,
    hovered,
    spriteVersion,
    typeof pointerAngleDeg === "number",
  );
  const safeRow = Math.min(rows - 1, Math.max(0, row));
  const col = resolveSpriteCol(frame, cols, pointerAngleDeg, safeRow >= 9);
  const posX = cols > 1 ? (col / (cols - 1)) * 100 : 0;
  const posY = rows > 1 ? (safeRow / (rows - 1)) * 100 : 0;
  const src = convertFileSrc(pack.assetPath);

  return (
    <span
      aria-hidden="true"
      className="bot-sprite-frame"
      style={{
        width: size,
        height: size,
        backgroundImage: `url("${src}")`,
        backgroundSize: `${cols * 100}% ${rows * 100}%`,
        backgroundPosition: `${posX}% ${posY}%`,
        imageRendering: pack.pixelated ? "pixelated" : "auto",
      }}
    />
  );
}
