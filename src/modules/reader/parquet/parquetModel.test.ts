import { describe, expect, it } from "vitest";
import {
  collectMissingParquetPages,
  estimateParquetColumnWidths,
  getCachedParquetRow,
  PARQUET_PAGE_SIZE,
  storeParquetPage,
  type ParquetRowPreview,
} from "./parquetModel";

function makePage(pageIndex: number, count = PARQUET_PAGE_SIZE): ParquetRowPreview[] {
  const start = pageIndex * PARQUET_PAGE_SIZE;
  return Array.from({ length: count }, (_, offset) => ({
    rowIndex: start + offset,
    cells: [
      { preview: String(start + offset), isNull: false, truncated: false },
      { preview: `val-${start + offset}`, isNull: false, truncated: false },
    ],
    jsonPreview: `{"id":${start + offset}}`,
    jsonTruncated: false,
  }));
}

describe("parquetModel", () => {
  it("computes missing pages for jumps and forward prefetch without scanning skipped regions", () => {
    const cache = new Map<number, ParquetRowPreview[]>();
    storeParquetPage(cache, 0, makePage(0));
    const inFlight = new Set<number>([100]);

    // Jumping directly to rows 5000..5040 only requests page 100 (already inFlight) and forward-prefetched 101.
    const needed = collectMissingParquetPages(5000, 5040, 10000, cache, inFlight);
    expect(needed).toEqual([101]);
  });

  it("evicts oldest cached pages beyond max limit", () => {
    const cache = new Map<number, ParquetRowPreview[]>();
    storeParquetPage(cache, 0, makePage(0), 2);
    storeParquetPage(cache, 1, makePage(1), 2);
    storeParquetPage(cache, 2, makePage(2), 2);

    expect(Array.from(cache.keys())).toEqual([1, 2]);
    expect(getCachedParquetRow(cache, 0)).toBeUndefined();
    expect(getCachedParquetRow(cache, 60)?.rowIndex).toBe(60);
  });

  it("estimates bounded column widths from schema and sample rows", () => {
    const widths = estimateParquetColumnWidths(
      [
        { name: "id", dataType: "int64", nullable: false },
        { name: "description", dataType: "string", nullable: true },
      ],
      [
        {
          rowIndex: 0,
          cells: [
            { preview: "1", isNull: false, truncated: false },
            { preview: "a".repeat(120), isNull: false, truncated: false },
          ],
          jsonPreview: "{}",
          jsonTruncated: false,
        },
      ],
    );
    expect(widths[0]).toBeGreaterThanOrEqual(112);
    expect(widths[1]).toBe(320);
  });
});
