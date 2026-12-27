import { useEffect, useId, useRef, useState } from "react";
import type { BotOrbMood, LivingSpritePaletteId } from "./types";

interface PlushPalette {
  /** 5-stop sRGB transfer table from deep shadow to specular highlight. */
  stops: readonly [number, number, number, number, number];
  eye: string;
  antenna: string;
  antennaHi: string;
  idleBulb: string;
  glow: string;
  rimTint: string;
}

const PLUSH_PALETTES: Record<LivingSpritePaletteId, PlushPalette> = {
  graphite: {
    stops: [0x0d1118, 0x242e3d, 0x526378, 0x98abc0, 0xe2e8f0],
    eye: "#f8fafc",
    antenna: "#475569",
    antennaHi: "#94a3b8",
    idleBulb: "#bae6fd",
    glow: "rgba(186, 230, 253, 0.30)",
    rimTint: "rgba(226, 232, 240, 0.44)",
  },
  mint: {
    stops: [0x043833, 0x0e6e58, 0x1eb589, 0x52eab1, 0xc7ffe4],
    eye: "#f7eedb",
    antenna: "#0f766e",
    antennaHi: "#5eead4",
    idleBulb: "#a7f3d0",
    glow: "rgba(52, 211, 153, 0.32)",
    rimTint: "rgba(199, 255, 228, 0.44)",
  },
  sky: {
    stops: [0x0a2247, 0x16519e, 0x3393f5, 0x7dd3fc, 0xe0f2fe],
    eye: "#f8fafc",
    antenna: "#1d4ed8",
    antennaHi: "#7dd3fc",
    idleBulb: "#bae6fd",
    glow: "rgba(56, 189, 248, 0.32)",
    rimTint: "rgba(224, 242, 254, 0.45)",
  },
  peach: {
    stops: [0x541810, 0xa33a2a, 0xe86b4e, 0xffa687, 0xffe6d9],
    eye: "#fff7ed",
    antenna: "#b45309",
    antennaHi: "#fdba74",
    idleBulb: "#fed7aa",
    glow: "rgba(251, 146, 60, 0.32)",
    rimTint: "rgba(255, 230, 217, 0.44)",
  },
  aurora: {
    stops: [0x1f0e47, 0x4c2294, 0x814ef2, 0xc4b5fd, 0xf3e8ff],
    eye: "#faf5ff",
    antenna: "#6d28d9",
    antennaHi: "#c4b5fd",
    idleBulb: "#e9d5ff",
    glow: "rgba(192, 132, 252, 0.34)",
    rimTint: "rgba(243, 232, 255, 0.44)",
  },
};

const BLINK_SCHEDULE_MS = [3100, 4400, 2700, 5000, 3600] as const;

let cachedMaskPromise: Promise<HTMLImageElement> | null = null;
const tintedCache = new Map<LivingSpritePaletteId, string>();

function loadGrayscaleWool(): Promise<HTMLImageElement> {
  if (!cachedMaskPromise) {
    cachedMaskPromise = new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = "async";
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = "/bot-pets/plush-wool.png";
    });
  }
  return cachedMaskPromise;
}

/** Build a 256-entry RGB lookup table from 5 sRGB color stops. */
export function buildFiveStopLut(
  stops: readonly [number, number, number, number, number],
): Uint8Array {
  const lut = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    const x = i * 4;
    const j = Math.min(3, Math.floor(x / 255));
    const t = x - j * 255;
    const c0 = stops[j];
    const c1 = stops[j + 1];
    const r0 = (c0 >> 16) & 255;
    const g0 = (c0 >> 8) & 255;
    const b0 = c0 & 255;
    const r1 = (c1 >> 16) & 255;
    const g1 = (c1 >> 8) & 255;
    const b1 = c1 & 255;
    lut[i * 3] = Math.round((r0 * (255 - t) + r1 * t) / 255);
    lut[i * 3 + 1] = Math.round((g0 * (255 - t) + g1 * t) / 255);
    lut[i * 3 + 2] = Math.round((b0 * (255 - t) + b1 * t) / 255);
  }
  return lut;
}

