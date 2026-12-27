import { useEffect, useId, useRef, useState } from "react";
import type { BotOrbMood, LivingSpritePaletteId } from "./types";

interface PlushPalette {
  /** 5-stop sRGB transfer table from deep shadow to specular highlight. */
  stops: readonly [number, number, number, number, number];
  eye: string;
  antenna: string;
  glow: string;
  rimTint: string;
}

const PLUSH_PALETTES: Record<LivingSpritePaletteId, PlushPalette> = {
  graphite: {
    stops: [0x141922, 0x2f3a4c, 0x5c6d82, 0x9eb0c4, 0xe2e8f0],
    eye: "#f8fafc",
    antenna: "#475569",
    glow: "rgba(148, 163, 184, 0.28)",
    rimTint: "rgba(226, 232, 240, 0.42)",
  },
  mint: {
    stops: [0x064b44, 0x13856a, 0x22bf91, 0x52eab1, 0xbeffde],
    eye: "#f7eedb",
    antenna: "#13856a",
    glow: "rgba(34, 191, 145, 0.30)",
    rimTint: "rgba(190, 255, 222, 0.44)",
  },
  sky: {
    stops: [0x0f2f5f, 0x1d63b8, 0x3b9eff, 0x7dd3fc, 0xe0f2fe],
    eye: "#f8fafc",
    antenna: "#1d63b8",
    glow: "rgba(59, 158, 255, 0.30)",
    rimTint: "rgba(224, 242, 254, 0.45)",
  },
  peach: {
    stops: [0x6b2218, 0xb84635, 0xf27457, 0xffa88a, 0xffe4d6],
    eye: "#fff7ed",
    antenna: "#b84635",
    glow: "rgba(242, 116, 87, 0.30)",
    rimTint: "rgba(255, 228, 214, 0.44)",
  },
  aurora: {
    stops: [0x2a145c, 0x5b2ca8, 0x8b5cf6, 0xc4b5fd, 0xf3e8ff],
    eye: "#faf5ff",
    antenna: "#5b2ca8",
    glow: "rgba(139, 92, 246, 0.30)",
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
 * Recolor the grayscale wool coat and refine outer micro-fur edges:
 * - Semi-transparent boundary pixels receive a subtle backlit Fresnel wool-fuzz lift
 *   toward the palette's highlight stop, eliminating muddy dark cutout fringes.
 * - Softens the outermost 1px alpha ramp so downscaling to 40px looks plush and feathery.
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

  // Snapshot original alpha for edge-neighborhood detection
  const alphaSnap = new Uint8Array(w * h);
  for (let p = 0; p < w * h; p++) {
    alphaSnap[p] = data[p * 4 + 3];
  }

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      const a = alphaSnap[p];
      if (a === 0) continue;
      const i = p * 4;
      const lum = data[i];
      const offset = lum * 3;
      let r = lut[offset];
      let g = lut[offset + 1];
      let b = lut[offset + 2];

      // Detect fine outer rim / semi-transparent fur strands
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
        // Gentle backlit plush fuzz lift (stronger on upper-left rim)
        const rimWeight = isSoftAlpha ? 0.34 : 0.16;
        const directional = (1 - y / h) * 0.55 + (1 - x / w) * 0.45;
        const lift = rimWeight * (0.55 + directional * 0.45);
        r = Math.round(r * (1 - lift) + hiR * lift);
        g = Math.round(g * (1 - lift) + hiG * lift);
        b = Math.round(b * (1 - lift) + hiB * lift);
      }

      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      // Smooth outermost alpha feathering to prevent crisp aliasing when downscaled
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
 * Refined 2.5D plush mascot: backlit micro-fur edge refinement, 5-stop sRGB palette LUT,
 * gentle idle breathing, autonomous idle eye glances + spring hover tracking,
 * sleek antenna jewel status indicator, and ground contact shadow.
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
  const idleGazeRef = useRef({ x: 0, y: 0 });
  const wakeRef = useRef<(() => void) | null>(null);
  const [gaze, setGaze] = useState({ x: 0, y: 0 });
  const targetRef = useRef({ x: 0, y: 0, hovered, mood });
  targetRef.current.hovered = hovered;
  targetRef.current.mood = mood;
  targetRef.current.x = hovered ? parallax.x * 6.0 : idleGazeRef.current.x;
  targetRef.current.y = hovered ? parallax.y * 3.8 : idleGazeRef.current.y;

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

  // Occasional autonomous idle glances (gives life even when cursor is away)
  useEffect(() => {
    if (reducedMotion) return;
    let alive = true;
    let timer = 0;
    const schedule = () => {
      timer = window.setTimeout(() => {
        if (!alive) return;
        if (!targetRef.current.hovered && targetRef.current.mood === "idle") {
          const glance = Math.random() < 0.62;
          idleGazeRef.current = glance
            ? { x: (Math.random() - 0.5) * 4.4, y: (Math.random() - 0.5) * 2.2 }
            : { x: 0, y: 0 };
          targetRef.current.x = idleGazeRef.current.x;
          targetRef.current.y = idleGazeRef.current.y;
          wakeRef.current?.();
        }
        schedule();
      }, 3000 + Math.random() * 2800);
    };
    schedule();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [reducedMotion]);

  // Smooth spring gaze tracking: sleeps automatically once settled
  useEffect(() => {
    if (reducedMotion) {
      gazeXRef.current = 0;
      gazeYRef.current = 0;
      setGaze({ x: 0, y: 0 });
      return;
    }
    let alive = true;
    let rafId: number | null = null;
    const step = () => {
      rafId = null;
      if (!alive) return;
      const tx = targetRef.current.hovered ? targetRef.current.x : idleGazeRef.current.x;
      const ty = targetRef.current.hovered ? targetRef.current.y : idleGazeRef.current.y;
      const dx = tx - gazeXRef.current;
      const dy = ty - gazeYRef.current;
      gazeXRef.current += dx * 0.2;
      gazeYRef.current += dy * 0.2;
      if (Math.abs(dx) < 0.08 && Math.abs(dy) < 0.08) {
        gazeXRef.current = tx;
        gazeYRef.current = ty;
        setGaze({ x: tx, y: ty });
        return;
      }
      setGaze({ x: gazeXRef.current, y: gazeYRef.current });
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
  }, [hovered, parallax.x, parallax.y, mood]);

  const lightColor =
    mood === "alert" ? "#fbbf24" : mood === "working" ? "#34d399" : palette.eye;
  const scaleTransform = pressed
    ? "scale(1.08, 0.88)"
    : hovered
      ? "scale(1.04, 1.02)"
      : "scale(1, 1)";
  const eyeScaleY = blinking ? 0.14 : mood === "working" ? 0.88 : 1;
  const isSquint = mood === "alert";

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
      {/* Layer 1: soft ground shadow + ambient plush halo */}
      <span className="bot-plush-shadow" />
      <span
        className="bot-plush-halo"
        style={{
          background: `radial-gradient(circle, ${palette.glow} 0%, transparent 72%)`,
          opacity: mood === "idle" ? 0.5 : 0.85,
        }}
      />

      {/* Layer 2: refined sleek antenna + jewel status tip */}
      <svg viewBox="0 0 100 100" className="bot-plush-layer bot-plush-layer-overflow">
        <defs>
          <radialGradient id={`plush-shine-${uid}`} cx="36%" cy="22%" r="48%">
            <stop offset="0%" stopColor="#ffffff" stopOpacity="0.52" />
            <stop offset="55%" stopColor="#ffffff" stopOpacity="0.14" />
            <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
          </radialGradient>
        </defs>
        <path
          d="M50 25 Q51.5 16.5 54 13.5"
          fill="none"
          stroke={palette.antenna}
          strokeWidth="2.2"
          strokeLinecap="round"
        />
        {mood !== "idle" && !reducedMotion && (
          <circle
            cx="54.2"
            cy="12.5"
            r="4.5"
            fill="none"
            stroke={lightColor}
            strokeWidth="1.4"
            opacity="0.72"
          >
            <animate
              attributeName="r"
              from="3.5"
              to="11.5"
              dur={mood === "alert" ? "1.1s" : "1.7s"}
              repeatCount="indefinite"
            />
            <animate
              attributeName="opacity"
              from="0.78"
              to="0"
              dur={mood === "alert" ? "1.1s" : "1.7s"}
              repeatCount="indefinite"
            />
          </circle>
        )}
        <circle cx="54.2" cy="12.5" r="3.2" fill={lightColor} />
        <circle cx="53.3" cy="11.6" r="1.05" fill="#ffffff" opacity="0.9" />
      </svg>

      {/* Layer 3: backlit micro-fur softened 5-stop recolored plush wool coat */}
      {coatUrl ? (
        <img
          src={coatUrl}
          alt=""
          draggable={false}
          className="bot-plush-coat"
          style={{
            filter: `drop-shadow(0 0 1.4px ${palette.rimTint}) drop-shadow(0 2px 3px rgba(2,6,23,0.28))`,
          }}
        />
      ) : (
        <span
          className="bot-plush-fallback"
          style={{ background: palette.antenna }}
        />
      )}

      {/* Layer 4, 5, 6: top soft shine + 3px offset eye drop shadow + floating eyes */}
      <svg viewBox="0 0 100 100" className="bot-plush-layer"
      >
        <ellipse
          cx="45"
          cy="38"
          rx="22"
          ry="11.5"
          fill={`url(#plush-shine-${uid})`}
          opacity="0.58"
        />

        {/* 3px downward offset eye shadow for 2.5D floating-on-wool depth */}
        <g
          transform={`translate(${gaze.x * 0.85}, ${gaze.y * 0.85 + 2.8})`}
          opacity="0.34"
        >
          {isSquint ? (
            <>
              <path
                d="M34 55 L42 52 L34 49"
                fill="none"
                stroke="#000000"
                strokeWidth="3.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path
                d="M66 55 L58 52 L66 49"
                fill="none"
                stroke="#000000"
                strokeWidth="3.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </>
          ) : (
            <>
              <ellipse cx="39" cy="53" rx="4.5" ry={6.0 * eyeScaleY} fill="#000000" />
              <ellipse cx="61" cy="53" rx="4.5" ry={6.0 * eyeScaleY} fill="#000000" />
            </>
          )}
        </g>

        {/* Foreground cream/light eyes with dual specular catchlights */}
        <g transform={`translate(${gaze.x * 0.85}, ${gaze.y * 0.85})`}>
          {isSquint ? (
            <>
              <path
                d="M34 55 L42 52 L34 49"
                fill="none"
                stroke={palette.eye}
                strokeWidth="3.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path
                d="M66 55 L58 52 L66 49"
                fill="none"
                stroke={palette.eye}
                strokeWidth="3.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </>
          ) : (
            <>
              <ellipse cx="39" cy="53" rx="4.5" ry={6.0 * eyeScaleY} fill={palette.eye} />
              <ellipse cx="61" cy="53" rx="4.5" ry={6.0 * eyeScaleY} fill={palette.eye} />
              {!blinking && (
                <>
                  <circle cx="37.4" cy="50.4" r="1.4" fill="#ffffff" opacity="0.92" />
                  <circle cx="59.4" cy="50.4" r="1.4" fill="#ffffff" opacity="0.92" />
                  <circle cx="40.5" cy="55.2" r="0.65" fill="#ffffff" opacity="0.55" />
                  <circle cx="62.5" cy="55.2" r="0.65" fill="#ffffff" opacity="0.55" />
                </>
              )}
            </>
          )}
        </g>
      </svg>
    </span>
  );
}
