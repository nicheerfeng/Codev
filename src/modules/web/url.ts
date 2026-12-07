import { openExternalUrl } from "@/lib/external-link";
import { invoke } from "@tauri-apps/api/core";

const RECENT_URLS_KEY = "codev.web.recentUrls.v1";
const MAX_RECENT_URLS = 8;

/** 在应用内独立顶层 WebView 窗口中打开网页，失败时回退外部浏览器。 */
export async function openStandaloneWebWindow(url: string): Promise<void> {
  const normalized = normalizeWebUrl(url);
  if (!normalized) return;
  try {
    await invoke("web_open_standalone_window", { url: normalized });
  } catch (error) {
    console.warn("[Codev] standalone web window unavailable, falling back:", error);
    await openExternalUrl(normalized);
  }
}

/**
 * 规范化用户输入的网页地址，自动补全 http/https 协议并拒绝不安全协议。
 * 本地地址（localhost、127.0.0.1、0.0.0.0、内网 IPv4、无点主机名或显式端口）默认补 http://，其余域名默认补 https://。
 */
export function normalizeWebUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let candidate = trimmed;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate)) {
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(candidate)) {
      // 显式写出了 localhost:3000 或 127.0.0.1:8000 等 host:port，而非 javascript: 等协议。
      if (/^(?:javascript|data|vbscript|file|about|blob):/i.test(candidate)) {
        return null;
      }
      candidate = `http://${candidate}`;
    } else {
      const hostPart = candidate.split("/")[0]?.toLowerCase() ?? "";
      const isLocal =
        hostPart === "localhost" ||
        hostPart.startsWith("localhost:") ||
        hostPart.startsWith("127.") ||
        hostPart.startsWith("0.0.0.0") ||
        hostPart.startsWith("10.") ||
        hostPart.startsWith("192.168.") ||
        /^172\.(?:1[6-9]|2\d|3[01])\./.test(hostPart) ||
        hostPart.startsWith("[::1]") ||
        (!hostPart.includes(".") && hostPart.length > 0);
      candidate = `${isLocal ? "http" : "https"}://${candidate}`;
    }
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/** 从 URL 提取简短可读的标签标题（如 `127.0.0.1:3000` 或 `docs.example.com/guide`）。 */
export function webTabTitle(url: string): string {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname.replace(/\/+$/, "");
    return path && path !== "/" ? `${parsed.host}${path}` : parsed.host;
  } catch {
    return url;
  }
}

/** 从 URL 提取主机与端口用于切换浮层或辅助展示。 */
export function webHostLabel(url: string): string | null {
  try {
    return new URL(url).host || null;
  } catch {
    return null;
  }
}

/** 读取最近打开的网页 URL 列表。 */
export function loadRecentWebUrls(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_URLS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is string =>
        typeof item === "string" && normalizeWebUrl(item) !== null,
    );
  } catch {
    return [];
  }
}

/** 记录一条最近打开的 URL（去重并置顶，最多保留 8 条）。 */
export function rememberRecentWebUrl(url: string): string[] {
  const normalized = normalizeWebUrl(url);
  if (!normalized) return loadRecentWebUrls();
  const next = [
    normalized,
    ...loadRecentWebUrls().filter((item) => item !== normalized),
  ].slice(0, MAX_RECENT_URLS);
  try {
    localStorage.setItem(RECENT_URLS_KEY, JSON.stringify(next));
  } catch {
    // 忽略受限存储异常。
  }
  return next;
}
