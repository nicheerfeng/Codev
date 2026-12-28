import { Button } from "@/components/ui/button";
import { useT } from "@/lib/i18n";
import {
  GLASS_BLUR_MAX,
  GLASS_BLUR_MIN,
  GLASS_DIM_MAX,
  GLASS_DIM_MIN,
  GLASS_IMAGE_HISTORY_MAX,
  setGlassBackdropMode,
  setGlassBlurPx,
  setGlassDimOpacity,
  setGlassImageHistory,
  setGlassImageId,
  setGlassPresetId,
  usePreferencesStore,
  type GlassBackdropMode,
} from "@/modules/settings";
import {
  deleteBgImage,
  getBgImage,
  GLASS_PRESETS,
  importGlassWallpaperFromFile,
  resolveGlassPreset,
  useTheme,
} from "@/modules/theme";
import { fsReadAssetBytes } from "@/shared/ipc";
import {
  SettingNote,
  SettingRow,
  SettingSegmentedControl,
  SettingSlider,
} from "@/shared/ui-primitives";
import { useCallback, useEffect, useRef, useState } from "react";

const MODE_OPTIONS: ReadonlyArray<{ value: GlassBackdropMode; label: string }> = [
  { value: "builtin", label: "Built-in" },
  { value: "image", label: "Custom media" },
  { value: "desktop", label: "Desktop peek" },
];

const MEDIA_EXT_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  apng: "image/apng",
  bmp: "image/bmp",
  avif: "image/avif",
  mp4: "video/mp4",
  webm: "video/webm",
};

type GalleryItem = {
  id: string;
  url: string;
  isVideo: boolean;
};

function fileNameFromPath(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  return normalized.slice(normalized.lastIndexOf("/") + 1) || filePath;
}

function mimeFromPath(filePath: string): string {
  const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
  return MEDIA_EXT_MIME[ext] ?? "";
}

/**
 * 玻璃主题背景设置：
 * - 内置风景：银河星空（默认 0px 清晰直出）
 * - 自选媒体：独立宽幅画廊网格 + Tauri 原生文件拖拽导入（静图 / GIF / WebP / MP4 / WebM）
 * - 桌面透景：持久 Windows Acrylic（失焦不灰屏，支持透出动态壁纸）
 */
