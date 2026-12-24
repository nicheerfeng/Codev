import { Switch } from "@/components/ui/switch";
import { useT } from "@/lib/i18n";
import { agentClient, HOST_OPS } from "@/shared/host-rpc";
import {
  setGitInboxEnabled,
  setGitTreeBadges,
  setGitUiEnabled,
  usePreferencesStore,
} from "@/modules/settings";
import { SettingRow } from "@/shared/ui-primitives";

/** 渲染独立的 Git 与收件箱开关块，位于编辑器设置上方。 */
export function GitSection() {
  const t = useT();
  const gitUiEnabled = usePreferencesStore((s) => s.gitUiEnabled);
  const gitTreeBadges = usePreferencesStore((s) => s.gitTreeBadges);
  const gitInboxEnabled = usePreferencesStore((s) => s.gitInboxEnabled);

  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-[12px] font-semibold tracking-tight">Git</h2>
      <SettingRow variant="surface"
        title={t("Git tools and agent branch awareness")}
        description={t(
          "Provide on-demand Git modal, Agent branch switcher, and turn diff cards; disable to hide completely.",
        )}
      >
        <Switch
          checked={gitUiEnabled}
          onCheckedChange={(value) => {
            void setGitUiEnabled(value);
            void agentClient
              .request(HOST_OPS.hostPolicySet, { gitUiEnabled: value })
              .catch(() => undefined);
          }}
        />
      </SettingRow>
      {gitUiEnabled && (
        <SettingRow variant="surface"
          title={t("Explorer Git status badges")}
          description={t(
            "Show M / A / U status badges and directory change dots in the file tree (off by default for clean browsing).",
          )}
        >
          <Switch
            checked={gitTreeBadges}
            onCheckedChange={(value) => void setGitTreeBadges(value)}
          />
        </SettingRow>
      )}
      <SettingRow variant="surface"
        title={t("Sidebar Git inbox")}
        description={t(
          "Show the GitHub notifications, issues, and pull requests tab in the right dock.",
        )}
      >
        <Switch
          checked={gitInboxEnabled}
          onCheckedChange={(value) => void setGitInboxEnabled(value)}
        />
      </SettingRow>
    </section>
  );
}
