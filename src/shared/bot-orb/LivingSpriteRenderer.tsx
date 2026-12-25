import { useEffect, useId, useRef, useState } from "react";
import type { BotOrbMood } from "./types";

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
 * Pure programmatic SVG living mascot with spring-damped eye tracking,
 * natural randomized blinking (including occasional double-blinks),
 * squash-and-stretch press rebound, and mood-driven expressions.
 */
export function LivingSpriteRenderer({
  mood,
  hovered,
  pressed,
  size,
  parallax,
}: {
  mood: BotOrbMood;
  hovered: boolean;
  pressed: boolean;
  size: number;
  parallax: { x: number; y: number };
}) {
  const uid = useId().replace(/:/g, "");
  const [blinking, setBlinking] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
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

  // Natural randomized blink rhythm (2.2s–5.4s, with occasional playful double-blink).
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
            const doubleBlink = Math.random() < 0.22;
            if (doubleBlink) {
              timers.push(
                window.setTimeout(() => {
                  if (!alive) return;
                  setBlinking(true);
                  timers.push(
                    window.setTimeout(() => {
                      if (!alive) return;
                      setBlinking(false);
                      schedule(2400 + Math.random() * 3200);
                    }, 115),
                  );
                }, 130),
              );
            } else {
              schedule(2200 + Math.random() * 3200);
            }
          }, 125),
        );
      }, delayMs);
      timers.push(t);
    };
    schedule(1400 + Math.random() * 2000);
    return () => {
      alive = false;
      for (const t of timers) window.clearTimeout(t);
    };
  }, [reducedMotion]);

  // Subtle curious ambient glance when idle and not hovered.
  useEffect(() => {
    if (reducedMotion) return;
    let alive = true;
    let timer = 0;
    const scheduleGlance = () => {
      timer = window.setTimeout(() => {
        if (!alive) return;
        if (!targetRef.current.hovered && targetRef.current.mood === "idle") {
          const glance = Math.random() < 0.65;
          targetRef.current.idleGazeX = glance ? (Math.random() - 0.5) * 1.1 : 0;
          targetRef.current.idleGazeY = glance ? (Math.random() - 0.5) * 0.6 : 0;
        } else if (targetRef.current.mood !== "idle") {
          targetRef.current.idleGazeX = 0;
          targetRef.current.idleGazeY = 0;
        }
        scheduleGlance();
      }, 2800 + Math.random() * 3600);
    };
    scheduleGlance();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [reducedMotion]);

  // Lightweight spring-damper physics loop for eye tracking & squash-and-stretch rebound.
  useEffect(() => {
    if (reducedMotion) {
      setAnim({ gazeX: 0, gazeY: 0, scaleX: 1, scaleY: 1, earTilt: 0 });
      return;
    }
    let raf = 0;
    const gaze: Spring2D = { x: 0, y: 0, vx: 0, vy: 0 };
    const sx: Spring1D = { v: 1, vel: 0 };
    const sy: Spring1D = { v: 1, vel: 0 };
    const ear: Spring1D = { v: 0, vel: 0 };

    const step = () => {
      const t = targetRef.current;
      const targetGx = t.hovered ? t.gazeX : t.idleGazeX;
      const targetGy = t.hovered ? t.gazeY : t.idleGazeY;

      const targetSx = t.pressed ? 1.15 : t.hovered ? 1.03 : 1;
      const targetSy = t.pressed ? 0.85 : t.hovered ? 0.98 : 1;
      const targetEar = t.pressed ? 8 : t.hovered ? -5 : t.mood === "alert" ? -6 : 0;

      // Hooke's law spring with damping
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

      setAnim({
        gazeX: gaze.x,
        gazeY: gaze.y,
        scaleX: sx.v,
        scaleY: sy.v,
        earTilt: ear.v,
      });
      raf = window.requestAnimationFrame(step);
    };
    raf = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(raf);
  }, [reducedMotion]);

  const pupilDx = anim.gazeX * 2.15;
  const pupilDy = anim.gazeY * 1.65;
  const faceDx = anim.gazeX * 1.1;
  const faceDy = anim.gazeY * 0.85;
  const eyeScaleY = blinking ? 0.12 : mood === "working" ? 0.88 : 1;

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
        <radialGradient id={gradId} cx="38%" cy="30%" r="72%">
          <stop offset="0%" className="bot-living-stop-hi" />
          <stop offset="62%" className="bot-living-stop-mid" />
          <stop offset="100%" className="bot-living-stop-lo" />
        </radialGradient>
        <radialGradient id={sheenId} cx="35%" cy="22%" r="48%">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.42" />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
        </radialGradient>
      </defs>

      <g
        className="bot-living-float"
        style={{
          transform: `translate(24px, 25px) scale(${anim.scaleX.toFixed(3)}, ${anim.scaleY.toFixed(3)}) translate(-24px, -25px)`,
        }}
      >
        {/* Playful little ears / antennae */}
        <path
          d="M12.5 18.5 C10 10.5, 15.2 7.2, 19.2 13.4 Z"
          fill={`url(#${gradId})`}
          className="bot-living-stroke"
          style={{
            transformOrigin: "16px 16px",
            transform: `rotate(${(-anim.earTilt).toFixed(2)}deg)`,
          }}
        />
        <path
          d="M35.5 18.5 C38 10.5, 32.8 7.2, 28.8 13.4 Z"
          fill={`url(#${gradId})`}
          className="bot-living-stroke"
          style={{
            transformOrigin: "32px 16px",
            transform: `rotate(${anim.earTilt.toFixed(2)}deg)`,
          }}
        />

        {/* Soft squishy body */}
        <path
          d="M24 9.5 C34.2 9.5, 40.5 16.2, 40.5 25.8 C40.5 34.4, 34.1 39.8, 24 39.8 C13.9 39.8, 7.5 34.4, 7.5 25.8 C7.5 16.2, 13.8 9.5, 24 9.5 Z"
          fill={`url(#${gradId})`}
          className="bot-living-stroke"
        />

        {/* Specular matte-glass highlight */}
        <ellipse cx="20.5" cy="16.5" rx="9.5" ry="5.2" fill={`url(#${sheenId})`} />

        {/* Expressive face group tracking cursor */}
        <g style={{ transform: `translate(${faceDx.toFixed(2)}px, ${faceDy.toFixed(2)}px)` }}>
          {/* Soft rosy cheeks */}
          <ellipse cx="14.2" cy="28.6" rx="2.6" ry="1.4" className="bot-living-cheek" />
          <ellipse cx="33.8" cy="28.6" rx="2.6" ry="1.4" className="bot-living-cheek" />

          {/* Left eye */}
          <g
            style={{
              transformOrigin: "17.8px 24.5px",
              transform: `scaleY(${eyeScaleY})`,
              transition: "transform 75ms ease-out",
            }}
          >
            <ellipse cx="17.8" cy="24.5" rx="2.75" ry="3.2" className="bot-living-eye" />
            <circle
              cx={17.8 + pupilDx * 0.55 - 0.75}
              cy={24.5 + pupilDy * 0.55 - 1.05}
              r="0.95"
              fill="#ffffff"
              opacity="0.95"
            />
          </g>

          {/* Right eye */}
          <g
            style={{
              transformOrigin: "30.2px 24.5px",
              transform: `scaleY(${eyeScaleY})`,
              transition: "transform 75ms ease-out",
            }}
          >
            <ellipse cx="30.2" cy="24.5" rx="2.75" ry="3.2" className="bot-living-eye" />
            <circle
              cx={30.2 + pupilDx * 0.55 - 0.75}
              cy={24.5 + pupilDy * 0.55 - 1.05}
              r="0.95"
              fill="#ffffff"
              opacity="0.95"
            />
          </g>

          {/* Mood-driven mouth */}
          {mood === "alert" ? (
            <circle cx="24" cy="30.2" r="1.65" className="bot-living-mouth-fill" />
          ) : mood === "working" ? (
            <path
              d="M21.8 29.8 Q24 31.3 26.2 29.8"
              fill="none"
              strokeWidth="1.5"
              strokeLinecap="round"
              className="bot-living-mouth"
            />
          ) : (
            <path
              d={hovered ? "M21.2 29.3 Q24 32.1 26.8 29.3" : "M22 29.8 Q24 31.4 26 29.8"}
              fill="none"
              strokeWidth="1.45"
              strokeLinecap="round"
              className="bot-living-mouth"
            />
          )}
        </g>

        {/* Working sparkles */}
        {mood === "working" && (
          <>
            <circle cx="9.5" cy="11.5" r="1.35" className="bot-living-spark bot-living-spark-a" />
            <circle cx="38.5" cy="10.2" r="1.15" className="bot-living-spark bot-living-spark-b" />
          </>
        )}
      </g>
    </svg>
  );
}
