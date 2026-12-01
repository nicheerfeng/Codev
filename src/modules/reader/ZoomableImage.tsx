import { cn } from "@/lib/utils";
import { forwardRef, type ComponentProps, type MouseEvent } from "react";
import { openImageLightbox, updateImageLightboxSrc } from "./imageLightboxStore";
import { ImageContextMenu } from "./ImageContextMenu";

type Props = ComponentProps<"img"> & {
  node?: unknown;
  resolveFullSrc?: () => Promise<string | undefined>;
};

/** 可点开全局灯箱的图片。Streamdown 传入的 node 不落到 DOM。 */
export const ZoomableImage = forwardRef<HTMLImageElement, Props>(
  function ZoomableImage(
    { className, node: _node, resolveFullSrc, onClick, ...props },
    ref,
  ) {
    const open = (event: MouseEvent<HTMLImageElement>) => {
      onClick?.(event);
      if (event.defaultPrevented) return;
      const image = event.currentTarget;
      const src = image.currentSrc || image.src;
      if (!src) return;
      openImageLightbox(src, image.alt);
      if (resolveFullSrc) {
        void resolveFullSrc()
          .then((fullSrc) => {
            if (fullSrc) updateImageLightboxSrc(src, fullSrc);
          })
          .catch(() => {});
      }
    };
    return (
      <ImageContextMenu src={props.src ?? ""}>
      <img
        {...props}
        ref={ref}
        alt={props.alt ?? ""}
        className={cn("cursor-zoom-in", className)}
        onClick={open}
      />
      </ImageContextMenu>
    );
  },
);
