import { WebAgentControl } from "@/modules/agent";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { openExternalUrl } from "@/lib/external-link";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import Alert02Icon from "@hugeicons/core-free-icons/Alert02Icon";
import ArrowLeft01Icon from "@hugeicons/core-free-icons/ArrowLeft01Icon";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon";
import Globe02Icon from "@hugeicons/core-free-icons/Globe02Icon";
import LinkSquare02Icon from "@hugeicons/core-free-icons/LinkSquare02Icon";
import RefreshIcon from "@hugeicons/core-free-icons/RefreshIcon";
import { webProbeUrl } from "@/shared/ipc";
import { HugeiconsIcon } from "@hugeicons/react";
import { listen } from "@tauri-apps/api/event";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import {
  type ChildWebviewBounds,
  historyChildWebview,
  isTauriWebRuntime,
  measureElementInWindow,
  navigateChildWebview,
  reloadChildWebview,
  syncChildWebview,
} from "./childWebview";
import { normalizeWebUrl } from "@/shared/web-url";
import { useWebOverlayBlocked } from "./useWebOverlayBlocked";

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
  tabId: number;
  url: string;
  active?: boolean;
  onNavigate: (url: string) => void;
};

type WebChildNavigatedEvent = {
  tabId: number;
  url: string;
};

type WebChildLoadEvent = {
  tabId: number;
  url: string;
  state: "started" | "finished";
};

type WebFrameNavFailedEvent = {
  url: string;
  errorStatus: number;
};

// 浏览器/QA 非桌面回退模式下的受控沙箱。
const WEB_IFRAME_SANDBOX =
  "allow-scripts allow-same-origin allow-forms allow-downloads allow-popups allow-modals allow-popups-to-escape-sandbox";

const WEB_IFRAME_ALLOW =
  "clipboard-read; clipboard-write; publickey-credentials-get *; publickey-credentials-create *";

function boundsEqual(
  a: ChildWebviewBounds | null,
  b: ChildWebviewBounds | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.x === b.x &&
    a.y === b.y &&
    a.width === b.width &&
    a.height === b.height
  );
}

/**
 * 渲染主视口网页接入容器：
 * - 在 Tauri 桌面环境中，将下方内容区域绑定为主窗口内的原生子 WebView（顶级第一方上下文），
 *   彻底支持 Cookie、`SameSite=Lax`、本地存储与 OAuth 跳转，并配合浮层互斥避让避免遮挡 Codev 菜单弹窗。
 * - 在纯浏览器 / QA 预览环境下，优雅回退至可控 `<iframe>`。
 */
