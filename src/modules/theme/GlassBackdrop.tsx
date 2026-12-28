import type { GlassBackdropMode } from "@/modules/settings";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { getBgImage } from "./bgImageStore";
import { resolveGlassPreset } from "./glassPresets";

type GlassBackdropProps = {
  mode: GlassBackdropMode;
  presetId: string;
  imageId: string | null;
  blurPx: number;
};

type CustomMedia = {
  url: string;
  isVideo: boolean;
  isStaticImage: boolean;
};

/**
 * Sample perceived luminance of the top 36% of a static image via a tiny
 * 32x20 canvas so white chrome ink stays crisp over bright skies.
 */
function measureTopScrimAlpha(src: string): Promise<number> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      try {
        const w = 32;
        const h = 20;
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) {
          resolve(0);
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        const topRows = Math.max(1, Math.round(h * 0.36));
        const { data } = ctx.getImageData(0, 0, w, topRows);
        let sum = 0;
        const pixels = w * topRows;
        for (let i = 0; i < data.length; i += 4) {
          sum += (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
        }
        const avg = sum / pixels;
        const scrim = avg <= 0.44 ? 0 : Math.min(0.28, (avg - 0.44) * 0.6);
        resolve(Number(scrim.toFixed(3)));
      } catch {
        resolve(0);
      }
    };
    img.onerror = () => resolve(0);
    img.src = src;
  });
}

/**
 * Single wallpaper & live-media backdrop for Frosted Glass (`z-index: -1`).
 *
 * Uses real DOM `<img>` (static / GIF / APNG / animated WebP) and `<video>`
 * (MP4 / WebM) elements completely separated from the optional blur overlay
 * so Chromium/WebView2 never freezes animated decoding when blur is enabled.
 * At default `blurPx = 0`, the wallpaper renders razor-sharp with zero filter cost.
 */
export function GlassBackdrop({
  mode,
  presetId,
  imageId,
  blurPx,
}: GlassBackdropProps) {
  const preset = resolveGlassPreset(presetId);
  const [customMedia, setCustomMedia] = useState<CustomMedia | null>(null);
  const [topScrim, setTopScrim] = useState(0);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    if (mode !== "image" || !imageId) {
      setCustomMedia(null);
      return;
    }
    let alive = true;
    let createdUrl: string | null = null;
    setCustomMedia(null);
    void getBgImage(imageId)
      .then((blob) => {
        if (!alive || !blob) return;
        const url = URL.createObjectURL(blob);
        createdUrl = url;
        const mime = blob.type.toLowerCase();
        const isVideo = mime.startsWith("video/");
        const isAnimated =
          mime === "image/gif" || mime === "image/apng" || mime === "image/webp";
        setCustomMedia({
          url,
          isVideo,
          isStaticImage: !isVideo && !isAnimated,
        });
      })
      .catch(() => {
        if (alive) setCustomMedia(null);
      });
    return () => {
      alive = false;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
        createdUrl = null;
      }
    };
  }, [mode, imageId]);

  const activeStaticSrc =
    mode === "image"
      ? customMedia?.isStaticImage
        ? customMedia.url
        : null
      : preset.imageUrl;

  useEffect(() => {
    if (!activeStaticSrc) {
      setTopScrim(0);
      return;
    }
    let alive = true;
    void measureTopScrimAlpha(activeStaticSrc).then((alpha) => {
      if (alive) setTopScrim(alpha);
    });
    return () => {
      alive = false;
    };
  }, [activeStaticSrc]);

  useEffect(() => {
    if (!customMedia?.isVideo) return;
    const syncPlayback = () => {
      const video = videoRef.current;
      if (!video) return;
      if (document.hidden) {
        video.pause();
      } else {
        void video.play().catch(() => {});
      }
    };
    syncPlayback();
    document.addEventListener("visibilitychange", syncPlayback);
    return () => document.removeEventListener("visibilitychange", syncPlayback);
  }, [customMedia]);

  if (typeof document === "undefined") return null;

  const showCustomVideo = mode === "image" && customMedia?.isVideo;
  const activeImgSrc =
    mode === "image" && customMedia && !customMedia.isVideo
      ? customMedia.url
      : preset.imageUrl;

  return createPortal(
    <div
      aria-hidden
      data-glass-backdrop-layer=""
      style={{
        position: "fixed",
        inset: 0,
        zIndex: -1,
        overflow: "hidden",
        pointerEvents: "none",
        backgroundColor: "#0b1018",
      }}
    >
      {showCustomVideo ? (
        <video
          ref={videoRef}
          src={customMedia.url}
          autoPlay
          loop
          muted
          playsInline
          preload="auto"
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            objectFit: "cover",
            pointerEvents: "none",
          }}
        />
      ) : (
        <img
          src={activeImgSrc}
          alt=""
          aria-hidden
          decoding="async"
          draggable={false}
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            objectFit: "cover",
            pointerEvents: "none",
            userSelect: "none",
          }}
        />
      )}

      {/* Isolated blur layer so animated GIF/WebP/video decoding never stalls inside a filter(). */}
      {blurPx > 0 && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            backdropFilter: `blur(${blurPx}px) saturate(120%)`,
            WebkitBackdropFilter: `blur(${blurPx}px) saturate(120%)`,
            pointerEvents: "none",
          }}
        />
      )}

      {topScrim > 0 && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            background: `linear-gradient(180deg, rgb(8 10 16 / ${Math.round(topScrim * 100)}%) 0%, rgb(8 10 16 / ${Math.round(topScrim * 35)}%) 28%, transparent 56%)`,
            pointerEvents: "none",
          }}
        />
      )}
    </div>,
    document.body,
  );
}
