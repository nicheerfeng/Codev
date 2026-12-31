import { useEffect, useId } from "react";
import { featureMatrix, featureOpacity, projectFeature } from "./pose/projection";
import { useBotPose } from "./pose/useBotPose";
import type { BotGestureId } from "./pose/types";
import type { BotOrbMood, LivingSpritePaletteId } from "./types";

interface PlushPalette {
  /** Pre-rendered MIT bloub cloud plush body asset (public/bot-pets/). */
  bodySrc: string;
  /** Warm deep button-eye tint matching each wool dye. */
  eye: string;
  /** Soft cavity shadow tucked around the base of each eye. */
  eyeShadow: string;
  /** Subtle warm cheek blush tinted to the coat. */
  cheek: string;
  stem: string;
  stemHi: string;
  idleBulb: string;
}

const PLUSH_PALETTES: Record<LivingSpritePaletteId, PlushPalette> = {
  graphite: {
    bodySrc: "/bot-pets/plush-graphite.webp",
    eye: "#222b38",
    eyeShadow: "#334d6c",
    cheek: "rgba(236, 150, 162, 0.28)",
    stem: "#5c7a99",
    stemHi: "#bcd4ea",
    idleBulb: "#e0f2fe",
  },
  peach: {
    bodySrc: "/bot-pets/plush-peach.webp",
    eye: "#362524",
    eyeShadow: "#99574d",
    cheek: "rgba(232, 118, 128, 0.26)",
    stem: "#b36b5f",
    stemHi: "#f6cfc7",
    idleBulb: "#fff1e6",
  },
  mint: {
    bodySrc: "/bot-pets/plush-mint.webp",
    eye: "#1e332c",
    eyeShadow: "#3b7561",
    cheek: "rgba(238, 152, 156, 0.26)",
    stem: "#4f8f79",
    stemHi: "#b8ead7",
    idleBulb: "#e6fcf3",
  },
  aurora: {
    bodySrc: "/bot-pets/plush-aurora.webp",
    eye: "#2b233d",
    eyeShadow: "#5b4885",
    cheek: "rgba(234, 142, 182, 0.28)",
    stem: "#7862a8",
    stemHi: "#d9cef7",
    idleBulb: "#f3efff",
  },
};

/** Body image placement inside the 100-unit viewBox (leaves gentle headroom for the sprout). */
const BODY_BOX = { x: 10, y: 21, size: 80 };
/** Projection sphere for the face and short sprout, centered on the cloud body. */
const BODY = { x: 50, y: 60, radius: 29 };
/** Slightly larger rounded vertical eyes, warmly spaced on the plush face. */
const EYE = { x: 0.34, y: 0.01 };
const CHEEK = { x: 0.57, y: 0.19 };
/** Tucked crown socket behind the top wool ridge so the fur naturally hugs the stem. */
const SOCKET = { x: 0, y: -0.96 };
/** Motion scale in viewBox units. */
const MOTION_UNIT = 24;

/**
 * Cloud plush buddy backed by pre-rendered transparent WebP wool bodies
 * (baked offline from meowsora/bloub, MIT License). Zero WebGL or shader overhead:
 * depth, directional wool locks, and soft fringe live in the 256px sprite while
 * the shared pose engine drives bobbing, blinking, eye tracking, and sprout mood.
 */
