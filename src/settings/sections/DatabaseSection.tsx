import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import {
  appDbInspectOverview,
  appDbInspectTable,
  type DbOverview,
  type DbRowsPage,
  type DbTableSummary,
} from "@/shared/ipc";
import {
  SettingCard,
  SettingNote,
  SettingSectionHeader,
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
  agent: "Agent & Collaboration",
  workbench: "Workbench",
  system: "System",
  internal: "Internal",
  other: "Other",
};

export function DatabaseSection({ title }: { title?: string }) {
  const t = useT();
  const resolvedTitle = title ?? t("Database");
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
      label: t(SHORT_GROUP_LABELS[cat.id] ?? cat.labelKey),
      tables: byCat.get(cat.id) ?? [],
    })).filter((g) => g.tables.length > 0);

    if (internal.length > 0) {
      groups.push({
        id: "internal",
        label: t(SHORT_GROUP_LABELS.internal),
        tables: internal,
      });
    }

    return groups;
  }, [overview, t]);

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
      () => toast.success(t("Database path copied")),
      () => toast.error(t("Copy failed")),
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
    <div className="space-y-2.5">
      <SettingSectionHeader
        title={
          <span className="inline-flex items-center gap-1.5">
            <span>{resolvedTitle}</span>
            {overview?.dbPath && (
              <button
                type="button"
                onClick={handleCopyPath}
                title={`${t("Copy database path")} (${overview.dbPath})`}
                aria-label={t("Copy database path")}
                className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground/35 transition-colors hover:text-muted-foreground/80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <HugeiconsIcon icon={Copy01Icon} size={11} />
              </button>
            )}
            <button
              type="button"
              onClick={handleRefresh}
              disabled={loadingOverview || loadingPage}
              title={t("Refresh tables")}
              aria-label={t("Refresh tables")}
              className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground/35 transition-colors hover:text-muted-foreground/80 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <HugeiconsIcon
                icon={Refresh01Icon}
                size={11}
                className={loadingOverview ? "animate-spin" : undefined}
              />
            </button>
          </span>
        }
        actions={
          tableGroups.length > 1 && currentGroup ? (
            <SettingSegmentedControl
              value={currentGroup.id}
              onChange={setActiveGroupId}
              options={tableGroups.map((group) => ({
                value: group.id,
                label: group.label,
              }))}
            />
          ) : undefined
        }
      />

      {overviewError && (
        <SettingNote tone="destructive" role="alert" className="select-text">
          {overviewError}
        </SettingNote>
      )}

      {tables.length > 0 && (
        <SettingCard
          insetDividers={false}
          className={cn(
            "grid",
            isSingle ? "grid-cols-1" : "grid-cols-1 sm:grid-cols-2",
          )}
        >
          {tables.map((table, index) => {
            const label = getTableLabel(table.name, t);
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
                  {t("{count} rows").replace(
                    "{count}",
                    String(table.rowCount),
                  )}
                </span>
              </div>
            );
          })}
        </SettingCard>
      )}

      <Dialog
        open={selectedTable !== null}
        onOpenChange={(open) => {
          if (!open) setSelectedTable(null);
        }}
      >
        <DialogContent className="codev-settings-surface flex h-[78vh] max-h-[680px] flex-col gap-3 sm:max-w-4xl">
          <div data-dialog-drag-handle="" className="shrink-0 pr-6">
            <DialogTitle className="flex items-center gap-2 text-sm">
              <span>{selectedTable ? getTableLabel(selectedTable, t) : ""}</span>
              {selectedTable && getTableLabel(selectedTable, t) !== selectedTable && (
                <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] font-normal text-muted-foreground">
                  {selectedTable}
                </code>
              )}
            </DialogTitle>
            <DialogDescription className="sr-only">
              {t("Read-only table details")}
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
              <div
                data-glass-input=""
                className="flex h-7 max-w-[260px] flex-1 items-center gap-1.5 rounded-md border border-border/60 bg-input/50 px-2 focus-within:border-ring"
              >
                <HugeiconsIcon
                  icon={Search01Icon}
                  size={12}
                  className="shrink-0 text-muted-foreground"
                />
                <input
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder={t("Search current table (Enter)")}
                  className="min-w-0 flex-1 bg-transparent text-[11px] outline-none placeholder:text-muted-foreground select-text"
                />
              </div>
              {appliedSearch && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setSearchInput("");
                    setAppliedSearch("");
                    setOffset(0);
                  }}
                >
                  {t("Clear")}
                </Button>
              )}
              {page && page.maskedColumns.length > 0 && (
                <Badge
                  variant="outline"
                  className="h-5 px-1.5 text-[10px] text-muted-foreground"
                >
                  {t("Masked:")} {page.maskedColumns.join(", ")}
                </Badge>
              )}
            </form>

            <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <span className="font-mono tabular-nums">
                {loadingPage
                  ? t("Loading table…")
                  : totalRows === 0
                    ? t("0 rows")
                    : `${startRow}-${endRow} / ${totalRows}`}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!canPrev || loadingPage}
                onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
              >
                {t("Previous")}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!canNext || loadingPage}
                onClick={() => setOffset(offset + PAGE_SIZE)}
              >
                {t("Next")}
              </Button>
            </div>
          </div>

          {pageError && (
            <SettingNote
              tone="destructive"
              role="alert"
              className="shrink-0 py-1.5 select-text"
            >
              {pageError}
            </SettingNote>
          )}

          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <DatabaseTableGrid
              columns={displayGrid.columns}
              columnMeta={displayGrid.columnMeta}
              rows={displayGrid.rows}
              sortBy={sortBy}
              sortDesc={sortDesc}
              onSort={handleSort}
              emptyText={
                loadingPage
                  ? t("Loading data…")
                  : t("No matching records in this table")
              }
            />
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
