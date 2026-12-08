export type ParquetColumnMeta = {
  name: string;
  dataType: string;
  nullable: boolean;
};

export type ParquetMetadata = {
  totalBytes: number;
  totalRows: number;
  rowGroupCount: number;
  columns: ParquetColumnMeta[];
  compression: string;
};

export type ParquetCell = {
  preview: string;
  isNull: boolean;
  truncated: boolean;
};

export type ParquetRowPreview = {
  rowIndex: number;
  cells: ParquetCell[];
  jsonPreview: string;
  jsonTruncated: boolean;
};

export type ParquetWindow = {
  startRow: number;
  rows: ParquetRowPreview[];
  totalRows: number;
};

export type ParquetDetailField = {
  name: string;
  dataType: string;
  isNull: boolean;
  value: string;
};

export type ParquetRowDetail = {
  rowIndex: number;
  json: string;
  fields: ParquetDetailField[];
};

export type ParquetSearchMatch = {
  row: number;
  colIndex: number;
  colName: string;
  column: number;
};

export type ParquetSearchResult = {
  matches: ParquetSearchMatch[];
  total: number;
  truncated: boolean;
};

export const PARQUET_PAGE_SIZE = 50;
export const PARQUET_MAX_CACHED_PAGES = 40;
export const PARQUET_SEARCH_MAX_MATCHES = 2000;

/** 为可视区与前后预取计算需要加载的稀疏页索引，保持 O(1) 内存上限。 */
export function collectMissingParquetPages(
  firstVisibleRow: number,
  lastVisibleRow: number,
  totalRows: number,
  cachedPages: ReadonlyMap<number, ParquetRowPreview[]>,
  inFlightPages: ReadonlySet<number>,
  pageSize = PARQUET_PAGE_SIZE,
): number[] {
  if (totalRows <= 0) return [];
  const clampedFirst = Math.max(0, Math.min(firstVisibleRow, totalRows - 1));
  const clampedLast = Math.max(
    clampedFirst,
    Math.min(lastVisibleRow + 15, totalRows - 1),
  );
  const startPage = Math.floor(clampedFirst / pageSize);
  const endPage = Math.floor(clampedLast / pageSize);
  const needed: number[] = [];
  for (let page = startPage; page <= endPage; page += 1) {
    if (!cachedPages.has(page) && !inFlightPages.has(page)) {
      needed.push(page);
    }
  }
  return needed;
}

/** 将最新加载的页写入轻量 LRU 缓存，淘汰超出上限的早期页面。 */
export function storeParquetPage(
  cache: Map<number, ParquetRowPreview[]>,
  pageIndex: number,
  rows: ParquetRowPreview[],
  maxPages = PARQUET_MAX_CACHED_PAGES,
): void {
  if (cache.has(pageIndex)) {
    cache.delete(pageIndex);
  }
  cache.set(pageIndex, rows);
  while (cache.size > maxPages) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/** 按全局行号读取稀疏缓存中的行记录。 */
export function getCachedParquetRow(
  cache: ReadonlyMap<number, ParquetRowPreview[]>,
  rowIndex: number,
  pageSize = PARQUET_PAGE_SIZE,
): ParquetRowPreview | undefined {
  if (rowIndex < 0) return undefined;
  const pageIndex = Math.floor(rowIndex / pageSize);
  const rows = cache.get(pageIndex);
  if (!rows) return undefined;
  const offset = rowIndex - pageIndex * pageSize;
  const candidate = rows[offset];
  if (candidate?.rowIndex === rowIndex) return candidate;
  return rows.find((row) => row.rowIndex === rowIndex);
}

/** 仅依据字段头与首批样本估算稳定的表格列宽，避免流式加载时列宽抖动。 */
export function estimateParquetColumnWidths(
  columns: ParquetColumnMeta[],
  sampleRows: ParquetRowPreview[],
): number[] {
  return columns.map((col, colIndex) => {
    const headerChars = Math.max(col.name.length, col.dataType.length + 2);
    let maxSampleChars = 0;
    for (const row of sampleRows.slice(0, 20)) {
      const cell = row.cells[colIndex];
      if (!cell) continue;
      const len = cell.isNull ? 4 : cell.preview.length;
      if (len > maxSampleChars) maxSampleChars = len;
    }
    const chars = Math.max(headerChars, Math.min(maxSampleChars, 38));
    return Math.max(112, Math.min(320, chars * 8 + 28));
  });
}
