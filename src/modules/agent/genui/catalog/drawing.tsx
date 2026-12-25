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
  out = out.replace(
    /<\s*(script|foreignObject|iframe|object|embed|meta|link|base)\b[\s\S]*?<\s*\/\s*\1\s*>/gi,
    "",
  );
  out = out.replace(
    /<\s*(script|foreignObject|iframe|object|embed|meta|link|base)\b[^>]*\/?\s*>/gi,
    "",
  );
  out = out.replace(/\s+on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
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
      ? Math.max(40, Math.min(600, props.height))
      : undefined;

  return (
    <div className="flex w-full justify-center overflow-hidden rounded-md border border-border/60 bg-background/40 p-2">
      <svg
        viewBox={viewBox}
        style={{ width: "100%", height: height ? `${height}px` : "auto", maxHeight: "360px" }}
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
const CANVAS_MAX_HEIGHT = 1200;
const CANVAS_AUTO_START = 220;
const MAX_CANVAS_DATA_BYTES = 512 * 1024;
const MAX_DATA_DEPTH = 16;

function sanitizeJsonValue(value: unknown, depth: number): unknown {
  if (depth > MAX_DATA_DEPTH) return null;
  if (value === null || value === undefined) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeJsonValue(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (typeof v === "function" || typeof v === "symbol" || v === undefined) continue;
      out[k] = sanitizeJsonValue(v, depth + 1);
    }
    return out;
  }
  return undefined;
}

/**
 * Recursively sanitize Canvas `data` to safe JSON-serializable values (objects, arrays,
 * strings, booleans, null, finite numbers) within a 512 KB serialized payload budget.
 */
export function sanitizeCanvasData(input: unknown): {
  data: Record<string, unknown> | null;
  truncated: boolean;
} {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { data: null, truncated: false };
  }
  const sanitized = sanitizeJsonValue(input, 0);
  if (!sanitized || typeof sanitized !== "object" || Array.isArray(sanitized)) {
    return { data: null, truncated: false };
  }
  const record = sanitized as Record<string, unknown>;
  if (Object.keys(record).length === 0) return { data: null, truncated: false };
  try {
    const json = JSON.stringify(record);
    if (json.length > MAX_CANVAS_DATA_BYTES) {
      return { data: null, truncated: true };
    }
    return { data: record, truncated: false };
  } catch {
    return { data: null, truncated: true };
  }
}

function serializeInlineJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/<\/script/gi, "<\\/script")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

const HEIGHT_AND_SYNC_REPORTER = `<script>(function(){var last=0;function measure(){return Math.ceil(document.documentElement.getBoundingClientRect().height)}function send(){var h=measure();if(Math.abs(h-last)>1){last=h;parent.postMessage({type:"codev-genui-canvas-height",height:h},"*")}}addEventListener("message",function(e){if(e.source!==parent)return;var d=e.data;if(!d)return;if(d.type==="codev-genui-canvas-scheme"){document.documentElement.style.colorScheme=d.scheme;document.documentElement.classList.toggle("dark",d.scheme==="dark")}else if(d.type==="codev-genui-canvas-data"&&d.data){window.__CODEV_DATA__=d.data}});addEventListener("load",send);new ResizeObserver(send).observe(document.documentElement);send()})()</script>`;

const ERROR_REPORTER = `<script>(function(){function report(msg){try{parent.postMessage({type:"codev-genui-canvas-error",message:String(msg||"未知画布脚本错误").slice(0,400)},"*")}catch(_){}}addEventListener("error",function(e){var loc=e.lineno?" (L"+e.lineno+(e.colno?":"+e.colno:"")+")":"";report((e.message||"Script error")+loc)});addEventListener("unhandledrejection",function(e){var r=e.reason;report("Unhandled rejection: "+(r&&r.message?r.message:String(r)))})})()</script>`;

const STAY_GUARD = `<script>addEventListener("click",function(e){var a=e.target&&e.target.closest&&e.target.closest("a[href],area[href]");if(!a)return;var h=(a.getAttribute("href")||"").trim();if(/^javascript:/i.test(h)){e.preventDefault();return;}if(h.charAt(0)==="#"){e.preventDefault();var t=document.getElementById(h.slice(1));if(t)t.scrollIntoView();return;}e.preventDefault();},true)</script>`;

