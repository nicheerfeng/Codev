import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useOpenUi } from "../renderer/OpenUiContext";
import type { OpenUiComponentRenderer } from "../renderer/OpenUiRenderer";

const VIEW_BOX_RE = /^\s*[-\d.]+(\s*[\s,]\s*[-\d.]+){3}\s*$/;

/**
 * Strip executable elements, inline event handlers, and unsafe URI schemes from SVG markup.
 */
export function sanitizeSvgMarkup(raw: string): string {
  if (!raw) return "";
  let out = raw;
  // Remove dangerous elements along with their body
  out = out.replace(
    /<\s*(script|foreignObject|iframe|object|embed|meta|link|base)\b[\s\S]*?<\s*\/\s*\1\s*>/gi,
    "",
  );
  // Remove self-closing dangerous elements
  out = out.replace(
    /<\s*(script|foreignObject|iframe|object|embed|meta|link|base)\b[^>]*\/?\s*>/gi,
    "",
  );
  // Remove inline event handler attributes (on*=)
  out = out.replace(/\s+on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  // Remove javascript:, vbscript:, or data:text/html URIs in href/xlink:href/src
  out = out.replace(
    /\s+(?:xlink:)?(?:href|src|action|formaction)\s*=\s*(?:"\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^"]*"|'\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^']*')/gi,
    "",
  );
  return out;
}

export const SvgComponent: OpenUiComponentRenderer<{
  viewBox?: string;
  markup?: string;
  label?: string;
  height?: number;
}> = ({ props }) => {
  const viewBox =
    typeof props.viewBox === "string" && props.viewBox.length < 200 && VIEW_BOX_RE.test(props.viewBox)
      ? props.viewBox
      : "0 0 240 140";
  const safeMarkup = useMemo(
    () => sanitizeSvgMarkup(typeof props.markup === "string" ? props.markup : ""),
    [props.markup],
  );
  const height =
    typeof props.height === "number" && Number.isFinite(props.height)
      ? Math.max(40, Math.min(800, props.height))
      : undefined;

  return (
    <div className="flex w-full justify-center overflow-hidden rounded-lg border border-border/60 bg-background/40 p-2">
      <svg
        viewBox={viewBox}
        style={{ width: "100%", height: height ? `${height}px` : "auto", maxHeight: "640px" }}
        preserveAspectRatio="xMidYMid meet"
        {...(props.label?.trim()
          ? { role: "img", "aria-label": props.label.trim() }
          : { "aria-hidden": true, focusable: false })}
        // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitized by sanitizeSvgMarkup
        dangerouslySetInnerHTML={{ __html: safeMarkup }}
      />
    </div>
  );
};

// Online-capable sandboxed CSP: allows HTTPS CDN scripts/styles/assets/fetch,
// while blocking plain HTTP (prevents loopback host API probing), frames, and forms.
export const CANVAS_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' https:",
  "style-src 'unsafe-inline' https:",
  "font-src https: data:",
  "img-src https: data: blob:",
  "media-src https: data: blob:",
  "connect-src https:",
  "frame-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

const CANVAS_MIN_HEIGHT = 80;
const CANVAS_MAX_HEIGHT = 1600;
const CANVAS_AUTO_START = 280;

const HEIGHT_REPORTER = `<script>(function(){var last=0;function measure(){return Math.ceil(document.documentElement.getBoundingClientRect().height)}function send(){var h=measure();if(Math.abs(h-last)>1){last=h;parent.postMessage({type:"codev-genui-canvas-height",height:h},"*")}}addEventListener("message",function(e){if(e.source!==parent)return;if(e.data&&e.data.type==="codev-genui-canvas-scheme"){document.documentElement.style.colorScheme=e.data.scheme;document.documentElement.classList.toggle("dark",e.data.scheme==="dark")}});addEventListener("load",send);new ResizeObserver(send).observe(document.documentElement);send()})()</script>`;

const STAY_GUARD = `<script>addEventListener("click",function(e){var a=e.target&&e.target.closest&&e.target.closest("a[href],area[href]");if(!a)return;var h=(a.getAttribute("href")||"").trim();if(/^javascript:/i.test(h)){e.preventDefault();return;}if(h.charAt(0)==="#"){e.preventDefault();var t=document.getElementById(h.slice(1));if(t)t.scrollIntoView();return;}e.preventDefault();},true)</script>`;

const REFRESH_META_RE = /<meta\b[^>]*http-equiv\s*=\s*["']?refresh\b[^>]*>/gi;

export function buildCanvasSrcDoc(html: string, scheme: "light" | "dark"): string {
  const cleaned = html.replace(REFRESH_META_RE, "");
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CANVAS_CSP}"><meta name="viewport" content="width=device-width,initial-scale=1"><style>:root{color-scheme:${scheme}}html,body{margin:0;padding:0;background:transparent}body{font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}</style>${HEIGHT_REPORTER}${STAY_GUARD}</head><body>${cleaned}</body></html>`;
}

function useDocumentColorScheme(): "light" | "dark" {
  const read = () =>
    typeof document !== "undefined" && document.documentElement.classList.contains("dark")
      ? "dark"
      : "light";
  const [scheme, setScheme] = useState<"light" | "dark">(read);
  useEffect(() => {
    if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
    const obs = new MutationObserver(() => {
      setScheme(read());
    });
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => obs.disconnect();
  }, []);
  return scheme;
}

export const CanvasComponent: OpenUiComponentRenderer<{
  html?: string;
  height?: number;
  title?: string;
  data?: Record<string, unknown>;
}> = ({ props }) => {
  const { view } = useOpenUi();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const scheme = useDocumentColorScheme();
  const initialSchemeRef = useRef(scheme);
  const html = typeof props.html === "string" ? props.html : "";
  const fixedHeight =
    typeof props.height === "number" && Number.isFinite(props.height) && props.height > 0
      ? Math.min(CANVAS_MAX_HEIGHT, Math.max(CANVAS_MIN_HEIGHT, Math.round(props.height)))
      : null;
  const [measuredHeight, setMeasuredHeight] = useState<number | null>(null);

  // Build srcDoc via useMemo (React 19 Compiler safe; never setState in render).
  const srcDoc = useMemo(
    () => buildCanvasSrcDoc(html, initialSchemeRef.current),
    [html],
  );

  const postScheme = useCallback(() => {
    frameRef.current?.contentWindow?.postMessage(
      { type: "codev-genui-canvas-scheme", scheme },
      "*",
    );
  }, [scheme]);

  useEffect(() => {
    postScheme();
  }, [postScheme]);

  const postData = useCallback(() => {
    if (!props.data || typeof props.data !== "object" || Array.isArray(props.data)) return;
    const safeEntries = Object.entries(props.data).filter(
      ([, v]) =>
        v === null ||
        typeof v === "string" ||
        typeof v === "boolean" ||
        (typeof v === "number" && Number.isFinite(v)),
    );
    if (safeEntries.length === 0) return;
    const payload = Object.fromEntries(safeEntries);
    frameRef.current?.contentWindow?.postMessage(
      { type: "codev-genui-canvas-data", data: payload, ...payload },
      "*",
    );
  }, [props.data]);

  useEffect(() => {
    postData();
  }, [postData]);

  useEffect(() => {
    if (fixedHeight != null) return;
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frameRef.current?.contentWindow) return;
      const msg = event.data as { type?: unknown; height?: unknown };
      if (
        msg?.type === "codev-genui-canvas-height" &&
        typeof msg.height === "number" &&
        Number.isFinite(msg.height)
      ) {
        const clamped = Math.min(
          CANVAS_MAX_HEIGHT,
          Math.max(CANVAS_MIN_HEIGHT, Math.round(msg.height) + 2),
        );
        setMeasuredHeight(clamped);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [fixedHeight]);

  if (view.isStreaming) {
    return (
      <div
        className="flex w-full items-center justify-center rounded-lg border border-dashed border-border/70 bg-muted/30 px-4 py-8 text-xs text-muted-foreground"
        style={{ minHeight: fixedHeight ?? 140 }}
      >
        画布代码流式生成中，完成后自动渲染…
      </div>
    );
  }

  const resolvedHeight = fixedHeight ?? measuredHeight ?? CANVAS_AUTO_START;

  return (
    <div className="w-full overflow-hidden rounded-lg border border-border/70 bg-background/40">
      <iframe
        ref={frameRef}
        title={props.title ?? "交互画布"}
        sandbox="allow-scripts"
        srcDoc={srcDoc}
        onLoad={() => {
          postScheme();
          postData();
        }}
        className="block w-full border-0 bg-transparent"
        style={{ height: `${resolvedHeight}px` }}
      />
    </div>
  );
};
