import { useEffect } from "react";
import { resolveMatteSpritePalette } from "./appearance";
import { featureMatrix, featureOpacity, projectFeature } from "./pose/projection";
import { useBotPose } from "./pose/useBotPose";
import type { BotGestureId } from "./pose/types";
import type { BotOrbMood, LivingSpritePaletteId } from "./types";

/** Exact organic asymmetric pebble silhouette from meowsora/bloub (MIT License). */
const PEBBLE_PATH =
  "M 103.663 -0.968 C 103.145 2.404 102.429 5.724 101.572 8.976 C 100.716 12.227 99.687 15.408 98.541 18.512 C 97.394 21.615 96.103 24.637 94.712 27.578 C 93.321 30.519 91.81 33.373 90.213 36.147 C 88.615 38.92 86.917 41.608 85.14 44.215 C 83.363 46.821 81.5 49.345 79.561 51.786 C 77.622 54.228 75.607 56.589 73.514 58.864 C 71.422 61.14 69.258 63.335 67.015 65.438 C 64.772 67.541 62.458 69.561 60.065 71.48 C 57.672 73.398 55.208 75.227 52.666 76.942 C 50.124 78.657 47.513 80.272 44.828 81.761 C 42.143 83.25 39.391 84.625 36.575 85.864 C 33.759 87.102 30.883 88.214 27.954 89.178 C 25.025 90.143 22.046 90.968 19.029 91.641 C 16.012 92.314 12.959 92.837 9.883 93.206 C 6.808 93.576 3.711 93.789 0.608 93.851 C -2.495 93.913 -5.604 93.817 -8.704 93.575 C -11.804 93.334 -14.894 92.937 -17.964 92.402 C -21.034 91.866 -24.081 91.182 -27.098 90.367 C -30.115 89.552 -33.098 88.596 -36.044 87.517 C -38.989 86.438 -41.893 85.226 -44.753 83.896 C -47.613 82.566 -50.425 81.111 -53.186 79.54 C -55.947 77.969 -58.656 76.279 -61.304 74.472 C -63.953 72.665 -66.543 70.742 -69.061 68.7 C -71.579 66.658 -74.031 64.503 -76.393 62.224 C -78.755 59.946 -81.04 57.554 -83.213 55.039 C -85.386 52.523 -87.466 49.896 -89.409 47.147 C -91.352 44.398 -93.18 41.54 -94.844 38.569 C -96.508 35.599 -98.032 32.526 -99.365 29.358 C -100.697 26.189 -101.863 22.933 -102.812 19.603 C -103.761 16.273 -104.518 12.876 -105.038 9.437 C -105.558 5.997 -105.863 2.518 -105.921 -0.968 C -105.978 -4.455 -105.804 -7.947 -105.382 -11.408 C -104.959 -14.868 -104.296 -18.297 -103.395 -21.656 C -102.495 -25.015 -101.355 -28.303 -100 -31.488 C -98.645 -34.672 -97.063 -37.748 -95.296 -40.693 C -93.529 -43.638 -91.557 -46.443 -89.438 -49.099 C -87.319 -51.755 -85.026 -54.248 -82.626 -56.584 C -80.226 -58.92 -77.688 -61.079 -75.082 -63.086 C -72.476 -65.093 -69.771 -66.92 -67.032 -68.608 C -64.293 -70.296 -61.49 -71.814 -58.681 -73.213 C -55.873 -74.612 -53.031 -75.858 -50.201 -77.009 C -47.37 -78.16 -44.53 -79.184 -41.707 -80.135 C -38.885 -81.086 -36.065 -81.937 -33.26 -82.734 C -30.456 -83.532 -27.658 -84.256 -24.864 -84.938 C -22.07 -85.62 -19.277 -86.25 -16.473 -86.84 C -13.669 -87.43 -10.853 -87.98 -8.011 -88.482 C -5.169 -88.984 -2.3 -89.449 0.608 -89.847 C 3.517 -90.245 6.466 -90.599 9.461 -90.858 C 12.457 -91.118 15.503 -91.316 18.593 -91.387 C 21.684 -91.458 24.826 -91.443 28 -91.268 C 31.174 -91.092 34.392 -90.801 37.618 -90.319 C 40.845 -89.838 44.097 -89.21 47.325 -88.369 C 50.553 -87.528 53.777 -86.514 56.939 -85.274 C 60.102 -84.034 63.223 -82.602 66.241 -80.942 C 69.259 -79.283 72.194 -77.422 74.985 -75.345 C 77.776 -73.269 80.44 -70.993 82.925 -68.524 C 85.41 -66.056 87.727 -63.403 89.838 -60.59 C 91.948 -57.776 93.855 -54.804 95.539 -51.71 C 97.223 -48.616 98.677 -45.397 99.903 -42.098 C 101.128 -38.798 102.109 -35.413 102.866 -31.988 C 103.623 -28.563 104.132 -25.093 104.432 -21.62 C 104.731 -18.148 104.791 -14.668 104.662 -11.217 C 104.532 -7.766 104.18 -4.341 103.663 -0.968 Z";

/** Projection sphere in the 48-unit viewBox (matches the pebble silhouette scale). */
const BODY = { x: 24, y: 26, radius: 16.5 };
/** Scale converting bloub's 100-radius pebble path into the 48-unit viewBox. */
const PEBBLE_SCALE = 0.162;
/** Pose offsets are in body radii. */
const MOTION_UNIT = 12;
/** Clean vertical pill eye placement on the pebble sphere. */
const EYE = { x: 0.28, y: -0.02 };

