import { Switch } from "@/components/ui/switch";
import { useT } from "@/lib/i18n";
import {
  AGENT_HOST_PLUGIN_ID,
  JSON_FORMATTER_PLUGIN_ID,
  NOTEPAD_PLUGIN_ID,
  setPluginEnabled,
  TEXT_DIFF_PLUGIN_ID,
  usePluginStore,
} from "@/modules/plugins";
import { SettingCard, SettingRow } from "@/shared/ui-primitives";
import { useEffect } from "react";

export function PluginsSection() {
  const t = useT();
  const enabled = usePluginStore((s) => s.enabled);
  const init = usePluginStore((s) => s.init);
  useEffect(() => {
    void init();
  }, [init]);

  const items = [
    {
      id: AGENT_HOST_PLUGIN_ID,
      title: t("Agent Workspace"),
      info: t(
        "Multi-agent chat workspace, task orchestration, and mobile remote control",
      ),
    },
    {
      id: JSON_FORMATTER_PLUGIN_ID,
      title: t("JSON/JSONL Formatter"),
      info: t(
        "Paste JSON or JSONL into an independent formatter page, then search and compare it",
      ),
    },
    {
      id: TEXT_DIFF_PLUGIN_ID,
      title: t("Text Diff"),
      info: t(
        "Compare two texts in aligned editors with automatic difference highlighting",
      ),
    },
    {
      id: NOTEPAD_PLUGIN_ID,
      title: t("Notepad"),
      info: t("Floating project todo notepad"),
    },
  ];

  return (
    <SettingCard>
      {items.map((item) => (
        <SettingRow
          key={item.id}
          title={item.title}
          info={item.info}
          control={
            <Switch
              checked={enabled[item.id]}
              onCheckedChange={(value) => void setPluginEnabled(item.id, value)}
            />
          }
        />
      ))}
    </SettingCard>
  );
}
