import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useT } from "@/lib/i18n";
import type { DbSqlResult } from "@/shared/ipc";
import { SettingNote } from "@/shared/ui-primitives";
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
  const t = useT();
  return (
    <>
      <div className="flex shrink-0 flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-1">
          {SQL_PRESETS.map((preset) => (
            <Button
              key={preset.labelKey}
              variant="outline"
              size="xs"
              className="h-5 px-2 text-[10px]"
              onClick={() => {
                onSqlTextChange(preset.sql);
                onRun(preset.sql);
              }}
            >
              {t(preset.labelKey)}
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
          placeholder={t(
            "Enter a single read-only SQL query (SELECT / WITH / EXPLAIN / PRAGMA), Ctrl+Enter to run",
          )}
          className="min-h-[72px] resize-y font-mono text-[11px] select-text"
        />
        <div className="flex items-center justify-between text-[11px] text-muted-foreground">
          <span>
            {sqlResult
              ? t("Returned {count} rows{truncated} · {ms} ms")
                  .replace("{count}", String(sqlResult.rows.length))
                  .replace(
                    "{truncated}",
                    sqlResult.truncated ? t(" (truncated at 200 rows)") : "",
                  )
                  .replace("{ms}", String(sqlResult.elapsedMs))
              : t("Single read-only query only, 3s timeout")}
          </span>
          <Button
            size="xs"
            disabled={sqlLoading || !sqlText.trim()}
            onClick={() => onRun()}
          >
            {sqlLoading ? t("Querying…") : t("Execute query")}
          </Button>
        </div>
        {sqlError && (
          <SettingNote
            tone="destructive"
            role="alert"
            className="shrink-0 py-1.5 select-text"
          >
            {sqlError}
          </SettingNote>
        )}
      </div>
      <DatabaseTableGrid
        columns={sqlResult?.columns ?? []}
        rows={sqlResult?.rows ?? []}
        emptyText={
          sqlLoading
            ? t("Querying…")
            : t('Click "Execute query" or pick a preset above')
        }
      />
    </>
  );
}
