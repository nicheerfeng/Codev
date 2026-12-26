import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import {
  appDbInspectOverview,
  appDbInspectTable,
  type DbOverview,
  type DbRowsPage,
  type DbTableSummary,
} from "@/shared/ipc";
import {
  SettingSegmentedControl,
  writeClipboardText,
} from "@/shared/ui-primitives";
import Copy01Icon from "@hugeicons/core-free-icons/Copy01Icon";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import Search01Icon from "@hugeicons/core-free-icons/Search01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  CATEGORY_ORDER,
  getTableLabel,
  pickDefaultSortColumn,
  reorderBodyLast,
} from "./databaseMeta";
import { DatabaseTableGrid } from "./DatabaseTableGrid";

const PAGE_SIZE = 100;

const SHORT_GROUP_LABELS: Record<string, string> = {
  agent: "Agent 与协作",
  workbench: "工作台",
  system: "系统",
  internal: "系统内部",
  other: "其他",
};

export function DatabaseSection({ title = "数据库" }: { title?: string }) {
  const [overview, setOverview] = useState<DbOverview | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(false);
  const [overviewError, setOverviewError] = useState<string | null>(null);

  const [activeGroupId, setActiveGroupId] = useState<string>("workbench");
  const [selectedTable, setSelectedTable] = useState<string | null>(null);

  const [searchInput, setSearchInput] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [sortBy, setSortBy] = useState<string | null>(null);
  const [sortDesc, setSortDesc] = useState(false);
  const [offset, setOffset] = useState(0);

  const [page, setPage] = useState<DbRowsPage | null>(null);
  const [loadingPage, setLoadingPage] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    setLoadingOverview(true);
    setOverviewError(null);
    try {
      const next = await appDbInspectOverview();
      setOverview(next);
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

  const tableGroups = useMemo(() => {
    const byCat = new Map<string, DbTableSummary[]>();
    const internal: DbTableSummary[] = [];

    for (const item of overview?.tables ?? []) {
      if (item.internal) {
        internal.push(item);
        continue;
      }
      const category = item.category === "usage" ? "agent" : item.category;
      const bucket = byCat.get(category) ?? [];
      bucket.push(item);
      byCat.set(category, bucket);
    }

    const groups = CATEGORY_ORDER.map((cat) => ({
      id: cat.id as string,
      label: SHORT_GROUP_LABELS[cat.id] ?? (cat.label as string),
      tables: byCat.get(cat.id) ?? [],
    })).filter((g) => g.tables.length > 0);

    if (internal.length > 0) {
      groups.push({
        id: "internal",
        label: SHORT_GROUP_LABELS.internal,
        tables: internal,
      });
    }

    return groups;
  }, [overview]);

  const currentGroup = useMemo(() => {
    if (tableGroups.length === 0) return null;
    return (
      tableGroups.find((group) => group.id === activeGroupId) ?? tableGroups[0]
    );
  }, [tableGroups, activeGroupId]);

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

  const handleOpenTable = (name: string) => {
    const nextMeta = overview?.tables.find((t) => t.name === name);
    const defaultSort = pickDefaultSortColumn(nextMeta);
    setSelectedTable(name);
    setSearchInput("");
    setAppliedSearch("");
    setSortBy(defaultSort);
    setSortDesc(defaultSort !== null);
    setOffset(0);
    setPageError(null);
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
    if (selectedTable) void loadTable();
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

  const tables = currentGroup?.tables ?? [];
  const isSingle = tables.length === 1;
  const totalGridRows = Math.ceil(tables.length / 2);

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2 px-0.5">
        <div className="flex items-center gap-1.5">
          <h3 className="text-[13px] font-medium text-foreground/85">{title}</h3>
          {overview?.dbPath && (
            <button
              type="button"
              onClick={handleCopyPath}
              title={`复制数据库路径 (${overview.dbPath})`}
              aria-label="复制数据库路径"
              className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground/35 transition-colors hover:text-muted-foreground/80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <HugeiconsIcon icon={Copy01Icon} size={11} />
            </button>
          )}
          <button
            type="button"
            onClick={handleRefresh}
            disabled={loadingOverview || loadingPage}
            title="刷新数据表"
            aria-label="刷新数据表"
            className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground/35 transition-colors hover:text-muted-foreground/80 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <HugeiconsIcon
              icon={Refresh01Icon}
              size={11}
              className={loadingOverview ? "animate-spin" : undefined}
            />
          </button>
        </div>

        {tableGroups.length > 1 && currentGroup && (
          <SettingSegmentedControl
            value={currentGroup.id}
            onChange={setActiveGroupId}
            options={tableGroups.map((group) => ({
              value: group.id,
              label: group.label,
            }))}
          />
        )}
      </div>

      {overviewError && (
        <div className="rounded-xl border border-destructive/35 bg-destructive/8 px-3.5 py-2.5 text-[11px] text-destructive select-text">
          {overviewError}
        </div>
      )}

      {tables.length > 0 && (
        <div
          className={cn(
            "grid overflow-hidden rounded-xl border border-border/45 bg-card/45",
            isSingle ? "grid-cols-1" : "grid-cols-1 sm:grid-cols-2",
          )}
        >
          {tables.map((table, index) => {
            const label = getTableLabel(table.name);
            const isLastMobile = index === tables.length - 1;
            const isInLastDesktopRow =
              Math.floor(index / 2) === totalGridRows - 1;
            const isLeftColumn = !isSingle && index % 2 === 0;

            return (
              <div
                key={table.name}
                role="button"
                tabIndex={0}
                onClick={() => handleOpenTable(table.name)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    handleOpenTable(table.name);
                  }
                }}
                className={cn(
                  "flex h-10 cursor-pointer items-center justify-between gap-2 px-3.5 text-left transition-colors hover:bg-accent/35 focus-visible:bg-accent/35 focus-visible:outline-none",
                  !isLastMobile && "border-b border-border/35",
                  !isSingle && isInLastDesktopRow && "sm:border-b-0",
                  !isSingle &&
                    !isInLastDesktopRow &&
                    "sm:border-b sm:border-border/35",
                  isLeftColumn && "sm:border-r sm:border-border/35",
                )}
              >
                <div className="flex min-w-0 items-baseline gap-1.5">
                  <span className="shrink-0 text-xs font-medium text-foreground">
                    {label}
                  </span>
                  <span className="truncate font-mono text-[9.5px] font-normal text-muted-foreground/45">
                    {table.name}
                  </span>
                </div>
                <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                  {table.rowCount} 行
                </span>
              </div>
            );
          })}
        </div>
      )}

      <Dialog
        open={selectedTable !== null}
        onOpenChange={(open) => {
          if (!open) setSelectedTable(null);
        }}
      >
        <DialogContent className="flex h-[78vh] max-h-[680px] flex-col gap-3 sm:max-w-4xl">
          <div className="shrink-0 pr-6">
            <DialogTitle className="flex items-center gap-2 text-sm">
              <span>{selectedTable ? getTableLabel(selectedTable) : ""}</span>
              {selectedTable && getTableLabel(selectedTable) !== selectedTable && (
                <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] font-normal text-muted-foreground">
                  {selectedTable}
                </code>
              )}
            </DialogTitle>
            <DialogDescription className="sr-only">
              数据表只读明细查看
            </DialogDescription>
          </div>

          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
            <form
              className="flex min-w-[180px] flex-1 items-center gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                setOffset(0);
                setAppliedSearch(searchInput.trim());
              }}
            >
              <div className="flex h-7 max-w-[260px] flex-1 items-center gap-1.5 rounded-md border border-border/60 bg-input/50 px-2 focus-within:border-ring">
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
                  className="h-7 px-2 text-[11px]"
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
                  className="h-5 px-1.5 text-[10px] text-muted-foreground"
                >
                  已脱敏: {page.maskedColumns.join(", ")}
                </Badge>
              )}
            </form>

            <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <span className="font-mono tabular-nums">
                {loadingPage
                  ? "读取中…"
                  : totalRows === 0
                    ? "0 行"
                    : `${startRow}-${endRow} / ${totalRows}`}
              </span>
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="h-7 px-2 text-[11px]"
                disabled={!canPrev || loadingPage}
                onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
              >
                上一页
              </Button>
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="h-7 px-2 text-[11px]"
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

          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <DatabaseTableGrid
              columns={displayGrid.columns}
              columnMeta={displayGrid.columnMeta}
              rows={displayGrid.rows}
              sortBy={sortBy}
              sortDesc={sortDesc}
              onSort={handleSort}
              emptyText={loadingPage ? "正在读取数据…" : "当前表无匹配记录"}
            />
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
