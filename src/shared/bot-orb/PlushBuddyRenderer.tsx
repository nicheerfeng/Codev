import { useEffect, useId, useRef, useState } from "react";
import type { BotOrbMood, LivingSpritePaletteId } from "./types";

interface PlushPalette {
  /** 5-stop sRGB transfer table from deep shadow to specular highlight. */
  stops: readonly [number, number, number, number, number];
  eye: string;
  antenna: string;
  glow: string;
}

const PLUSH_PALETTES: Record<LivingSpritePaletteId, PlushPalette> = {
  mint: {
    stops: [0x064b44, 0x13856a, 0x22bf91, 0x52eab1, 0xbeffde],
    eye: "#f7eedb",
    antenna: "#13856a",
    glow: "rgba(34, 191, 145, 0.34)",
  },
  sky: {
    stops: [0x0f2f5f, 0x1d63b8, 0x3b9eff, 0x7dd3fc, 0xe0f2fe],
    eye: "#f8fafc",
    antenna: "#1d63b8",
    glow: "rgba(59, 158, 255, 0.34)",
  },
  peach: {
    stops: [0x6b2218, 0xb84635, 0xf27457, 0xffa88a, 0xffe4d6],
    eye: "#fff7ed",
    antenna: "#b84635",
    glow: "rgba(242, 116, 87, 0.34)",
  },
  aurora: {
    stops: [0x2a145c, 0x5b2ca8, 0x8b5cf6, 0xc4b5fd, 0xf3e8ff],
    eye: "#faf5ff",
    antenna: "#5b2ca8",
    glow: "rgba(139, 92, 246, 0.34)",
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

/** Build a 256-entry RGB lookup table from 5 sRGB color stops (Zoes mascot.rs transfer table). */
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

async function renderTintedCoat(paletteId: LivingSpritePaletteId): Promise<string> {
  const existing = tintedCache.get(paletteId);
  if (existing) return existing;
  const img = await loadGrayscaleWool();
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth || 360;
  canvas.height = img.naturalHeight || 300;
  const ctx = canvas.getContext("2d");
  if (!ctx) return img.src;
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const data = imageData.data;
  const lut = buildFiveStopLut(PLUSH_PALETTES[paletteId].stops);
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue;
    const lum = data[i];
    const offset = lum * 3;
    data[i] = lut[offset];
    data[i + 1] = lut[offset + 1];
    data[i + 2] = lut[offset + 2];
  }
  ctx.putImageData(imageData, 0, 0);
  const url = canvas.toDataURL("image/png");
  tintedCache.set(paletteId, url);
  return url;
}

/**
 * Lightweight 2.5D plush mascot: single grayscale wool texture + runtime 5-stop sRGB palette LUT,
 * 7-layer depth compositing with 3px offset eye shadow, spring eye tracking, irregular blink timer,
 * and idle-friendly rendering (no rAF loop when stationary).
 */
export function PlushBuddyRenderer({
  mood,
  hovered,
  pressed,
  size,
  parallax,
  paletteId = "mint",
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
    paletteId in PLUSH_PALETTES ? paletteId : "mint";
  const palette = PLUSH_PALETTES[safePalette];

  const [coatUrl, setCoatUrl] = useState<string | null>(
    () => tintedCache.get(safePalette) ?? null,
  );
  const [blinking, setBlinking] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);

  const gazeXRef = useRef(0);
  const gazeYRef = useRef(0);
  const [gaze, setGaze] = useState({ x: 0, y: 0 });
  const targetRef = useRef({ x: 0, y: 0 });
  targetRef.current = {
    x: hovered ? parallax.x * 6.4 : 0,
    y: hovered ? parallax.y * 4.0 : 0,
  };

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

  // Non-mechanical irregular blink timer (sleeps between blinks; zero rAF while idle).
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
        }, 145);
      }, wait);
    };
    nextBlink();
    return () => {
      alive = false;
      if (openTimer !== null) window.clearTimeout(openTimer);
      if (closeTimer !== null) window.clearTimeout(closeTimer);
    };
  }, [reducedMotion]);

  // Smooth spring gaze tracking: only runs rAF while moving toward target, sleeps once settled.
  useEffect(() => {
    if (reducedMotion) {
      gazeXRef.current = 0;
      gazeYRef.current = 0;
      setGaze({ x: 0, y: 0 });
      return;
    }
    let rafId: number | null = null;
    const step = () => {
      const tx = targetRef.current.x;
      const ty = targetRef.current.y;
      const dx = tx - gazeXRef.current;
      const dy = ty - gazeYRef.current;
      gazeXRef.current += dx * 0.22;
      gazeYRef.current += dy * 0.22;
      if (Math.abs(dx) < 0.08 && Math.abs(dy) < 0.08) {
        gazeXRef.current = tx;
        gazeYRef.current = ty;
        setGaze({ x: tx, y: ty });
        rafId = null;
        return;
      }
      setGaze({ x: gazeXRef.current, y: gazeYRef.current });
      rafId = window.requestAnimationFrame(step);
    };
    rafId = window.requestAnimationFrame(step);
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [hovered, parallax.x, parallax.y, reducedMotion]);

  const lightColor =
    mood === "alert" ? "#ff6b6b" : mood === "working" ? "#ffc15e" : palette.eye;
  const scaleTransform = pressed
    ? "scale(1.08, 0.88)"
    : hovered
      ? "scale(1.03, 1.02)"
      : "scale(1, 1)";
  const eyeScaleY = blinking ? 0.14 : 1;
  const isSquint = mood === "alert";

  return (
    <span
      className="relative inline-flex items-center justify-center select-none"
      style={{
        width: size,
        height: size,
        transformOrigin: "50% 84%",
        transform: scaleTransform,
        transition: "transform 180ms cubic-bezier(0.22, 1.28, 0.36, 1)",
      }}
      aria-hidden="true"
    >
      {/* Layer 1: breathing halo / antenna sonar pulse */}
      <span
        className="pointer-events-none absolute inset-1 rounded-full"
        style={{
          background: `radial-gradient(circle, ${palette.glow} 0%, transparent 72%)`,
          opacity: mood === "idle" ? 0.55 : 0.9,
        }}
      />

      {/* Layer 2 & 3: antenna + status light + sonar ring for working/alert */}
      <svg
        viewBox="0 0 100 100"
        className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
      >
        <defs>
          <radialGradient id={`plush-shine-${uid}`} cx="38%" cy="24%" r="48%">
            <stop offset="0%" stopColor="#ffffff" stopOpacity="0.62" />
            <stop offset="55%" stopColor="#ffffff" stopOpacity="0.16" />
            <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
          </radialGradient>
        </defs>
        <path
          d="M50 24 Q51 14 54 11"
          fill="none"
          stroke={palette.antenna}
          strokeWidth="3.2"
          strokeLinecap="round"
        />
        {mood !== "idle" && !reducedMotion && (
          <circle
            cx="54.5"
            cy="10"
            r="5.5"
            fill="none"
            stroke={lightColor}
            strokeWidth="1.6"
            opacity="0.7"
          >
            <animate
              attributeName="r"
              from="4"
              to="13"
              dur={mood === "alert" ? "1.1s" : "1.8s"}
              repeatCount="indefinite"
            />
            <animate
              attributeName="opacity"
              from="0.75"
              to="0"
              dur={mood === "alert" ? "1.1s" : "1.8s"}
              repeatCount="indefinite"
            />
          </circle>
        )}
        <circle cx="54.5" cy="10" r="4.2" fill={lightColor} />
        <circle cx="53.4" cy="8.9" r="1.3" fill="#ffffff" opacity="0.85" />
      </svg>

      {/* Layer 4: 5-stop recolored plush wool body */}
      {coatUrl ? (
        <img
          src={coatUrl}
          alt=""
          draggable={false}
          className="pointer-events-none relative h-[84%] w-[94%] translate-y-[7%] object-contain"
        />
      ) : (
        <span
          className="pointer-events-none relative h-[72%] w-[80%] translate-y-[8%] rounded-full"
          style={{ background: palette.antenna }}
        />
      )}

      {/* Layer 5, 6, 7: top specular shine + 3px offset eye drop shadow + floating eyes */}
      <svg
        viewBox="0 0 100 100"
        className="pointer-events-none absolute inset-0 h-full w-full"
      >
        <ellipse
          cx="46"
          cy="38"
          rx="24"
          ry="13"
          fill={`url(#plush-shine-${uid})`}
          opacity="0.65"
        />

        {/* Layer 6: 3px downward offset eye shadow (gives 2.5D floating-on-wool depth) */}
        <g
          transform={`translate(${gaze.x * 0.85}, ${gaze.y * 0.85 + 3.0})`}
          opacity="0.38"
        >
          {isSquint ? (
            <>
              <path
                d="M34 55 L42 52 L34 49"
                fill="none"
                stroke="#000000"
                strokeWidth="3.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path
                d="M66 55 L58 52 L66 49"
                fill="none"
                stroke="#000000"
                strokeWidth="3.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </>
          ) : (
            <>
              <ellipse
                cx="39"
                cy="53"
                rx="4.6"
                ry={6.2 * eyeScaleY}
                fill="#000000"
              />
              <ellipse
                cx="61"
                cy="53"
                rx="4.6"
                ry={6.2 * eyeScaleY}
                fill="#000000"
              />
            </>
          )}
        </g>

        {/* Layer 7: foreground cream/light eyes */}
        <g transform={`translate(${gaze.x * 0.85}, ${gaze.y * 0.85})`}>
          {isSquint ? (
            <>
              <path
                d="M34 55 L42 52 L34 49"
                fill="none"
                stroke={palette.eye}
                strokeWidth="3.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path
                d="M66 55 L58 52 L66 49"
                fill="none"
                stroke={palette.eye}
                strokeWidth="3.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </>
          ) : (
            <>
              <ellipse
                cx="39"
                cy="53"
                rx="4.6"
                ry={6.2 * eyeScaleY}
                fill={palette.eye}
              />
              <ellipse
                cx="61"
                cy="53"
                rx="4.6"
                ry={6.2 * eyeScaleY}
                fill={palette.eye}
              />
              {!blinking && (
                <>
                  <circle cx="37.4" cy="50.5" r="1.4" fill="#ffffff" opacity="0.9" />
                  <circle cx="59.4" cy="50.5" r="1.4" fill="#ffffff" opacity="0.9" />
                </>
              )}
            </>
          )}
        </g>
      </svg>
    </span>
  );
}