export function WebPane({ tabId, url, active = true, onNavigate }: Props) {
  const t = useT();
  const nativeChildMode = isTauriWebRuntime();
  const [draftUrl, setDraftUrl] = useState(url);
  const [urlError, setUrlError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [probe, setProbe] = useState<WebProbeResult | null>(null);
  const [dismissedNotice, setDismissedNotice] = useState(false);
  const [forceVisible, setForceVisible] = useState(false);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [syncNonce, setSyncNonce] = useState(0);
  const [blockedJump, setBlockedJump] = useState<{
    url: string;
    reason: string;
  } | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const lastChildUrlRef = useRef(url);
  const observedLoad = useRef(false);
  const lastSyncRef = useRef<{
    bounds: ChildWebviewBounds | null;
    visible: boolean;
  } | null>(null);
  const loadingTimeoutRef = useRef<number | null>(null);

  const overlayBlocked = useWebOverlayBlocked(
    viewportRef,
    nativeChildMode && active,
  );
  useEffect(() => {
    if (!overlayBlocked || !active) {
      setForceVisible(false);
    }
  }, [active, overlayBlocked]);
  const effectivelyVisible =
    nativeChildMode && active && (!overlayBlocked || forceVisible);

  const armLoadingTimeout = useCallback(() => {
    if (loadingTimeoutRef.current !== null) {
      window.clearTimeout(loadingTimeoutRef.current);
    }
    loadingTimeoutRef.current = window.setTimeout(() => {
      loadingTimeoutRef.current = null;
      setLoading(false);
    }, 12000);
  }, []);

  useEffect(() => {
    return () => {
      if (loadingTimeoutRef.current !== null) {
        window.clearTimeout(loadingTimeoutRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (document.activeElement !== inputRef.current) {
      setDraftUrl(url);
    }
    setUrlError(false);
    setBlockedJump(null);
  }, [url]);

  // 当外部代码或标签切换把 url 改成与当前子 WebView 不一致的地址时，驱动子 WebView 跳转。
  useEffect(() => {
    if (!nativeChildMode) return;
    if (url === lastChildUrlRef.current) return;
    lastChildUrlRef.current = url;
    setLoading(true);
    armLoadingTimeout();
    void navigateChildWebview(tabId, url).catch(() => {
      // 子 WebView 若尚未创建，将在下一次 syncChildWebview 创建时直接使用该 URL。
    });
  }, [armLoadingTimeout, nativeChildMode, tabId, url]);

  // 同步原生子 WebView 几何边界与显隐状态。
  useEffect(() => {
    if (!nativeChildMode) return;

    let rafId: number | null = null;
    let pendingForce = false;
    let cancelled = false;
    let unlistenRestored: (() => void) | null = null;

    const pushSync = (force = false) => {
      rafId = null;
      const shouldForce = force || pendingForce;
      pendingForce = false;
      const bounds = effectivelyVisible
        ? measureElementInWindow(viewportRef.current)
        : null;
      const canShow = effectivelyVisible && bounds !== null;
      const prev = lastSyncRef.current;
      if (
        !shouldForce &&
        prev &&
        prev.visible === canShow &&
        (!canShow || boundsEqual(prev.bounds, bounds))
      ) {
        return;
      }
      lastSyncRef.current = { bounds, visible: canShow };
      void syncChildWebview(
        tabId,
        lastChildUrlRef.current,
        bounds,
        canShow,
      ).then((load) => {
        // A background child may have finished redirecting before this pane mounted.
        if (cancelled || !canShow || observedLoad.current || !load || load.tabId !== tabId) return;
        if (load.state === "finished") {
          observedLoad.current = true;
          setLoading(false);
          setHasLoadedOnce(true);
          commitLoadedUrl(load.url);
        } else armLoadingTimeout();
      }).catch((error) => {
        console.warn("[Codev] failed to sync child webview:", error);
      });
    };

    const scheduleSync = (force = false) => {
      if (force) pendingForce = true;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => pushSync(pendingForce));
    };

    pushSync(true);

    const el = viewportRef.current;
    const ro = el ? new ResizeObserver(() => scheduleSync()) : null;
    if (el && ro) ro.observe(el);

    const onLayoutSync = () => scheduleSync(false);
    // 窗口切屏 / Alt+Tab 切回或从最小化恢复后必须绕过 lastSyncRef 缓存强制同步一次，
    // 防止 Rust 侧最小化 hide() 或主 WebView 重排导致原生子 WebView 停留在隐藏态。
    const onRestoreSync = () => {
      if (!document.hidden) scheduleSync(true);
    };
    window.addEventListener("resize", onLayoutSync);
    window.addEventListener("scroll", onLayoutSync, true);
    window.addEventListener("focus", onRestoreSync);
    document.addEventListener("visibilitychange", onRestoreSync);

    void listen("codev:main-window-restored", () => {
      if (!cancelled) scheduleSync(true);
    })
      .then((unlisten) => {
        if (cancelled) unlisten();
        else unlistenRestored = unlisten;
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      ro?.disconnect();
      unlistenRestored?.();
      window.removeEventListener("resize", onLayoutSync);
      window.removeEventListener("scroll", onLayoutSync, true);
      window.removeEventListener("focus", onRestoreSync);
      document.removeEventListener("visibilitychange", onRestoreSync);
    };
  }, [effectivelyVisible, nativeChildMode, syncNonce, tabId]);

  // 组件卸载时（比如切换 dockSide 导致重建）仅隐藏，真实关闭由 App 层统一清理。
  useEffect(() => {
    if (!nativeChildMode) return;
    return () => {
      lastSyncRef.current = null;
      void syncChildWebview(
        tabId,
        lastChildUrlRef.current,
        null,
        false,
      ).catch(() => {});
    };
  }, [nativeChildMode, tabId]);

  const commitLoadedUrl = useEffectEvent((nextUrl: string) => {
    lastChildUrlRef.current = nextUrl;
    if (document.activeElement !== inputRef.current) {
      setDraftUrl(nextUrl);
    }
    if (nextUrl !== url) onNavigate(nextUrl);
  });

  // 监听原生子 WebView 导航与加载事件，双向同步地址栏与加载指示灯。
  useEffect(() => {
    if (!nativeChildMode) return;
    let cancelled = false;
    const unlisteners: Array<() => void> = [];

    const setupListeners = async () => {
      const unlistenNav = await listen<WebChildNavigatedEvent>(
        "codev:web-child-navigated",
        (event) => {
          if (cancelled || event.payload?.tabId !== tabId) return;
          const nextUrl = event.payload.url;
          if (!nextUrl) return;
          if (document.activeElement !== inputRef.current) {
            setDraftUrl(nextUrl);
          }
        },
      );
      if (cancelled) {
        unlistenNav();
        return;
      }
      unlisteners.push(unlistenNav);

      const unlistenLoad = await listen<WebChildLoadEvent>(
        "codev:web-child-load",
        (event) => {
          if (cancelled || event.payload?.tabId !== tabId) return;
          const nextUrl = event.payload.url;
          observedLoad.current = true;
          if (event.payload.state === "started") {
            setLoading(true);
            armLoadingTimeout();
            if (nextUrl && document.activeElement !== inputRef.current) {
              setDraftUrl(nextUrl);
            }
            return;
          }
          if (loadingTimeoutRef.current !== null) {
            window.clearTimeout(loadingTimeoutRef.current);
            loadingTimeoutRef.current = null;
          }
          setLoading(false);
          setHasLoadedOnce(true);
          if (nextUrl) commitLoadedUrl(nextUrl);
        },
      );
      if (cancelled) {
        unlistenLoad();
        return;
      }
      unlisteners.push(unlistenLoad);
      if (!observedLoad.current) setSyncNonce(n => n + 1);
    };

    void setupListeners().catch(() => {});

    return () => {
      cancelled = true;
      for (const unlisten of unlisteners) unlisten();
    };
  }, [armLoadingTimeout, nativeChildMode, tabId]);

  // 非 Tauri 环境的 iframe 探测与二次跳转失败提示保留，保证浏览器 QA 预览正常。
  const runProbe = useCallback(
    (targetUrl: string, signal: { cancelled: boolean }) => {
      setLoading(true);
      setProbe(null);
      setDismissedNotice(false);

      const loadTimer = window.setTimeout(() => {
        if (!signal.cancelled) setLoading(false);
      }, 12000);

      void webProbeUrl<WebProbeResult>(targetUrl)
        .then((result) => {
          if (!signal.cancelled) setProbe(result);
        })
        .catch(() => {
          // 非 Tauri 环境下忽略。
        });

      return () => {
        signal.cancelled = true;
        window.clearTimeout(loadTimer);
      };
    },
    [],
  );

  const cleanupProbeTimerRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (nativeChildMode) {
      setProbe(null);
      return;
    }
    cleanupProbeTimerRef.current?.();
    const signal = { cancelled: false };
    const cleanup = runProbe(url, signal);
    cleanupProbeTimerRef.current = cleanup;
    return () => {
      cleanup();
    };
  }, [nativeChildMode, runProbe, url]);

  useEffect(() => {
    if (nativeChildMode || !active) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;

    void listen<WebFrameNavFailedEvent>(
      "codev:web-frame-nav-failed",
      (event) => {
        const failedUrl = event.payload?.url;
        if (!failedUrl || cancelled) return;
        void webProbeUrl<WebProbeResult>(failedUrl)
          .then((result) => {
            if (cancelled || !result.frameBlocked) return;
            setBlockedJump({
              url: failedUrl,
              reason: result.blockReason ?? t("Blocked by X-Frame-Options"),
            });
          })
          .catch(() => {});
      },
    )
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [active, nativeChildMode, t]);

  const handleRefresh = useCallback(() => {
    setUrlError(false);
    setBlockedJump(null);
    if (nativeChildMode) {
      setLoading(true);
      armLoadingTimeout();
      void reloadChildWebview(tabId).catch(() => {});
      return;
    }
    setDraftUrl(url);
    setReloadKey((k) => k + 1);
    cleanupProbeTimerRef.current?.();
    const signal = { cancelled: false };
    cleanupProbeTimerRef.current = runProbe(url, signal);
  }, [armLoadingTimeout, nativeChildMode, runProbe, tabId, url]);

  const handleSubmit = useCallback(
    (event: React.FormEvent) => {
      event.preventDefault();
      const normalized = normalizeWebUrl(draftUrl);
      if (!normalized) {
        setUrlError(true);
        return;
      }
      setUrlError(false);
      if (nativeChildMode) {
        if (normalized === lastChildUrlRef.current && normalized === url) {
          handleRefresh();
        } else {
          lastChildUrlRef.current = normalized;
          setDraftUrl(normalized);
          setLoading(true);
          armLoadingTimeout();
          void navigateChildWebview(tabId, normalized).catch(() => {});
          if (normalized !== url) {
            onNavigate(normalized);
          }
        }
        return;
      }
      if (normalized === url) {
        handleRefresh();
      } else {
        onNavigate(normalized);
      }
    },
    [
      armLoadingTimeout,
      draftUrl,
      handleRefresh,
      nativeChildMode,
      onNavigate,
      tabId,
      url,
    ],
  );

  const showBlockedNotice =
    !nativeChildMode && Boolean(probe?.frameBlocked && !dismissedNotice);
  const showUnreachableNotice =
    !nativeChildMode && Boolean(probe && !probe.reachable && !dismissedNotice);

  return (
    <div className="flex h-full w-full flex-col overflow-hidden rounded-md border border-border/60 bg-background">
      <form
        onSubmit={handleSubmit}
        className="flex h-9 shrink-0 items-center gap-1 border-b border-border/60 bg-card/70 px-2"
      >
        {nativeChildMode && (
          <>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => void historyChildWebview(tabId, "back")}
              title={t("Go back")}
              aria-label={t("Go back")}
              className="size-7 shrink-0 rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <HugeiconsIcon
                icon={ArrowLeft01Icon}
                size={14}
                strokeWidth={1.75}
              />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => void historyChildWebview(tabId, "forward")}
              title={t("Go forward")}
              aria-label={t("Go forward")}
              className="size-7 shrink-0 rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <HugeiconsIcon
                icon={ArrowRight01Icon}
                size={14}
                strokeWidth={1.75}
              />
            </Button>
          </>
        )}

        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={handleRefresh}
          title={t("Refresh web page")}
          aria-label={t("Refresh web page")}
          className="size-7 shrink-0 rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <HugeiconsIcon
            icon={RefreshIcon}
            size={14}
            strokeWidth={1.75}
            className={loading ? "animate-spin text-sky-500" : undefined}
          />
        </Button>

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
          placeholder={t("https://example.com or localhost:3000")}
          title={t("Enter any local or online URL and press Enter to open")}
          aria-label={t("Web URL")}
          aria-invalid={urlError || undefined}
          className={cn(
            "mx-0.5 h-6.5 min-w-0 flex-1 rounded-md border-border/50 bg-background/70 px-2 font-mono text-xs! focus-visible:ring-1",
            urlError && "border-destructive focus-visible:ring-destructive",
          )}
        />

        {!nativeChildMode &&
          (probe?.frameBlocked || (probe && !probe.reachable)) &&
          dismissedNotice && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setDismissedNotice(false)}
              className="h-6.5 shrink-0 gap-1 rounded-md px-2 text-[11px] text-amber-500 hover:bg-amber-500/10 hover:text-amber-500"
              title={
                probe.blockReason ??
                probe.networkError ??
                (probe.frameBlocked
                  ? t("Blocked by X-Frame-Options")
                  : t("Unable to reach URL"))
              }
            >
              <HugeiconsIcon icon={Alert02Icon} size={13} strokeWidth={1.75} />
              <span>
                {probe.frameBlocked
                  ? t("Embed restricted")
                  : t("Unreachable")}
              </span>
            </Button>
          )}

        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => void openExternalUrl(url)}
          title={t(
            "Open in system browser (recommended for login & restricted sites)",
          )}
          aria-label={t("Open in External Browser")}
          className="h-7 shrink-0 gap-1 rounded-md px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <HugeiconsIcon icon={LinkSquare02Icon} size={13} strokeWidth={1.75} />
          <span className="hidden lg:inline">
            {t("Open in External Browser")}
          </span>
        </Button>
        {nativeChildMode && active && <WebAgentControl tabId={tabId} url={url} />}
      </form>

      {blockedJump && !showBlockedNotice && !showUnreachableNotice && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs text-foreground">
          <HugeiconsIcon
            icon={Alert02Icon}
            size={14}
            strokeWidth={1.75}
            className="shrink-0 text-amber-500"
          />
          <span
            className="min-w-0 flex-1 truncate"
            title={`${blockedJump.reason}\n${blockedJump.url}`}
          >
            {t("Redirected page refuses to be embedded")}{" "}
            <span className="font-mono text-[11px] text-muted-foreground">
              ({blockedJump.reason})
            </span>
          </span>
          <Button
            type="button"
            size="sm"
            onClick={() => void openExternalUrl(url)}
            className="h-6 shrink-0 gap-1 px-2 text-[11px]"
          >
            <HugeiconsIcon icon={LinkSquare02Icon} size={12} strokeWidth={1.75} />
            <span>{t("Open in External Browser")}</span>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => setBlockedJump(null)}
            title={t("Dismiss")}
            aria-label={t("Dismiss")}
            className="size-6 shrink-0 text-muted-foreground hover:text-foreground"
          >
            <HugeiconsIcon icon={Cancel01Icon} size={12} strokeWidth={1.75} />
          </Button>
        </div>
      )}

      <div
        ref={viewportRef}
        className={cn(
          "relative min-h-0 flex-1 overflow-hidden",
          nativeChildMode ? "bg-muted/20" : "bg-white",
        )}
      >
        {nativeChildMode ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-6 text-center select-none">
            <HugeiconsIcon
              icon={Globe02Icon}
              size={22}
              strokeWidth={1.5}
              className="text-muted-foreground/60"
            />
            <div className="text-xs font-medium text-foreground/80">
              {overlayBlocked
                ? t("Web view paused while menu or dialog is open")
                : hasLoadedOnce && !loading
                  ? "内嵌网页视图正在恢复显示"
                  : t("Loading embedded web view...")}
            </div>
            <div className="max-w-sm truncate font-mono text-[11px] text-muted-foreground">
              {overlayBlocked ? t("Restore automatically when closed") : url}
            </div>
            {overlayBlocked ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setForceVisible(true)}
                className="mt-1 h-7 text-xs"
              >
                {t("Force show web view")}
              </Button>
            ) : hasLoadedOnce && !loading ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setSyncNonce((n) => n + 1)}
                className="mt-1 h-7 text-xs"
              >
                恢复显示视图
              </Button>
            ) : null}
          </div>
        ) : (
          <>
            <iframe
              key={`${url}:${reloadKey}`}
              src={url}
              title={url}
              sandbox={WEB_IFRAME_SANDBOX}
              referrerPolicy="no-referrer-when-downgrade"
              allow={WEB_IFRAME_ALLOW}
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
                          "Could not connect to the target address. Please check the URL, network connection, or verify that the local web service is running.",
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
                      <HugeiconsIcon
                        icon={RefreshIcon}
                        size={13}
                        strokeWidth={1.75}
                      />
                      <span>{t("Retry")}</span>
                    </Button>
                    <Button
                      type="button"
                      variant="default"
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
          </>
        )}
      </div>
    </div>
  );
}
