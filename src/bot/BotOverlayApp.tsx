import { useEffect, useState } from "react";
import { readNullableString, STORAGE_KEYS } from "@/lib/clientStorage";
import {
  getBotOverlayData,
  hideBotOverlay,
  isTauri,
  listenTauriEvent,
  openBotFromOverlay,
  TAURI_EVENTS,
  type BotOverlayPayload,
} from "@/shared/ipc";
import "./orb.css";

const THEME_STORAGE_KEY = STORAGE_KEYS.themeFastMode;

function warnOverlayIpc(action: string) {
  return (err: unknown) => {
    console.warn(`[bot-overlay] ${action} failed:`, err);
  };
}

function syncThemeClass() {
  const t = readNullableString(THEME_STORAGE_KEY);
  const resolved =
    t === "light" || t === "dark"
      ? t
      : typeof window !== "undefined" &&
          window.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light";
  document.documentElement.classList.toggle("dark", resolved === "dark");
  document.documentElement.classList.toggle("light", resolved === "light");
}

export function BotOverlayApp() {
  const [data, setData] = useState<BotOverlayPayload | null>(null);

  useEffect(() => {
    syncThemeClass();
    const onStorage = (event: StorageEvent) => {
      if (event.key === THEME_STORAGE_KEY) syncThemeClass();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    let alive = true;
    void getBotOverlayData()
      .then((initial) => {
        if (alive && initial) setData(initial);
      })
      .catch(warnOverlayIpc("getBotOverlayData"));
    const unlisten = listenTauriEvent<BotOverlayPayload>(
      TAURI_EVENTS.botOverlayData,
      (event) => {
        if (event.payload) setData(event.payload);
      },
    );
    return () => {
      alive = false;
      void unlisten.then((fn) => fn());
    };
  }, []);

  if (!data) return null;

  const alignClass = data.placedBelow
    ? "bot-overlay-stage is-below"
    : "bot-overlay-stage is-above";

  if (data.kind === "toast") {
    return (
      <div className={alignClass}>
        <div
          role="status"
          className={`bot-float-toast-bubble is-${data.mood}`}
          onClick={() => {
            void openBotFromOverlay().catch(warnOverlayIpc("openBotFromOverlay"));
          }}
        >
          <div className="bot-float-toast-head">
            <span className="bot-float-toast-title-wrap">
              <span className={`bot-float-toast-dot is-${data.mood}`} aria-hidden="true" />
              <span className="bot-float-toast-title">{data.title}</span>
            </span>
            <button
              type="button"
              aria-label="关闭提醒"
              className="bot-float-toast-close"
              onClick={(e) => {
                e.stopPropagation();
                void hideBotOverlay().catch(warnOverlayIpc("hideBotOverlay"));
              }}
            >
              ×
            </button>
          </div>
          <div className="bot-float-toast-text">{data.text}</div>
        </div>
      </div>
    );
  }

  return (
    <div className={alignClass}>
      <div role="tooltip" data-slot="tooltip-content" className="bot-float-hover-tooltip">
        <div className="bot-float-hover-title">
          {data.title}
          {data.statusText && (
            <span className="bot-float-hover-status">{data.statusText}</span>
          )}
        </div>
        <div className="bot-float-hover-hint">{data.text}</div>
      </div>
    </div>
  );
}