/**
 * Recolor the grayscale wool coat with sculptural 3D depth:
 * - 5-stop sRGB LUT mapping
 * - Subtle lower-belly ambient occlusion so the plush sits with physical weight
 * - Backlit Fresnel micro-fur edge lift + alpha feathering for crisp downscaling
 */
async function renderTintedCoat(paletteId: LivingSpritePaletteId): Promise<string> {
  const existing = tintedCache.get(paletteId);
  if (existing) return existing;
  const img = await loadGrayscaleWool();
  const canvas = document.createElement("canvas");
  const w = img.naturalWidth || 360;
  const h = img.naturalHeight || 300;
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return img.src;
  ctx.drawImage(img, 0, 0, w, h);
  const imageData = ctx.getImageData(0, 0, w, h);
  const data = imageData.data;
  const stops = PLUSH_PALETTES[paletteId].stops;
  const lut = buildFiveStopLut(stops);
  const hiR = (stops[4] >> 16) & 255;
  const hiG = (stops[4] >> 8) & 255;
  const hiB = stops[4] & 255;

  const alphaSnap = new Uint8Array(w * h);
  for (let p = 0; p < w * h; p++) {
    alphaSnap[p] = data[p * 4 + 3];
  }

  for (let y = 0; y < h; y++) {
    const ny = y / h;
    // Lower-hemisphere ambient occlusion (gentle 0..22% darkening near bottom)
    const aoFactor = ny > 0.62 ? 1 - ((ny - 0.62) / 0.38) * 0.22 : 1;
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      const a = alphaSnap[p];
      if (a === 0) continue;
      const i = p * 4;
      const lum = data[i];
      const offset = lum * 3;
      let r = Math.round(lut[offset] * aoFactor);
      let g = Math.round(lut[offset + 1] * aoFactor);
      let b = Math.round(lut[offset + 2] * aoFactor);

      const isSoftAlpha = a < 235;
      let nearEdge = isSoftAlpha;
      if (!nearEdge && x > 1 && x < w - 2 && y > 1 && y < h - 2) {
        if (
          alphaSnap[p - 2] < 180 ||
          alphaSnap[p + 2] < 180 ||
          alphaSnap[p - w * 2] < 180 ||
          alphaSnap[p + w * 2] < 180
        ) {
          nearEdge = true;
        }
      }

      if (nearEdge) {
        const rimWeight = isSoftAlpha ? 0.34 : 0.16;
        const directional = (1 - ny) * 0.65 + (1 - x / w) * 0.35;
        const lift = rimWeight * (0.45 + directional * 0.55);
        r = Math.round(r * (1 - lift) + hiR * lift);
        g = Math.round(g * (1 - lift) + hiG * lift);
        b = Math.round(b * (1 - lift) + hiB * lift);
      }

      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      if (a < 220) {
        data[i + 3] = Math.round(a * 0.92);
      }
    }
  }

  ctx.putImageData(imageData, 0, 0);
  const url = canvas.toDataURL("image/png");
  tintedCache.set(paletteId, url);
  return url;
}

/**
 * Expressive 3D-lit plush mascot with a prominent spring-physics glass lantern antenna:
 * - Balanced proportions: compact grounded wool body (68%) + hero overhead signal lantern (30%)
 * - Real-time overhead bounce lighting: antenna bulb illuminates the plush forehead beneath it
 * - Inertial spring sway on hover/press/idle-glances (zero rAF when settled)
 * - Distinct overhead mood theatre: idle firefly breath, working dual sonar waves, alert beacon arcs
 * - Zero-Tailwind standalone CSS classes (works identically in bot-float and settings preview)
 */
