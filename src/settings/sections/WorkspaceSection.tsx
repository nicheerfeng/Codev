import { Switch } from "@/components/ui/switch";
import { useT } from "@/lib/i18n";
import { setShowHidden, usePreferencesStore } from "@/modules/settings";
import { SettingGroup, SettingRow } from "@/shared/ui-primitives";
import { GitSection } from "./GitSection";

/** 工作区：文件树与 Git 可见性。 */
export function WorkspaceSection() {
  const t = useT();
  const showHidden = usePreferencesStore((s) => s.showHidden);

  return (
    <>
      <SettingGroup title={t("Files")}>
        <SettingRow
          title={t("Show hidden files")}
          hint={t(
            "Include dot-prefixed files and folders (.env, .gitignore, .config) in the file explorer and search.",
          )}
          control={
            <Switch
              checked={showHidden}
              onCheckedChange={(value) => void setShowHidden(value)}
            />
          }
        />
      </SettingGroup>
      <GitSection />
    </>
  );
}
