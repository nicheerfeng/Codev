import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/lib/i18n";
import { usePreferencesStore } from "@/modules/settings";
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
} from "@/modules/settings";
import { useEffect, useState } from "react";
import { SettingGroup, SettingRow } from "@/shared/ui-primitives";

const AUTO_SAVE_STEP = 100;

/** 编辑器：文本、Markdown 阅读与保存策略。 */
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
    <>
      <SettingGroup title={t("Text")}>
        <SettingRow
          title={t("Font size")}
          control={
            <Select
              value={String(editorFontSize)}
              onValueChange={(value) => void setEditorFontSize(Number(value))}
            >
              <SelectTrigger
                size="sm"
                className="w-20"
                aria-label={t("Font size")}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {EDITOR_FONT_SIZES.map((size) => (
                  <SelectItem key={size} value={String(size)}>
                    {size}px
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
        <SettingRow
          title={t("Word wrap")}
          control={
            <>
              {editorWordWrap && (
                <WordWrapColumnInput
                  value={editorWordWrapColumn}
                  onChange={(value) => void setEditorWordWrapColumn(value)}
                />
              )}
              <Switch
                checked={editorWordWrap}
                onCheckedChange={(value) => void setEditorWordWrap(value)}
              />
            </>
          }
        />
      </SettingGroup>
      <SettingGroup title="Markdown">
        <SettingRow
          title={t("Markdown default view")}
          control={
            <Select
              value={markdownDefaultView}
              onValueChange={(value) =>
                void setMarkdownDefaultView(value as "rendered" | "raw")
              }
            >
              <SelectTrigger
                size="sm"
                className="w-24"
                aria-label={t("Markdown default view")}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="rendered">{t("Rendered")}</SelectItem>
                <SelectItem value="raw">{t("Raw")}</SelectItem>
              </SelectContent>
            </Select>
          }
        />
      </SettingGroup>
      <SettingGroup title={t("Saving")}>
        <SettingRow
          title={t("Auto save")}
          hint={t(
            "Automatically save files after a delay when changes are detected.",
          )}
          control={
            <>
              {editorAutoSave && (
                <AutoSaveDelayInput
                  value={editorAutoSaveDelay}
                  onChange={(value) => void setEditorAutoSaveDelay(value)}
                />
              )}
              <Switch
                checked={editorAutoSave}
                onCheckedChange={(value) => void setEditorAutoSave(value)}
              />
            </>
          }
        />
      </SettingGroup>
    </>
  );
}

function DelayInput({
  value,
  min,
  max,
  step,
  unit,
  onChange,
}: {
  value: number;
  min: number;
  max: number;
  step?: number;
  unit: string;
  onChange: (value: number) => void;
}) {
  const [draft, setDraft] = useState(String(value));

  useEffect(() => setDraft(String(value)), [value]);

  const commit = () => {
    const parsed = Number(draft);
    if (!Number.isFinite(parsed)) {
      setDraft(String(value));
      return;
    }
    const next = Math.min(max, Math.max(min, parsed));
    setDraft(String(next));
    if (next !== value) onChange(next);
  };

  return (
    <div className="flex items-center gap-1.5">
      <Input
        type="number"
        min={min}
        max={max}
        step={step}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
        className="h-7 w-16 px-2 text-right text-[11px] tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
      />
      <span className="text-[11px] text-muted-foreground">{unit}</span>
    </div>
  );
}

function AutoSaveDelayInput({
  value,
  onChange,
}: {
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <DelayInput
      value={value}
      min={AUTO_SAVE_DELAY_MIN}
      max={AUTO_SAVE_DELAY_MAX}
      step={AUTO_SAVE_STEP}
      unit="ms"
      onChange={(next) => onChange(clampAutoSaveDelay(next))}
    />
  );
}

function WordWrapColumnInput({
  value,
  onChange,
}: {
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <DelayInput
      value={value}
      min={EDITOR_WORD_WRAP_COLUMN_MIN}
      max={EDITOR_WORD_WRAP_COLUMN_MAX}
      unit="列"
      onChange={(next) => onChange(clampEditorWordWrapColumn(next))}
    />
  );
}
