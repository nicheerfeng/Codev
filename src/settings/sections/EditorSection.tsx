import { Switch } from "@/components/ui/switch";
import { useT } from "@/lib/i18n";
import {
  AUTO_SAVE_DELAY_MAX,
  AUTO_SAVE_DELAY_MIN,
  clampAutoSaveDelay,
  clampEditorWordWrapColumn,
  EDITOR_FONT_SIZES,
  EDITOR_WORD_WRAP_COLUMN_MAX,
  EDITOR_WORD_WRAP_COLUMN_MIN,
  setEditorAutoSave,
  setEditorAutoSaveDelay,
  setEditorFontSize,
  setEditorWordWrap,
  setEditorWordWrapColumn,
  setMarkdownDefaultView,
  usePreferencesStore,
} from "@/modules/settings";
import {
  SettingCard,
  SettingNumberInput,
  SettingRow,
  SettingSelect,
} from "@/shared/ui-primitives";

const AUTO_SAVE_STEP = 100;

/** 渲染紧凑的字体、换行和自动保存设置 */
export function EditorSection() {
  const t = useT();
  const editorFontSize = usePreferencesStore((s) => s.editorFontSize);
  const editorWordWrap = usePreferencesStore((s) => s.editorWordWrap);
  const editorWordWrapColumn = usePreferencesStore(
    (s) => s.editorWordWrapColumn,
  );
  const markdownDefaultView = usePreferencesStore((s) => s.markdownDefaultView);
  const editorAutoSave = usePreferencesStore((s) => s.editorAutoSave);
  const editorAutoSaveDelay = usePreferencesStore((s) => s.editorAutoSaveDelay);

  return (
    <SettingCard>
      <SettingRow
        title={t("Font size")}
        control={
          <SettingSelect
            value={String(editorFontSize)}
            onValueChange={(value) => void setEditorFontSize(Number(value))}
            ariaLabel={t("Font size")}
            options={EDITOR_FONT_SIZES.map((size) => ({
              value: String(size),
              label: `${size}px`,
            }))}
          />
        }
      />

      <SettingRow
        title={t("Word wrap")}
        control={
          <Switch
            checked={editorWordWrap}
            onCheckedChange={(value) => void setEditorWordWrap(value)}
          />
        }
      />

      {editorWordWrap && (
        <SettingRow
          indented
          title={t("Wrap column")}
          control={
            <SettingNumberInput
              width="compact"
              min={EDITOR_WORD_WRAP_COLUMN_MIN}
              max={EDITOR_WORD_WRAP_COLUMN_MAX}
              clamp={clampEditorWordWrapColumn}
              unit="列"
              value={editorWordWrapColumn}
              onChange={(value) => void setEditorWordWrapColumn(value)}
            />
          }
        />
      )}

      <SettingRow
        title={t("Markdown default view")}
        control={
          <SettingSelect<"rendered" | "raw">
            value={markdownDefaultView}
            onValueChange={(value) => void setMarkdownDefaultView(value)}
            ariaLabel={t("Markdown default view")}
            options={[
              { value: "rendered", label: t("Rendered") },
              { value: "raw", label: t("Raw") },
            ]}
          />
        }
      />

      <SettingRow
        title={t("Auto save")}
        control={
          <Switch
            checked={editorAutoSave}
            onCheckedChange={(value) => void setEditorAutoSave(value)}
          />
        }
      />

      {editorAutoSave && (
        <SettingRow
          indented
          title={t("Auto save delay")}
          control={
            <SettingNumberInput
              width="default"
              min={AUTO_SAVE_DELAY_MIN}
              max={AUTO_SAVE_DELAY_MAX}
              step={AUTO_SAVE_STEP}
              clamp={clampAutoSaveDelay}
              unit="ms"
              value={editorAutoSaveDelay}
              onChange={(value) => void setEditorAutoSaveDelay(value)}
            />
          }
        />
      )}
    </SettingCard>
  );
}
