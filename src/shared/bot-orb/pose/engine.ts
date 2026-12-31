import { GESTURE_DURATION, gestureOffset, loopTarget } from "./clips";
import { restPose, type BotGestureId, type BotPose, type BotPoseInput } from "./types";

/** Gaze limits in degrees, matching a head turn rather than a pupil shift. */
const MAX_YAW = 21;
const MAX_PITCH = 15;
/** Idle gaze wander keeps a little life while the pointer is away. */
const WANDER_YAW = 9;
const WANDER_PITCH = 5;
/** Key light offset from the pointer, in screen units before normalization. */
const LIGHT_SHIFT_X = 0.3;
const LIGHT_SHIFT_Y = 0.22;
const BASE_LIGHT_X = -0.55919;
const BASE_LIGHT_Y = -0.82904;

const BLINK_CLOSE = 0.07;
const BLINK_OPEN = 0.1;
const DOUBLE_BLINK_CHANCE = 0.22;

/** Spring constants per channel: stiffness in 1/s² and damping in 1/s. */
const SPRINGS = {
  gaze: { stiffness: 150, damping: 19 },
  body: { stiffness: 210, damping: 17 },
  face: { stiffness: 320, damping: 24 },
} as const;

type Channel = Exclude<keyof BotPose, "lightX" | "lightY" | "blink">;

const CHANNELS: readonly Channel[] = [
  "yaw",
  "pitch",
  "roll",
  "dx",
  "dy",
  "turn",
  "squash",
  "scale",
  "lift",
];

const CHANNEL_SPRING: Record<Channel, keyof typeof SPRINGS> = {
  yaw: "gaze",
  pitch: "gaze",
  roll: "gaze",
  dx: "body",
  dy: "body",
  turn: "body",
  squash: "body",
  scale: "body",
  lift: "face",
};

interface Spring {
  value: number;
  velocity: number;
}

function stepSpring(spring: Spring, target: number, dt: number, kind: keyof typeof SPRINGS) {
  const { stiffness, damping } = SPRINGS[kind];
  const decay = Math.exp(-damping * dt);
  spring.velocity = (spring.velocity + (target - spring.value) * stiffness * dt) * decay;
  spring.value += spring.velocity * dt;
}

function settleThreshold(channel: Channel): number {
  return channel === "scale" || channel === "lift" ? 0.0015 : 0.02;
}

export interface PoseEngine {
  /** Advance the simulation and return the visible pose. */
  update(input: BotPoseInput, now: number): BotPose;
  play(id: BotGestureId, now: number): void;
  /** True when nothing is moving and no frame is needed. */
  settled(): boolean;
  /** Next scheduled self-wake in seconds, or null when the pet should stay still. */
  nextWakeAt(): number | null;
}

/**
 * Pose engine shared by the sprite and plush skins. Mood loops, one-shot gestures,
 * pointer gaze and blinking are all expressed as pose channels and smoothed by
 * springs, so any change blends instead of snapping.
 */
