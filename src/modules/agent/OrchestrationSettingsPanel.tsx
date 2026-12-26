import { Switch } from "@/components/ui/switch";
import { useT } from "@/lib/i18n";
import {
  SettingCard,
  SettingDisclosure,
  SettingNumberInput,
  SettingRow,
} from "@/shared/ui-primitives";
import { HOST_OPS } from "@/shared/host-rpc";
import { useEffect } from "react";
import { OrchestrationGuide } from "./OrchestrationGuide";
import { useAgentStore } from "./store";

export function OrchestrationSettingsPanel() {
  const t = useT();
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
        if (
          !disposed &&
          latest &&
          useAgentStore.getState().orchestrationSettings === before &&
          Object.entries(latest).some(
            ([key, value]) => before[key as keyof typeof before] !== value,
          )
        ) {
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
          info={t(
            "Allow spawning subagents via codev agent (off by default, zero prompt tokens)",
          )}
          control={
            <Switch
              id="agent-orchestration-switch"
              checked={settings.enabled}
              onCheckedChange={(enabled) => {
                if (enabled) {
                  update({
                    enabled: true,
                    workspaceSessionRead: true,
                    workspaceSessionManage: true,
                  });
                } else {
                  update({ enabled: false });
                }
              }}
            />
          }
        />
      </SettingCard>

      <SettingDisclosure
        title={t("Custom orchestration")}
        summary={`${t("Concurrency")} ${settings.maxConcurrent} · ${t("Per session")} ${settings.maxPerParent} · ${t("Depth")} ${settings.maxDepth} · ${t("Reclaim")} ${settings.idleTtlSecs}s`}
      >
        <SettingRow
          htmlFor="agent-orchestration-max-concurrent"
          title={t("Max concurrent subagents")}
          control={
            <SettingNumberInput
              id="agent-orchestration-max-concurrent"
              width="compact"
              integer
              min={1}
              max={16}
              value={settings.maxConcurrent}
              onChange={(maxConcurrent) => update({ maxConcurrent })}
            />
          }
        />
        <SettingRow
          htmlFor="agent-orchestration-max-per-parent"
          title={t("Max subagents per session")}
          info={t("Active direct children cap (archived/adopted excluded)")}
          control={
            <SettingNumberInput
              id="agent-orchestration-max-per-parent"
              width="compact"
              integer
              min={1}
              max={64}
              value={settings.maxPerParent}
              onChange={(maxPerParent) => update({ maxPerParent })}
            />
          }
        />
        <SettingRow
          htmlFor="agent-orchestration-max-depth"
          title={t("Max recursion depth")}
          info={t(
            "Includes root session (1–5), default 2 for single subagent layer",
          )}
          control={
            <SettingNumberInput
              id="agent-orchestration-max-depth"
              width="compact"
              integer
              min={1}
              max={5}
              value={settings.maxDepth}
              onChange={(maxDepth) => update({ maxDepth })}
            />
          }
        />
        <SettingRow
          htmlFor="agent-orchestration-idle-ttl"
          title={t("Idle process reclaim (seconds)")}
          info={t("Reclaim idle processes only; history stays intact")}
          control={
            <SettingNumberInput
              id="agent-orchestration-idle-ttl"
              width="compact"
              integer
              min={30}
              max={3600}
              value={settings.idleTtlSecs}
              onChange={(idleTtlSecs) => update({ idleTtlSecs })}
            />
          }
        />
        <SettingRow
          htmlFor="agent-orchestration-subagent-browser"
          title={t("Allow subagent browser control")}
          info={t("Allow subagents to share the built-in browser")}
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
          info={t("Send/ask agent mail across workspaces (off by default)")}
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
        <SettingRow
          htmlFor="agent-workspace-session-read-switch"
          title={t("Allow reading workspace threads")}
          info={t("Search and read same-workspace history (including archived)")}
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
          info={t(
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
      </SettingDisclosure>

      <OrchestrationGuide />
    </section>
  );
}
