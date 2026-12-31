import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BotOrbMood } from "../types";
import { createPoseEngine, type PoseEngine } from "./engine";
import { restPose, type BotGestureId, type BotPose } from "./types";

export interface UseBotPoseOptions {
  mood: BotOrbMood;
  hovered: boolean;
  pressed: boolean;
  pointerX: number;
  pointerY: number;
}

export interface BotPoseHandle {
  pose: BotPose;
  /** Queue a one-shot gesture; it blends over the current mood loop. */
  play: (id: BotGestureId) => void;
  /** True when the user asked for reduced motion. */
  still: boolean;
}

function nowSeconds(): number {
  return typeof performance === "undefined" ? 0 : performance.now() / 1000;
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Drive the shared pose engine from renderer props. The frame loop only runs
 * while something moves and schedules a timer for the next self-wake otherwise.
 */
export function useBotPose({
  mood,
  hovered,
  pressed,
  pointerX,
  pointerY,
}: UseBotPoseOptions): BotPoseHandle {
  const engine = useMemo<PoseEngine>(() => createPoseEngine(), []);
  const [pose, setPose] = useState<BotPose>(() => restPose());
  const [still, setStill] = useState(prefersReducedMotion);
  const inputRef = useRef({ mood, hovered, pressed, pointerX, pointerY });
  inputRef.current = { mood, hovered, pressed, pointerX, pointerY };
  const wakeRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = (event: MediaQueryListEvent) => setStill(event.matches);
    setStill(query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    let alive = true;
    let frame = 0;
    let timer: number | null = null;

    const tick = () => {
      frame = 0;
      if (!alive) return;
      const input = inputRef.current;
      const next = engine.update(
        { ...input, still },
        nowSeconds(),
      );
      setPose({ ...next });
      if (still) return;
      if (engine.settled()) {
        const wakeAt = engine.nextWakeAt();
        const delay = wakeAt === null ? 1000 : Math.max(60, (wakeAt - nowSeconds()) * 1000);
        timer = window.setTimeout(() => {
          timer = null;
          wake();
        }, delay);
        return;
      }
      frame = window.requestAnimationFrame(tick);
    };

    const wake = () => {
      if (!alive) return;
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      if (frame === 0) frame = window.requestAnimationFrame(tick);
    };

    wakeRef.current = wake;
    wake();
    return () => {
      alive = false;
      wakeRef.current = null;
      if (frame !== 0) window.cancelAnimationFrame(frame);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [engine, still]);

  useEffect(() => {
    wakeRef.current?.();
  }, [mood, hovered, pressed, pointerX, pointerY]);

  const play = useCallback(
    (id: BotGestureId) => {
      engine.play(id, nowSeconds());
      wakeRef.current?.();
    },
    [engine],
  );

  return { pose, still, play };
}
