import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import CodeMirror, { type ReactCodeMirrorRef } from "@uiw/react-codemirror";
import { json } from "@codemirror/lang-json";
import { EditorView } from "@codemirror/view";
import { openSearchPanel } from "@codemirror/search";
import { HugeiconsIcon } from "@hugeicons/react";
import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import CodeIcon from "@hugeicons/core-free-icons/CodeIcon";
import Copy01Icon from "@hugeicons/core-free-icons/Copy01Icon";
import Delete02Icon from "@hugeicons/core-free-icons/Delete02Icon";
import FlashIcon from "@hugeicons/core-free-icons/FlashIcon";
import FloppyDiskIcon from "@hugeicons/core-free-icons/FloppyDiskIcon";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useEditorThemeExt } from "@/modules/editor";
import { SettingStatusDot } from "@/shared/ui-primitives";
import { parseConfigObject, type JsonObject } from "./modelDashboard";

const MODEL_FORM_KEYS = new Set([
  "id",
  "name",
  "reasoning",
  "input",
  "contextWindow",
  "maxTokens",
]);

function tryParseObject(text: string): JsonObject | null {
  try {
    return parseConfigObject(text, "Model");
  } catch {
    return null;
  }
}

function patchObjectText(
  text: string,
  updater: (next: JsonObject) => void,
): string | null {
  const parsed = tryParseObject(text);
  if (!parsed) return null;
  const next: JsonObject = { ...parsed };
  updater(next);
  return JSON.stringify(next, null, 2);
}

/** 按钮二次点击确认删除，移开焦点即取消确认。 */
export function ModelRemoveButton({
  label,
  disabled,
  onRemove,
}: {
  label: string;
  disabled: boolean;
  onRemove: () => void;
}) {
  const t = useT();
  const [armed, setArmed] = useState(false);
  return (
    <Button
      variant="ghost"
      size={armed ? "xs" : "icon-xs"}
      disabled={disabled}
      aria-label={
        armed ? t("Confirm {label}").replace("{label}", label) : label
      }
      title={
        armed ? t("Click again to {label}").replace("{label}", label) : label
      }
      onBlur={() => setArmed(false)}
      onClick={() => {
        if (armed) {
          setArmed(false);
          onRemove();
        } else setArmed(true);
      }}
    >
      {armed ? t("Confirm delete") : <HugeiconsIcon icon={Delete02Icon} size={13} />}
    </Button>
  );
}

