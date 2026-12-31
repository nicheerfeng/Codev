import type { BotPose } from "./types";

const DEGREES = Math.PI / 180;
/** Finite difference step in unit-disc coordinates for the tangent basis. */
const EPSILON = 1e-3;

export interface ProjectedFeature {
  /** SVG matrix mapping local feature coordinates to the projected screen position. */
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
  /** Depth after rotation; features behind the silhouette fade out. */
  depth: number;
}

function rotate(x: number, y: number, z: number, yaw: number, pitch: number, roll: number) {
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const cr = Math.cos(roll);
  const sr = Math.sin(roll);
  const x1 = x * cy + z * sy;
  const z1 = -x * sy + z * cy;
  const y2 = y * cp - z1 * sp;
  const z2 = y * sp + z1 * cp;
  return { x: x1 * cr - y2 * sr, y: x1 * sr + y2 * cr, z: z2 };
}

function surfacePoint(ux: number, uy: number, yaw: number, pitch: number, roll: number) {
  const clamped = Math.min(1, ux * ux + uy * uy);
  const z = Math.sqrt(Math.max(0, 1 - clamped));
  return rotate(ux, uy, z, yaw, pitch, roll);
}

/**
 * Project a face feature that sits on the pet's body sphere onto the screen.
 * The feature is authored in view-box units around the origin; the returned
 * matrix places it on the rotated tangent plane, so eyes narrow, slide and tilt
 * as the head turns.
 */
export function projectFeature(
  pose: BotPose,
  centerX: number,
  centerY: number,
  radius: number,
  ux: number,
  uy: number,
): ProjectedFeature {
  const yaw = pose.yaw * DEGREES;
  const pitch = pose.pitch * DEGREES;
  const roll = pose.roll * DEGREES;
  const origin = surfacePoint(ux, uy, yaw, pitch, roll);
  const dx = surfacePoint(ux + EPSILON, uy, yaw, pitch, roll);
  const dy = surfacePoint(ux, uy + EPSILON, yaw, pitch, roll);
  // Local offsets are in view-box units, so one unit maps to the unit tangent.
  const scale = 1 / EPSILON;
  return {
    a: (dx.x - origin.x) * scale,
    b: (dx.y - origin.y) * scale,
    c: (dy.x - origin.x) * scale,
    d: (dy.y - origin.y) * scale,
    e: centerX + origin.x * radius,
    f: centerY + origin.y * radius,
    depth: origin.z,
  };
}

/** SVG transform attribute for a projected feature. */
export function featureMatrix(feature: ProjectedFeature): string {
  return `matrix(${feature.a.toFixed(4)} ${feature.b.toFixed(4)} ${feature.c.toFixed(4)} ${feature.d.toFixed(4)} ${feature.e.toFixed(3)} ${feature.f.toFixed(3)})`;
}

/** Opacity for a feature that turns away from the viewer. */
export function featureOpacity(feature: ProjectedFeature): number {
  return Math.min(1, Math.max(0, (feature.depth - 0.08) / 0.22));
}
