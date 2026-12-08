import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { EditorPaneHandle } from "@/modules/editor/EditorPane";
import { formatPreviewBytes, selectedLineIndexes } from "@/modules/editor/lib/textLinePreview";
import {
  findLiteralMatches,
  type TextSearchOptions,
  type TextSearchStatus,
} from "@/modules/editor/lib/textSearch";
import { openInDefaultApp } from "@/modules/reader/defaultApp";
import { bindFileScroll } from "@/modules/reader/fileScroll";
import { currentWorkspaceEnv } from "@/modules/workspace";
import { useVirtualizer } from "@tanstack/react-virtual";
import { invoke } from "@tauri-apps/api/core";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import type { ClipboardEvent, ReactNode } from "react";
import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  collectMissingParquetPages,
  estimateParquetColumnWidths,
  getCachedParquetRow,
  PARQUET_PAGE_SIZE,
  PARQUET_SEARCH_MAX_MATCHES,
  type ParquetMetadata,
  type ParquetRowDetail,
  type ParquetRowPreview,
  type ParquetSearchMatch,
  type ParquetSearchResult,
  type ParquetWindow,
  storeParquetPage,
} from "./parquetModel";

type Props = {
  path: string;
  onDirtyChange?: (dirty: boolean) => void;
};

type MetaState =
  | { kind: "loading" }
  | { kind: "ready"; data: ParquetMetadata }
  | { kind: "error"; message: string };

type ViewMode = "table" | "json";

const ROW_HEIGHT = 24;
const ROW_GUTTER_WIDTH = 64;

/** 渲染字面量高亮片段，保持正文可选择复制。 */
function renderHighlightedText(
  content: string,
  query: string,
  options: TextSearchOptions,
  isActiveCell: boolean,
): ReactNode {
  if (!query || !content) return content;
  const starts = findLiteralMatches(content, query, options);
  if (starts.length === 0) return content;
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (let index = 0; index < starts.length; index += 1) {
    const from = starts[index];
    const to = from + query.length;
    if (from > cursor) parts.push(content.slice(cursor, from));
    parts.push(
      <span
        key={`${from}:${index}`}
        className={isActiveCell ? "codev-search-active" : "codev-search-match"}
      >
        {content.slice(from, to)}
      </span>,
    );
    cursor = to;
  }
  if (cursor < content.length) parts.push(content.slice(cursor));
  return parts;
}

