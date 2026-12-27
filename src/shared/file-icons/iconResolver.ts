import {
  FILE_CATEGORY_DATA_URL_COLOR,
  FILE_GEOMETRY,
  FOLDER_GEOMETRY,
  resolveFileIconCategory,
  type MinimalIconGeometry,
} from "./categories";

/** Neutral mid-gray fallback ink for legacy `<img>` data-URL consumers. */
const DEFAULT_NEUTRAL_INK = "#8b909a";

const urlCache = new Map<string, string>();

function geometryToDataUrl(
  key: string,
  geometry: MinimalIconGeometry,
  stroke = DEFAULT_NEUTRAL_INK,
): string {
  const cacheKey = `${key}@${stroke}`;
  const cached = urlCache.get(cacheKey);
  if (cached) return cached;
  const pathTags = geometry.paths.map((d) => `<path d="${d}"/>`).join("");
  const circleTags = (geometry.circles ?? [])
    .map((c) =>
      c.fill
        ? `<circle cx="${c.cx}" cy="${c.cy}" r="${c.r}" fill="${stroke}" stroke="none"/>`
        : `<circle cx="${c.cx}" cy="${c.cy}" r="${c.r}"/>`,
    )
    .join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" stroke="${stroke}" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">${pathTags}${circleTags}</svg>`;
  const url = `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
  urlCache.set(cacheKey, url);
  return url;
}

/** Icons are synchronous and embedded; kept as a no-op for API compatibility. */
export function preloadFileIcons(): Promise<void> {
  return Promise.resolve();
}

/** Always ready because minimal semantic icons require no async icon pack. */
export function useFileIconsReady(): boolean {
  return true;
}

/** Resolves a semantic file icon as a data URL with muted Morandi stroke. */
export function fileIconUrl(name: string, _ready?: boolean): string {
  const category = resolveFileIconCategory(name);
  return geometryToDataUrl(
    `file:${category}`,
    FILE_GEOMETRY[category],
    FILE_CATEGORY_DATA_URL_COLOR[category],
  );
}

/** Resolves a minimal folder icon (closed / open) as a data URL, honoring optional root tint. */
export function folderIconUrl(
  _name: string,
  expanded: boolean,
  tint?: string,
  _ready?: boolean,
): string {
  const state = expanded ? "open" : "closed";
  return geometryToDataUrl(
    `folder:${state}`,
    FOLDER_GEOMETRY[state],
    tint || DEFAULT_NEUTRAL_INK,
  );
}

export function useFileIconUrl(name: string): string {
  return fileIconUrl(name);
}

export function useFolderIconUrl(
  name: string,
  expanded: boolean,
  tint?: string,
): string {
  return folderIconUrl(name, expanded, tint);
}
