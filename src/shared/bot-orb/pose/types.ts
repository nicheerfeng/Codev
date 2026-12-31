import type { BotOrbMood } from "../types";

/** One-shot gestures layered on top of the mood loop. */
export type BotGestureId =
  | "nod"
  | "hop"
  | "startle"
  | "peek"
  | "tilt"
  | "shake"
  | "stretch";

/**
 * Every channel is a scalar so the whole pet can be blended with springs.
 * Angles are degrees, offsets and scales are relative to the body radius.
 */
export interface BotPose {
  /** Head turn, positive looks right. */
  yaw: number;
  /** Head tilt, positive looks up. */
  pitch: number;
  /** Head roll, positive leans clockwise. */
  roll: number;
  /** Body offset in body radii, positive moves right and down. */
  dx: number;
  dy: number;
  /** Body lean in degrees. */
  turn: number;
  /** Vertical squash ratio, positive is shorter. */
  squash: number;
  /** Uniform body scale ratio. */
  scale: number;
  /** Eyelid closure from 0 (open) to 1 (shut). */
  blink: number;
  /** Eye lift ratio, positive opens the eyes wider. */
  lift: number;
  /** Key light direction in screen space, y pointing down. */
  lightX: number;
  lightY: number;
}

export interface BotPoseInput {
  mood: BotOrbMood;
  hovered: boolean;
  pressed: boolean;
  /** Pointer offset from the pet center, each axis from -1 to 1. */
  pointerX: number;
  pointerY: number;
  /** True while the user asked for reduced motion; the pose then rests. */
  still: boolean;
}

export function restPose(): BotPose {
  return {
    yaw: 0,
    pitch: 0,
    roll: 0,
    dx: 0,
    dy: 0,
    turn: 0,
    squash: 0,
    scale: 1,
    blink: 0,
    lift: 0,
    lightX: -0.55919,
    lightY: -0.82904,
  };
}