export const ParquetPreview = memo(
  forwardRef<EditorPaneHandle, Props>(function ParquetPreview(
    { path, onDirtyChange },
    ref,
  ) {
    const rootRef = useRef<HTMLDivElement>(null);
    const scrollRef = useRef<HTMLDivElement>(null);
    const [reloadKey, setReloadKey] = useState(0);
    const [metaState, setMetaState] = useState<MetaState>({ kind: "loading" });
    const [viewMode, setViewMode] = useState<ViewMode>("table");
    const [cacheRevision, setCacheRevision] = useState(0);
    const [detailOpen, setDetailOpen] = useState(false);
    const [detailLoading, setDetailLoading] = useState(false);
    const [detailData, setDetailData] = useState<ParquetRowDetail | null>(null);
    const [detailError, setDetailError] = useState("");

    const generationRef = useRef(0);
    const pagesRef = useRef<Map<number, ParquetRowPreview[]>>(new Map());
    const inFlightRef = useRef<Set<number>>(new Set());
    const columnWidthsRef = useRef<number[] | null>(null);
    const metaRef = useRef<ParquetMetadata | null>(null);

    const queryRef = useRef("");
    const optionsRef = useRef<TextSearchOptions>({ caseSensitive: false });
    const matchesRef = useRef<ParquetSearchMatch[]>([]);
    const totalMatchesRef = useRef(0);
    const truncatedRef = useRef(false);
    const currentMatchRef = useRef(-1);
    const searchBusyRef = useRef(false);
    const searchGenerationRef = useRef(0);
    const searchListenersRef = useRef<Set<(status: TextSearchStatus) => void>>(
      new Set(),
    );
    const [searchRevision, setSearchRevision] = useState(0);

    const virtualizerRef = useRef<{
      scrollToIndex: (
        index: number,
        options?: { align?: "start" | "center" | "end" | "auto" },
      ) => void;
    } | null>(null);

    useEffect(() => {
      onDirtyChange?.(false);
    }, [onDirtyChange]);

    const getSearchStatus = useCallback(
      (): TextSearchStatus => ({
        count: totalMatchesRef.current,
        index: currentMatchRef.current >= 0 ? currentMatchRef.current + 1 : 0,
        truncated: truncatedRef.current,
        busy: searchBusyRef.current,
      }),
      [],
    );

    const emitSearchStatus = useCallback(() => {
      const status = getSearchStatus();
      setSearchRevision((value) => value + 1);
      for (const listener of searchListenersRef.current) listener(status);
    }, [getSearchStatus]);

    const loadPage = useCallback(
      async (pageIndex: number) => {
        if (
          pagesRef.current.has(pageIndex) ||
          inFlightRef.current.has(pageIndex)
        ) {
          return;
        }
        const gen = generationRef.current;
        inFlightRef.current.add(pageIndex);
        try {
          const window = await invoke<ParquetWindow>("fs_read_parquet_window", {
            path,
            startRow: pageIndex * PARQUET_PAGE_SIZE,
            maxRows: PARQUET_PAGE_SIZE,
            previewChars: 240,
            workspace: currentWorkspaceEnv(),
          });
          if (gen !== generationRef.current) return;
          storeParquetPage(pagesRef.current, pageIndex, window.rows);
          if (!columnWidthsRef.current && metaRef.current) {
            columnWidthsRef.current = estimateParquetColumnWidths(
              metaRef.current.columns,
              window.rows,
            );
          }
          setCacheRevision((value) => value + 1);
        } catch {
          // 单页加载失败不打断其余页面浏览
        } finally {
          inFlightRef.current.delete(pageIndex);
        }
      },
      [path],
    );

    useEffect(() => {
      let cancelled = false;
      const gen = generationRef.current + 1;
      generationRef.current = gen;
      pagesRef.current = new Map();
      inFlightRef.current = new Set();
      columnWidthsRef.current = null;
      metaRef.current = null;
      setMetaState({ kind: "loading" });

      void invoke<ParquetMetadata>("fs_read_parquet_metadata", {
        path,
        workspace: currentWorkspaceEnv(),
      })
        .then((metadata) => {
          if (cancelled || gen !== generationRef.current) return;
          metaRef.current = metadata;
          columnWidthsRef.current = estimateParquetColumnWidths(
            metadata.columns,
            [],
          );
          setMetaState({ kind: "ready", data: metadata });
          if (metadata.totalRows > 0) {
            void loadPage(0);
          }
        })
        .catch((error) => {
          if (cancelled || gen !== generationRef.current) return;
          setMetaState({ kind: "error", message: String(error) });
        });

      return () => {
        cancelled = true;
      };
    }, [loadPage, path, reloadKey]);

    const totalRows = metaState.kind === "ready" ? metaState.data.totalRows : 0;
    const virtualizer = useVirtualizer({
      count: totalRows,
      getScrollElement: () => scrollRef.current,
      estimateSize: () => ROW_HEIGHT,
      overscan: 12,
    });
    virtualizerRef.current = virtualizer;
    const virtualItems = virtualizer.getVirtualItems();
    const firstVisible = virtualItems[0]?.index ?? 0;
    const lastVisible = virtualItems[virtualItems.length - 1]?.index ?? -1;

    useEffect(() => {
      if (metaState.kind !== "ready" || totalRows === 0 || lastVisible < 0)
        return;
      const needed = collectMissingParquetPages(
        firstVisible,
        lastVisible,
        totalRows,
        pagesRef.current,
        inFlightRef.current,
      );
      for (const page of needed.slice(0, 3)) {
        void loadPage(page);
      }
    }, [cacheRevision, firstVisible, lastVisible, loadPage, metaState.kind, totalRows]);

    const moveToMatch = useCallback(
      (index: number) => {
        const match = matchesRef.current[index];
        if (!match) return;
        currentMatchRef.current = index;
        emitSearchStatus();
        const rowZeroBased = Math.max(0, match.row - 1);
        const page = Math.floor(rowZeroBased / PARQUET_PAGE_SIZE);
        void loadPage(page).then(() => {
          if (currentMatchRef.current !== index) return;
          virtualizerRef.current?.scrollToIndex(rowZeroBased, {
            align: "center",
          });
          emitSearchStatus();
        });
      },
      [emitSearchStatus, loadPage],
    );

    const setSearchQuery = useCallback(
      (
        query: string,
        options: TextSearchOptions = { caseSensitive: false },
      ) => {
        const generation = searchGenerationRef.current + 1;
        searchGenerationRef.current = generation;
        queryRef.current = query;
        optionsRef.current = options;
        matchesRef.current = [];
        totalMatchesRef.current = 0;
        truncatedRef.current = false;
        currentMatchRef.current = -1;
        if (!query) {
          searchBusyRef.current = false;
          emitSearchStatus();
          return;
        }
        searchBusyRef.current = true;
        emitSearchStatus();
        void invoke<ParquetSearchResult>("fs_find_parquet", {
          path,
          query,
          caseSensitive: options.caseSensitive,
          maxMatches: PARQUET_SEARCH_MAX_MATCHES,
          workspace: currentWorkspaceEnv(),
        })
          .then((result) => {
            if (generation !== searchGenerationRef.current) return;
            matchesRef.current = result.matches;
            totalMatchesRef.current = result.total;
            truncatedRef.current = result.truncated;
            currentMatchRef.current = result.matches.length > 0 ? 0 : -1;
            searchBusyRef.current = false;
            if (result.matches[0]) {
              moveToMatch(0);
            }
            emitSearchStatus();
          })
          .catch(() => {
            if (generation !== searchGenerationRef.current) return;
            searchBusyRef.current = false;
            emitSearchStatus();
          });
      },
      [emitSearchStatus, moveToMatch, path],
    );

    const reload = useCallback(() => {
      setReloadKey((key) => key + 1);
      return true;
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        setQuery: setSearchQuery,
        findNext: () => {
          if (matchesRef.current.length === 0) return;
          moveToMatch(
            (currentMatchRef.current + 1) % matchesRef.current.length,
          );
        },
        findPrevious: () => {
          if (matchesRef.current.length === 0) return;
          moveToMatch(
            (currentMatchRef.current - 1 + matchesRef.current.length) %
              matchesRef.current.length,
          );
        },
        clearQuery: () => {
          searchGenerationRef.current += 1;
          queryRef.current = "";
          matchesRef.current = [];
          totalMatchesRef.current = 0;
          truncatedRef.current = false;
          currentMatchRef.current = -1;
          searchBusyRef.current = false;
          emitSearchStatus();
        },
        getSearchStatus,
        subscribeSearchStatus: (listener) => {
          searchListenersRef.current.add(listener);
          listener(getSearchStatus());
          return () => searchListenersRef.current.delete(listener);
        },
        replaceCurrent: async () => 0,
        replaceAll: async () => 0,
        focus: () => rootRef.current?.focus(),
        getSelection: () => null,
        getPath: () => path,
        save: async () => true,
        reload,
        gotoLine: (line: number) => {
          const total = metaRef.current?.totalRows ?? 0;
          if (total <= 0) return;
          const clamped = Math.max(0, Math.min(total - 1, line - 1));
          const page = Math.floor(clamped / PARQUET_PAGE_SIZE);
          void loadPage(page).then(() => {
            virtualizerRef.current?.scrollToIndex(clamped, { align: "center" });
          });
        },
        undo: () => {},
        redo: () => {},
      }),
      [
        emitSearchStatus,
        getSearchStatus,
        loadPage,
        moveToMatch,
        path,
        reload,
        setSearchQuery,
      ],
    );

    useEffect(() => {
      if (metaState.kind !== "ready" || !queryRef.current) return;
      const activeMatch = matchesRef.current[currentMatchRef.current];
      if (!activeMatch) return;
      const rowZeroBased = Math.max(0, activeMatch.row - 1);
      virtualizerRef.current?.scrollToIndex(rowZeroBased, { align: "center" });
      const frame = requestAnimationFrame(() => {
        scrollRef.current
          ?.querySelector<HTMLElement>('[data-parquet-active-cell="true"]')
          ?.scrollIntoView({ block: "nearest", inline: "center" });
      });
      return () => cancelAnimationFrame(frame);
    }, [cacheRevision, metaState.kind, searchRevision, viewMode]);

    useEffect(
      () =>
        bindFileScroll(scrollRef.current, path, {
          ready: metaState.kind === "ready",
        }),
      [metaState.kind, path],
    );

    const openRowDetail = useCallback(
      (rowIndex: number) => {
        setDetailOpen(true);
        setDetailLoading(true);
        setDetailError("");
        setDetailData(null);
        void invoke<ParquetRowDetail>("fs_read_parquet_row_detail", {
          path,
          rowIndex,
          workspace: currentWorkspaceEnv(),
        })
          .then((detail) => {
            setDetailData(detail);
            setDetailLoading(false);
          })
          .catch((error) => {
            setDetailError(String(error));
            setDetailLoading(false);
          });
      },
      [path],
    );

    const copySelection = (event: ClipboardEvent<HTMLDivElement>) => {
      if (metaState.kind !== "ready") return;
      const indexes = selectedLineIndexes(
        scrollRef.current,
        window.getSelection(),
      );
      if (indexes.length === 0) return;
      const hasTruncated =
        indexes.length > 1 ||
        indexes.some((index) => {
          const row = getCachedParquetRow(pagesRef.current, index);
          return (
            row?.jsonTruncated ||
            row?.cells.some((cell) => cell.truncated) === true
          );
        });
      if (!hasTruncated) return;
      event.preventDefault();
      void invoke<string>("fs_read_parquet_full_rows", {
        path,
        rowIndices: indexes,
        workspace: currentWorkspaceEnv(),
      })
        .then((text) => writeText(text))
        .catch(() => undefined);
    };

    const columns =
      metaState.kind === "ready" ? metaState.data.columns : [];
    const colWidths = useMemo(() => {
      if (columnWidthsRef.current && columnWidthsRef.current.length === columns.length) {
        return columnWidthsRef.current;
      }
      return estimateParquetColumnWidths(columns, []);
    }, [cacheRevision, columns]);
    const tableTotalWidth = useMemo(
      () =>
        ROW_GUTTER_WIDTH +
        colWidths.reduce((sum, width) => sum + width, 0),
      [colWidths],
    );

    const activeMatch =
      currentMatchRef.current >= 0
        ? matchesRef.current[currentMatchRef.current]
        : undefined;
    const activeQuery = queryRef.current;
    const activeOptions = optionsRef.current;
    // cacheRevision used during render to pull freshly populated sparse pages cleanly
    void cacheRevision;

    return (
      <div
        ref={rootRef}
        className="flex h-full min-h-0 flex-col bg-background outline-none"
        tabIndex={-1}
      >
        {metaState.kind === "loading" && (
          <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
            正在读取 Parquet 元数据…
          </div>
        )}
        {metaState.kind === "error" && (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
            <div className="text-xs text-destructive">
              Parquet 预览失败：{metaState.message}
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void openInDefaultApp(path)}
            >
              用默认应用打开
            </Button>
          </div>
        )}
        {metaState.kind === "ready" && (
          <>
            <div className="flex h-8 shrink-0 items-center gap-3 border-b border-border/60 px-2 text-[11px] text-muted-foreground">
              {activeMatch ? (
                <span className="rounded-sm bg-primary/10 px-1.5 py-0.5 font-medium text-primary">
                  当前命中：第 {activeMatch.row.toLocaleString()} 行 ·{" "}
                  {activeMatch.colName || `第 ${activeMatch.column} 列`}
                </span>
              ) : null}
              <div className="ml-auto flex items-center gap-2.5">
                <span className="tabular-nums">
                  {metaState.data.totalRows.toLocaleString()} 行 ·{" "}
                  {metaState.data.columns.length} 列 ·{" "}
                  {formatPreviewBytes(metaState.data.totalBytes)}
                </span>
                <div className="inline-flex items-center rounded border border-border/70 bg-muted/40 p-0.5">
                  <button
                    type="button"
                    onClick={() => setViewMode("table")}
                    className={`rounded-xs px-1.5 py-0.5 text-[10px] leading-none transition-colors ${
                      viewMode === "table"
                        ? "bg-background font-medium text-foreground shadow-2xs"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    表格
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode("json")}
                    className={`rounded-xs px-1.5 py-0.5 text-[10px] leading-none transition-colors ${
                      viewMode === "json"
                        ? "bg-background font-medium text-foreground shadow-2xs"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    JSON
                  </button>
                </div>
              </div>
            </div>

            {metaState.data.totalRows === 0 ? (
              <div className="flex flex-1 items-center justify-center text-xs text-muted-foreground">
                空 Parquet 文件（0 行 · {columns.length} 列）
              </div>
            ) : (
              <div
                ref={scrollRef}
                className="reader-scrollbar min-h-0 flex-1 overflow-auto font-mono text-[12px] leading-6 text-foreground"
                onCopy={copySelection}
              >
                {viewMode === "table" ? (
                  <div style={{ width: tableTotalWidth, minWidth: "100%" }}>
                    <div className="sticky top-0 z-10 flex h-8 items-center border-b border-border bg-card/95 backdrop-blur-xs">
                      <div
                        className="flex h-full shrink-0 items-center justify-end border-r border-border/60 px-2 text-[10px] text-muted-foreground select-none"
                        style={{ width: ROW_GUTTER_WIDTH }}
                      >
                        #
                      </div>
                      {columns.map((col, colIndex) => (
                        <div
                          key={`${col.name}:${colIndex}`}
                          className="flex h-full shrink-0 items-center gap-1.5 border-r border-border/50 px-2.5 last:border-r-0"
                          style={{ width: colWidths[colIndex] }}
                          title={`${col.name} (${col.dataType}${col.nullable ? ", nullable" : ""})`}
                        >
                          <span className="truncate font-sans text-[11px] font-medium text-foreground">
                            {col.name}
                          </span>
                          <span className="shrink-0 font-mono text-[9.5px] text-muted-foreground/80">
                            {col.dataType}
                          </span>
                        </div>
                      ))}
                    </div>

                    <div
                      className="relative"
                      style={{ height: `${virtualizer.getTotalSize()}px` }}
                    >
                      {virtualItems.map((item) => {
                        const row = getCachedParquetRow(
                          pagesRef.current,
                          item.index,
                        );
                        const isMatchedRow =
                          activeMatch?.row === item.index + 1;
                        return (
                          <div
                            key={item.key}
                            data-line-index={item.index}
                            className={`absolute top-0 left-0 flex w-full items-center border-b border-border/35 hover:bg-muted/35 ${
                              isMatchedRow
                                ? "border-l-2 border-l-primary bg-primary/8"
                                : ""
                            }`}
                            style={{
                              height: `${item.size}px`,
                              transform: `translateY(${item.start}px)`,
                            }}
                          >
                            <button
                              type="button"
                              title="点击查看完整行记录"
                              onClick={() => openRowDetail(item.index)}
                              className="flex h-full shrink-0 items-center justify-end border-r border-border/50 px-2 text-[10.5px] tabular-nums text-muted-foreground/80 hover:bg-muted hover:text-foreground select-none"
                              style={{ width: ROW_GUTTER_WIDTH }}
                            >
                              {item.index + 1}
                            </button>
                            {row ? (
                              columns.map((_, colIndex) => {
                                const cell = row.cells[colIndex];
                                const isActiveCell =
                                  isMatchedRow &&
                                  activeMatch?.colIndex === colIndex;
                                return (
                                  <div
                                    key={colIndex}
                                    data-parquet-active-cell={
                                      isActiveCell ? "true" : undefined
                                    }
                                    onDoubleClick={() =>
                                      openRowDetail(item.index)
                                    }
                                    className={`h-full shrink-0 truncate border-r border-border/35 px-2.5 text-[12px] leading-6 select-text last:border-r-0 ${
                                      isActiveCell
                                        ? "bg-primary/15 ring-1 ring-inset ring-primary/50"
                                        : ""
                                    }`}
                                    style={{ width: colWidths[colIndex] }}
                                  >
                                    {!cell || cell.isNull ? (
                                      <span className="italic text-muted-foreground/50">
                                        null
                                      </span>
                                    ) : (
                                      <>
                                        {renderHighlightedText(
                                          cell.preview,
                                          activeQuery,
                                          activeOptions,
                                          isActiveCell,
                                        )}
                                        {cell.truncated ? (
                                          <span className="text-muted-foreground">
                                            …
                                          </span>
                                        ) : null}
                                      </>
                                    )}
                                  </div>
                                );
                              })
                            ) : (
                              <div className="px-3 text-[11px] text-muted-foreground/50">
                                正在加载第 {(item.index + 1).toLocaleString()} 行…
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <div
                    className="relative min-w-[120ch]"
                    style={{ height: `${virtualizer.getTotalSize()}px` }}
                  >
                    {virtualItems.map((item) => {
                      const row = getCachedParquetRow(
                        pagesRef.current,
                        item.index,
                      );
                      const isMatchedRow = activeMatch?.row === item.index + 1;
                      return (
                        <div
                          key={item.key}
                          data-line-index={item.index}
                          data-parquet-active-cell={
                            isMatchedRow ? "true" : undefined
                          }
                          onDoubleClick={() => openRowDetail(item.index)}
                          className={`absolute top-0 left-0 flex min-w-[120ch] items-center overflow-hidden whitespace-nowrap px-3 select-text ${
                            isMatchedRow
                              ? "border-l-2 border-primary bg-primary/10"
                              : "hover:bg-muted/30"
                          }`}
                          style={{
                            height: `${item.size}px`,
                            transform: `translateY(${item.start}px)`,
                          }}
                        >
                          <button
                            type="button"
                            title="点击查看完整行记录"
                            onClick={() => openRowDetail(item.index)}
                            className="mr-3 w-12 shrink-0 text-right text-[10.5px] tabular-nums text-muted-foreground/70 hover:text-foreground select-none"
                          >
                            {item.index + 1}
                          </button>
                          {row ? (
                            <span className="truncate">
                              {renderHighlightedText(
                                row.jsonPreview,
                                activeQuery,
                                activeOptions,
                                isMatchedRow,
                              )}
                              {row.jsonTruncated ? (
                                <span className="text-muted-foreground">…</span>
                              ) : null}
                            </span>
                          ) : (
                            <span className="text-[11px] text-muted-foreground/50">
                              正在加载…
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </>
        )}

        <Dialog open={detailOpen} onOpenChange={setDetailOpen}>
          <DialogContent className="max-w-2xl">
            <DialogHeader>
              <DialogTitle>
                行详情 · 第{" "}
                {detailData ? (detailData.rowIndex + 1).toLocaleString() : ""}{" "}
                行
              </DialogTitle>
              <DialogDescription>
                完整字段值（仅在查看详情时按行回读，不常驻列表内存）
              </DialogDescription>
            </DialogHeader>
            {detailLoading ? (
              <div className="py-8 text-center text-xs text-muted-foreground">
                正在读取完整行…
              </div>
            ) : detailError ? (
              <div className="py-4 text-xs text-destructive">{detailError}</div>
            ) : detailData ? (
              <div className="flex max-h-[65dvh] flex-col gap-3">
                <div className="reader-scrollbar max-h-64 overflow-auto rounded-md border border-border/70">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead className="sticky top-0 bg-muted/80 text-[11px] text-muted-foreground">
                      <tr>
                        <th className="border-b border-border px-2.5 py-1.5 font-medium">
                          字段
                        </th>
                        <th className="border-b border-border px-2.5 py-1.5 font-medium">
                          类型
                        </th>
                        <th className="border-b border-border px-2.5 py-1.5 font-medium">
                          值
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/50 font-mono text-[11.5px]">
                      {detailData.fields.map((field, index) => (
                        <tr key={`${field.name}:${index}`}>
                          <td className="px-2.5 py-1.5 align-top font-sans font-medium text-foreground">
                            {field.name}
                          </td>
                          <td className="px-2.5 py-1.5 align-top text-[10.5px] text-muted-foreground">
                            {field.dataType}
                          </td>
                          <td className="px-2.5 py-1.5 break-all whitespace-pre-wrap text-foreground">
                            {field.isNull ? (
                              <span className="italic text-muted-foreground/60">
                                null
                              </span>
                            ) : (
                              field.value
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-muted-foreground">
                    JSON 记录
                  </span>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => void writeText(detailData.json)}
                  >
                    复制 JSON
                  </Button>
                </div>
                <pre className="reader-scrollbar max-h-48 overflow-auto rounded-md border border-border/70 bg-muted/35 p-2.5 font-mono text-[11px] leading-relaxed text-foreground">
                  {detailData.json}
                </pre>
              </div>
            ) : null}
          </DialogContent>
        </Dialog>
      </div>
    );
  }),
);
