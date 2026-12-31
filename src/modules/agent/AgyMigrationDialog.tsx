import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useT } from "@/lib/i18n";
import { HOST_OPS } from "@/shared/host-rpc";
import { SettingNote } from "@/shared/ui-primitives";
import { useAgentStore } from "./store";

export type AgyMigrationStatus = {
  targetDir: string;
  legacyProfileCount: number;
  legacySessionCount: number;
  alreadyInTargetCount: number;
  pendingSessionCount: number;
  legacyBytes: number;
  codevSessionRefs: number;
};

type MigrationReport = {
  targetDir: string;
  migrated: number;
  skippedExisting: number;
  failed: number;
  backedUpProfiles: number;
  updatedCodevSessions: number;
  errors: string[];
  manifestPath?: string | null;
};

function formatSize(bytes: number): string {
  if (!bytes) return "0 MB";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function AgyMigrationDialog({
  open,
  onOpenChange,
  status,
  onRefreshStatus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  status: AgyMigrationStatus | null;
  onRefreshStatus: () => Promise<AgyMigrationStatus | null>;
}) {
  const t = useT();
  const command = useAgentStore((s) => s.command);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [report, setReport] = useState<MigrationReport | null>(null);

  useEffect(() => {
    if (open) {
      setError("");
      setReport(null);
      void onRefreshStatus();
    }
  }, [open, onRefreshStatus]);

  const startMigration = useCallback(async () => {
    setRunning(true);
    setError("");
    setReport(null);
    try {
      const result = await command<MigrationReport>(
        HOST_OPS.harnessProvidersAgyMigrationRun,
      );
      setReport(result);
      await onRefreshStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  }, [command, onRefreshStatus]);

  const hasWork =
    !!status && (status.pendingSessionCount > 0 || status.legacyProfileCount > 0);

  return (
    <Dialog open={open} onOpenChange={(next) => !running && onOpenChange(next)}>
      <DialogContent className="gap-4 sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle className="text-sm font-medium">
            {t("Migrate conversations to shared CLI store")}
          </DialogTitle>
          <DialogDescription className="text-[12px] leading-relaxed text-muted-foreground">
            {t(
              "Previously, conversations and credentials were isolated to avoid contaminating official config and reduce account risk association. Antigravity ACP now supports unified CLI storage; API keys remain isolated in private config/",
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2 rounded-lg border border-border/60 bg-background/40 px-3 py-2.5 text-[11px] text-muted-foreground">
          <div className="flex items-center justify-between gap-2">
            <span>{t("Target directory")}</span>
            <code className="truncate text-foreground/90">
              ~/.gemini/antigravity-cli
            </code>
          </div>
          {status ? (
            <>
              <div className="flex items-center justify-between gap-2">
                <span>{t("Pending legacy conversations")}</span>
                <span className="font-medium text-foreground">
                  {status.pendingSessionCount}
                  {status.legacyBytes > 0
                    ? ` · ${formatSize(status.legacyBytes)}`
                    : ""}
                </span>
              </div>
              {status.alreadyInTargetCount > 0 && (
                <div className="flex items-center justify-between gap-2">
                  <span>{t("Already in target")}</span>
                  <span className="text-foreground/80">
                    {status.alreadyInTargetCount}
                  </span>
                </div>
              )}
              {status.legacyProfileCount > 0 && (
                <div className="flex items-center justify-between gap-2">
                  <span>{t("Legacy isolated profiles")}</span>
                  <span className="text-foreground/80">
                    {status.legacyProfileCount}
                  </span>
                </div>
              )}
              {status.codevSessionRefs > 0 && (
                <div className="flex items-center justify-between gap-2">
                  <span>{t("Codev threads to update")}</span>
                  <span className="text-foreground/80">
                    {status.codevSessionRefs}
                  </span>
                </div>
              )}
            </>
          ) : (
            <div className="py-1 text-center">{t("Scanning legacy conversations…")}</div>
          )}
        </div>

        <SettingNote tone="default" className="px-3 py-2 text-[11px]">
          {t(
            "Copy-first migration with zero deletion; legacy directories are kept as backups and can be rolled back manually",
          )}
        </SettingNote>

        {error && (
          <SettingNote tone="destructive" role="alert" className="px-3 py-2 text-[11px]">
            {error}
          </SettingNote>
        )}

        {report && (
          <SettingNote
            tone={report.failed > 0 ? "warning" : "default"}
            role="status"
            className="space-y-1 px-3 py-2 text-[11px]"
          >
            <div>
              {t(
                "Migrated {migrated}, skipped {skipped}, updated {updated} threads, backed up {backedUp} profiles",
              )
                .replace("{migrated}", String(report.migrated))
                .replace("{skipped}", String(report.skippedExisting))
                .replace("{updated}", String(report.updatedCodevSessions))
                .replace("{backedUp}", String(report.backedUpProfiles))}
            </div>
            {report.errors.length > 0 && (
              <div className="max-h-24 overflow-y-auto text-[10px] text-destructive">
                {report.errors.join("\n")}
              </div>
            )}
          </SettingNote>
        )}

        <DialogFooter className="gap-2 sm:gap-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={running}
            onClick={() => onOpenChange(false)}
          >
            {report ? t("Done") : t("Cancel")}
          </Button>
          {!report && (
            <Button
              type="button"
              size="sm"
              disabled={running || !hasWork}
              onClick={() => void startMigration()}
            >
              {running
                ? t("Migrating…")
                : hasWork
                  ? t("Start migration")
                  : t("Nothing to migrate")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
