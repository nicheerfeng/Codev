import { invoke } from "@tauri-apps/api/core";
import type { AgentImage } from "./types";

export type PiPathAttachment = {
  kind: "file" | "dir";
  path: string;
  name: string;
};

export type PiSkill = {
  name: string;
  path: string;
  description?: string;
};

export type PiDraft = {
  text: string;
  images: AgentImage[];
  files: PiPathAttachment[];
  skills: PiSkill[];
};

export const EMPTY_DRAFT: PiDraft = {
  text: "",
  images: [],
  files: [],
  skills: [],
};

const NATIVE_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);
const CONVERTIBLE_IMAGE_MIMES = new Set([
  "image/bmp",
  "image/svg+xml",
  "image/x-icon",
  "image/vnd.microsoft.icon",
  "image/avif",
]);
const MAX_MODEL_IMAGE_BYTES = 3.5 * 1024 * 1024;
const MAX_THUMBNAIL_BASE64 = 160 * 1024;
const THUMBNAIL_MAX_EDGE = 256;

const IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "bmp",
  "svg",
  "ico",
  "avif",
]);

function makeImageId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    return Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
  }
  return `img-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function bytesToBase64(data: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < data.length; index += 8192) {
    binary += String.fromCharCode(...data.subarray(index, index + 8192));
  }
  return btoa(binary);
}

export function base64ImageSrc(base64OrUrl: string, mimeType = "image/png"): string {
  if (!base64OrUrl) return "";
  if (base64OrUrl.startsWith("data:")) return base64OrUrl;
  const sniffed = base64OrUrl.startsWith("iVBORw")
    ? "image/png"
    : base64OrUrl.startsWith("/9j/")
      ? "image/jpeg"
      : base64OrUrl.startsWith("UklGR")
        ? "image/webp"
        : base64OrUrl.startsWith("R0lGOD")
          ? "image/gif"
          : mimeType || "image/png";
  return `data:${sniffed};base64,${base64OrUrl}`;
}

async function renderCanvasDataUrl(
  bytes: Uint8Array,
  mimeType: string,
  maxEdge: number | null,
  outputMime: string,
  quality?: number,
): Promise<string | undefined> {
  if (
    typeof document === "undefined" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function" ||
    typeof Image === "undefined"
  ) {
    return undefined;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blobUrl = URL.createObjectURL(new Blob([copy], { type: mimeType }));
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("图片解码失败"));
      el.src = blobUrl;
    });
    const natW = img.naturalWidth || img.width;
    const natH = img.naturalHeight || img.height;
    if (!natW || !natH) return undefined;
    const scale = maxEdge ? Math.min(1, maxEdge / Math.max(natW, natH)) : 1;
    const width = Math.max(1, Math.round(natW * scale));
    const height = Math.max(1, Math.round(natH * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return undefined;
    ctx.drawImage(img, 0, 0, width, height);
    return canvas.toDataURL(outputMime, quality);
  } catch {
    return undefined;
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

export async function createThumbnailBase64(
  bytes: Uint8Array,
  mimeType: string,
): Promise<string | undefined> {
  for (const [outMime, q] of [
    ["image/webp", 0.82],
    ["image/jpeg", 0.82],
    ["image/png", undefined],
  ] as const) {
    const dataUrl = await renderCanvasDataUrl(
      bytes,
      mimeType,
      THUMBNAIL_MAX_EDGE,
      outMime,
      q,
    );
    const comma = dataUrl?.indexOf(",") ?? -1;
    if (dataUrl && comma > 0) {
      const b64 = dataUrl.slice(comma + 1);
      if (b64.length > 0 && b64.length <= MAX_THUMBNAIL_BASE64) {
        return b64;
      }
    }
  }
  return undefined;
}

export async function prepareAgentImageFromBytes(
  rawBytes: Uint8Array,
  rawMimeType: string,
  options?: { id?: string; uri?: string },
): Promise<AgentImage> {
  let bytes = rawBytes;
  let mimeType = rawMimeType.trim().toLowerCase();
  if (CONVERTIBLE_IMAGE_MIMES.has(mimeType)) {
    const pngDataUrl = await renderCanvasDataUrl(bytes, mimeType, null, "image/png");
    const comma = pngDataUrl?.indexOf(",") ?? -1;
    if (!pngDataUrl || comma < 0) {
      throw new Error("不支持转换该图片格式，请改用 PNG、JPEG、WebP 或 GIF");
    }
    const decoded = atob(pngDataUrl.slice(comma + 1));
    const out = new Uint8Array(decoded.length);
    for (let i = 0; i < decoded.length; i += 1) {
      out[i] = decoded.charCodeAt(i);
    }
    bytes = out;
    mimeType = "image/png";
  }
  if (!NATIVE_IMAGE_MIMES.has(mimeType) || bytes.byteLength > MAX_MODEL_IMAGE_BYTES) {
    throw new Error("请选择不超过 3.5 MiB 的 PNG、JPEG、WebP 或 GIF 图片");
  }
  const data = bytesToBase64(bytes);
  const thumbnailData =
    data.length > 128 * 1024
      ? await createThumbnailBase64(bytes, mimeType)
      : undefined;
  return {
    type: "image",
    id: options?.id ?? makeImageId(),
    data,
    mimeType,
    ...(thumbnailData ? { thumbnailData } : {}),
    ...(options?.uri ? { uri: options.uri } : {}),
  };
}

export async function prepareAgentImageFromFile(file: File): Promise<AgentImage> {
  const mime = file.type.trim().toLowerCase();
  if (
    (!NATIVE_IMAGE_MIMES.has(mime) && !CONVERTIBLE_IMAGE_MIMES.has(mime)) ||
    (NATIVE_IMAGE_MIMES.has(mime) && file.size > MAX_MODEL_IMAGE_BYTES)
  ) {
    throw new Error("请选择不超过 3.5 MiB 的 PNG、JPEG、WebP 或 GIF 图片");
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  return prepareAgentImageFromBytes(bytes, mime);
}

/** 用路径最后一段做芯片标题。 */
export function attachmentName(path: string): string {
  const normalized = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return normalized.split("/").pop() || normalized;
}

/** 图片仍走原生 images，其余扩展名一律当路径芯片。 */
export function isImagePath(path: string): boolean {
  const extension = path.split(".").pop()?.toLowerCase() ?? "";
  return IMAGE_EXTENSIONS.has(extension);
}

export type ImageWorkspaceRef =
  | { kind: "local" }
  | { kind: "wsl"; distro: string };

/** 把本地图片读成原生 image part（含轻量缩略图与原图 uri）。 */
export async function readPathImage(
  path: string,
  workspace: ImageWorkspaceRef = { kind: "local" },
): Promise<AgentImage> {
  const bytes = await invoke<number[]>("fs_read_asset_bytes", {
    path,
    workspace,
  });
  const data = new Uint8Array(bytes);
  const extension = path.split(".").pop()?.toLowerCase() ?? "png";
  const mime =
    {
      png: "image/png",
      jpg: "image/jpeg",
      jpeg: "image/jpeg",
      gif: "image/gif",
      webp: "image/webp",
      bmp: "image/bmp",
      svg: "image/svg+xml",
      ico: "image/x-icon",
      avif: "image/avif",
    }[extension] ?? "image/png";
  return prepareAgentImageFromBytes(data, mime, { uri: path });
}

/** 把绝对路径收成草稿芯片，同路径去重。 */
export function addPathAttachments(
  files: PiPathAttachment[],
  paths: Array<{ path: string; kind: "file" | "dir" }>,
): PiPathAttachment[] {
  const next = [...files];
  const seen = new Set(
    next.map((item) => item.path.replace(/\\/g, "/").toLowerCase()),
  );
  for (const item of paths) {
    const path = item.path.replace(/\\/g, "/");
    const key = path.toLowerCase();
    if (!path || seen.has(key)) continue;
    seen.add(key);
    next.push({ kind: item.kind, path, name: attachmentName(path) });
  }
  return next;
}

/** 草稿是否还能发送：有正文、图片或路径芯片即可。 */
export function draftHasPayload(
  draft:
    | {
        text: string;
        images: AgentImage[];
        files?: PiPathAttachment[];
        skills?: PiSkill[];
      }
    | undefined,
): boolean {
  return Boolean(
    draft &&
      (draft.text.trim() || draft.images.length || (draft.files?.length ?? 0)),
  );
}

const ATTACHMENT_LINE = /^- 关联(文件|目录)[ \t]+(.+?)\s*$/;

/** 发送前只追加短关联行，界面再收成路径标签。 */
export function withAttachmentPrompt(
  text: string,
  files: PiPathAttachment[] | undefined,
): string {
  const items = files ?? [];
  const trimmed = text.replace(/\s+$/u, "");
  if (!items.length) return trimmed;
  const lines = items.map((item) =>
    item.kind === "dir" ? `- 关联目录 ${item.path}` : `- 关联文件 ${item.path}`,
  );
  return trimmed ? `${trimmed}\n\n${lines.join("\n")}` : lines.join("\n");
}

/** 把用户消息拆成正文和关联路径，供气泡标签渲染。 */
export function splitUserAttachmentText(text: string): {
  body: string;
  attachments: PiPathAttachment[];
} {
  const lines = text.replace(/\s+$/u, "").split(/\r?\n/);
  const attachments: PiPathAttachment[] = [];
  while (lines.length) {
    const line = lines[lines.length - 1] ?? "";
    const match = line.match(ATTACHMENT_LINE);
    if (!match) break;
    lines.pop();
    const path = (match[2] ?? "").trim();
    if (!path) continue;
    attachments.unshift({
      kind: match[1] === "目录" ? "dir" : "file",
      path,
      name: attachmentName(path),
    });
  }
  while (lines.length && !lines[lines.length - 1]?.trim()) lines.pop();
  return { body: lines.join("\n"), attachments };
}
