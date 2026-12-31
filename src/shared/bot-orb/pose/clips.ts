import type { BotOrbMood } from "../types";
import type { BotGestureId, BotPose } from "./types";

/** Loop and gesture timing in seconds. */
const LOOP_DURATION: Record<BotOrbMood, number> = {
  idle: 5.2,
  working: 3.2,
  alert: 1.6,
};

export const GESTURE_DURATION: Record<BotGestureId, number> = {
  nod: 0.62,
  hop: 0.58,
  startle: 0.7,
  peek: 1.15,
  tilt: 1.05,
  shake: 0.72,
  stretch: 1.3,
};

const TAU = Math.PI * 2;

function smooth(phase: number, start: number, end: number): number {
  const u = Math.min(1, Math.max(0, (phase - start) / (end - start)));
  return u * u * (3 - 2 * u);
}

/** Rise, hold and release inside one gesture cycle. */
function pulse(phase: number, start: number, peak: number, release: number, end: number): number {
  return smooth(phase, start, peak) * (1 - smooth(phase, release, end));
}

/** Loop target for a mood. Gestures and pointer gaze are added by the engine. */
export function loopTarget(mood: BotOrbMood, seconds: number, out: BotPose): void {
  const phase = (seconds % LOOP_DURATION[mood]) / LOOP_DURATION[mood];
  const breath = Math.sin(phase * TAU);

  if (mood === "working") {
    // Read two lines: sweep right, drop, sweep back, then settle.
    const first = pulse(phase, 0.06, 0.2, 0.3, 0.44);
    const second = pulse(phase, 0.5, 0.64, 0.74, 0.9);
    const drop = pulse(phase, 0.34, 0.46, 0.7, 0.84);
    out.yaw = -15 + 30 * (first + second);
    out.pitch = -9 * drop + 2 * breath;
    out.roll = 3 * (first - second);
    out.dx = 0.05 * (first + second) - 0.02;
    out.dy = 0.015 * drop;
    out.turn = -2 + 4 * (first + second);
    out.squash = 0.03 * Math.sin(phase * TAU * 2);
    out.scale = 1.01;
    out.lift = -0.06;
    return;
  }

  if (mood === "alert") {
    const tension = 0.5 + 0.5 * Math.sin(phase * TAU * 2);
    out.yaw = 4 * Math.sin(phase * TAU);
    out.pitch = 7;
    out.roll = 2.5 * Math.sin(phase * TAU * 2);
    out.dx = 0;
    out.dy = -0.02;
    out.turn = 0;
    out.squash = -0.035 - 0.012 * tension;
    out.scale = 1.035;
    out.lift = 0.2;
    return;
  }

  out.yaw = 0;
  out.pitch = 1.2 * breath;
  out.roll = 0;
  out.dx = 0;
  out.dy = 0;
  out.turn = 0;
  out.squash = 0.012 * breath;
  out.scale = 1;
  out.lift = 0;
}

/** Add one gesture at a normalized phase from 0 to 1. Offsets are relative to the loop. */
export function gestureOffset(id: BotGestureId, phase: number, out: BotPose): void {
  switch (id) {
    case "nod": {
      const dip = pulse(phase, 0.05, 0.38, 0.48, 0.95);
      out.pitch += -20 * dip;
      out.dy += 0.035 * dip;
      out.squash += 0.045 * dip;
      break;
    }
    case "hop": {
      const air = pulse(phase, 0.04, 0.36, 0.5, 0.86);
      const land = pulse(phase, 0.72, 0.86, 0.9, 1);
      out.dy += -0.26 * air + 0.03 * land;
      out.squash += -0.07 * air + 0.09 * land;
      out.scale += 0.04 * air;
      out.lift += 0.14 * air;
      break;
    }
    case "startle": {
      const jolt = pulse(phase, 0.02, 0.16, 0.3, 0.9);
      out.scale += 0.09 * jolt;
      out.squash += -0.06 * jolt;
      out.dy += -0.06 * jolt;
      out.lift += 0.26 * jolt;
      out.roll += 4 * jolt * Math.sin(phase * TAU * 3);
      break;
    }
    case "peek": {
      const lean = pulse(phase, 0.08, 0.36, 0.62, 0.96);
      out.yaw += 22 * lean;
      out.dx += 0.07 * lean;
      out.turn += 6 * lean;
      out.roll += 5 * lean;
      break;
    }
    case "tilt": {
      const lean = pulse(phase, 0.1, 0.42, 0.6, 0.96);
      out.roll += -11 * lean;
      out.pitch += 4 * lean;
      break;
    }
    case "shake": {
      const envelope = pulse(phase, 0.04, 0.2, 0.72, 0.96);
      out.roll += 8 * envelope * Math.sin(phase * TAU * 2.5);
      out.yaw += 9 * envelope * Math.sin(phase * TAU * 2.5);
      break;
    }
    case "stretch": {
      const reach = pulse(phase, 0.1, 0.45, 0.62, 0.96);
      out.squash += -0.08 * reach;
      out.scale += 0.045 * reach;
      out.dy += -0.03 * reach;
      out.lift += -0.12 * reach;
      break;
    }
  }
}
