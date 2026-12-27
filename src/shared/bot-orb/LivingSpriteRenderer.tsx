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
 * 3D sculpted frosted-jelly living mascot with layered volumetric shading
 * (contact shadow, ambient occlusion, Fresnel rim light, bounce light, recessed inner ears),
 * spring-damped gaze tracking, randomized double-blinking, and overhead floating status widgets
 * that preserve the user's chosen palette instead of recoloring the entire body.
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
      const targetSx = t.pressed ? 1.15 : t.hovered ? 1.03 : 1;
      const targetSy = t.pressed ? 0.85 : t.hovered ? 0.98 : 1;
      const targetEar = t.pressed ? 9 : t.hovered ? -6 : t.mood === "alert" ? -8 : 0;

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

  const pupilDx = anim.gazeX * 2.0;
  const pupilDy = anim.gazeY * 1.45;
  const faceDx = anim.gazeX * 1.2;
  const faceDy = anim.gazeY * 0.85;
  const eyeScaleY = blinking ? 0.1 : mood === "working" ? 0.86 : 1;
  const isHappySquint = hovered && !blinking && mood === "idle" && pressed;

  const gradId = `bot-living-body-${uid}`;
  const aoId = `bot-living-ao-${uid}`;
  const sheenId = `bot-living-sheen-${uid}`;
  const bounceId = `bot-living-bounce-${uid}`;
  const shadowId = `bot-living-shadow-${uid}`;
  const rimId = `bot-living-rim-${uid}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      className={`bot-living-svg is-${mood}${hovered ? " is-hovered" : ""}`}
      aria-hidden="true"
    >
      <defs>
        {/* Smooth 3D spherical body gradient (soft top-left key light -> mid -> deep shade) */}
        <radialGradient id={gradId} cx="34%" cy="26%" r="74%" fx="30%" fy="22%">
          <stop offset="0%" stopColor={palette.bodyHi} />
          <stop offset="48%" stopColor={palette.bodyMid} />
          <stop offset="88%" stopColor={palette.bodyLo} />
          <stop offset="100%" stopColor={palette.eye} stopOpacity="0.82" />
        </radialGradient>

        {/* Soft lower-hemisphere ambient occlusion */}
        <linearGradient id={aoId} x1="50%" y1="52%" x2="50%" y2="100%">
          <stop offset="0%" stopColor="#000000" stopOpacity="0" />
          <stop offset="68%" stopColor="#0f172a" stopOpacity="0.12" />
          <stop offset="100%" stopColor="#020617" stopOpacity="0.28" />
        </linearGradient>

        {/* Soft diffused top specular highlight (no harsh hotspot) */}
        <radialGradient id={sheenId} cx="35%" cy="24%" r="50%">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.68" />
          <stop offset="55%" stopColor="#ffffff" stopOpacity="0.18" />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
        </radialGradient>

        {/* Subtle diffuse lower-right subsurface bounce glow (no hard white arc) */}
        <radialGradient id={bounceId} cx="68%" cy="82%" r="38%">
          <stop offset="0%" stopColor={palette.bodyHi} stopOpacity="0.34" />
          <stop offset="100%" stopColor={palette.bodyHi} stopOpacity="0" />
        </radialGradient>

        {/* Subtle sculpted edge stroke */}
        <linearGradient id={rimId} x1="15%" y1="5%" x2="85%" y2="95%">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.52" />
          <stop offset="50%" stopColor={palette.stroke} />
          <stop offset="100%" stopColor={palette.eye} stopOpacity="0.38" />
        </linearGradient>

        {/* Soft ground contact shadow */}
        <radialGradient id={shadowId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#020617" stopOpacity="0.42" />
          <stop offset="70%" stopColor="#020617" stopOpacity="0.14" />
          <stop offset="100%" stopColor="#020617" stopOpacity="0" />
        </radialGradient>
      </defs>

      {/* Ground contact shadow for depth & weight */}
      <ellipse cx="24" cy="43" rx="13.5" ry="3.1" fill={`url(#${shadowId})`} />

      <g
        style={{
          transform: `translate(24px, 26px) scale(${anim.scaleX.toFixed(3)}, ${anim.scaleY.toFixed(3)}) translate(-24px, -26px)`,
        }}
      >
        {/* Left expressive sculpted ear + inner hollow */}
        <g
          style={{
            transformOrigin: "15.5px 17px",
            transform: `rotate(${(-anim.earTilt).toFixed(2)}deg)`,
          }}
        >
          <path
            d="M10.4 20.0 C7.6 9.8, 14.4 5.6, 19.6 13.4 Z"
            fill={`url(#${gradId})`}
            stroke={`url(#${rimId})`}
            strokeWidth="1.05"
            strokeLinejoin="round"
          />
          <path
            d="M12.0 17.6 C10.4 11.8, 14.2 9.4, 17.4 14.0 Z"
            fill={palette.eye}
            opacity="0.22"
          />
        </g>

        {/* Right expressive sculpted ear + inner hollow */}
        <g
          style={{
            transformOrigin: "32.5px 17px",
            transform: `rotate(${anim.earTilt.toFixed(2)}deg)`,
          }}
        >
          <path
            d="M37.6 20.0 C40.4 9.8, 33.6 5.6, 28.4 13.4 Z"
            fill={`url(#${gradId})`}
            stroke={`url(#${rimId})`}
            strokeWidth="1.05"
            strokeLinejoin="round"
          />
          <path
            d="M36.0 17.6 C37.6 11.8, 33.8 9.4, 30.6 14.0 Z"
            fill={palette.eye}
            opacity="0.22"
          />
        </g>

        {/* Volumetric body base */}
        <path
          d="M24 11.2 C34.0 11.2, 40.2 17.4, 40.2 26.4 C40.2 34.6, 33.8 39.8, 24 39.8 C14.2 39.8, 7.8 34.6, 7.8 26.4 C7.8 17.4, 14.0 11.2, 24 11.2 Z"
          fill={`url(#${gradId})`}
        />
        {/* Ambient occlusion shading pass */}
        <path
          d="M24 11.2 C34.0 11.2, 40.2 17.4, 40.2 26.4 C40.2 34.6, 33.8 39.8, 24 39.8 C14.2 39.8, 7.8 34.6, 7.8 26.4 C7.8 17.4, 14.0 11.2, 24 11.2 Z"
          fill={`url(#${aoId})`}
        />
        {/* Soft lower-right diffuse bounce light pass */}
        <path
          d="M24 11.2 C34.0 11.2, 40.2 17.4, 40.2 26.4 C40.2 34.6, 33.8 39.8, 24 39.8 C14.2 39.8, 7.8 34.6, 7.8 26.4 C7.8 17.4, 14.0 11.2, 24 11.2 Z"
          fill={`url(#${bounceId})`}
          stroke={`url(#${rimId})`}
          strokeWidth="1.05"
        />

        {/* Soft top spherical highlight */}
        <ellipse cx="19.5" cy="17.2" rx="8.2" ry="4.2" fill={`url(#${sheenId})`} />

        {/* Expressive face tracking cursor */}
        <g style={{ transform: `translate(${faceDx.toFixed(2)}px, ${faceDy.toFixed(2)}px)` }}>
          <ellipse cx="13.8" cy="29.0" rx="2.8" ry="1.45" fill={palette.cheek} />
          <ellipse cx="34.2" cy="29.0" rx="2.8" ry="1.45" fill={palette.cheek} />

          {isHappySquint ? (
            <>
              <path
                d="M14.8 25.0 Q17.6 22.0 20.4 25.0"
                fill="none"
                stroke={palette.eye}
                strokeWidth="1.8"
                strokeLinecap="round"
              />
              <path
                d="M27.6 25.0 Q30.4 22.0 33.2 25.0"
                fill="none"
                stroke={palette.eye}
                strokeWidth="1.8"
                strokeLinecap="round"
              />
            </>
          ) : (
            <>
              {/* Subtle eye socket depth shadow */}
              <ellipse cx="17.6" cy="25.6" rx="3.2" ry="3.3" fill="#020617" opacity="0.16" />
              <ellipse cx="30.4" cy="25.6" rx="3.2" ry="3.3" fill="#020617" opacity="0.16" />

              {/* Left vivid 3D eye */}
              <g
                style={{
                  transformOrigin: "17.6px 24.8px",
                  transform: `scaleY(${eyeScaleY})`,
                  transition: "transform 70ms ease-out",
                }}
              >
                <ellipse cx="17.6" cy="24.8" rx="3.05" ry="3.55" fill={palette.eye} />
                <ellipse
                  cx={17.6 + pupilDx * 0.35}
                  cy={25.5 + pupilDy * 0.35}
                  rx="1.95"
                  ry="1.65"
                  fill={palette.eyeRing}
                  opacity="0.9"
                />
                <circle
                  cx={17.6 + pupilDx * 0.45 - 0.9}
                  cy={24.8 + pupilDy * 0.45 - 1.2}
                  r="1.15"
                  fill="#ffffff"
                />
                <circle
                  cx={17.6 + pupilDx * 0.4 + 0.9}
                  cy={24.8 + pupilDy * 0.4 + 1.05}
                  r="0.52"
                  fill="#ffffff"
                  opacity="0.85"
                />
              </g>

              {/* Right vivid 3D eye */}
              <g
                style={{
                  transformOrigin: "30.4px 24.8px",
                  transform: `scaleY(${eyeScaleY})`,
                  transition: "transform 70ms ease-out",
                }}
              >
                <ellipse cx="30.4" cy="24.8" rx="3.05" ry="3.55" fill={palette.eye} />
                <ellipse
                  cx={30.4 + pupilDx * 0.35}
                  cy={25.5 + pupilDy * 0.35}
                  rx="1.95"
                  ry="1.65"
                  fill={palette.eyeRing}
                  opacity="0.9"
                />
                <circle
                  cx={30.4 + pupilDx * 0.45 - 0.9}
                  cy={24.8 + pupilDy * 0.45 - 1.2}
                  r="1.15"
                  fill="#ffffff"
                />
                <circle
                  cx={30.4 + pupilDx * 0.4 + 0.9}
                  cy={24.8 + pupilDy * 0.4 + 1.05}
                  r="0.52"
                  fill="#ffffff"
                  opacity="0.85"
                />
              </g>
            </>
          )}

          {/* Mood-driven mouth */}
          {mood === "alert" ? (
            <ellipse cx="24" cy="30.6" rx="1.65" ry="1.95" fill={palette.mouth} />
          ) : (
            <path
              d={hovered ? "M21.0 29.4 Q24 32.4 27.0 29.4" : "M21.8 29.9 Q24 31.7 26.2 29.9"}
              fill="none"
              stroke={palette.mouth}
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          )}
        </g>

        {/* Overhead floating status widgets (keeps user's palette intact) */}
        {mood === "working" && (
          <g className="bot-living-status-widget">
            <circle cx="9.6" cy="9.8" r="2.0" fill="#34d399" opacity="0.28" className="bot-living-spark bot-living-spark-a" />
            <circle cx="9.6" cy="9.8" r="1.2" fill="#6ee7b7" className="bot-living-spark bot-living-spark-a" />
            <circle cx="38.6" cy="8.8" r="1.8" fill="#38bdf8" opacity="0.28" className="bot-living-spark bot-living-spark-b" />
            <circle cx="38.6" cy="8.8" r="1.05" fill="#bae6fd" className="bot-living-spark bot-living-spark-b" />
          </g>
        )}

        {mood === "alert" && (
          <g className="bot-living-alert-badge">
            <circle cx="38.5" cy="9.2" r="4.6" fill="#231a0d" stroke="#fbbf24" strokeWidth="1.1" />
            <line x1="38.5" y1="6.7" x2="38.5" y2="9.6" stroke="#fde68a" strokeWidth="1.4" strokeLinecap="round" />
            <circle cx="38.5" cy="11.4" r="0.8" fill="#fde68a" />
          </g>
        )}
      </g>
    </svg>
  );
}
