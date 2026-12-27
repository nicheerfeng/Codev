import { Button } from "@/components/ui/button";
import { useT } from "@/lib/i18n";
import type { DbColumnInfo } from "@/shared/ipc";
import { writeClipboardText } from "@/shared/ui-primitives";
import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import ArrowUp01Icon from "@hugeicons/core-free-icons/ArrowUp01Icon";
import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon";
import Copy01Icon from "@hugeicons/core-free-icons/Copy01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { useMemo, useState } from "react";
import { toast } from "sonner";

interface SelectedCell {
  rowIndex: number;
  column: string;
  value: unknown;
}

function isTimestampColumn(column: string): boolean {
  return column === "timestamp" || column.endsWith("_at");
}

function formatUnixTimestamp(value: number): string | null {
  if (!Number.isFinite(value) || !Number.isInteger(value)) return null;
  let ms: number;
  if (value >= 1_000_000_000 && value < 10_000_000_000) {
    ms = value * 1000;
  } else if (value >= 1_000_000_000_000 && value < 10_000_000_000_000) {
    ms = value;
  } else {
    return null;
  }
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatCellPreview(value: unknown, column: string): {
  text: string;
  rawTooltip?: string;
} {
  if (value === null || value === undefined) return { text: "NULL" };
  if (typeof value === "number" && isTimestampColumn(column)) {
    const formatted = formatUnixTimestamp(value);
    if (formatted) {
      return { text: formatted, rawTooltip: `${formatted} (${value})` };
    }
  }
  if (typeof value === "string") return { text: value };
  if (typeof value === "number" || typeof value === "boolean") {
    return { text: String(value) };
  }
  return { text: JSON.stringify(value) };
}

function formatCellDetail(
  value: unknown,
  column: string,
  t: (text: string) => string,
): { text: string; isJson: boolean } {
  if (value === null || value === undefined) {
    return { text: "NULL", isJson: false };
  }
  if (typeof value === "number" && isTimestampColumn(column)) {
    const formatted = formatUnixTimestamp(value);
    if (formatted) {
      return {
        text: `${formatted}\n${t("Raw timestamp")}: ${value}`,
        isJson: false,
      };
    }
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
    ) {
      try {
        return {
          text: JSON.stringify(JSON.parse(trimmed), null, 2),
          isJson: true,
        };
      } catch {
        return { text: value, isJson: false };
      }
    }
    return { text: value, isJson: false };
  }
  if (typeof value === "object") {
    return { text: JSON.stringify(value, null, 2), isJson: true };
  }
  return { text: String(value), isJson: false };
}

