import { useEffect, useSyncExternalStore } from "react";

type IconPack = {
  resolveFileIconUrl: (name: string) => string;
  resolveFolderIconUrl: (
    name: string,
    expanded: boolean,
    tint?: string,
  ) => string;
};

let pack: IconPack | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

const DEFAULT_FILE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path fill="none" stroke="#9399b2" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.2" d="M3.5 2.5h5.5l3.5 3.5v7.5a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1"/></svg>';
const DEFAULT_FILE_URL = `data:image/svg+xml;utf8,${encodeURIComponent(DEFAULT_FILE_SVG)}`;

function fallbackFolderUrl(expanded: boolean, tint = "#89b4fa"): string {
  const d = expanded
    ? "M2.5 4.5a1 1 0 0 1 1-1h3l1.5 1.5h4.5a1 1 0 0 1 1 1v1H4l-1.5 5.5v-8Zm.5 8 1.5-5h9l-1.5 5H3Z"
    : "M2.5 4.5a1 1 0 0 1 1-1h3l1.5 1.5h4.5a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-7.5Z";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path fill="none" stroke="${tint}" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.2" d="${d}"/></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function snapshot(): boolean {
  return pack !== null;
}

export function preloadFileIcons(): Promise<void> {
  if (pack) return Promise.resolve();
  if (!loading) {
    loading = import("./iconPack")
      .then((mod) => {
        pack = mod;
        for (const listener of listeners) listener();
      })
      .catch((error) => {
        loading = null;
        console.warn("加载文件图标库失败:", error);
      });
  }
  return loading;
}

/** Triggers background loading of the icon pack and re-renders once ready. */
export function useFileIconsReady(): boolean {
  const ready = useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(() => {
    if (!ready) void preloadFileIcons();
  }, [ready]);
  return ready;
}

/**
 * Resolves a file icon URL. Pass the `ready` flag returned by `useFileIconsReady()`
 * inside React components so React Compiler invalidates its memo cache once the
 * lazy icon pack finishes loading.
 */
export function fileIconUrl(name: string, _ready?: boolean): string {
  if (!pack) {
    void preloadFileIcons();
    return DEFAULT_FILE_URL;
  }
  return pack.resolveFileIconUrl(name);
}

/**
 * Resolves a folder icon URL. Pass the `ready` flag returned by `useFileIconsReady()`
 * inside React components so React Compiler invalidates its memo cache once the
 * lazy icon pack finishes loading.
 */
export function folderIconUrl(
  name: string,
  expanded: boolean,
  tint?: string,
  _ready?: boolean,
): string {
  if (!pack) {
    void preloadFileIcons();
    return fallbackFolderUrl(expanded, tint);
  }
  return pack.resolveFolderIconUrl(name, expanded, tint);
}

/** Reactive file icon hook safe under React Compiler auto-memoization. */
export function useFileIconUrl(name: string): string {
  const ready = useFileIconsReady();
  return fileIconUrl(name, ready);
}

/** Reactive folder icon hook safe under React Compiler auto-memoization. */
export function useFolderIconUrl(
  name: string,
  expanded: boolean,
  tint?: string,
): string {
  const ready = useFileIconsReady();
  return folderIconUrl(name, expanded, tint, ready);
}
