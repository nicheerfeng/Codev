import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { openExternalUrl } from "@/lib/external-link";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import {
  Alert02Icon,
  Globe02Icon,
  LinkSquare02Icon,
  RefreshIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { normalizeWebUrl } from "./url";

export type WebProbeResult = {
  reachable: boolean;
  status?: number | null;
  finalUrl?: string | null;
  frameBlocked: boolean;
  blockReason?: string | null;
  xFrameOptions?: string | null;
  frameAncestors?: string | null;
  networkError?: string | null;
};

type Props = {
  url: string;
  onNavigate: (url: string) => void;
};

// 受控沙箱：保留 Shiny 所需的脚本、表单、同源 Cookie/WebSocket、弹窗与文件下载，
// 故意不开启 allow-top-navigation，防止外链劫持 Codev 宿主窗口跳转。
const WEB_IFRAME_SANDBOX =
  "allow-scripts allow-same-origin allow-forms allow-downloads allow-popups allow-modals allow-popups-to-escape-sandbox";

/**
 * 渲染受控网页沙箱视口，内置地址栏、刷新与外部浏览器兜底，
 * 并通过 Rust 端响应头探测识别 `X-Frame-Options` / `CSP frame-ancestors` 拦截场景。
 */
export function WebPane({ url, onNavigate }: Props) {
  const t = useT();
  const [draftUrl, setDraftUrl] = useState(url);
  const [urlError, setUrlError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [probe, setProbe] = useState<WebProbeResult | null>(null);
  const [dismissedNotice, setDismissedNotice] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setDraftUrl(url);
    setUrlError(false);
  }, [url]);

  const runProbe = useCallback((targetUrl: string, signal: { cancelled: boolean }) => {
    setLoading(true);
    setProbe(null);
    setDismissedNotice(false);

    const loadTimer = window.setTimeout(() => {
      if (!signal.cancelled) setLoading(false);
    }, 12000);

    void invoke<WebProbeResult>("web_probe_url", { url: targetUrl })
      .then((result) => {
        if (!signal.cancelled) setProbe(result);
      })
      .catch(() => {
        // 非 Tauri 环境（如纯浏览器/QA 预览）下忽略后端探测失败，直接尝试加载 iframe。
      });

    return () => {
      signal.cancelled = true;
      window.clearTimeout(loadTimer);
    };
  }, []);

  const probeSignalRef = useRef<{ cancelled: boolean } | null>(null);
  const cleanupProbeTimerRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    cleanupProbeTimerRef.current?.();
    const signal = { cancelled: false };
    probeSignalRef.current = signal;
    const cleanup = runProbe(url, signal);
    cleanupProbeTimerRef.current = cleanup;
    return () => {
      cleanup();
    };
  }, [runProbe, url]);

  const handleRefresh = useCallback(() => {
    setDraftUrl(url);
    setUrlError(false);
    setReloadKey((k) => k + 1);
    cleanupProbeTimerRef.current?.();
    const signal = { cancelled: false };
    probeSignalRef.current = signal;
    cleanupProbeTimerRef.current = runProbe(url, signal);
  }, [runProbe, url]);

  const handleSubmit = useCallback(
    (event: React.FormEvent) => {
      event.preventDefault();
      const normalized = normalizeWebUrl(draftUrl);
      if (!normalized) {
        setUrlError(true);
        return;
      }
      setUrlError(false);
      if (normalized === url) {
        handleRefresh();
      } else {
        onNavigate(normalized);
      }
    },
    [draftUrl, handleRefresh, onNavigate, url],
  );

  const showBlockedNotice = Boolean(probe?.frameBlocked && !dismissedNotice);
  const showUnreachableNotice = Boolean(
    probe && !probe.reachable && !dismissedNotice,
  );

  return (
    <div className="flex h-full w-full flex-col overflow-hidden rounded-md border border-border/60 bg-background">
      <form
        onSubmit={handleSubmit}
        className="flex h-9 shrink-0 items-center gap-1.5 border-b border-border/60 bg-card/70 px-2"
      >
        <span
          className={cn(
            "flex size-6 shrink-0 items-center justify-center rounded-md",
            probe?.frameBlocked || (probe && !probe.reachable)
              ? "text-amber-500"
              : "text-muted-foreground",
          )}
          title={probe?.blockReason ?? probe?.networkError ?? url}
        >
          <HugeiconsIcon
            icon={
              probe?.frameBlocked || (probe && !probe.reachable)
                ? Alert02Icon
                : Globe02Icon
            }
            size={14}
            strokeWidth={1.75}
            className={loading ? "animate-pulse text-sky-500" : undefined}
          />
        </span>

        <Input
          ref={inputRef}
          value={draftUrl}
          onChange={(e) => {
            setDraftUrl(e.target.value);
            if (urlError) setUrlError(false);
          }}
          onFocus={(e) => e.currentTarget.select()}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setDraftUrl(url);
              setUrlError(false);
              e.currentTarget.blur();
            }
          }}
          placeholder="http://127.0.0.1:3838"
          aria-label={t("Web URL")}
          aria-invalid={urlError || undefined}
          className={cn(
            "h-6.5 min-w-0 flex-1 rounded-md border-border/50 bg-background/70 px-2 font-mono text-xs! focus-visible:ring-1",
            urlError && "border-destructive focus-visible:ring-destructive",
          )}
        />

        {probe?.frameBlocked && dismissedNotice && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setDismissedNotice(false)}
            className="h-6.5 shrink-0 gap-1 rounded-md px-2 text-[11px] text-amber-500 hover:bg-amber-500/10 hover:text-amber-500"
            title={probe.blockReason ?? t("Blocked by X-Frame-Options")}
          >
            <HugeiconsIcon icon={Alert02Icon} size={13} strokeWidth={1.75} />
            <span>{t("Embed restricted")}</span>
          </Button>
        )}

        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={handleRefresh}
          title={t("Refresh")}
          aria-label={t("Refresh")}
          className="size-7 shrink-0 rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <HugeiconsIcon
            icon={RefreshIcon}
            size={14}
            strokeWidth={1.75}
            className={loading ? "animate-spin" : undefined}
          />
        </Button>

        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => void openExternalUrl(url)}
          title={t("Open in External Browser")}
          aria-label={t("Open in External Browser")}
          className="h-7 shrink-0 gap-1 rounded-md px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <HugeiconsIcon icon={LinkSquare02Icon} size={13} strokeWidth={1.75} />
          <span className="hidden sm:inline">
            {t("Open in External Browser")}
          </span>
        </Button>
      </form>

      <div className="relative min-h-0 flex-1 overflow-hidden bg-white">
        <iframe
          key={`${url}:${reloadKey}`}
          src={url}
          title={url}
          sandbox={WEB_IFRAME_SANDBOX}
          referrerPolicy="no-referrer-when-downgrade"
          allow="clipboard-read; clipboard-write"
          onLoad={() => setLoading(false)}
          className="h-full w-full border-0 bg-white"
        />

        {(showBlockedNotice || showUnreachableNotice) && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-background/92 p-6 backdrop-blur-sm">
            <div className="w-full max-w-md rounded-xl border border-border bg-card p-5 text-card-foreground shadow-lg">
              <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-foreground">
                <HugeiconsIcon
                  icon={Alert02Icon}
                  size={18}
                  strokeWidth={1.75}
                  className="shrink-0 text-amber-500"
                />
                <span>
                  {showBlockedNotice
                    ? t("Page refuses to be embedded")
                    : t("Unable to reach URL")}
                </span>
              </div>

              <p className="mb-3 text-xs leading-relaxed text-muted-foreground">
                {showBlockedNotice
                  ? t(
                      "The target site sent a security header blocking iframe embedding. Please open it in your external browser, or adjust X-Frame-Options / CSP frame-ancestors on the server.",
                    )
                  : t(
                      "Could not connect to the target address. If this is a local Shiny or web app, please ensure the server is running.",
                    )}
              </p>

              {(probe?.blockReason || probe?.networkError) && (
                <div className="mb-4 break-all rounded-md border border-border/60 bg-muted/50 px-2.5 py-2 font-mono text-[11px] text-foreground/85">
                  {probe.blockReason ?? probe.networkError}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-end gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setDismissedNotice(true)}
                  className="h-7 text-xs text-muted-foreground"
                >
                  {t("Dismiss")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleRefresh}
                  className="h-7 gap-1 text-xs"
                >
                  <HugeiconsIcon icon={RefreshIcon} size={13} strokeWidth={1.75} />
                  <span>{t("Retry")}</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void openExternalUrl(url)}
                  className="h-7 gap-1 text-xs"
                >
                  <HugeiconsIcon
                    icon={LinkSquare02Icon}
                    size={13}
                    strokeWidth={1.75}
                  />
                  <span>{t("Open in External Browser")}</span>
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