export function DatabaseTableGrid({
  columns,
  columnMeta,
  rows,
  sortBy,
  sortDesc,
  onSort,
  emptyText,
}: {
  columns: string[];
  columnMeta?: DbColumnInfo[];
  rows: unknown[][];
  sortBy?: string | null;
  sortDesc?: boolean;
  onSort?: (column: string) => void;
  emptyText?: string;
}) {
  const t = useT();
  const resolvedEmpty = emptyText ?? t("No records");
  const [selected, setSelected] = useState<SelectedCell | null>(null);

  const metaByName = useMemo(() => {
    const map = new Map<string, DbColumnInfo>();
    for (const col of columnMeta ?? []) map.set(col.name, col);
    return map;
  }, [columnMeta]);

  const detail = useMemo(
    () =>
      selected ? formatCellDetail(selected.value, selected.column, t) : null,
    [selected, t],
  );

  const handleCopyDetail = () => {
    if (!detail) return;
    void writeClipboardText(detail.text).then(
      () => toast.success(t("Cell content copied")),
      () => toast.error(t("Copy failed")),
    );
  };

  if (columns.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center text-[11px] text-muted-foreground">
        {resolvedEmpty}
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="min-h-0 flex-1 overflow-auto rounded-md border border-border/60 bg-background/60 select-text">
        <table className="w-max min-w-full border-collapse text-left font-mono text-[11px]">
          <thead className="sticky top-0 z-10 bg-muted/95 backdrop-blur-xs">
            <tr>
              <th className="w-10 border-b border-r border-border/50 px-2 py-1.5 text-center font-normal text-muted-foreground">
                #
              </th>
              {columns.map((col) => {
                const meta = metaByName.get(col);
                const isSorted = sortBy === col;
                const typeHint = meta?.colType || undefined;
                const title = [
                  col,
                  typeHint,
                  meta?.primaryKey ? "PRIMARY KEY" : null,
                  meta?.notNull ? "NOT NULL" : null,
                ]
                  .filter(Boolean)
                  .join(" · ");
                return (
                  <th
                    key={col}
                    title={title}
                    className={`border-b border-r border-border/50 px-2.5 py-1.5 font-medium whitespace-nowrap last:border-r-0 ${
                      onSort ? "cursor-pointer hover:bg-accent/60" : ""
                    }`}
                    onClick={() => onSort?.(col)}
                  >
                    <span className="inline-flex items-center gap-1">
                      <span>{col}</span>
                      {meta?.primaryKey && (
                        <span className="text-[9px] text-amber-500">PK</span>
                      )}
                      {typeHint && (
                        <span className="text-[9px] font-normal text-muted-foreground/80">
                          {typeHint}
                        </span>
                      )}
                      {isSorted && (
                        <HugeiconsIcon
                          icon={sortDesc ? ArrowDown01Icon : ArrowUp01Icon}
                          size={11}
                          className="text-foreground"
                        />
                      )}
                    </span>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td
                  colSpan={columns.length + 1}
                  className="px-3 py-8 text-center font-sans text-[11px] text-muted-foreground"
                >
                  {resolvedEmpty}
                </td>
              </tr>
            ) : (
              rows.map((row, rowIdx) => (
                <tr
                  key={rowIdx}
                  className="border-b border-border/40 last:border-b-0 hover:bg-accent/30"
                >
                  <td className="border-r border-border/40 px-2 py-1 text-center text-[10px] text-muted-foreground/80">
                    {rowIdx + 1}
                  </td>
                  {columns.map((col, colIdx) => {
                    const value = row[colIdx];
                    const isNull = value === null || value === undefined;
                    const isSelected =
                      selected?.rowIndex === rowIdx && selected?.column === col;
                    const preview = formatCellPreview(value, col);
                    return (
                      <td
                        key={col}
                        onClick={() =>
                          setSelected({ rowIndex: rowIdx, column: col, value })
                        }
                        className={`max-w-[260px] cursor-pointer truncate border-r border-border/40 px-2.5 py-1 align-top whitespace-nowrap last:border-r-0 ${
                          isNull ? "italic text-muted-foreground/70" : ""
                        } ${isSelected ? "bg-primary/15 ring-1 ring-inset ring-primary/40" : ""}`}
                        title={
                          preview.rawTooltip ??
                          (preview.text.length > 80
                            ? preview.text.slice(0, 300)
                            : preview.text)
                        }
                      >
                        {preview.text}
                      </td>
                    );
                  })}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {selected && detail && (
        <div className="mt-2 flex max-h-40 shrink-0 flex-col overflow-hidden rounded-md border border-border/70 bg-card/80">
          <div className="flex h-7 shrink-0 items-center justify-between border-b border-border/50 px-2.5 text-[11px]">
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate font-mono font-medium">
                {selected.column}
              </span>
              <span className="text-[10px] text-muted-foreground">
                {t("Row {n}").replace("{n}", String(selected.rowIndex + 1))}
              </span>
              {detail.isJson && (
                <span className="rounded bg-muted px-1 py-0.5 text-[9px] text-muted-foreground">
                  JSON
                </span>
              )}
            </div>
            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="xs"
                className="h-5 gap-1 px-1.5 text-[10px]"
                onClick={handleCopyDetail}
              >
                <HugeiconsIcon icon={Copy01Icon} size={11} />
                {t("Copy")}
              </Button>
              <Button
                variant="ghost"
                size="icon-xs"
                className="h-5 w-5"
                title={t("Close details")}
                onClick={() => setSelected(null)}
              >
                <HugeiconsIcon icon={Cancel01Icon} size={11} />
              </Button>
            </div>
          </div>
          <pre className="min-h-0 flex-1 overflow-auto p-2 font-mono text-[10.5px] leading-relaxed break-all whitespace-pre-wrap select-text">
            {detail.text}
          </pre>
        </div>
      )}
    </div>
  );
}
