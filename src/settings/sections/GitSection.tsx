import { Switch } from "@/components/ui/switch";
import { useT } from "@/lib/i18n";
import {
  setAgentBranchPillEnabled,
  setGitInboxEnabled,
  setGitTreeBadges,
  setGitUiEnabled,
  usePreferencesStore,
} from "@/modules/settings";
import { agentClient, HOST_OPS } from "@/shared/host-rpc";
import { SettingCard, SettingRow } from "@/shared/ui-primitives";

/** 渲染 Git 与收件箱开关分组卡 */
export function GitSection() {
  const t = useT();
  const gitUiEnabled = usePreferencesStore((s) => s.gitUiEnabled);
  const gitTreeBadges = usePreferencesStore((s) => s.gitTreeBadges);
  const agentBranchPillEnabled = usePreferencesStore(
    (s) => s.agentBranchPillEnabled,
  );
  const gitInboxEnabled = usePreferencesStore((s) => s.gitInboxEnabled);

  return (
    <SettingCard>
      <SettingRow
        title={t("Git tools and agent branch awareness")}
        info={t(
          "Provide on-demand Git modal, Agent branch switcher, and turn diff cards",
        )}
        control={
          <Switch
            checked={gitUiEnabled}
            onCheckedChange={(value) => {
              void setGitUiEnabled(value);
              void agentClient
                .request(HOST_OPS.hostPolicySet, { gitUiEnabled: value })
                .catch(() => undefined);
            }}
          />
        }
      />

      {gitUiEnabled && (
        <SettingRow
          indented
          title={t("Explorer Git status badges")}
          info={t(
            "Show M / A / U status badges and directory change dots in the file tree",
          )}
          control={
            <Switch
              checked={gitTreeBadges}
              onCheckedChange={(value) => void setGitTreeBadges(value)}
            />
          }
        />
      )}

      {gitUiEnabled && (
        <SettingRow
          indented
          title={t("Show current branch in the Agent composer")}
          info={t(
            "Show the current Git branch next to the model picker; click it to switch branches",
          )}
          control={
            <Switch
              checked={agentBranchPillEnabled}
              onCheckedChange={(value) => void setAgentBranchPillEnabled(value)}
            />
          }
        />
      )}

      <SettingRow
        title={t("Sidebar Git inbox")}
        info={t(
          "Show the GitHub notifications, issues, and pull requests tab in the right dock",
        )}
        control={
          <Switch
            checked={gitInboxEnabled}
            onCheckedChange={(value) => void setGitInboxEnabled(value)}
          />
        }
      />
    </SettingCard>
  );
}
