import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  appDbInspectOverview,
  appDbInspectSql,
  appDbInspectTable,
  type DbOverview,
  type DbRowsPage,
  type DbSqlResult,
  type DbTableSummary,
} from "@/shared/ipc";
import { writeClipboardText } from "@/shared/ui-primitives";
import CodeIcon from "@hugeicons/core-free-icons/CodeIcon";
import Copy01Icon from "@hugeicons/core-free-icons/Copy01Icon";
import Database01Icon from "@hugeicons/core-free-icons/Database01Icon";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import Search01Icon from "@hugeicons/core-free-icons/Search01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  CATEGORY_ORDER,
  formatBytes,
  getTableLabel,
  pickDefaultSortColumn,
  reorderBodyLast,
  SQL_PRESETS,
} from "./databaseMeta";
import { DatabaseSqlPanel } from "./DatabaseSqlPanel";
import { DatabaseTableGrid } from "./DatabaseTableGrid";

const PAGE_SIZE = 100;

export function DatabaseSection() {
  const [overview, setOverview] = useState<DbOverview | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(false);
  const [overviewError, setOverviewError] = useState<string | null>(null);

  const [tableFilter, setTableFilter] = useState("");
  const [showInternal, setShowInternal] = useState(false);
  const [selectedTable, setSelectedTable] = useState<string | null>(null);

  const [searchInput, setSearchInput] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [sortBy, setSortBy] = useState<string | null>(null);
  const [sortDesc, setSortDesc] = useState(false);
  const [offset, setOffset] = useState(0);

  const [page, setPage] = useState<DbRowsPage | null>(null);
  const [loadingPage, setLoadingPage] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);

  const [sqlOpen, setSqlOpen] = useState(false);
  const [sqlText, setSqlText] = useState<string>(SQL_PRESETS[0].sql);
  const [sqlResult, setSqlResult] = useState<DbSqlResult | null>(null);
  const [sqlLoading, setSqlLoading] = useState(false);
  const [sqlError, setSqlError] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    setLoadingOverview(true);
    setOverviewError(null);
    try {
      const next = await appDbInspectOverview();
      setOverview(next);
      setSelectedTable((prev) => {
        if (prev && next.tables.some((t) => t.name === prev)) return prev;
        const initial =
          next.tables.find((t) => !t.internal) ?? next.tables[0] ?? undefined;
        if (initial) {
          const defaultSort = pickDefaultSortColumn(initial);
          setSortBy(defaultSort);
          setSortDesc(defaultSort !== null);
        }
        return initial?.name ?? null;
      });
    } catch (err) {
      setOverviewError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingOverview(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const loadTable = useCallback(async () => {
    if (!selectedTable) {
      setPage(null);
      return;
    }
    setLoadingPage(true);
    setPageError(null);
    try {
      const next = await appDbInspectTable({
        table: selectedTable,
        search: appliedSearch || undefined,
        sortBy: sortBy || undefined,
        sortDesc,
        limit: PAGE_SIZE,
        offset,
      });
      setPage(next);
    } catch (err) {
      setPageError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingPage(false);
    }
  }, [selectedTable, appliedSearch, sortBy, sortDesc, offset]);

  useEffect(() => {
    void loadTable();
  }, [loadTable]);

  const runSql = useCallback(
    async (query?: string) => {
      const target = (query ?? sqlText).trim();
      if (!target) return;
      setSqlLoading(true);
      setSqlError(null);
      try {
        const res = await appDbInspectSql({ sql: target, maxRows: 200 });
        setSqlResult(res);
      } catch (err) {
        setSqlError(err instanceof Error ? err.message : String(err));
        setSqlResult(null);
      } finally {
        setSqlLoading(false);
      }
    },
    [sqlText],
  );

  const internalCount = useMemo(
    () => (overview?.tables ?? []).filter((t) => t.internal).length,
    [overview],
  );

  const groupedTables = useMemo(() => {
    const q = tableFilter.trim().toLowerCase();
    const list = (overview?.tables ?? []).filter((t) => {
      if (!showInternal && t.internal) return false;
      if (!q) return true;
      return (
        t.name.toLowerCase().includes(q) ||
        getTableLabel(t.name).toLowerCase().includes(q)
      );
    });
    const byCat = new Map<string, DbTableSummary[]>();
    for (const item of list) {
      const bucket = byCat.get(item.category) ?? [];
      bucket.push(item);
      byCat.set(item.category, bucket);
    }
    return CATEGORY_ORDER.map((cat) => ({
      ...cat,
      tables: byCat.get(cat.id) ?? [],
    })).filter((g) => g.tables.length > 0);
  }, [overview, tableFilter, showInternal]);

  const activeTableMeta = useMemo(
    () => overview?.tables.find((t) => t.name === selectedTable) ?? null,
    [overview, selectedTable],
  );

  const displayGrid = useMemo(
    () =>
      reorderBodyLast(
        page?.columns ?? activeTableMeta?.columns.map((c) => c.name) ?? [],
        activeTableMeta?.columns,
        page?.rows ?? [],
      ),
    [page, activeTableMeta],
  );

  const handleSelectTable = (name: string) => {
    setSqlOpen(false);
    if (name === selectedTable) return;
    const nextMeta = overview?.tables.find((t) => t.name === name);
    const defaultSort = pickDefaultSortColumn(nextMeta);
    setSelectedTable(name);
    setSearchInput("");
    setAppliedSearch("");
    setSortBy(defaultSort);
    setSortDesc(defaultSort !== null);
    setOffset(0);
  };

  const handleSort = (column: string) => {
    setOffset(0);
    if (sortBy === column) {
      if (!sortDesc) setSortDesc(true);
      else {
        setSortBy(null);
        setSortDesc(false);
      }
    } else {
      setSortBy(column);
      setSortDesc(false);
    }
  };

  const handleRefresh = () => {
    void loadOverview();
    if (!sqlOpen) void loadTable();
  };

  const handleCopyPath = () => {
    if (!overview?.dbPath) return;
    void writeClipboardText(overview.dbPath).then(
      () => toast.success("已复制数据库路径"),
      () => toast.error("复制失败"),
    );
  };

  const totalRows = page?.totalRows ?? 0;
  const startRow = totalRows === 0 ? 0 : offset + 1;
  const endRow = Math.min(offset + (page?.rows.length ?? 0), totalRows);
  const canPrev = offset > 0;
  const canNext = offset + PAGE_SIZE < totalRows;

  return (
    <div className="flex h-full min-h-0 flex-col gap-2.5">
      <div className="flex shrink-0 flex-nowrap items-center justify-between gap-2 rounded-md border border-border/60 bg-card/60 px-2.5 py-1.5 text-[11px]">
        <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
          <HugeiconsIcon
            icon={Database01Icon}
            size={14}
            className="shrink-0 text-muted-foreground"
          />
          <span className="shrink-0 font-mono font-medium">codev.sqlite3</span>
          <Badge
            variant="secondary"
            className="h-4 shrink-0 px-1.5 text-[11px]"
          >
            只读
          </Badge>
          {overview && (
            <>
              <span className="shrink-0 text-muted-foreground">
                {formatBytes(overview.fileSizeBytes)}
              </span>
              <span className="shrink-0 text-muted-foreground">
                v{overview.schemaVersion}
              </span>
              <button
                type="button"
                onClick={handleCopyPath}
                title={`点击复制路径: ${overview.dbPath}`}
                className="hidden min-w-0 max-w-[260px] items-center gap-1 overflow-hidden rounded px-1 py-0.5 font-mono text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground sm:inline-flex"
              >
                <span className="truncate">{overview.dbPath}</span>
                <HugeiconsIcon
                  icon={Copy01Icon}
                  size={10}
                  className="shrink-0"
                />
              </button>
            </>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            variant={sqlOpen ? "secondary" : "outline"}
            size="xs"
            className="h-6 gap-1 px-2 text-[11px]"
            onClick={() => setSqlOpen((prev) => !prev)}
          >
            <HugeiconsIcon icon={CodeIcon} size={12} />
            只读 SQL
          </Button>
          <Button
            variant="outline"
            size="xs"
            className="h-6 gap-1 px-2 text-[11px]"
            disabled={loadingOverview || loadingPage}
            onClick={handleRefresh}
          >
            <HugeiconsIcon icon={Refresh01Icon} size={12} />
            刷新
          </Button>
        </div>
      </div>

      {overviewError && (
        <div className="shrink-0 rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive select-text">
          {overviewError}
        </div>
      )}

      <div className="flex min-h-0 flex-1 gap-2.5 overflow-hidden">
        <aside className="flex w-[186px] shrink-0 flex-col gap-1.5 overflow-hidden rounded-md border border-border/60 bg-card/40 p-1.5">
          <div className="flex h-6 shrink-0 items-center gap-1.5 rounded-md border border-border/60 bg-input/50 px-2 focus-within:border-ring">
            <HugeiconsIcon
              icon={Search01Icon}
              size={12}
              className="shrink-0 text-muted-foreground"
            />
            <input
              value={tableFilter}
              onChange={(e) => setTableFilter(e.target.value)}
              placeholder="筛选数据表"
              className="min-w-0 flex-1 bg-transparent text-[11px] outline-none placeholder:text-muted-foreground select-text"
            />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto pr-0.5">
            {groupedTables.map((group) => (
              <div key={group.id} className="mb-2 last:mb-0">
                <div className="px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                  {group.label}
                </div>
                <div className="flex flex-col gap-0.5">
                  {group.tables.map((tbl) => {
                    const active = !sqlOpen && selectedTable === tbl.name;
                    const label = getTableLabel(tbl.name);
                    return (
                      <button
                        key={tbl.name}
                        type="button"
                        onClick={() => handleSelectTable(tbl.name)}
                        title={`${label} (${tbl.name})`}
                        className={`flex items-center justify-between gap-1.5 rounded px-1.5 py-1 text-left text-[11px] transition-colors ${
                          active
                            ? "bg-accent font-medium text-accent-foreground"
                            : "text-foreground/85 hover:bg-accent/50"
                        }`}
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[11px] leading-tight">
                            {label}
                          </span>
                          {label !== tbl.name && (
                            <span className="block truncate font-mono text-[9px] leading-tight text-muted-foreground">
                              {tbl.name}
                            </span>
                          )}
                        </span>
                        <span className="shrink-0 font-mono text-[9.5px] text-muted-foreground">
                          {tbl.rowCount}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
            {!loadingOverview && groupedTables.length === 0 && (
              <div className="px-2 py-4 text-center text-[11px] text-muted-foreground">
                无匹配数据表
              </div>
            )}
          </div>
          {internalCount > 0 && (
            <button
              type="button"
              onClick={() => setShowInternal((prev) => !prev)}
              className="shrink-0 rounded border border-border/50 px-2 py-1 text-center text-[11px] text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
            >
              {showInternal ? "隐藏内部表" : `显示内部表 (${internalCount})`}
            </button>
          )}
        </aside>

        <section className="flex min-w-0 flex-1 flex-col gap-2 overflow-hidden">
          {sqlOpen ? (
            <DatabaseSqlPanel
              sqlText={sqlText}
              onSqlTextChange={setSqlText}
              sqlResult={sqlResult}
              sqlLoading={sqlLoading}
              sqlError={sqlError}
              onRun={(query) => void runSql(query)}
            />
          ) : (
            <>
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
                <form
                  className="flex min-w-[180px] flex-1 items-center gap-1.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    setOffset(0);
                    setAppliedSearch(searchInput.trim());
                  }}
                >
                  <div className="flex h-6 max-w-[260px] flex-1 items-center gap-1.5 rounded-md border border-border/60 bg-input/50 px-2 focus-within:border-ring">
                    <HugeiconsIcon
                      icon={Search01Icon}
                      size={12}
                      className="shrink-0 text-muted-foreground"
                    />
                    <input
                      value={searchInput}
                      onChange={(e) => setSearchInput(e.target.value)}
                      placeholder="搜索当前表（Enter）"
                      className="min-w-0 flex-1 bg-transparent text-[11px] outline-none placeholder:text-muted-foreground select-text"
                    />
                  </div>
                  {appliedSearch && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      className="h-6 px-1.5 text-[10.5px]"
                      onClick={() => {
                        setSearchInput("");
                        setAppliedSearch("");
                        setOffset(0);
                      }}
                    >
                      清除
                    </Button>
                  )}
                  {page && page.maskedColumns.length > 0 && (
                    <Badge
                      variant="outline"
                      className="h-5 px-1.5 text-[11px] text-muted-foreground"
                    >
                      已脱敏: {page.maskedColumns.join(", ")}
                    </Badge>
                  )}
                </form>
                <div className="flex items-center gap-1.5 text-[10.5px] text-muted-foreground">
                  <span className="font-mono">
                    {loadingPage
                      ? "读取中…"
                      : totalRows === 0
                        ? "0 行"
                        : `${startRow}-${endRow} / ${totalRows}`}
                  </span>
                  <Button
                    variant="outline"
                    size="xs"
                    className="h-6 px-2 text-[10.5px]"
                    disabled={!canPrev || loadingPage}
                    onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                  >
                    上一页
                  </Button>
                  <Button
                    variant="outline"
                    size="xs"
                    className="h-6 px-2 text-[10.5px]"
                    disabled={!canNext || loadingPage}
                    onClick={() => setOffset(offset + PAGE_SIZE)}
                  >
                    下一页
                  </Button>
                </div>
              </div>
              {pageError && (
                <div className="shrink-0 rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive select-text">
                  {pageError}
                </div>
              )}
              <DatabaseTableGrid
                columns={displayGrid.columns}
                columnMeta={displayGrid.columnMeta}
                rows={displayGrid.rows}
                sortBy={sortBy}
                sortDesc={sortDesc}
                onSort={handleSort}
                emptyText={loadingPage ? "正在读取数据…" : "当前表无匹配记录"}
              />
            </>
          )}
        </section>
      </div>
    </div>
  );
}
