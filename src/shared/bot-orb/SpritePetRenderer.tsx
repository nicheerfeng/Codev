import { useEffect, useState } from "react";
import { convertFileSrc, type BotAppearancePack } from "@/shared/ipc";
import { resolveRowFrameCount, resolveSpriteCol, resolveSpriteRow } from "./appearance";
import type { BotOrbMood } from "./types";

const rowFrameCountCache = new Map<string, number[]>();

/**
 * Downsample the sprite sheet onto a tiny offscreen canvas (cols*8 x rows*8) and count
 * non-empty trailing cells per row so transparent padding cells are never played (no flicker).
 */
function detectNonEmptyRowFrames(
  img: HTMLImageElement,
  cols: number,
  rows: number,
): number[] | null {
  try {
    const samplePerCell = 8;
    const w = cols * samplePerCell;
    const h = rows * samplePerCell;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;
    const counts: number[] = [];
    for (let r = 0; r < rows; r++) {
      let lastOccupied = 0;
      for (let c = 0; c < cols; c++) {
        let hasOpaque = false;
        const x0 = c * samplePerCell;
        const y0 = r * samplePerCell;
        for (let dy = 0; dy < samplePerCell && !hasOpaque; dy++) {
          for (let dx = 0; dx < samplePerCell; dx++) {
            const alpha = data[((y0 + dy) * w + (x0 + dx)) * 4 + 3];
            if (alpha > 16) {
              hasOpaque = true;
              break;
            }
          }
        }
        if (hasOpaque) {
          lastOccupied = c + 1;
        }
      }
      counts.push(Math.max(1, lastOccupied || cols));
    }
    return counts;
  } catch {
    return null;
  }
}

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
  const spriteVersion = pack.spriteVersion ?? 1;
  const rows = Math.max(1, pack.rows ?? (spriteVersion >= 2 ? 11 : 9));
  const baseFps = Math.max(1, Math.min(16, pack.fps ?? 5));
  const src =
    pack.assetPath.startsWith("/") ||
    pack.assetPath.startsWith("http://") ||
    pack.assetPath.startsWith("https://")
      ? pack.assetPath
      : convertFileSrc(pack.assetPath);
  const cacheKey = `${src}:${cols}x${rows}`;

  const [frame, setFrame] = useState(0);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [detectedCounts, setDetectedCounts] = useState<number[] | undefined>(
    () => rowFrameCountCache.get(cacheKey),
  );

  useEffect(() => {
    const cached = rowFrameCountCache.get(cacheKey);
    if (cached) {
      setDetectedCounts(cached);
      return;
    }
    if (typeof Image === "undefined") return;
    let alive = true;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      if (!alive) return;
      const counts = detectNonEmptyRowFrames(img, cols, rows);
      if (counts) {
        rowFrameCountCache.set(cacheKey, counts);
        setDetectedCounts(counts);
      }
    };
    img.src = src;
    return () => {
      alive = false;
    };
  }, [cacheKey, cols, rows, src]);

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReducedMotion(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const row = resolveSpriteRow(
    mood,
    hovered,
    spriteVersion,
    typeof pointerAngleDeg === "number",
  );
  const safeRow = Math.min(rows - 1, Math.max(0, row));
  const rowFrames = resolveRowFrameCount(safeRow, cols, detectedCounts);

  useEffect(() => {
    if (reducedMotion) {
      setFrame(0);
      return;
    }
    // Gentle desktop-pet pacing: calm slow breathing in idle, moderate lift on hover/working/alert
    // so Codex sprite packs and built-in "刀哥" never strobe or twitch frantically.
    const effectiveFps =
      mood === "working"
        ? Math.max(2.8, Math.min(5.5, baseFps * 0.8))
        : mood === "alert"
          ? Math.max(2.5, Math.min(5.0, baseFps * 0.7))
          : hovered
            ? Math.max(2.2, Math.min(4.5, baseFps * 0.65))
            : Math.max(1.5, Math.min(3.0, baseFps * 0.45));
    const intervalMs = Math.round(1000 / effectiveFps);
    let timer: number | null = null;
    const stop = () => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
    const start = () => {
      if (timer !== null || document.hidden) return;
      timer = window.setInterval(() => {
        setFrame((cur) => (cur + 1) % rowFrames);
      }, intervalMs);
    };
    const onVisibility = () => {
      if (document.hidden) stop();
      else start();
    };
    start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [rowFrames, baseFps, mood, hovered, reducedMotion]);

  const col = resolveSpriteCol(frame, rowFrames, pointerAngleDeg, safeRow >= 9);
  const posX = cols > 1 ? (col / (cols - 1)) * 100 : 0;
  const posY = rows > 1 ? (safeRow / (rows - 1)) * 100 : 0;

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
