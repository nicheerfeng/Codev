import { useOverlayLock } from "@/shared/overlay-lock";
import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { lazy, Suspense, useEffect, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import {
  closeImageLightbox,
  getImageLightbox,
  subscribeImageLightbox,
} from "./imageLightboxStore";

const ImageViewport = lazy(() =>
  import("./ImageViewport").then((m) => ({ default: m.ImageViewport })),
);

function useImageLightboxState() {
  return useSyncExternalStore(
    subscribeImageLightbox,
    getImageLightbox,
    getImageLightbox,
  );
}

/** 全屏图片阅读：与主界面共用滚轮定点缩放和拖动平移。 */
export function ImageLightbox() {
  const item = useImageLightboxState();
  useOverlayLock(!!item, "image-lightbox");

  useEffect(() => {
    if (!item) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeImageLightbox();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [item]);

  if (!item) return null;

  const overlay = (
    <div
      className="fixed inset-0 z-[2147483647] bg-black/80"
      role="dialog"
      aria-modal="true"
      aria-label={item.alt || "图片预览"}
    >
      <button
        type="button"
        className="absolute top-3 right-3 z-10 inline-flex size-8 items-center justify-center rounded-full border border-black/20 bg-white/90 text-zinc-900 shadow-sm backdrop-blur-sm transition-colors hover:border-black/40 hover:bg-white dark:border-white/70 dark:bg-zinc-900/80 dark:text-white dark:hover:border-white dark:hover:bg-zinc-900"
        aria-label="关闭图片预览"
        onClick={closeImageLightbox}
      >
        <HugeiconsIcon icon={Cancel01Icon} size={16} />
      </button>
      <Suspense fallback={null}>
        <ImageViewport src={item.src} alt={item.alt} onBackgroundClick={closeImageLightbox} />
      </Suspense>
    </div>
  );
  return createPortal(overlay, document.body);
}
