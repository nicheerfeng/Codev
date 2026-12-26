import { Input } from "@/components/ui/input";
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
import { SettingCard, SettingRow, SettingSelect } from "@/shared/ui-primitives";
import { useEffect, useState } from "react";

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
        <WordWrapColumnInput
          value={editorWordWrapColumn}
          onChange={(value) => void setEditorWordWrapColumn(value)}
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
        <AutoSaveDelayInput
          value={editorAutoSaveDelay}
          onChange={(value) => void setEditorAutoSaveDelay(value)}
        />
      )}
    </SettingCard>
  );
}

/** 渲染自动保存延迟输入 */
function AutoSaveDelayInput({
  value,
  onChange,
}: {
  value: number;
  onChange: (value: number) => void;
}) {
  const t = useT();
  const [draft, setDraft] = useState(String(value));

  useEffect(() => setDraft(String(value)), [value]);

  const commit = () => {
    const parsed = Number(draft);
    if (!Number.isFinite(parsed)) {
      setDraft(String(value));
      return;
    }
    const next = clampAutoSaveDelay(parsed);
    setDraft(String(next));
    if (next !== value) onChange(next);
  };

  return (
    <SettingRow
      indented
      title={t("Auto save delay")}
      control={
        <div className="flex shrink-0 items-center gap-1.5">
          <Input
            type="number"
            min={AUTO_SAVE_DELAY_MIN}
            max={AUTO_SAVE_DELAY_MAX}
            step={AUTO_SAVE_STEP}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
            }}
            className="h-7 w-16 px-2 text-right text-[11px] tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
          />
          <span className="text-[10px] text-muted-foreground">ms</span>
        </div>
      }
    />
  );
}

/** 渲染软换行列数输入 */
function WordWrapColumnInput({
  value,
  onChange,
}: {
  value: number;
  onChange: (value: number) => void;
}) {
  const t = useT();
  const [draft, setDraft] = useState(String(value));

  useEffect(() => setDraft(String(value)), [value]);

  const commit = () => {
    const parsed = Number(draft);
    if (!Number.isFinite(parsed)) {
      setDraft(String(value));
      return;
    }
    const next = clampEditorWordWrapColumn(parsed);
    setDraft(String(next));
    if (next !== value) onChange(next);
  };

  return (
    <SettingRow
      indented
      title={t("Wrap column")}
      control={
        <div className="flex shrink-0 items-center gap-1.5">
          <Input
            type="number"
            min={EDITOR_WORD_WRAP_COLUMN_MIN}
            max={EDITOR_WORD_WRAP_COLUMN_MAX}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
            }}
            className="h-7 w-16 px-2 text-right text-[11px] tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
          />
          <span className="text-[10px] text-muted-foreground">列</span>
        </div>
      }
    />
  );
}
