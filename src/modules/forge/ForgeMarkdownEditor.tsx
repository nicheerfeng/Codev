import { cn } from "@/lib/utils";
import {
  type ForgeTarget,
  isImagePath,
  prepareAgentImageFromFile,
  readPathImage,
} from "@/shared/host-rpc";
import { currentWorkspaceEnv } from "@/modules/workspace";
import ImageAdd01Icon from "@hugeicons/core-free-icons/ImageAdd01Icon";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useId,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { useForgeStore } from "./store";

type ForgeMarkdownEditorProps = {
  value: string;
  onChange: (next: string) => void;
  forgeTarget: ForgeTarget | null;
  placeholder?: string;
  disabled?: boolean;
  compact?: boolean;
  minHeight?: number;
  maxAutoHeight?: number;
  submitOnEnter?: boolean;
  onSubmitShortcut?: () => void;
  onUploadingChange?: (uploading: boolean) => void;
  actionSlot?: ReactNode;
  className?: string;
  textareaClassName?: string;
};

function clamp(num: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, num));
}

function insertMarkdownSnippet(
  current: string,
  snippet: string,
  start?: number,
  end?: number,
): { next: string; cursor: number } {
  const safeStart = clamp(start ?? current.length, 0, current.length);
  const safeEnd = clamp(end ?? safeStart, safeStart, current.length);
  const before = current.slice(0, safeStart);
  const after = current.slice(safeEnd);
  const needLeadingNewline = before.length > 0 && !before.endsWith("\n");
  const needTrailingNewline = after.length > 0 && !after.startsWith("\n");
  const prefix = needLeadingNewline ? "\n" : "";
  const suffix = needTrailingNewline ? "\n" : "";
  const inserted = `${prefix}${snippet}${suffix}`;
  return {
    next: `${before}${inserted}${after}`,
    cursor: before.length + inserted.length,
  };
}