export function PlushBuddyRenderer({
  mood,
  hovered,
  pressed,
  size,
  parallax,
  paletteId = "graphite",
  gesture,
}: {
  mood: BotOrbMood;
  hovered: boolean;
  pressed: boolean;
  size: number;
  parallax: { x: number; y: number };
  paletteId?: LivingSpritePaletteId;
  gesture?: { id: BotGestureId; seq: number } | null;
}) {
  const uid = useId().replace(/:/g, "");
  const safePalette: LivingSpritePaletteId =
    paletteId in PLUSH_PALETTES ? paletteId : "graphite";
  const palette = PLUSH_PALETTES[safePalette];
  const { pose, play, still } = useBotPose({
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
  const leftCheek = feature(CHEEK.x, CHEEK.y, -1);
  const rightCheek = feature(CHEEK.x, CHEEK.y, 1);
  const socket = feature(SOCKET.x, SOCKET.y, 1);

  const expression = mood === "alert" ? "startled" : mood === "working" ? "focused" : "content";
  const eyeOpen = Math.max(0.12, 1 - pose.blink * 0.88);
  const isHappySquint = pressed && mood === "idle" && pose.blink < 0.4;

  const bulbColor =
    mood === "alert" ? "#fbbf24" : mood === "working" ? "#34d399" : palette.idleBulb;
  const bulbCore =
    mood === "alert" ? "#fef9c3" : mood === "working" ? "#ecfdf5" : "#ffffff";

  const bodyDx = pose.dx * MOTION_UNIT;
  const bodyDy = pose.dy * MOTION_UNIT;
  const bodyTransform = `translate(${(BODY.x + bodyDx).toFixed(2)} ${(BODY.y + bodyDy).toFixed(2)}) rotate(${pose.turn.toFixed(2)}) scale(${pose.scale.toFixed(4)} ${(pose.scale * (1 - pose.squash)).toFixed(4)}) translate(${-BODY.x} ${-BODY.y})`;

  const stemId = `plush-stem-${uid}`;
  const bulbId = `plush-bulb-${uid}`;
  const auraId = `plush-aura-${uid}`;
  const shadowId = `plush-shadow-${uid}`;
  const stemBaseY = socket.f + 4.5;
  const bulbY = stemBaseY - 14.5;

  return (
    <span
      className={`bot-plush-wrap is-${mood}`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <svg viewBox="0 0 100 100" className="bot-plush-layer bot-plush-layer-overflow">
        <defs>
          <radialGradient id={shadowId} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#0f172a" stopOpacity="0.28" />
            <stop offset="68%" stopColor="#0f172a" stopOpacity="0.08" />
            <stop offset="100%" stopColor="#0f172a" stopOpacity="0" />
          </radialGradient>
          <linearGradient id={stemId} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor={palette.stem} />
            <stop offset="50%" stopColor={palette.stemHi} />
            <stop offset="100%" stopColor={palette.stem} />
          </linearGradient>
          <radialGradient id={bulbId} cx="35%" cy="30%" r="65%">
            <stop offset="0%" stopColor="#ffffff" />
            <stop offset="40%" stopColor={bulbCore} />
            <stop offset="82%" stopColor={bulbColor} />
            <stop offset="100%" stopColor={bulbColor} stopOpacity="0.9" />
          </radialGradient>
          <radialGradient id={auraId} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor={bulbColor} stopOpacity="0.5" />
            <stop offset="58%" stopColor={bulbColor} stopOpacity="0.14" />
            <stop offset="100%" stopColor={bulbColor} stopOpacity="0" />
          </radialGradient>
        </defs>

        {/* Ground shadow responds to jump/bob */}
        <ellipse
          cx={BODY.x + bodyDx}
          cy={91.5}
          rx={24 * pose.scale * (1 + Math.min(0, pose.dy) * 1.4)}
          ry={3.8 * (1 - pose.squash)}
          fill={`url(#${shadowId})`}
        />

        <g transform={bodyTransform}>
          {/* Short springy sprout rendered behind the cloud so the wool naturally hugs its base */}
          <g
            style={{
              transformOrigin: `${socket.e.toFixed(2)}px ${stemBaseY.toFixed(2)}px`,
              transform: `rotate(${(pose.roll * 0.9).toFixed(2)}deg)`,
            }}
          >
            <g className={mood === "alert" ? "bot-plush-antenna-alert" : undefined}>
              <path
                d={`M${socket.e.toFixed(2)} ${(stemBaseY + 2).toFixed(2)} Q${(socket.e + 1.3).toFixed(2)} ${(stemBaseY - 5.5).toFixed(2)} ${socket.e.toFixed(2)} ${(bulbY + 3.2).toFixed(2)}`}
                fill="none"
                stroke={`url(#${stemId})`}
                strokeWidth="2.25"
                strokeLinecap="round"
              />

              {mood === "working" && !still && (
                <>
                  <circle cx={socket.e} cy={bulbY} r="4.6" fill="none" stroke={bulbColor} strokeWidth="1.25">
                    <animate attributeName="r" from="4.6" to="11.5" dur="1.5s" repeatCount="indefinite" />
                    <animate attributeName="opacity" from="0.82" to="0" dur="1.5s" repeatCount="indefinite" />
                  </circle>
                  <circle cx={socket.e} cy={bulbY} r="4.6" fill="none" stroke={bulbColor} strokeWidth="1.1">
                    <animate attributeName="r" from="4.6" to="11.5" dur="1.5s" begin="0.75s" repeatCount="indefinite" />
                    <animate attributeName="opacity" from="0.68" to="0" dur="1.5s" begin="0.75s" repeatCount="indefinite" />
                  </circle>
                </>
              )}

              {mood === "alert" && !still && (
                <g className="bot-plush-alert-arcs">
                  <path
                    d={`M${socket.e - 7.2} ${bulbY - 1.5} Q${socket.e - 8.6} ${bulbY - 4.8} ${socket.e - 5.8} ${bulbY - 6.8}`}
                    fill="none"
                    stroke="#fde68a"
                    strokeWidth="1.45"
                    strokeLinecap="round"
                  />
                  <path
                    d={`M${socket.e + 7.2} ${bulbY - 1.5} Q${socket.e + 8.6} ${bulbY - 4.8} ${socket.e + 5.8} ${bulbY - 6.8}`}
                    fill="none"
                    stroke="#fde68a"
                    strokeWidth="1.45"
                    strokeLinecap="round"
                  />
                </g>
              )}

              <circle cx={socket.e} cy={bulbY} r="7.8" fill={`url(#${auraId})`} className="bot-plush-bulb-aura" />
              <circle
                cx={socket.e}
                cy={bulbY}
                r="4.2"
                fill={`url(#${bulbId})`}
                stroke="#ffffff"
                strokeOpacity="0.55"
                strokeWidth="0.7"
              />
              <ellipse
                cx={socket.e - 1.35}
                cy={bulbY - 1.45}
                rx="1.25"
                ry="0.85"
                transform={`rotate(-28 ${socket.e - 1.35} ${bulbY - 1.45})`}
                fill="#ffffff"
                opacity="0.92"
              />
            </g>
          </g>

          {/* Pre-rendered authentic cloud wool body */}
          <image
            href={palette.bodySrc}
            x={BODY_BOX.x}
            y={BODY_BOX.y}
            width={BODY_BOX.size}
            height={BODY_BOX.size}
            preserveAspectRatio="xMidYMid meet"
          />

          {/* Soft blush cheeks nested in the wool */}
          <g transform={featureMatrix(leftCheek)} opacity={featureOpacity(leftCheek)}>
            <ellipse rx="5.6" ry="3.1" fill={palette.cheek} />
          </g>
          <g transform={featureMatrix(rightCheek)} opacity={featureOpacity(rightCheek)}>
            <ellipse rx="5.6" ry="3.1" fill={palette.cheek} />
          </g>

          {/* Harmonious, slightly larger rounded vertical button eyes nestled into fur */}
          {[leftEye, rightEye].map((eye, index) => (
            <g key={index} transform={featureMatrix(eye)} opacity={featureOpacity(eye)}>
              {isHappySquint ? (
                <path
                  d="M-4.6 1.2 Q0 -4.2 4.6 1.2"
                  fill="none"
                  stroke={palette.eye}
                  strokeWidth="2.6"
                  strokeLinecap="round"
                />
              ) : (
                <g
                  transform={`translate(0 ${(expression === "focused" ? 0.6 : 0).toFixed(2)}) scale(1 ${eyeOpen.toFixed(3)})`}
                >
                  {/* Soft wool indentation shadow */}
                  <ellipse
                    cy="0.8"
                    rx={expression === "startled" ? 5.2 : 4.9}
                    ry={expression === "startled" ? 8.1 : expression === "focused" ? 6.9 : 7.5}
                    fill={palette.eyeShadow}
                    opacity="0.28"
                  />
                  {/* Main rounded vertical plush eye */}
                  <ellipse
                    rx={expression === "startled" ? 4.6 : 4.35}
                    ry={expression === "startled" ? 7.5 : expression === "focused" ? 6.35 : 6.95}
                    fill={palette.eye}
                  />
                  {pose.blink < 0.4 && (
                    <>
                      <ellipse
                        cx="-1.35"
                        cy="-2.5"
                        rx="1.25"
                        ry="1.7"
                        fill="#ffffff"
                        opacity="0.9"
                      />
                      <circle
                        cx="1.2"
                        cy="2.7"
                        r="0.7"
                        fill="#ffffff"
                        opacity="0.32"
                      />
                    </>
                  )}
                </g>
              )}
            </g>
          ))}
        </g>
      </svg>
    </span>
  );
}