export function GlassBackgroundSection() {
  const t = useT();
  const { activeTheme } = useTheme();
  const mode = usePreferencesStore((s) => s.glassBackdropMode);
  const presetId = usePreferencesStore((s) => s.glassPresetId);
  const imageId = usePreferencesStore((s) => s.glassImageId);
  const imageHistory = usePreferencesStore((s) => s.glassImageHistory);
  const blurPx = usePreferencesStore((s) => s.glassBlurPx);
  const dimOpacity = usePreferencesStore((s) => s.glassDimOpacity);

  const [gallery, setGallery] = useState<GalleryItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dropHover, setDropHover] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const sectionRef = useRef<HTMLDivElement | null>(null);
  const historyRef = useRef<string[]>(imageHistory);
  const imageIdRef = useRef<string | null>(imageId);
  historyRef.current = imageHistory;
  imageIdRef.current = imageId;

  const isFrosted = activeTheme.material === "frosted-glass";
  const activePreset = resolveGlassPreset(presetId);

  const galleryIdsKey = [
    ...(imageId ? [imageId] : []),
    ...imageHistory.filter((id) => id !== imageId),
  ]
    .slice(0, GLASS_IMAGE_HISTORY_MAX)
    .join(",");

  useEffect(() => {
    if (!isFrosted) return;
    const ids = galleryIdsKey ? galleryIdsKey.split(",") : [];
    if (ids.length === 0) {
      setGallery([]);
      return;
    }
    let alive = true;
    const created: string[] = [];
    void Promise.all(
      ids.map(async (id) => {
        try {
          const blob = await getBgImage(id);
          if (!blob) return null;
          const url = URL.createObjectURL(blob);
          created.push(url);
          return {
            id,
            url,
            isVideo: blob.type.toLowerCase().startsWith("video/"),
          } satisfies GalleryItem;
        } catch {
          return null;
        }
      }),
    ).then((items) => {
      if (!alive) {
        created.forEach((u) => URL.revokeObjectURL(u));
        return;
      }
      setGallery(items.filter((x): x is GalleryItem => x !== null));
    });
    return () => {
      alive = false;
      created.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [galleryIdsKey, isFrosted]);

  const importFiles = useCallback(async (files: File[]) => {
    if (files.length === 0) return;
    setBusy(true);
    setError(null);
    let currentHistory = [...historyRef.current];
    let currentId = imageIdRef.current;
    let importedCount = 0;
    let lastError: string | null = null;
    try {
      for (const file of files) {
        try {
          const { id } = await importGlassWallpaperFromFile(file);
          const merged = [
            id,
            ...(currentId && currentId !== id ? [currentId] : []),
            ...currentHistory.filter((x) => x !== id && x !== currentId),
          ];
          const nextHistory = merged.slice(0, GLASS_IMAGE_HISTORY_MAX);
          const evicted = merged.slice(GLASS_IMAGE_HISTORY_MAX);
          currentHistory = nextHistory;
          currentId = id;
          importedCount += 1;
          for (const oldId of evicted) {
            void deleteBgImage(oldId).catch(() => undefined);
          }
        } catch (err) {
          lastError = err instanceof Error ? err.message : String(err);
        }
      }
      if (importedCount > 0) {
        historyRef.current = currentHistory;
        imageIdRef.current = currentId;
        await setGlassImageHistory(currentHistory);
        await setGlassImageId(currentId);
        await setGlassBackdropMode("image");
      }
      if (lastError) setError(lastError);
    } finally {
      setBusy(false);
    }
  }, []);

  const handleDroppedPaths = useCallback(
    async (paths: string[]) => {
      const files: File[] = [];
      let lastError: string | null = null;
      for (const filePath of paths) {
        const mime = mimeFromPath(filePath);
        if (!mime) {
          lastError = t("Supported formats: PNG, JPG, WebP, GIF, APNG, MP4, WebM.");
          continue;
        }
        try {
          const bytes = await fsReadAssetBytes({ path: filePath });
          const buffer = new Uint8Array(bytes);
          files.push(new File([buffer], fileNameFromPath(filePath), { type: mime }));
        } catch (err) {
          lastError = err instanceof Error ? err.message : String(err);
        }
      }
      if (files.length > 0) {
        await importFiles(files);
        if (lastError) setError(lastError);
      } else if (lastError) {
        setError(lastError);
      }
    },
    [importFiles, t],
  );

  // Native Tauri v2 drag-drop listener (required because dragDropEnabled intercepts HTML5 drops).
  useEffect(() => {
    if (!isFrosted) return;
    let disposed = false;
    let stop: (() => void) | null = null;

    const hitsSection = (x: number, y: number): boolean => {
      const el = sectionRef.current;
      if (!el) return false;
      const ratio =
        x > window.innerWidth || y > window.innerHeight
          ? window.devicePixelRatio || 1
          : 1;
      const hit = document.elementFromPoint(x / ratio, y / ratio);
      return Boolean(hit && el.contains(hit));
    };

    void import("@tauri-apps/api/webview")
      .then(({ getCurrentWebview }) =>
        getCurrentWebview().onDragDropEvent(({ payload }) => {
          if (payload.type === "leave") {
            setDropHover(false);
            return;
          }
          if (
            payload.type !== "enter" &&
            payload.type !== "over" &&
            payload.type !== "drop"
          ) {
            return;
          }
          const matched = hitsSection(payload.position.x, payload.position.y);
          if (payload.type === "drop") {
            setDropHover(false);
            if (matched && payload.paths.length > 0) {
              void handleDroppedPaths(payload.paths);
            }
          } else {
            setDropHover(matched);
          }
        }),
      )
      .then((unlisten) => {
        if (disposed) unlisten();
        else stop = unlisten;
      })
      .catch(() => {
        /* Browser / Vitest environments without Tauri webview API. */
      });

    return () => {
      disposed = true;
      stop?.();
      setDropHover(false);
    };
  }, [isFrosted, handleDroppedPaths]);

  if (!isFrosted) return null;

  const pickFile = () => {
    setError(null);
    fileInputRef.current?.click();
  };

  const removeCustomImage = async (targetId: string) => {
    setError(null);
    const nextHistory = imageHistory.filter((x) => x !== targetId);
    await setGlassImageHistory(nextHistory);
    if (imageId === targetId) {
      const fallbackId = nextHistory[0] ?? null;
      await setGlassImageId(fallbackId);
      if (!fallbackId) {
        await setGlassBackdropMode("builtin");
      }
    }
    void deleteBgImage(targetId).catch(() => undefined);
  };

  const handleMode = (next: GlassBackdropMode) => {
    setError(null);
    if (next === "image" && !imageId && gallery.length === 0) {
      pickFile();
      return;
    }
    if (next === "image" && !imageId && gallery.length > 0) {
      void setGlassImageId(gallery[0].id);
    }
    void setGlassBackdropMode(next);
  };

  return (
    <div
      ref={sectionRef}
      data-glass-drop-zone=""
      className={
        dropHover
          ? "relative rounded-md bg-primary/5 ring-1 ring-primary/60 transition-colors [&>*+*]:relative [&>*+*]:before:absolute [&>*+*]:before:top-0 [&>*+*]:before:right-3.5 [&>*+*]:before:left-3.5 [&>*+*]:before:h-px [&>*+*]:before:bg-border/35 [&>*+*]:before:content-['']"
          : "relative transition-colors [&>*+*]:relative [&>*+*]:before:absolute [&>*+*]:before:top-0 [&>*+*]:before:right-3.5 [&>*+*]:before:left-3.5 [&>*+*]:before:h-px [&>*+*]:before:bg-border/35 [&>*+*]:before:content-['']"
      }
    >
      <SettingRow
        title={t("Glass background")}
        control={
          <SettingSegmentedControl
            value={mode}
            onChange={handleMode}
            options={MODE_OPTIONS.map((option) => ({
              value: option.value,
              label: t(option.label),
            }))}
          />
        }
      />

      {mode === "builtin" && (
        <SettingRow
          indented
          title={t("Built-in scenes")}
          control={
            <div className="flex flex-wrap items-center justify-end gap-2">
              {GLASS_PRESETS.map((preset) => {
                const selected = preset.id === activePreset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={selected}
                    title={t(preset.label)}
                    onClick={() => void setGlassPresetId(preset.id)}
                    className={
                      selected
                        ? "h-11 w-16 shrink-0 overflow-hidden rounded-md ring-2 ring-primary ring-offset-2 ring-offset-background"
                        : "h-11 w-16 shrink-0 overflow-hidden rounded-md opacity-85 ring-1 ring-border transition-opacity hover:opacity-100"
                    }
                  >
                    <img
                      src={preset.imageUrl}
                      alt=""
                      aria-hidden
                      className="size-full object-cover"
                    />
                  </button>
                );
              })}
            </div>
          }
        />
      )}

      {mode === "image" && (
        <div className="flex flex-col">
          <SettingRow
            indented
            title={t("Custom wallpaper")}
            info={t("PNG/JPG/WebP/GIF/APNG (≤20 MB) · MP4/WebM (≤80 MB)")}
            control={
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={busy}
                onClick={pickFile}
              >
                {busy
                  ? t("Processing…")
                  : gallery.length > 0
                    ? t("Add media")
                    : t("Choose media")}
              </Button>
            }
          />

          <div className="px-4 pb-3 pl-7">
            {gallery.length > 0 ? (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(92px,1fr))] gap-2">
                {gallery.map((item) => {
                  const selected = item.id === imageId;
                  return (
                    <div key={item.id} className="group relative">
                      <button
                        type="button"
                        aria-pressed={selected}
                        onClick={() => void setGlassImageId(item.id)}
                        className={
                          selected
                            ? "relative block aspect-video w-full overflow-hidden rounded-md ring-2 ring-primary ring-offset-2 ring-offset-background"
                            : "relative block aspect-video w-full overflow-hidden rounded-md opacity-80 ring-1 ring-border transition-opacity hover:opacity-100"
                        }
                      >
                        {item.isVideo ? (
                          <video
                            src={item.url}
                            muted
                            playsInline
                            preload="metadata"
                            className="size-full object-cover"
                          />
                        ) : (
                          <img
                            src={item.url}
                            alt=""
                            aria-hidden
                            className="size-full object-cover"
                          />
                        )}
                        {item.isVideo && (
                          <span className="absolute right-1 bottom-1 rounded bg-black/70 px-1 text-[9px] leading-tight text-white">
                            MP4
                          </span>
                        )}
                      </button>
                      <button
                        type="button"
                        aria-label={t("Remove")}
                        title={t("Remove")}
                        onClick={(e) => {
                          e.stopPropagation();
                          void removeCustomImage(item.id);
                        }}
                        className="absolute -top-1.5 -right-1.5 hidden size-4 items-center justify-center rounded-full bg-black/80 text-[10px] leading-none text-white ring-1 ring-white/25 group-hover:flex"
                      >
                        ×
                      </button>
                    </div>
                  );
                })}
              </div>
            ) : (
              <button
                type="button"
                onClick={pickFile}
                className="flex h-16 w-full items-center justify-center rounded-md border border-dashed border-border/70 text-[11px] text-muted-foreground transition-colors hover:border-foreground/40 hover:text-foreground"
              >
                {t("Drop images, GIFs, or videos here")}
              </button>
            )}
          </div>
        </div>
      )}

      {mode === "desktop" && (
        <SettingRow
          indented
          title={t("Desktop peek")}
          info={t(
            "Persistent Windows Acrylic (no gray flash on blur; white windows look grayish)",
          )}
        />
      )}

      {mode !== "desktop" && (
        <SettingRow
          indented
          title={t("Background blur")}
          control={
            <SettingSlider
              value={blurPx}
              min={GLASS_BLUR_MIN}
              max={GLASS_BLUR_MAX}
              step={1}
              formatValue={(value) => `${value}px`}
              onChange={(next) => void setGlassBlurPx(next)}
            />
          }
        />
      )}

      <SettingRow
        indented
        title={t("Dimming scrim")}
        control={
          <SettingSlider
            value={dimOpacity}
            min={GLASS_DIM_MIN}
            max={GLASS_DIM_MAX}
            step={2}
            formatValue={(value) => `${value}%`}
            onChange={(next) => void setGlassDimOpacity(next)}
          />
        }
      />

      {dropHover && (
        <div className="pointer-events-none absolute inset-1 flex items-center justify-center rounded-md bg-black/45 text-xs text-white backdrop-blur-xs">
          {t("Release to import wallpaper")}
        </div>
      )}

      {error && (
        <div className="px-3.5 pb-3">
          <SettingNote tone="destructive" role="alert">
            {error}
          </SettingNote>
        </div>
      )}

      <input
        hidden
        multiple
        ref={fileInputRef}
        type="file"
        accept="image/*,video/mp4,video/webm,.mp4,.webm,.gif,.webp,.apng"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (files.length > 0) void importFiles(files);
        }}
      />
    </div>
  );
}
