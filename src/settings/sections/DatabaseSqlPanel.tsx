import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { DbSqlResult } from "@/shared/ipc";
import { SQL_PRESETS } from "./databaseMeta";
import { DatabaseTableGrid } from "./DatabaseTableGrid";

export function DatabaseSqlPanel({
  sqlText,
  onSqlTextChange,
  sqlResult,
  sqlLoading,
  sqlError,
  onRun,
}: {
  sqlText: string;
  onSqlTextChange: (value: string) => void;
  sqlResult: DbSqlResult | null;
  sqlLoading: boolean;
  sqlError: string | null;
  onRun: (query?: string) => void;
}) {
  return (
    <>
      <div className="flex shrink-0 flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-1">
          {SQL_PRESETS.map((preset) => (
            <Button
              key={preset.label}
              variant="outline"
              size="xs"
              className="h-5 px-2 text-[11px]"
              onClick={() => {
                onSqlTextChange(preset.sql);
                onRun(preset.sql);
              }}
            >
              {preset.label}
            </Button>
          ))}
        </div>
        <Textarea
          value={sqlText}
          onChange={(e) => onSqlTextChange(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
              e.preventDefault();
              onRun();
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
            onClick={() => onRun()}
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
  );
}