/**
 * Modern flat pebble sprite (silhouette from meowsora/bloub, MIT License):
 * crisp asymmetric geometry, pure matte color, clean white pill eyes with no
 * blush/mouth/ears, driven by the shared pose engine with crown bubbles for mood.
 */
export function LivingSpriteRenderer({
  mood,
  hovered,
  pressed,
  size,
  parallax,
  paletteId,
  gesture,
}: {
  mood: BotOrbMood;
  hovered: boolean;
  pressed: boolean;
  size: number;
  parallax: { x: number; y: number };
  paletteId?: LivingSpritePaletteId;
  /** One-shot gesture requested by the host; the sequence number retriggers it. */
  gesture?: { id: BotGestureId; seq: number } | null;
}) {
  const palette = resolveMatteSpritePalette(paletteId);
  const { pose, play } = useBotPose({
    mood,
    hovered,
    pressed,
    pointerX: parallax.x,
    pointerY: parallax.y,
  });

  useEffect(() => {
    if (gesture) play(gesture.id);
  }, [gesture, play]);

  const feature = (ux: number, uy: number, side: number) =>
    projectFeature(pose, BODY.x, BODY.y, BODY.radius, ux * side, uy);
  const leftEye = feature(EYE.x, EYE.y, -1);
  const rightEye = feature(EYE.x, EYE.y, 1);

  const expression = mood === "alert" ? "startled" : mood === "working" ? "focused" : "content";
  const eyeOpen = Math.max(0.12, 1 - pose.blink * 0.88);
  const isHappySquint = pressed && mood === "idle" && pose.blink < 0.4;
  const bodyTransform = `translate(${(24 + pose.dx * MOTION_UNIT).toFixed(3)}px, ${(26 + pose.dy * MOTION_UNIT).toFixed(3)}px) rotate(${pose.turn.toFixed(2)}deg) scale(${pose.scale.toFixed(4)}, ${(pose.scale * (1 - pose.squash)).toFixed(4)}) translate(-24px, -26px)`;

  const eyeW = expression === "startled" ? 3.85 : 3.55;
  const eyeH = expression === "startled" ? 8.1 : expression === "focused" ? 6.8 : 7.5;
  const eyeFill = "#ffffff";

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      className="bot-living-svg"
      aria-hidden="true"
    >
      {/* Subtle ground shadow tracking lift and squash */}
      <ellipse
        cx={24 + pose.dx * MOTION_UNIT}
        cy={43.6}
        rx={12.4 * pose.scale * (1 + Math.min(0, pose.dy) * 1.4)}
        ry={2.0 * (1 - pose.squash)}
        fill="#0f172a"
        opacity="0.18"
      />

      <g style={{ transform: bodyTransform, transformOrigin: "0 0" }}>
        <g transform={`translate(${BODY.x} ${BODY.y}) scale(${PEBBLE_SCALE})`}>
          <path d={PEBBLE_PATH} fill={palette.bodyMid} />
        </g>

        {/* Clean vertical pill eyes — zero blush, zero mouth, zero specular dots */}
        {[leftEye, rightEye].map((eye, index) => (
          <g key={index} transform={featureMatrix(eye)} opacity={featureOpacity(eye)}>
            {isHappySquint ? (
              <path
                d="M-2.6 0.8 Q0 -2.6 2.6 0.8"
                fill="none"
                stroke={eyeFill}
                strokeWidth="1.9"
                strokeLinecap="round"
              />
            ) : (
              <g
                transform={`translate(0 ${(expression === "focused" ? -0.35 : 0).toFixed(2)}) scale(1 ${eyeOpen.toFixed(3)})`}
              >
                <rect
                  x={-eyeW / 2}
                  y={-eyeH / 2}
                  width={eyeW}
                  height={eyeH}
                  rx={eyeW / 2}
                  fill={eyeFill}
                />
              </g>
            )}
          </g>
        ))}

        {/* Crown bubble status: rising mint bubbles for working, amber ! bubble for alert */}
        {mood === "working" && (
          <g className="bot-living-bubbles" aria-hidden="true">
            {(size >= 32
              ? [
                  { cx: 19.8, cy: 7.4, r: 1.55, delay: "0s" },
                  { cx: 24.4, cy: 5.4, r: 2.2, delay: "0.48s" },
                  { cx: 28.6, cy: 7.8, r: 1.35, delay: "0.96s" },
                ]
              : [{ cx: 24, cy: 5.8, r: 2.35, delay: "0s" }]
            ).map((b, i) => (
              <g
                key={i}
                className="bot-living-bubble-rise"
                style={{ animationDelay: b.delay }}
              >
                <circle
                  cx={b.cx}
                  cy={b.cy}
                  r={b.r}
                  fill="#6ee7b7"
                  fillOpacity="0.9"
                />
              </g>
            ))}
          </g>
        )}

        {mood === "alert" && (
          <g className="bot-living-alert-bubble" aria-hidden="true">
            <circle cx="24" cy="9.2" r="1.05" fill="#fbbf24" opacity="0.92" />
            <circle cx="24" cy="3.8" r="4.3" fill="#fbbf24" />
            <rect x="23.25" y="1.45" width="1.5" height="2.8" rx="0.75" fill="#451a03" />
            <circle cx="24" cy="5.55" r="0.82" fill="#451a03" />
          </g>
        )}
      </g>
    </svg>
  );
}