export function createPoseEngine(): PoseEngine {
  const pose = restPose();
  const target = restPose();
  const springs = new Map<Channel, Spring>(
    CHANNELS.map((channel) => [channel, { value: pose[channel], velocity: 0 }]),
  );
  let lastNow: number | null = null;
  let gesture: { id: BotGestureId; start: number } | null = null;
  let blinkStart = -Infinity;
  let nextBlinkAt = 1.2 + Math.random() * 2;
  let nextWanderAt = 2.4 + Math.random() * 2.6;
  let nextIdleGestureAt = 9 + Math.random() * 9;
  let wanderYaw = 0;
  let wanderPitch = 0;
  let lightX = BASE_LIGHT_X;
  let lightY = BASE_LIGHT_Y;
  let settled = false;

  function update(input: BotPoseInput, now: number): BotPose {
    if (input.still) {
      loopTarget(input.mood, 0, pose);
      pose.blink = 0;
      pose.lightX = BASE_LIGHT_X;
      pose.lightY = BASE_LIGHT_Y;
      lastNow = null;
      settled = true;
      return pose;
    }

    const dt = lastNow === null ? 1 / 60 : Math.min(Math.max(now - lastNow, 0), 1 / 20);
    lastNow = now;

    loopTarget(input.mood, now, target);

    // Pointer gaze while hovered, otherwise an occasional autonomous glance.
    if (input.hovered) {
      target.yaw += input.pointerX * MAX_YAW;
      target.pitch += -input.pointerY * MAX_PITCH;
      wanderYaw = 0;
      wanderPitch = 0;
    } else {
      if (now >= nextWanderAt) {
        const glance = Math.random() < 0.66;
        wanderYaw = glance ? (Math.random() - 0.5) * 2 * WANDER_YAW : 0;
        wanderPitch = glance ? (Math.random() - 0.5) * 2 * WANDER_PITCH : 0;
        nextWanderAt = now + 2.6 + Math.random() * 3.4;
      }
      if (input.mood === "idle") {
        target.yaw += wanderYaw;
        target.pitch += wanderPitch;
      }
    }

    if (input.pressed) {
      target.squash += 0.085;
      target.scale += 0.03;
      target.lift += -0.1;
    }

    if (input.mood === "idle" && !input.hovered && now >= nextIdleGestureAt) {
      const options: BotGestureId[] = ["peek", "tilt", "stretch", "nod"];
      gesture = { id: options[Math.floor(Math.random() * options.length)] ?? "nod", start: now };
      nextIdleGestureAt = now + 11 + Math.random() * 12;
    }

    let gestureActive = false;
    if (gesture) {
      const phase = (now - gesture.start) / GESTURE_DURATION[gesture.id];
      if (phase >= 1) {
        gesture = null;
      } else {
        gestureActive = true;
        gestureOffset(gesture.id, phase, target);
      }
    }

    if (now >= nextBlinkAt) {
      blinkStart = now;
      nextBlinkAt =
        now + BLINK_CLOSE + BLINK_OPEN + (Math.random() < DOUBLE_BLINK_CHANCE ? 0.14 : 2.3 + Math.random() * 3.2);
    }
    const blinkElapsed = now - blinkStart;
    pose.blink =
      blinkElapsed < 0
        ? 0
        : blinkElapsed < BLINK_CLOSE
          ? blinkElapsed / BLINK_CLOSE
          : blinkElapsed < BLINK_CLOSE + BLINK_OPEN
            ? 1 - (blinkElapsed - BLINK_CLOSE) / BLINK_OPEN
            : 0;

    let moving = gestureActive || pose.blink > 0 || input.hovered || input.mood !== "idle";
    for (const channel of CHANNELS) {
      const spring = springs.get(channel);
      if (!spring) continue;
      stepSpring(spring, target[channel], dt, CHANNEL_SPRING[channel]);
      pose[channel] = spring.value;
      if (
        Math.abs(target[channel] - spring.value) > settleThreshold(channel) ||
        Math.abs(spring.velocity) > settleThreshold(channel) * 6
      ) {
        moving = true;
      }
    }

    const goalX = BASE_LIGHT_X + (input.hovered ? input.pointerX * LIGHT_SHIFT_X : 0);
    const goalY = BASE_LIGHT_Y + (input.hovered ? input.pointerY * LIGHT_SHIFT_Y : 0);
    const length = Math.hypot(goalX, goalY) || 1;
    const nextLightX = lightX + (goalX / length - lightX) * Math.min(1, dt * 8);
    const nextLightY = lightY + (goalY / length - lightY) * Math.min(1, dt * 8);
    if (Math.abs(nextLightX - lightX) + Math.abs(nextLightY - lightY) > 0.002) {
      moving = true;
    }
    lightX = nextLightX;
    lightY = nextLightY;
    pose.lightX = lightX;
    pose.lightY = lightY;

    settled = !moving;
    return pose;
  }

  return {
    update,
    play(id, now) {
      gesture = { id, start: now };
      settled = false;
    },
    settled: () => settled,
    nextWakeAt() {
      const candidates = [nextBlinkAt, nextWanderAt, nextIdleGestureAt];
      if (gesture) {
        candidates.push(gesture.start + GESTURE_DURATION[gesture.id]);
      }
      return Math.min(...candidates);
    },
  };
}
