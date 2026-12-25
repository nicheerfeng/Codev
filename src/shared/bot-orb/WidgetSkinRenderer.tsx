import { useEffect, useMemo, useRef } from "react";
import type { BotOrbMood } from "./types";

const STRICT_CSP =
  `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:;">`;

function wrapWidgetHtml(rawHtml: string): string {
  const baseStyle = `<style>html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent!important;}</style>`;
  if (/<head[\s>]/i.test(rawHtml)) {
    return rawHtml.replace(/<head([^>]*)>/i, `<head$1>${STRICT_CSP}${baseStyle}`);
  }
  return `<!doctype html><html><head><meta charset="utf-8">${STRICT_CSP}${baseStyle}</head><body>${rawHtml}</body></html>`;
}

/**
 * Zero-privilege sandboxed iframe renderer for L4 programmable Bot skins (`skin.html`).
 * Pushes live `{ mood, hovered, pressed, needsYouCount, pointer, theme }` via `postMessage`.
 */
export function WidgetSkinRenderer({
  htmlContent,
  mood,
  hovered,
  pressed,
  needsYouCount,
  parallax,
  size,
}: {
  htmlContent: string;
  mood: BotOrbMood;
  hovered: boolean;
  pressed: boolean;
  needsYouCount: number;
  parallax: { x: number; y: number };
  size: number;
}) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const srcDoc = useMemo(() => wrapWidgetHtml(htmlContent), [htmlContent]);

  const sendState = () => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    const theme =
      typeof document !== "undefined" && document.documentElement.classList.contains("dark")
        ? "dark"
        : "light";
    win.postMessage(
      {
        type: "codev:bot-skin-state",
        mood,
        hovered,
        pressed,
        needsYouCount,
        pointer: parallax,
        theme,
      },
      "*",
    );
  };

  useEffect(() => {
    sendState();
  });

  return (
    <iframe
      ref={iframeRef}
      title="Bot 可编程皮肤"
      sandbox="allow-scripts"
      srcDoc={srcDoc}
      onLoad={sendState}
      style={{
        width: size,
        height: size,
        border: 0,
        background: "transparent",
        pointerEvents: "none",
        display: "block",
        overflow: "hidden",
      }}
    />
  );
}
