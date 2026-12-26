import { useEffect } from "react";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/lib/i18n";
import {
  AGENT_HOST_PLUGIN_ID,
  JSON_FORMATTER_PLUGIN_ID,
  TEXT_DIFF_PLUGIN_ID,
  NOTEPAD_PLUGIN_ID,
  setPluginEnabled,
  usePluginStore,
} from "@/modules/plugins";
import { SettingGroup, SettingRow } from "@/shared/ui-primitives";

export function PluginsSection() {
  const t = useT();
  const enabled = usePluginStore((s) => s.enabled);
  const init = usePluginStore((s) => s.init);
  useEffect(() => {
    void init();
  }, [init]);
  return (
    <SettingGroup title={t("Built-in features")}>
      <SettingRow
        title={t("Agent Workspace")}
        hint={t(
          "Unified Rust agent host with native Pi sessions, standalone runtimes, and mobile remote control.",
        )}
        control={
          <Switch
            checked={enabled[AGENT_HOST_PLUGIN_ID]}
            onCheckedChange={(value) =>
              void setPluginEnabled(AGENT_HOST_PLUGIN_ID, value)
            }
          />
        }
      />
      <SettingRow
        title={t("JSON/JSONL Formatter")}
        control={
          <Switch
            checked={enabled[JSON_FORMATTER_PLUGIN_ID]}
            onCheckedChange={(value) =>
              void setPluginEnabled(JSON_FORMATTER_PLUGIN_ID, value)
            }
          />
        }
      />
      <SettingRow
        title={t("Text Diff")}
        control={
          <Switch
            checked={enabled[TEXT_DIFF_PLUGIN_ID]}
            onCheckedChange={(value) =>
              void setPluginEnabled(TEXT_DIFF_PLUGIN_ID, value)
            }
          />
        }
      />
      <SettingRow
        title={t("Notepad")}
        control={
          <Switch
            checked={enabled[NOTEPAD_PLUGIN_ID]}
            onCheckedChange={(value) =>
              void setPluginEnabled(NOTEPAD_PLUGIN_ID, value)
            }
          />
        }
      />
    </SettingGroup>
  );
}