export function PlushBuddyRenderer({
  mood,
  hovered,
  pressed,
  size,
  parallax,
  paletteId = "graphite",
}: {
  mood: BotOrbMood;
  hovered: boolean;
  pressed: boolean;
  size: number;
  parallax: { x: number; y: number };
  paletteId?: LivingSpritePaletteId;
}) {
  const uid = useId().replace(/:/g, "");
  const safePalette: LivingSpritePaletteId =
    paletteId in PLUSH_PALETTES ? paletteId : "graphite";
  const palette = PLUSH_PALETTES[safePalette];

  const [coatUrl, setCoatUrl] = useState<string | null>(
    () => tintedCache.get(safePalette) ?? null,
  );
  const [blinking, setBlinking] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);

  const gazeXRef = useRef(0);
  const gazeYRef = useRef(0);
  const swayRef = useRef({ v: 0, vel: 0 });
  const idleGazeRef = useRef({ x: 0, y: 0 });
  const wakeRef = useRef<(() => void) | null>(null);
  const [anim, setAnim] = useState({ gx: 0, gy: 0, sway: 0 });

  const targetRef = useRef({
    gx: 0,
    gy: 0,
    sway: 0,
    hovered,
    pressed,
    mood,
  });
  targetRef.current.hovered = hovered;
  targetRef.current.pressed = pressed;
  targetRef.current.mood = mood;
  targetRef.current.gx = hovered ? parallax.x * 5.6 : idleGazeRef.current.x;
  targetRef.current.gy = hovered ? parallax.y * 3.4 : idleGazeRef.current.y;
  targetRef.current.sway = pressed
    ? -11
    : hovered
      ? parallax.x * 15
      : mood === "working"
        ? 0
        : idleGazeRef.current.x * 2.1;

  useEffect(() => {
    let alive = true;
    const cached = tintedCache.get(safePalette);
    if (cached) {
      setCoatUrl(cached);
      return;
    }
    void renderTintedCoat(safePalette)
      .then((url) => {
        if (alive) setCoatUrl(url);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [safePalette]);

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReducedMotion(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  // Non-mechanical irregular blink timer
  useEffect(() => {
    if (reducedMotion) {
      setBlinking(false);
      return;
    }
    let alive = true;
    let idx = 0;
    let openTimer: number | null = null;
    let closeTimer: number | null = null;
    const nextBlink = () => {
      const wait = BLINK_SCHEDULE_MS[idx % BLINK_SCHEDULE_MS.length];
      idx += 1;
      openTimer = window.setTimeout(() => {
        if (!alive) return;
        setBlinking(true);
        closeTimer = window.setTimeout(() => {
          if (!alive) return;
          setBlinking(false);
          nextBlink();
        }, 140);
      }, wait);
    };
    nextBlink();
    return () => {
      alive = false;
      if (openTimer !== null) window.clearTimeout(openTimer);
      if (closeTimer !== null) window.clearTimeout(closeTimer);
    };
  }, [reducedMotion]);

  // Occasional autonomous idle glances + subtle antenna lean
  useEffect(() => {
    if (reducedMotion) return;
    let alive = true;
    let timer = 0;
    const schedule = () => {
      timer = window.setTimeout(() => {
        if (!alive) return;
        if (!targetRef.current.hovered && targetRef.current.mood === "idle") {
          const glance = Math.random() < 0.64;
          idleGazeRef.current = glance
            ? { x: (Math.random() - 0.5) * 4.4, y: (Math.random() - 0.5) * 2.0 }
            : { x: 0, y: 0 };
          targetRef.current.gx = idleGazeRef.current.x;
          targetRef.current.gy = idleGazeRef.current.y;
          targetRef.current.sway = idleGazeRef.current.x * 2.1;
          wakeRef.current?.();
        }
        schedule();
      }, 2900 + Math.random() * 2800);
    };
    schedule();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [reducedMotion]);

  // Single spring physics loop for gaze + inertial antenna sway (sleeps when settled)
  useEffect(() => {
    if (reducedMotion) {
      gazeXRef.current = 0;
      gazeYRef.current = 0;
      swayRef.current = { v: 0, vel: 0 };
      setAnim({ gx: 0, gy: 0, sway: 0 });
      return;
    }
    let alive = true;
    let rafId: number | null = null;
    const step = () => {
      rafId = null;
      if (!alive) return;
      const t = targetRef.current;
      const tx = t.hovered ? t.gx : idleGazeRef.current.x;
      const ty = t.hovered ? t.gy : idleGazeRef.current.y;
      const ts = t.sway;

      const dx = tx - gazeXRef.current;
      const dy = ty - gazeYRef.current;
      gazeXRef.current += dx * 0.2;
      gazeYRef.current += dy * 0.2;

      // Damped harmonic spring for lively antenna rebound
      const s = swayRef.current;
      s.vel = (s.vel + (ts - s.v) * 0.14) * 0.78;
      s.v += s.vel;

      const settled =
        Math.abs(dx) < 0.08 &&
        Math.abs(dy) < 0.08 &&
        Math.abs(ts - s.v) < 0.08 &&
        Math.abs(s.vel) < 0.08;

      if (settled) {
        gazeXRef.current = tx;
        gazeYRef.current = ty;
        s.v = ts;
        s.vel = 0;
        setAnim({ gx: tx, gy: ty, sway: ts });
        return;
      }

      setAnim({ gx: gazeXRef.current, gy: gazeYRef.current, sway: s.v });
      rafId = window.requestAnimationFrame(step);
    };
    const wake = () => {
      if (!alive || rafId !== null) return;
      rafId = window.requestAnimationFrame(step);
    };
    wakeRef.current = wake;
    wake();
    return () => {
      alive = false;
      wakeRef.current = null;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [reducedMotion]);

  useEffect(() => {
    wakeRef.current?.();
  }, [hovered, pressed, parallax.x, parallax.y, mood]);

  const bulbColor =
    mood === "alert" ? "#fbbf24" : mood === "working" ? "#34d399" : palette.idleBulb;
  const bulbCore =
    mood === "alert" ? "#fef9c3" : mood === "working" ? "#ecfdf5" : "#ffffff";
  const scaleTransform = pressed
    ? "scale(1.07, 0.90)"
    : hovered
      ? "scale(1.03, 1.02)"
      : "scale(1, 1)";
  const eyeScaleY = blinking ? 0.14 : mood === "working" ? 0.88 : 1;
  const isSquint = mood === "alert";
  const isHappy = pressed && mood === "idle" && !blinking;

  const stemId = `plush-stem-${uid}`;
  const bulbId = `plush-bulb-${uid}`;
  const auraId = `plush-aura-${uid}`;
  const bounceId = `plush-bounce-${uid}`;

  return (
    <span
      className={`bot-plush-wrap is-${mood}`}
      style={{
        width: size,
        height: size,
        transform: scaleTransform,
      }}
      aria-hidden="true"
    >
      {/* Layer 1: grounded contact shadow + ambient plush halo */}
      <span className="bot-plush-shadow" />
      <span
        className="bot-plush-halo"
        style={{
          background: `radial-gradient(circle, ${palette.glow} 0%, transparent 72%)`,
          opacity: mood === "idle" ? 0.45 : 0.82,
        }}
      />

      {/* Layer 2: sculpted 3D-shaded plush wool body (compact 68% height, anchored at bottom) */}
      {coatUrl ? (
        <img
          src={coatUrl}
          alt=""
          draggable={false}
          className="bot-plush-coat"
          style={{
            filter: `drop-shadow(0 0 1.4px ${palette.rimTint}) drop-shadow(0 3px 4px rgba(2,6,23,0.34))`,
          }}
        />
      ) : (
        <span
          className="bot-plush-fallback"
          style={{ background: palette.antenna }}
        />
      )}

      {/* Layer 3: overhead lantern bounce-light illuminating the wool forehead + 2.5D floating eyes + hero spring antenna */}
      <svg viewBox="0 0 100 100" className="bot-plush-layer bot-plush-layer-overflow">
        <defs>
          <linearGradient id={stemId} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor={palette.antenna} />
            <stop offset="48%" stopColor={palette.antennaHi} />
            <stop offset="100%" stopColor={palette.antenna} />
          </linearGradient>
          <radialGradient id={bulbId} cx="36%" cy="32%" r="64%">
            <stop offset="0%" stopColor="#ffffff" />
            <stop offset="38%" stopColor={bulbCore} />
            <stop offset="78%" stopColor={bulbColor} />
            <stop offset="100%" stopColor={bulbColor} stopOpacity="0.88" />
          </radialGradient>
          <radialGradient id={auraId} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor={bulbColor} stopOpacity="0.62" />
            <stop offset="55%" stopColor={bulbColor} stopOpacity="0.20" />
            <stop offset="100%" stopColor={bulbColor} stopOpacity="0" />
          </radialGradient>
          <radialGradient id={bounceId} cx="50%" cy="22%" r="62%">
            <stop offset="0%" stopColor={bulbColor} stopOpacity={mood === "idle" ? "0.34" : "0.56"} />
            <stop offset="55%" stopColor={bulbColor} stopOpacity={mood === "idle" ? "0.10" : "0.18"} />
            <stop offset="100%" stopColor={bulbColor} stopOpacity="0" />
          </radialGradient>
        </defs>

        {/* Real-time overhead bounce light cast by the antenna lantern onto the wool forehead */}
        <ellipse
          cx="50"
          cy="45"
          rx="25"
          ry="13"
          fill={`url(#${bounceId})`}
          className="bot-plush-forehead-glow"
        />

        {/* Recessed socket shadow where the antenna emerges from the wool */}
        <ellipse cx="50" cy="36.5" rx="4.4" ry="1.9" fill="#020617" opacity="0.32" />

        {/* Hero Spring-Sway Signal Antenna + Glass Lantern Bulb */}
        <g
          style={{
            transformOrigin: "50px 36.5px",
            transform: `rotate(${anim.sway.toFixed(2)}deg)`,
          }}
        >
          <g className={mood === "alert" ? "bot-plush-antenna-alert" : undefined}>
            {/* Flexible tapered stem */}
            <path
              d="M50 36.5 Q50.5 26 50 18.5"
              fill="none"
              stroke={`url(#${stemId})`}
              strokeWidth="3.1"
              strokeLinecap="round"
            />
            {/* Small metallic collar ring right under the bulb */}
            <ellipse cx="50" cy="20.2" rx="3.2" ry="1.35" fill={palette.antenna} />

            {/* Working state: dual staggered sonar pulse waves */}
            {mood === "working" && !reducedMotion && (
              <>
                <circle cx="50" cy="14" r="7" fill="none" stroke={bulbColor} strokeWidth="1.6">
                  <animate attributeName="r" from="6.8" to="18" dur="1.6s" repeatCount="indefinite" />
                  <animate attributeName="opacity" from="0.82" to="0" dur="1.6s" repeatCount="indefinite" />
                </circle>
                <circle cx="50" cy="14" r="7" fill="none" stroke={bulbColor} strokeWidth="1.3">
                  <animate attributeName="r" from="6.8" to="18" dur="1.6s" begin="0.8s" repeatCount="indefinite" />
                  <animate attributeName="opacity" from="0.72" to="0" dur="1.6s" begin="0.8s" repeatCount="indefinite" />
                </circle>
              </>
            )}

            {/* Alert state: twin upward-radiating amber signal arcs */}
            {mood === "alert" && !reducedMotion && (
              <g className="bot-plush-alert-arcs">
                <path
                  d="M39.5 11.5 Q37.5 6.5 41.5 3.5"
                  fill="none"
                  stroke="#fde68a"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                />
                <path
                  d="M60.5 11.5 Q62.5 6.5 58.5 3.5"
                  fill="none"
                  stroke="#fde68a"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                />
              </g>
            )}

            {/* Soft luminous outer aura */}
            <circle cx="50" cy="14" r="12.5" fill={`url(#${auraId})`} className="bot-plush-bulb-aura" />

            {/* Glass lantern sphere */}
            <circle
              cx="50"
              cy="14"
              r="6.6"
              fill={`url(#${bulbId})`}
              stroke="#ffffff"
              strokeOpacity="0.45"
              strokeWidth="0.9"
            />

            {/* Crisp glass dome specular catchlights */}
            <ellipse cx="47.7" cy="11.6" rx="2.0" ry="1.3" transform="rotate(-28 47.7 11.6)" fill="#ffffff" opacity="0.94" />
            <circle cx="52.6" cy="16.4" r="0.8" fill="#ffffff" opacity="0.55" />
          </g>
        </g>

        {/* 2.5D floating eyes: 2.8px downward drop shadow on the wool */}
        <g
          transform={`translate(${anim.gx * 0.8}, ${anim.gy * 0.8 + 2.8})`}
          opacity="0.34"
        >
          {isSquint ? (
            <>
              <path d="M35 63 L42.5 60 L35 57" fill="none" stroke="#000000" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M65 63 L57.5 60 L65 57" fill="none" stroke="#000000" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
            </>
          ) : isHappy ? (
            <>
              <path d="M35.5 61.5 Q40 56.5 44.5 61.5" fill="none" stroke="#000000" strokeWidth="3.0" strokeLinecap="round" />
              <path d="M55.5 61.5 Q60 56.5 64.5 61.5" fill="none" stroke="#000000" strokeWidth="3.0" strokeLinecap="round" />
            </>
          ) : (
            <>
              <ellipse cx="40.2" cy="60.5" rx="4.0" ry={5.3 * eyeScaleY} fill="#000000" />
              <ellipse cx="59.8" cy="60.5" rx="4.0" ry={5.3 * eyeScaleY} fill="#000000" />
            </>
          )}
        </g>

        {/* Foreground cream/light eyes with dual specular catchlights */}
        <g transform={`translate(${anim.gx * 0.8}, ${anim.gy * 0.8})`}>
          {isSquint ? (
            <>
              <path d="M35 63 L42.5 60 L35 57" fill="none" stroke={palette.eye} strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M65 63 L57.5 60 L65 57" fill="none" stroke={palette.eye} strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
            </>
          ) : isHappy ? (
            <>
              <path d="M35.5 61.5 Q40 56.5 44.5 61.5" fill="none" stroke={palette.eye} strokeWidth="3.0" strokeLinecap="round" />
              <path d="M55.5 61.5 Q60 56.5 64.5 61.5" fill="none" stroke={palette.eye} strokeWidth="3.0" strokeLinecap="round" />
            </>
          ) : (
            <>
              <ellipse cx="40.2" cy="60.5" rx="4.0" ry={5.3 * eyeScaleY} fill={palette.eye} />
              <ellipse cx="59.8" cy="60.5" rx="4.0" ry={5.3 * eyeScaleY} fill={palette.eye} />
              {!blinking && (
                <>
                  <circle cx="38.8" cy="58.3" r="1.25" fill="#ffffff" opacity="0.94" />
                  <circle cx="58.4" cy="58.3" r="1.25" fill="#ffffff" opacity="0.94" />
                  <circle cx="41.4" cy="62.4" r="0.6" fill="#ffffff" opacity="0.55" />
                  <circle cx="61.0" cy="62.4" r="0.6" fill="#ffffff" opacity="0.55" />
                </>
              )}
            </>
          )}
        </g>
      </svg>
    </span>
  );
}