const REFRESH_META_RE = /<meta\b[^>]*http-equiv\s*=\s*["']?refresh\b[^>]*>/gi;

export function buildCanvasSrcDoc(
  html: string,
  scheme: "light" | "dark",
  initialData?: Record<string, unknown> | null,
): string {
  const cleaned = html.replace(REFRESH_META_RE, "");
  const htmlClass = scheme === "dark" ? ' class="dark"' : "";
  const dataScript = initialData
    ? `<script>window.__CODEV_DATA__=${serializeInlineJson(initialData)};</script>`
    : `<script>window.__CODEV_DATA__={};</script>`;
  return `<!doctype html><html${htmlClass}><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CANVAS_CSP}"><meta name="viewport" content="width=device-width,initial-scale=1"><style>:root{color-scheme:${scheme}}html,body{margin:0;padding:0;background:transparent}body{font:12px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}</style>${dataScript}${ERROR_REPORTER}${HEIGHT_AND_SYNC_REPORTER}${STAY_GUARD}</head><body>${cleaned}</body></html>`;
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
  const html = typeof props.html === "string" ? props.html : "";
  const fixedHeight =
    typeof props.height === "number" && Number.isFinite(props.height) && props.height > 0
      ? Math.min(CANVAS_MAX_HEIGHT, Math.max(CANVAS_MIN_HEIGHT, Math.round(props.height)))
      : null;

  const { data: safeData, truncated: dataTruncated } = useMemo(
    () => sanitizeCanvasData(props.data),
    [props.data],
  );

  // Snapshot initial (html, scheme, data) so `$var` changes push via postMessage
  // without reloading the iframe. Only reload when `html` itself changes.
  const [boot, setBoot] = useState(() => ({ html, scheme, data: safeData }));
  const [measuredHeight, setMeasuredHeight] = useState<number | null>(null);
  const [canvasError, setCanvasError] = useState<string | null>(null);

  useEffect(() => {
    if (html !== boot.html) {
      setBoot({ html, scheme, data: safeData });
      setCanvasError(null);
      setMeasuredHeight(null);
    }
  }, [html, boot.html, scheme, safeData]);

  const srcDoc = useMemo(
    () => buildCanvasSrcDoc(boot.html, boot.scheme, boot.data),
    [boot],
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
    if (!safeData) return;
    frameRef.current?.contentWindow?.postMessage(
      { type: "codev-genui-canvas-data", data: safeData, ...safeData },
      "*",
    );
  }, [safeData]);

  useEffect(() => {
    postData();
  }, [postData]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frameRef.current?.contentWindow) return;
      const msg = event.data as { type?: unknown; height?: unknown; message?: unknown };
      if (
        fixedHeight == null &&
        msg?.type === "codev-genui-canvas-height" &&
        typeof msg.height === "number" &&
        Number.isFinite(msg.height)
      ) {
        const clamped = Math.min(
          CANVAS_MAX_HEIGHT,
          Math.max(CANVAS_MIN_HEIGHT, Math.round(msg.height) + 2),
        );
        setMeasuredHeight(clamped);
      } else if (msg?.type === "codev-genui-canvas-error" && typeof msg.message === "string") {
        setCanvasError(msg.message);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [fixedHeight]);

  if (view.isStreaming) {
    return (
      <div
        className="flex w-full items-center justify-center rounded-md border border-dashed border-border/70 bg-muted/30 px-3 py-5 text-[11px] text-muted-foreground"
        style={{ minHeight: fixedHeight ?? 110 }}
      >
        画布代码流式生成中，完成后自动渲染…
      </div>
    );
  }

  const resolvedHeight = fixedHeight ?? measuredHeight ?? CANVAS_AUTO_START;

  return (
    <div className="flex w-full flex-col overflow-hidden rounded-md border border-border/60 bg-background/40">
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
      {(canvasError || dataTruncated) && (
        <div
          role="alert"
          className="flex items-start justify-between gap-2 border-t border-destructive/30 bg-destructive/10 px-2.5 py-1.5 font-mono text-[10px] leading-snug text-destructive"
        >
          <span className="min-w-0 break-words">
            {canvasError
              ? `画布脚本异常：${canvasError}`
              : "画布 data 超过 512 KB 上限，已跳过注入"}
          </span>
          {canvasError && (
            <button
              type="button"
              className="shrink-0 underline opacity-80 hover:opacity-100"
              onClick={() => setCanvasError(null)}
            >
              忽略
            </button>
          )}
        </div>
      )}
    </div>
  );
};
