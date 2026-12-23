import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/lib/i18n";
import {
  SettingCard,
  SettingRow,
  SettingSectionHeader,
} from "@/shared/ui-primitives";
import { HOST_OPS } from "@/shared/host-rpc";
import { useEffect, useState } from "react";
import { OrchestrationGuide } from "./OrchestrationGuide";
import { useAgentStore } from "./store";

export function OrchestrationSettingsPanel() {
  const t = useT();
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const settings = useAgentStore((s) => s.orchestrationSettings);
  const setSettings = useAgentStore((s) => s.setOrchestrationSettings);
  const report = useAgentStore((s) => s.report);

  useEffect(() => {
    let disposed = false;
    let timer: number;
    const refresh = async () => {
      const { command, orchestrationSettings: before } = useAgentStore.getState();
      try {
        const latest = await command<typeof before>(HOST_OPS.hostOrchestrationGet);
        if (!disposed && latest && useAgentStore.getState().orchestrationSettings === before &&
            Object.entries(latest).some(([key, value]) => before[key as keyof typeof before] !== value)) {
          useAgentStore.setState({ orchestrationSettings: latest });
        }
      } catch {
        // Keep the last known settings until the host responds again.
      }
      if (!disposed) timer = window.setTimeout(refresh, 2000);
    };
    void refresh();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, []);

  const update = (next: Partial<typeof settings>) => {
    void setSettings(next).catch(report);
  };

  return (
    <section className="space-y-4">
      <SettingCard>
        <SettingRow
          htmlFor="agent-orchestration-switch"
          title={t("Enable subagent orchestration")}
          description={t(
            "Allow spawning subagents via codev agent (off by default, zero prompt tokens)",
          )}
          control={
            <Switch
              id="agent-orchestration-switch"
              checked={settings.enabled}
              onCheckedChange={(enabled) => update({ enabled })}
            />
          }
        />
        <SettingRow
          title={t("Advanced options")}
          description={`${t("Concurrency")} ${settings.maxConcurrent} · ${t("Per session")} ${settings.maxPerParent} · ${t("Depth")} ${settings.maxDepth} · ${t("Reclaim")} ${settings.idleTtlSecs}s`}
          control={
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs text-muted-foreground"
              aria-expanded={advancedOpen}
              onClick={() => setAdvancedOpen((prev) => !prev)}
            >
              {advancedOpen ? t("Collapse") : t("Expand")}
            </Button>
          }
        >
          {advancedOpen && (
            <div className="divide-y divide-border/50 rounded-lg border border-border/60 bg-background/50">
              <SettingRow
                htmlFor="agent-orchestration-max-concurrent"
                title={t("Max concurrent subagents")}
                control={
                  <Input
                    id="agent-orchestration-max-concurrent"
                    type="number"
                    min={1}
                    max={16}
                    className="h-8 w-24 text-right text-xs"
                    value={settings.maxConcurrent}
                    onChange={(e) => {
                      const value = Number.parseInt(e.target.value, 10);
                      if (Number.isFinite(value) && value >= 1 && value <= 16) {
                        update({ maxConcurrent: value });
                      }
                    }}
                  />
                }
              />
              <SettingRow
                htmlFor="agent-orchestration-max-per-parent"
                title={t("Max subagents per session")}
                description={t(
                  "Active direct children cap (archived/adopted excluded)",
                )}
                control={
                  <Input
                    id="agent-orchestration-max-per-parent"
                    type="number"
                    min={1}
                    max={64}
                    className="h-8 w-24 text-right text-xs"
                    value={settings.maxPerParent}
                    onChange={(e) => {
                      const value = Number.parseInt(e.target.value, 10);
                      if (Number.isFinite(value) && value >= 1 && value <= 64) {
                        update({ maxPerParent: value });
                      }
                    }}
                  />
                }
              />
              <SettingRow
                htmlFor="agent-orchestration-max-depth"
                title={t("Max recursion depth")}
                description={t(
                  "Includes root session (1–5), default 2 for single subagent layer",
                )}
                control={
                  <Input
                    id="agent-orchestration-max-depth"
                    type="number"
                    min={1}
                    max={5}
                    className="h-8 w-24 text-right text-xs"
                    value={settings.maxDepth}
                    onChange={(e) => {
                      const value = Number.parseInt(e.target.value, 10);
                      if (Number.isFinite(value) && value >= 1 && value <= 5) {
                        update({ maxDepth: value });
                      }
                    }}
                  />
                }
              />
              <SettingRow
                htmlFor="agent-orchestration-idle-ttl"
                title={t("Idle process reclaim (seconds)")}
                description={t(
                  "Reclaim idle processes only; history stays intact",
                )}
                control={
                  <Input
                    id="agent-orchestration-idle-ttl"
                    type="number"
                    min={30}
                    max={3600}
                    className="h-8 w-24 text-right text-xs"
                    value={settings.idleTtlSecs}
                    onChange={(e) => {
                      const value = Number.parseInt(e.target.value, 10);
                      if (
                        Number.isFinite(value) &&
                        value >= 30 &&
                        value <= 3600
                      ) {
                        update({ idleTtlSecs: value });
                      }
                    }}
                  />
                }
              />
              <SettingRow
                htmlFor="agent-orchestration-subagent-browser"
                title={t("Allow subagent browser control")}
                description={t(
                  "Shared built-in browser, off by default to avoid conflicts",
                )}
                control={
                  <Switch
                    id="agent-orchestration-subagent-browser"
                    checked={settings.allowSubagentBrowser}
                    onCheckedChange={(allowSubagentBrowser) =>
                      update({ allowSubagentBrowser })
                    }
                  />
                }
              />
              <SettingRow
                htmlFor="agent-orchestration-cross-ws-mail"
                title={t("Allow cross-workspace mailbox")}
                description={t(
                  "Send/ask agent mail across workspaces (off by default)",
                )}
                control={
                  <Switch
                    id="agent-orchestration-cross-ws-mail"
                    checked={settings.allowCrossWorkspaceMail}
                    onCheckedChange={(allowCrossWorkspaceMail) =>
                      update({ allowCrossWorkspaceMail })
                    }
                  />
                }
              />
            </div>
          )}
        </SettingRow>
      </SettingCard>
      <SettingSectionHeader title={t("Workspace session access")} />
      <SettingCard>
        <SettingRow
          htmlFor="agent-workspace-session-read-switch"
          title={t("Allow reading workspace threads")}
          description={t(
            "Search and read same-workspace history (including archived)",
          )}
          control={
            <Switch
              id="agent-workspace-session-read-switch"
              checked={settings.workspaceSessionRead}
              onCheckedChange={(workspaceSessionRead) =>
                update({ workspaceSessionRead })
              }
            />
          }
        />
        <SettingRow
          htmlFor="agent-workspace-session-manage-switch"
          title={t("Allow organizing workspace threads")}
          description={t(
            "Rename, archive, pin, attach, or detach; delete only soft-archives",
          )}
          control={
            <Switch
              id="agent-workspace-session-manage-switch"
              checked={settings.workspaceSessionManage}
              onCheckedChange={(workspaceSessionManage) =>
                update({ workspaceSessionManage })
              }
            />
          }
        />
      </SettingCard>
      <OrchestrationGuide />
    </section>
  );
}