/** 支持自适应高度、拖拽调高、剪贴板粘贴/本地选图/拖入图片自动上传图床的 Markdown 输入器。 */
export function ForgeMarkdownEditor({
  value,
  onChange,
  forgeTarget,
  placeholder,
  disabled = false,
  compact = false,
  minHeight = compact ? 60 : 104,
  maxAutoHeight = Number.POSITIVE_INFINITY,
  submitOnEnter = false,
  onSubmitShortcut,
  onUploadingChange,
  actionSlot,
  className,
  textareaClassName,
}: ForgeMarkdownEditorProps) {
  const uploadForgeImage = useForgeStore((s) => s.uploadForgeImage);
  const dropId = useId();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const valueRef = useRef(value);
  valueRef.current = value;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const [uploadingCount, setUploadingCount] = useState(0);
  const [dropHover, setDropHover] = useState(false);
  const [manualHeight, setManualHeight] = useState<number | null>(null);

  const uploading = uploadingCount > 0;

  useEffect(() => {
    onUploadingChange?.(uploading);
  }, [uploading, onUploadingChange]);

  // Auto-grow height when typing/pasting while respecting manual drag resize
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const resize = () => {
      if (compact && (manualHeight !== null || !value)) {
        el.style.height = `${manualHeight ?? minHeight}px`;
        return;
      }
      el.style.height = "auto";
      const limit = (el.closest(".forge-inbox")?.clientHeight || window.innerHeight) * 0.4;
      el.style.height = `${clamp(el.scrollHeight, minHeight, Math.max(minHeight, Math.min(maxAutoHeight, limit)))}px`;
    };
    resize();
    if (!compact || !el.parentElement) return;
    let width = el.parentElement.clientWidth;
    const observer = new ResizeObserver(() => {
      const next = el.parentElement?.clientWidth ?? width;
      if (width !== next) { width = next; resize(); }
    });
    observer.observe(el.parentElement);
    return () => observer.disconnect();
  }, [value, minHeight, maxAutoHeight, manualHeight, compact]);

  const uploadImages = useCallback(
    async (items: Array<{ data: string; mimeType: string }>) => {
      if (items.length === 0) return;
      if (!forgeTarget) {
        toast.info("请先选择一个 GitHub 仓库后再上传图片");
        return;
      }
      setUploadingCount((c) => c + items.length);
      try {
        for (const item of items) {
          try {
            const uploaded = await uploadForgeImage(
              forgeTarget,
              item.data,
              item.mimeType,
            );
            const el = textareaRef.current;
            const start =
              el && document.activeElement === el
                ? el.selectionStart
                : undefined;
            const end =
              el && document.activeElement === el ? el.selectionEnd : undefined;
            const { next, cursor } = insertMarkdownSnippet(
              valueRef.current,
              `![image](${uploaded.url})`,
              start,
              end,
            );
            valueRef.current = next;
            onChangeRef.current(next);
            requestAnimationFrame(() => {
              const target = textareaRef.current;
              if (!target) return;
              target.focus();
              target.setSelectionRange(cursor, cursor);
            });
            if (uploaded.usedFallbackRepo) {
              toast.info(
                `当前仓库无写入权限，图片已自动上传至图床仓库 ${uploaded.repoFullName}`,
              );
            }
          } catch (err) {
            toast.error(err instanceof Error ? err.message : String(err));
          } finally {
            setUploadingCount((c) => Math.max(0, c - 1));
          }
        }
      } finally {
        // uploadingCount already decremented per image
      }
    },
    [forgeTarget, uploadForgeImage],
  );

  const handleFiles = useCallback(
    async (files: File[]) => {
      const images = files.filter(
        (f) => f.type.startsWith("image/") || isImagePath(f.name),
      );
      if (images.length === 0) return;
      const prepared: Array<{ data: string; mimeType: string }> = [];
      for (const file of images) {
        try {
          const safeFile =
            file.type && file.type.startsWith("image/")
              ? file
              : new File([file], file.name || "image.png", {
                  type: "image/png",
                });
          const img = await prepareAgentImageFromFile(safeFile);
          prepared.push({ data: img.data, mimeType: img.mimeType });
        } catch (err) {
          toast.error(err instanceof Error ? err.message : String(err));
        }
      }
      await uploadImages(prepared);
    },
    [uploadImages],
  );

  const handleDroppedPaths = useCallback(
    async (paths: string[]) => {
      const imagePaths = paths.map((p) => p.trim()).filter(isImagePath);
      if (imagePaths.length === 0) {
        if (paths.length > 0) {
          toast.info("请拖入图片文件（支持 PNG / JPEG / WebP / GIF 等）");
        }
        return;
      }
      const prepared: Array<{ data: string; mimeType: string }> = [];
      for (const path of imagePaths) {
        try {
          const img = await readPathImage(path, currentWorkspaceEnv());
          prepared.push({ data: img.data, mimeType: img.mimeType });
        } catch (err) {
          toast.error(err instanceof Error ? err.message : String(err));
        }
      }
      await uploadImages(prepared);
    },
    [uploadImages],
  );

  // Listen to Tauri native file drop when pointer lands over this editor
  useEffect(() => {
    if (disabled) return;
    let disposed = false;
    let stop: (() => void) | null = null;
    const resolveTarget = (x: number, y: number): boolean => {
      const ratio =
        x > window.innerWidth || y > window.innerHeight
          ? window.devicePixelRatio || 1
          : 1;
      const hit = document
        .elementFromPoint(x / ratio, y / ratio)
        ?.closest<HTMLElement>("[data-forge-image-drop]");
      return hit?.dataset.forgeImageDrop === dropId;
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
          const matched = resolveTarget(payload.position.x, payload.position.y);
          if (payload.type === "drop") {
            setDropHover(false);
            if (matched) void handleDroppedPaths(payload.paths);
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
        // Browser / Vitest environments without Tauri webview API
      });

    return () => {
      disposed = true;
      stop?.();
      setDropHover(false);
    };
  }, [disabled, dropId, handleDroppedPaths]);

  const handlePaste = useCallback(
    (e: ClipboardEvent<HTMLTextAreaElement>) => {
      if (disabled) return;
      const files: File[] = [];
      if (e.clipboardData?.files?.length) {
        for (const f of Array.from(e.clipboardData.files)) {
          if (f.type.startsWith("image/") || isImagePath(f.name)) files.push(f);
        }
      }
      if (files.length === 0 && e.clipboardData?.items?.length) {
        for (const item of Array.from(e.clipboardData.items)) {
          if (item.kind === "file" && item.type.startsWith("image/")) {
            const f = item.getAsFile();
            if (f) files.push(f);
          }
        }
      }
      if (files.length === 0) return;
      e.preventDefault();
      void handleFiles(files);
    },
    [disabled, handleFiles],
  );

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!onSubmitShortcut) return;
    if (submitOnEnter) {
      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
        e.preventDefault();
        onSubmitShortcut();
      }
    } else if (!e.nativeEvent.isComposing && (e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      onSubmitShortcut();
    }
  };

  // Pointer-capture top resize handle for compact bottom reply bar (drags upward to expand)
  const startTopDragResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startY = e.clientY;
    const baseHeight =
      textareaRef.current?.getBoundingClientRect().height ?? minHeight;
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    const onMove = (moveEvt: PointerEvent) => {
      const delta = startY - moveEvt.clientY;
      setManualHeight(clamp(Math.round(baseHeight + delta), minHeight, 320));
    };
    const onEnd = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
  };

  const hiddenFileInput = (
    <input
      ref={fileInputRef}
      type="file"
      accept="image/*"
      multiple
      className="hidden"
      onChange={(e) => {
        const picked = e.target.files ? Array.from(e.target.files) : [];
        e.target.value = "";
        if (picked.length > 0) void handleFiles(picked);
      }}
    />
  );

  if (compact) {
    return (
      <div
        data-forge-image-drop={dropId}
        className={cn(
          "relative shrink-0 border-t border-border/60 bg-card/80 px-2 py-1.5 transition-colors",
          dropHover && "bg-primary/10 ring-1 ring-inset ring-primary/50",
          className,
        )}
      >
        <div
          aria-hidden="true"
          title="向上拖拽调整输入框高度（双击重置）"
          onPointerDown={startTopDragResize}
          onDoubleClick={() => setManualHeight(null)}
          className="group absolute inset-x-0 -top-1 flex h-2 cursor-ns-resize items-center justify-center"
        >
          <span className="h-0.5 w-8 rounded-full bg-border/60 transition-colors group-hover:bg-primary/70" />
        </div>
        {hiddenFileInput}
          <div
          data-glass-input=""
          className="relative flex min-w-0 flex-1 items-end rounded border border-border/70 bg-background/70 focus-within:border-primary/60"
        >
            <textarea
              ref={textareaRef}
              value={value}
              onChange={(e) => onChange(e.target.value)}
              onPaste={handlePaste}
              onKeyDown={handleKeyDown}
              disabled={disabled}
              rows={2}
              style={{ minHeight: `${minHeight}px` }}
              placeholder={
                placeholder ?? "回复评论…"
              }
              className={cn(
                "reader-scrollbar w-full resize-none overflow-y-auto bg-transparent pl-9 pr-16 py-1.5 text-[14px] leading-[22px] outline-none disabled:opacity-50",
                textareaClassName,
              )}
            />
            <button
              type="button"
              disabled={disabled || !forgeTarget || uploading}
              onClick={() => fileInputRef.current?.click()}
              title={
                uploading
                  ? "正在上传图片…"
                  : "上传图片（也可 Ctrl+V 粘贴或拖入图片）"
              }
              className="absolute bottom-1 left-1 shrink-0 rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
            >
              <HugeiconsIcon
                icon={uploading ? Refresh01Icon : ImageAdd01Icon}
                size={13}
                className={uploading ? "animate-spin text-primary" : ""}
              />
            </button>
            <div className="absolute bottom-1 right-1">{actionSlot}</div>
          </div>
      </div>
    );
  }

  return (
    <div
      data-glass-input=""
      data-forge-image-drop={dropId}
      className={cn(
        "rounded border border-border/70 bg-background/60 transition-colors focus-within:border-primary/60",
        dropHover && "border-primary/70 bg-primary/5 ring-1 ring-primary/40",
        className,
      )}
    >
      {hiddenFileInput}
      <textarea
        ref={textareaRef}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onPaste={handlePaste}
        onKeyDown={handleKeyDown}
        disabled={disabled}
        style={{ minHeight: `${minHeight}px` }}
        placeholder={placeholder}
        className={cn(
          "reader-scrollbar block w-full resize-y overflow-y-auto bg-transparent p-2 text-[14px] leading-[22px] outline-none disabled:opacity-50",
          textareaClassName,
        )}
      />
      <div className="flex items-center justify-between gap-2 border-t border-border/40 px-2 py-1 text-[10px] text-muted-foreground">
        <button
          type="button"
          disabled={disabled || !forgeTarget || uploading}
          onClick={() => fileInputRef.current?.click()}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-muted hover:text-foreground disabled:opacity-40"
          title="选择图片上传到仓库独立附件分支 codev-assets"
        >
          <HugeiconsIcon
            icon={uploading ? Refresh01Icon : ImageAdd01Icon}
            size={12}
            className={uploading ? "animate-spin text-primary" : ""}
          />
          <span>{uploading ? "上传图片中…" : "插入图片"}</span>
        </button>
      </div>
    </div>
  );
}
