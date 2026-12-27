import { useEffect, useId, useRef, useState } from "react";
import { resolveLivingSpritePalette } from "./appearance";
import type { BotOrbMood, LivingSpritePaletteId } from "./types";

interface Spring2D {
  x: number;
  y: number;
  vx: number;
  vy: number;
}

interface Spring1D {
  v: number;
  vel: number;
}

/**
 * Bright, glassy programmatic SVG living mascot with selectable palettes,
 * spring-damped eye tracking, natural randomized blinking, squash-and-stretch
 * press rebound, and vivid mood expressions.
 */
export function LivingSpriteRenderer({
  mood,
  hovered,
  pressed,
  size,
  parallax,
  paletteId,
}: {
  mood: BotOrbMood;
  hovered: boolean;
  pressed: boolean;
  size: number;
  parallax: { x: number; y: number };
  paletteId?: LivingSpritePaletteId;
}) {
  const uid = useId().replace(/:/g, "");
  const palette = resolveLivingSpritePalette(paletteId);
  const [blinking, setBlinking] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const wakeRef = useRef<(() => void) | null>(null);
  const [anim, setAnim] = useState({
    gazeX: 0,
    gazeY: 0,
    scaleX: 1,
    scaleY: 1,
    earTilt: 0,
  });

  const targetRef = useRef({
    gazeX: 0,
    gazeY: 0,
    idleGazeX: 0,
    idleGazeY: 0,
    hovered,
    pressed,
    mood,
  });
  targetRef.current.hovered = hovered;
  targetRef.current.pressed = pressed;
  targetRef.current.mood = mood;
  targetRef.current.gazeX = hovered ? parallax.x : targetRef.current.idleGazeX;
  targetRef.current.gazeY = hovered ? parallax.y : targetRef.current.idleGazeY;

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReducedMotion(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    if (reducedMotion) {
      setBlinking(false);
      return;
    }
    let alive = true;
    const timers: number[] = [];
    const schedule = (delayMs: number) => {
      const t = window.setTimeout(() => {
        if (!alive) return;
        setBlinking(true);
        timers.push(
          window.setTimeout(() => {
            if (!alive) return;
            setBlinking(false);
            if (Math.random() < 0.24) {
              timers.push(
                window.setTimeout(() => {
                  if (!alive) return;
                  setBlinking(true);
                  timers.push(
                    window.setTimeout(() => {
                      if (!alive) return;
                      setBlinking(false);
                      schedule(2400 + Math.random() * 3000);
                    }, 110),
                  );
                }, 125),
              );
            } else {
              schedule(2200 + Math.random() * 3200);
            }
          }, 120),
        );
      }, delayMs);
      timers.push(t);
    };
    schedule(1200 + Math.random() * 1800);
    return () => {
      alive = false;
      for (const t of timers) window.clearTimeout(t);
    };
  }, [reducedMotion]);

  useEffect(() => {
    if (reducedMotion) return;
    let alive = true;
    let timer = 0;
    const scheduleGlance = () => {
      timer = window.setTimeout(() => {
        if (!alive) return;
        if (!targetRef.current.hovered && targetRef.current.mood === "idle") {
          const glance = Math.random() < 0.68;
          targetRef.current.idleGazeX = glance ? (Math.random() - 0.5) * 1.15 : 0;
          targetRef.current.idleGazeY = glance ? (Math.random() - 0.5) * 0.6 : 0;
        } else if (targetRef.current.mood !== "idle") {
          targetRef.current.idleGazeX = 0;
          targetRef.current.idleGazeY = 0;
        }
        wakeRef.current?.();
        scheduleGlance();
      }, 2600 + Math.random() * 3400);
    };
    scheduleGlance();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [reducedMotion]);

  useEffect(() => {
    if (reducedMotion) {
      wakeRef.current = null;
      setAnim({ gazeX: 0, gazeY: 0, scaleX: 1, scaleY: 1, earTilt: 0 });
      return;
    }
    let alive = true;
    let raf = 0;
    const gaze: Spring2D = { x: 0, y: 0, vx: 0, vy: 0 };
    const sx: Spring1D = { v: 1, vel: 0 };
    const sy: Spring1D = { v: 1, vel: 0 };
    const ear: Spring1D = { v: 0, vel: 0 };

    const isSettled = (
      pos: number,
      target: number,
      vel: number,
      eps: number,
    ) => Math.abs(target - pos) < eps && Math.abs(vel) < eps;

    const step = () => {
      raf = 0;
      if (!alive) return;
      const t = targetRef.current;
      const targetGx = t.hovered ? t.gazeX : t.idleGazeX;
      const targetGy = t.hovered ? t.gazeY : t.idleGazeY;
      const targetSx = t.pressed ? 1.16 : t.hovered ? 1.03 : 1;
      const targetSy = t.pressed ? 0.84 : t.hovered ? 0.98 : 1;
      const targetEar = t.pressed ? 9 : t.hovered ? -6 : t.mood === "alert" ? -7 : 0;

      gaze.vx = (gaze.vx + (targetGx - gaze.x) * 0.16) * 0.74;
      gaze.vy = (gaze.vy + (targetGy - gaze.y) * 0.16) * 0.74;
      gaze.x += gaze.vx;
      gaze.y += gaze.vy;

      sx.vel = (sx.vel + (targetSx - sx.v) * 0.24) * 0.66;
      sx.v += sx.vel;
      sy.vel = (sy.vel + (targetSy - sy.v) * 0.24) * 0.66;
      sy.v += sy.vel;

      ear.vel = (ear.vel + (targetEar - ear.v) * 0.2) * 0.72;
      ear.v += ear.vel;

      const settled =
        isSettled(gaze.x, targetGx, gaze.vx, 0.004) &&
        isSettled(gaze.y, targetGy, gaze.vy, 0.004) &&
        isSettled(sx.v, targetSx, sx.vel, 0.002) &&
        isSettled(sy.v, targetSy, sy.vel, 0.002) &&
        isSettled(ear.v, targetEar, ear.vel, 0.04);

      if (settled) {
        gaze.x = targetGx;
        gaze.y = targetGy;
        gaze.vx = 0;
        gaze.vy = 0;
        sx.v = targetSx;
        sx.vel = 0;
        sy.v = targetSy;
        sy.vel = 0;
        ear.v = targetEar;
        ear.vel = 0;
      }

      setAnim({
        gazeX: gaze.x,
        gazeY: gaze.y,
        scaleX: sx.v,
        scaleY: sy.v,
        earTilt: ear.v,
      });

      if (!settled) {
        raf = window.requestAnimationFrame(step);
      }
    };

    const wake = () => {
      if (!alive || raf !== 0) return;
      raf = window.requestAnimationFrame(step);
    };

    wakeRef.current = wake;
    wake();
    return () => {
      alive = false;
      wakeRef.current = null;
      if (raf !== 0) window.cancelAnimationFrame(raf);
    };
  }, [reducedMotion]);

  useEffect(() => {
    wakeRef.current?.();
  }, [hovered, pressed, mood, parallax.x, parallax.y]);

  const pupilDx = anim.gazeX * 2.1;
  const pupilDy = anim.gazeY * 1.55;
  const faceDx = anim.gazeX * 1.15;
  const faceDy = anim.gazeY * 0.85;
  const eyeScaleY = blinking ? 0.1 : mood === "working" ? 0.9 : 1;

  // Vivid mood color overrides (bright & luminous, never muddy black)
  const stopHi =
    mood === "working" ? "#ecfdf5" : mood === "alert" ? "#fffbeb" : palette.bodyHi;
  const stopMid =
    mood === "working" ? "#6ee7b7" : mood === "alert" ? "#fcd34d" : palette.bodyMid;
  const stopLo =
    mood === "working" ? "#10b981" : mood === "alert" ? "#f59e0b" : palette.bodyLo;
  const strokeColor =
    mood === "working"
      ? "rgba(16, 185, 129, 0.65)"
      : mood === "alert"
        ? "rgba(245, 158, 11, 0.7)"
        : palette.stroke;
  const irisColor =
    mood === "working" ? "#059669" : mood === "alert" ? "#d97706" : palette.eyeRing;

  const gradId = `bot-living-body-${uid}`;
  const sheenId = `bot-living-sheen-${uid}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      className={`bot-living-svg is-${mood}${hovered ? " is-hovered" : ""}`}
      aria-hidden="true"
    >
      <defs>
        <radialGradient id={gradId} cx="35%" cy="26%" r="74%">
          <stop offset="0%" stopColor={stopHi} />
          <stop offset="56%" stopColor={stopMid} />
          <stop offset="100%" stopColor={stopLo} />
        </radialGradient>
        <radialGradient id={sheenId} cx="34%" cy="20%" r="48%">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.82" />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
        </radialGradient>
      </defs>

      <g
        style={{
          transform: `translate(24px, 25px) scale(${anim.scaleX.toFixed(3)}, ${anim.scaleY.toFixed(3)}) translate(-24px, -25px)`,
        }}
      >
        {/* Playful round-tipped ears */}
        <path
          d="M12.2 18.6 C9.6 10.6, 15.2 7.2, 19.4 13.3 Z"
          fill={`url(#${gradId})`}
          stroke={strokeColor}
          strokeWidth="1.2"
          strokeLinejoin="round"
          style={{
            transformOrigin: "16px 16px",
            transform: `rotate(${(-anim.earTilt).toFixed(2)}deg)`,
          }}
        />
        <path
          d="M35.8 18.6 C38.4 10.6, 32.8 7.2, 28.6 13.3 Z"
          fill={`url(#${gradId})`}
          stroke={strokeColor}
          strokeWidth="1.2"
          strokeLinejoin="round"
          style={{
            transformOrigin: "32px 16px",
            transform: `rotate(${anim.earTilt.toFixed(2)}deg)`,
          }}
        />

        {/* Glassy jelly body */}
        <path
          d="M24 9.5 C34.2 9.5, 40.5 16.2, 40.5 25.8 C40.5 34.4, 34.1 39.8, 24 39.8 C13.9 39.8, 7.5 34.4, 7.5 25.8 C7.5 16.2, 13.8 9.5, 24 9.5 Z"
          fill={`url(#${gradId})`}
          stroke={strokeColor}
          strokeWidth="1.25"
        />

        {/* Crisp jelly top highlight */}
        <ellipse cx="19.8" cy="16" rx="9.4" ry="5" fill={`url(#${sheenId})`} />

        {/* Expressive face tracking cursor */}
        <g style={{ transform: `translate(${faceDx.toFixed(2)}px, ${faceDy.toFixed(2)}px)` }}>
          <ellipse cx="13.8" cy="28.6" rx="2.9" ry="1.55" fill={palette.cheek} />
          <ellipse cx="34.2" cy="28.6" rx="2.9" ry="1.55" fill={palette.cheek} />

          {/* Left vivid eye with colored iris + dual specular catchlights */}
          <g
            style={{
              transformOrigin: "17.6px 24.4px",
              transform: `scaleY(${eyeScaleY})`,
              transition: "transform 70ms ease-out",
            }}
          >
            <ellipse cx="17.6" cy="24.4" rx="3.1" ry="3.6" fill={palette.eye} />
            <ellipse
              cx={17.6 + pupilDx * 0.35}
              cy={25.1 + pupilDy * 0.35}
              rx="1.95"
              ry="1.7"
              fill={irisColor}
              opacity="0.88"
            />
            <circle
              cx={17.6 + pupilDx * 0.5 - 0.95}
              cy={24.4 + pupilDy * 0.5 - 1.25}
              r="1.1"
              fill="#ffffff"
            />
            <circle
              cx={17.6 + pupilDx * 0.45 + 0.9}
              cy={24.4 + pupilDy * 0.45 + 1.05}
              r="0.55"
              fill="#ffffff"
              opacity="0.85"
            />
          </g>

          {/* Right vivid eye */}
          <g
            style={{
              transformOrigin: "30.4px 24.4px",
              transform: `scaleY(${eyeScaleY})`,
              transition: "transform 70ms ease-out",
            }}
          >
            <ellipse cx="30.4" cy="24.4" rx="3.1" ry="3.6" fill={palette.eye} />
            <ellipse
              cx={30.4 + pupilDx * 0.35}
              cy={25.1 + pupilDy * 0.35}
              rx="1.95"
              ry="1.7"
              fill={irisColor}
              opacity="0.88"
            />
            <circle
              cx={30.4 + pupilDx * 0.5 - 0.95}
              cy={24.4 + pupilDy * 0.5 - 1.25}
              r="1.1"
              fill="#ffffff"
            />
            <circle
              cx={30.4 + pupilDx * 0.45 + 0.9}
              cy={24.4 + pupilDy * 0.45 + 1.05}
              r="0.55"
              fill="#ffffff"
              opacity="0.85"
            />
          </g>

          {/* Mood-driven mouth */}
          {mood === "alert" ? (
            <circle cx="24" cy="30.3" r="1.7" fill={palette.mouth} />
          ) : (
            <path
              d={hovered ? "M21 29.2 Q24 32.3 27 29.2" : "M21.8 29.7 Q24 31.6 26.2 29.7"}
              fill="none"
              stroke={palette.mouth}
              strokeWidth="1.55"
              strokeLinecap="round"
            />
          )}
        </g>

        {mood === "working" && (
          <>
            <circle cx="9.2" cy="11.2" r="1.5" className="bot-living-spark bot-living-spark-a" />
            <circle cx="38.8" cy="10.2" r="1.25" className="bot-living-spark bot-living-spark-b" />
          </>
        )}
      </g>
    </svg>
  );
}
