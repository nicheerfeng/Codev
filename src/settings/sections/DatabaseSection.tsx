import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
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
import { DatabaseTableGrid } from "./DatabaseTableGrid";

const PAGE_SIZE = 100;

const CATEGORY_ORDER = [
  { id: "agent", label: "Agent 与协作" },
  { id: "usage", label: "用量与计费" },
  { id: "workbench", label: "工作台与记事本" },
  { id: "system", label: "系统与设备" },
  { id: "other", label: "其他" },
] as const;

const SQL_PRESETS = [
  {
    label: "最近 50 条邮箱消息",
    sql: "SELECT id, from_session_id, to_session_id, kind, status, created_at FROM agent_messages ORDER BY created_at DESC LIMIT 50",
  },
  {
    label: "各模型 Token 汇总",
    sql: "SELECT model, COUNT(*) AS calls, SUM(input) AS input_tokens, SUM(output) AS output_tokens FROM agent_usage_records GROUP BY model ORDER BY input_tokens DESC",
  },
  {
    label: "最大 UI KV 项",
    sql: "SELECT key, category, value_len, updated_at FROM ui_state_kv ORDER BY value_len DESC LIMIT 50",
  },
] as const;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function DatabaseSection() {
  const [overview, setOverview] = useState<DbOverview | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(false);
  const [overviewError, setOverviewError] = useState<string | null>(null);

  const [tableFilter, setTableFilter] = useState("");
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
        return next.tables[0]?.name ?? null;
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

  const groupedTables = useMemo(() => {
    const q = tableFilter.trim().toLowerCase();
    const list = (overview?.tables ?? []).filter(
      (t) => !q || t.name.toLowerCase().includes(q),
    );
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
  }, [overview, tableFilter]);

  const activeTableMeta = useMemo(
    () => overview?.tables.find((t) => t.name === selectedTable) ?? null,
    [overview, selectedTable],
  );

  const handleSelectTable = (name: string) => {
    setSqlOpen(false);
    if (name === selectedTable) return;
    setSelectedTable(name);
    setSearchInput("");
    setAppliedSearch("");
    setSortBy(null);
    setSortDesc(false);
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
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 bg-card/60 px-2.5 py-1.5 text-[11px]">
        <div className="flex min-w-0 items-center gap-2">
          <HugeiconsIcon
            icon={Database01Icon}
            size={14}
            className="shrink-0 text-muted-foreground"
          />
          <span className="font-mono font-medium">codev.sqlite3</span>
          <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
            只读
          </Badge>
          {overview && (
            <>
              <span className="text-muted-foreground">
                {formatBytes(overview.fileSizeBytes)}
              </span>
              <span className="text-muted-foreground">
                v{overview.schemaVersion}
              </span>
              <button
                type="button"
                onClick={handleCopyPath}
                title={`点击复制路径: ${overview.dbPath}`}
                className="hidden max-w-[260px] items-center gap-1 truncate rounded px-1 py-0.5 font-mono text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground sm:inline-flex"
              >
                <span className="truncate">{overview.dbPath}</span>
                <HugeiconsIcon icon={Copy01Icon} size={10} className="shrink-0" />
              </button>
            </>
          )}
        </div>
        <div className="flex items-center gap-1.5">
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
          <div className="relative shrink-0">
            <HugeiconsIcon
              icon={Search01Icon}
              size={12}
              className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              value={tableFilter}
              onChange={(e) => setTableFilter(e.target.value)}
              placeholder="筛选数据表"
              className="h-6 pl-6 text-[11px]"
            />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto pr-0.5">
            {groupedTables.map((group) => (
              <div key={group.id} className="mb-2 last:mb-0">
                <div className="px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                  {group.label}
                </div>
                <div className="flex flex-col gap-0.5">
                  {group.tables.map((tbl) => {
                    const active = !sqlOpen && selectedTable === tbl.name;
                    return (
                      <button
                        key={tbl.name}
                        type="button"
                        onClick={() => handleSelectTable(tbl.name)}
                        title={tbl.name}
                        className={`flex items-center justify-between gap-1 rounded px-1.5 py-1 text-left text-[11px] transition-colors ${
                          active
                            ? "bg-accent font-medium text-accent-foreground"
                            : "text-foreground/85 hover:bg-accent/50"
                        }`}
                      >
                        <span className="truncate font-mono text-[10.5px]">
                          {tbl.name}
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
        </aside>

        <section className="flex min-w-0 flex-1 flex-col gap-2 overflow-hidden">
          {sqlOpen ? (
            <>
              <div className="flex shrink-0 flex-col gap-1.5">
                <div className="flex flex-wrap items-center gap-1">
                  {SQL_PRESETS.map((preset) => (
                    <Button
                      key={preset.label}
                      variant="outline"
                      size="xs"
                      className="h-5 px-2 text-[10px]"
                      onClick={() => {
                        setSqlText(preset.sql);
                        void runSql(preset.sql);
                      }}
                    >
                      {preset.label}
                    </Button>
                  ))}
                </div>
                <Textarea
                  value={sqlText}
                  onChange={(e) => setSqlText(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                      e.preventDefault();
                      void runSql();
                    }
                  }}
                  placeholder="输入单条只读 SQL（SELECT / WITH / EXPLAIN / PRAGMA），Ctrl+Enter 执行"
                  className="min-h-[72px] resize-y font-mono text-[11px] select-text"
                />
                <div className="flex items-center justify-between text-[10.5px] text-muted-foreground">
                  <span>
                    {sqlResult
                      ? `返回 ${sqlResult.rows.length} 行${sqlResult.truncated ? "（已截断，上限 200 行）" : ""} · ${sqlResult.elapsedMs} ms`
                      : "仅允许单条只读查询，超时上限 3 秒"}
                  </span>
                  <Button
                    size="xs"
                    className="h-6 px-2.5 text-[11px]"
                    disabled={sqlLoading || !sqlText.trim()}
                    onClick={() => void runSql()}
                  >
                    {sqlLoading ? "查询中…" : "执行查询"}
                  </Button>
                </div>
                {sqlError && (
                  <div className="rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive select-text">
                    {sqlError}
                  </div>
                )}
              </div>
              <DatabaseTableGrid
                columns={sqlResult?.columns ?? []}
                rows={sqlResult?.rows ?? []}
                emptyText={sqlLoading ? "查询中…" : "点击「执行查询」或选择上方预设"}
              />
            </>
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
                  <div className="relative max-w-[260px] flex-1">
                    <HugeiconsIcon
                      icon={Search01Icon}
                      size={12}
                      className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-muted-foreground"
                    />
                    <Input
                      value={searchInput}
                      onChange={(e) => setSearchInput(e.target.value)}
                      placeholder="搜索当前表（Enter）"
                      className="h-6 pl-6 text-[11px]"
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
                      className="h-5 px-1.5 text-[10px] text-muted-foreground"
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
                columns={page?.columns ?? activeTableMeta?.columns.map((c) => c.name) ?? []}
                columnMeta={activeTableMeta?.columns}
                rows={page?.rows ?? []}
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
