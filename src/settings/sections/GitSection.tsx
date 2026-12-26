import { Switch } from "@/components/ui/switch";
import { useT } from "@/lib/i18n";
import { agentClient, HOST_OPS } from "@/shared/host-rpc";
import {
  setGitInboxEnabled,
  setGitTreeBadges,
  setGitUiEnabled,
  usePreferencesStore,
} from "@/modules/settings";
import { SettingGroup, SettingRow } from "@/shared/ui-primitives";

/** Git 与收件箱：总开关关闭后，从属项一并隐藏。 */
export function GitSection() {
  const t = useT();
  const gitUiEnabled = usePreferencesStore((s) => s.gitUiEnabled);
  const gitTreeBadges = usePreferencesStore((s) => s.gitTreeBadges);
  const gitInboxEnabled = usePreferencesStore((s) => s.gitInboxEnabled);

  return (
    <SettingGroup title="Git">
      <SettingRow
        title={t("Git tools and agent branch awareness")}
        hint={t(
          "Provide on-demand Git modal, Agent branch switcher, and turn diff cards; disable to hide completely.",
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
          title={t("Explorer Git status badges")}
          control={
            <Switch
              checked={gitTreeBadges}
              onCheckedChange={(value) => void setGitTreeBadges(value)}
            />
          }
        />
      )}
      <SettingRow
        title={t("Sidebar Git inbox")}
        control={
          <Switch
            checked={gitInboxEnabled}
            onCheckedChange={(value) => void setGitInboxEnabled(value)}
          />
        }
      />
    </SettingGroup>
  );
}