/** 内嵌横向折叠模型配置卡：卡头优先展示模型 ID，展开后支持结构化表单与 JSON 无损双模式。 */
export function PiModelCard({
  title,
  label,
  text,
  error,
  dirty,
  busy,
  expanded = false,
  onToggleExpand,
  onChange,
  onSave,
  onRemove,
  onDuplicate,
  onTest,
  testStatus,
}: {
  title: ReactNode;
  label: string;
  text: string;
  error?: string;
  dirty: boolean;
  busy: boolean;
  expanded?: boolean;
  onToggleExpand?: () => void;
  onChange: (value: string) => void;
  onSave: () => void;
  onRemove: () => void;
  onDuplicate?: () => void;
  onTest?: () => void;
  testStatus?: string;
}) {
  const t = useT();
  const editor = useRef<ReactCodeMirrorRef>(null);
  const theme = useEditorThemeExt();
  const [mode, setMode] = useState<"form" | "json">("form");

  const parsed = useMemo(() => tryParseObject(text), [text]);
  const effectiveMode: "form" | "json" = parsed ? mode : "json";

  useEffect(() => {
    const view = editor.current?.view;
    if (view && view.state.doc.toString() !== text)
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text },
      });
  }, [text, expanded, effectiveMode]);

  /** 打开当前卡片内部搜索，避免触发线程搜索。 */
  const search = () => {
    if (editor.current?.view) openSearchPanel(editor.current.view);
  };

  const applyPatch = (updater: (next: JsonObject) => void) => {
    const nextText = patchObjectText(text, updater);
    if (nextText !== null) onChange(nextText);
  };

  const modelId = typeof parsed?.id === "string" ? parsed.id.trim() : "";
  const modelName = typeof parsed?.name === "string" ? parsed.name.trim() : "";
  const reasoning = parsed?.reasoning === true;
  const inputList = Array.isArray(parsed?.input)
    ? parsed.input.filter((item): item is string => typeof item === "string")
    : [];
  const supportsImage = inputList.includes("image");
  const contextWindow =
    typeof parsed?.contextWindow === "number" ? String(parsed.contextWindow) : "";
  const maxTokens =
    typeof parsed?.maxTokens === "number" ? String(parsed.maxTokens) : "";
  const extraKeys = parsed
    ? Object.keys(parsed).filter((key) => !MODEL_FORM_KEYS.has(key))
    : [];

  const headerPrimary = modelId || modelName;

  return (
    <section
      aria-label={label}
      className={cn(
        "flex min-w-0 flex-col overflow-hidden rounded-lg border transition-colors",
        expanded
          ? "border-border/65 bg-card/45"
          : "border-border/35 bg-card/25 hover:border-border/60",
      )}
      onKeyDownCapture={(event) => {
        if (
          (event.ctrlKey || event.metaKey) &&
          event.key.toLowerCase() === "s"
        ) {
          event.preventDefault();
          event.stopPropagation();
          if (!busy && dirty) onSave();
        }
        if (
          expanded &&
          effectiveMode === "json" &&
          (event.ctrlKey || event.metaKey) &&
          event.key.toLowerCase() === "f"
        ) {
          event.preventDefault();
          event.stopPropagation();
          search();
        }
      }}
    >
      <div className="flex h-[34px] shrink-0 items-center gap-1 px-2.5">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={onToggleExpand}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          <HugeiconsIcon
            icon={expanded ? ArrowDown01Icon : ArrowRight01Icon}
            size={13}
            className="shrink-0 text-muted-foreground/65"
          />
          {headerPrimary ? (
            <span
              title={
                modelId && modelName && modelId !== modelName
                  ? `${modelId} (${modelName})`
                  : headerPrimary
              }
              className={cn(
                "truncate text-[12px] font-medium text-foreground/90",
                modelId && "font-mono text-[11.5px]",
              )}
            >
              {headerPrimary}
            </span>
          ) : (
            <div className="min-w-0 flex-1 text-[12px] font-medium text-foreground/90">
              {title}
            </div>
          )}
          {dirty && (
            <SettingStatusDot
              tone="dirty"
              title={t("Unsaved")}
              ariaLabel={t("Unsaved")}
            />
          )}
        </button>

        <div className="flex shrink-0 items-center gap-0.5">
          {expanded && (
            <>
              <Button
                variant="ghost"
                size="icon-xs"
                disabled={!parsed && effectiveMode === "json"}
                className={cn(
                  effectiveMode === "json" && "bg-accent/70 text-foreground",
                )}
                aria-label={
                  effectiveMode === "json"
                    ? t("Switch to form view")
                    : t("Switch to JSON editor")
                }
                title={
                  effectiveMode === "json"
                    ? t("Switch to form view")
                    : t("Switch to JSON editor")
                }
                onClick={() =>
                  setMode((current) => (current === "form" ? "json" : "form"))
                }
              >
                <HugeiconsIcon icon={CodeIcon} size={13} />
              </Button>
              <Button
                variant="ghost"
                size="icon-xs"
                disabled={busy || !dirty}
                aria-label={t("Save {label}").replace("{label}", label)}
                title={t("Save this model")}
                onClick={onSave}
              >
                <HugeiconsIcon icon={FloppyDiskIcon} size={13} />
              </Button>
            </>
          )}
          {onTest && (
            <Button
              variant="ghost"
              size="icon-xs"
              disabled={busy}
              aria-label={t("Test {label}").replace("{label}", label)}
              title={t("Test model connection")}
              onClick={onTest}
            >
              <HugeiconsIcon icon={FlashIcon} size={13} />
            </Button>
          )}
          {onDuplicate && (
            <Button
              variant="ghost"
              size="icon-xs"
              disabled={busy}
              aria-label={t("Duplicate {label}").replace("{label}", label)}
              title={t("Duplicate as new model")}
              onClick={onDuplicate}
            >
              <HugeiconsIcon icon={Copy01Icon} size={13} />
            </Button>
          )}
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                disabled={busy}
                aria-label={t("More actions for {name}").replace("{name}", label)}
                title={t("More actions")}
                className="text-muted-foreground/70 hover:text-foreground"
              >
                ···
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-28 rounded-lg">
              <DropdownMenuItem
                className="text-xs"
                variant="destructive"
                onSelect={onRemove}
              >
                {t("Delete model")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {expanded && (
        <div className="border-t border-border/35 bg-background/20 px-3 py-3">

          {effectiveMode === "form" && parsed ? (
            <div className="space-y-2.5">
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <label className="space-y-1">
                  <span className="block text-[10px] text-muted-foreground">
                    {t("Model ID")}
                  </span>
                  <Input
                    aria-label={t("Model ID")}
                    disabled={busy}
                    value={typeof parsed.id === "string" ? parsed.id : ""}
                    placeholder={t("e.g. gpt-5.4 / deepseek-chat")}
                    className="h-7 font-mono text-[11px]"
                    onChange={(event) =>
                      applyPatch((next) => {
                        next.id = event.target.value;
                      })
                    }
                  />
                </label>

                <label className="space-y-1">
                  <span className="block text-[10px] text-muted-foreground">
                    {t("Display name")}
                  </span>
                  <Input
                    aria-label={t("Display name")}
                    disabled={busy}
                    value={typeof parsed.name === "string" ? parsed.name : ""}
                    placeholder={t("Leave blank to use model ID")}
                    className="h-7 text-[11px]"
                    onChange={(event) =>
                      applyPatch((next) => {
                        const val = event.target.value;
                        if (val) next.name = val;
                        else delete next.name;
                      })
                    }
                  />
                </label>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <label className="space-y-1">
                  <span className="block text-[10px] text-muted-foreground">
                    {t("Context window")}
                  </span>
                  <Input
                    aria-label={t("Context window")}
                    disabled={busy}
                    inputMode="numeric"
                    value={contextWindow}
                    placeholder={t("e.g. 128000")}
                    className="h-7 font-mono text-[11px]"
                    onChange={(event) => {
                      const raw = event.target.value.trim();
                      if (raw !== "" && !/^\d+$/.test(raw)) return;
                      applyPatch((next) => {
                        if (raw === "") delete next.contextWindow;
                        else next.contextWindow = Number(raw);
                      });
                    }}
                  />
                </label>
                <label className="space-y-1">
                  <span className="block text-[10px] text-muted-foreground">
                    {t("Max output")}
                  </span>
                  <Input
                    aria-label={t("Max output")}
                    disabled={busy}
                    inputMode="numeric"
                    value={maxTokens}
                    placeholder={t("e.g. 16384")}
                    className="h-7 font-mono text-[11px]"
                    onChange={(event) => {
                      const raw = event.target.value.trim();
                      if (raw !== "" && !/^\d+$/.test(raw)) return;
                      applyPatch((next) => {
                        if (raw === "") delete next.maxTokens;
                        else next.maxTokens = Number(raw);
                      });
                    }}
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 gap-2 border-t border-border/35 pt-2.5 sm:grid-cols-2 sm:gap-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-foreground/85">
                    {t("Supports reasoning")}
                  </span>
                  <Switch
                    size="sm"
                    disabled={busy}
                    checked={reasoning}
                    aria-label={t("Supports reasoning")}
                    onCheckedChange={(checked) =>
                      applyPatch((next) => {
                        if (checked) next.reasoning = true;
                        else delete next.reasoning;
                      })
                    }
                  />
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-foreground/85">
                    {t("Supports image input")}
                  </span>
                  <Switch
                    size="sm"
                    disabled={busy}
                    checked={supportsImage}
                    aria-label={t("Supports image input")}
                    onCheckedChange={(checked) =>
                      applyPatch((next) => {
                        const current = Array.isArray(next.input)
                          ? next.input.filter(
                              (item): item is string => typeof item === "string",
                            )
                          : ["text"];
                        const withText = current.includes("text")
                          ? current
                          : ["text", ...current];
                        const updated = checked
                          ? Array.from(new Set([...withText, "image"]))
                          : withText.filter((item) => item !== "image");
                        next.input = updated;
                      })
                    }
                  />
                </div>
              </div>

              {extraKeys.length > 0 && (
                <button
                  type="button"
                  onClick={() => setMode("json")}
                  className="flex w-full items-center justify-between gap-2 rounded-md border border-border/40 bg-muted/20 px-2.5 py-1.5 text-left text-[10px] text-muted-foreground transition-colors hover:border-border/70 hover:text-foreground"
                >
                  <span className="truncate">
                    {t("Advanced fields: {fields}").replace(
                      "{fields}",
                      extraKeys.join(", "),
                    )}
                  </span>
                  <span className="shrink-0 font-mono">JSON</span>
                </button>
              )}
            </div>
          ) : (
            <div className="h-[240px] min-w-0 overflow-hidden rounded-lg border border-border/50">
              <CodeMirror
                ref={editor}
                value={text}
                onChange={onChange}
                height="240px"
                className="h-full"
                theme={theme}
                extensions={[json(), EditorView.lineWrapping]}
                editable={!busy}
                basicSetup={{
                  highlightActiveLine: false,
                  highlightSelectionMatches: false,
                  foldGutter: true,
                }}
              />
            </div>
          )}
        </div>
      )}

      {error && (
        <p
          role="status"
          className="reader-scrollbar max-h-16 shrink-0 overflow-auto border-t border-border/35 px-3 py-1.5 text-[11px] text-amber-600 dark:text-amber-300"
        >
          {error}
        </p>
      )}
      {testStatus && (
        <p
          role="status"
          className="reader-scrollbar max-h-16 shrink-0 overflow-auto border-t border-border/35 px-3 py-1.5 text-[11px] text-muted-foreground"
        >
          {testStatus}
        </p>
      )}
    </section>
  );
}
