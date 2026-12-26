import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { SettingSecretInput, SettingSelect } from "@/shared/ui-primitives";
import { json } from "@codemirror/lang-json";
import { openSearchPanel } from "@codemirror/search";
import { EditorView } from "@codemirror/view";
import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import ArrowUp01Icon from "@hugeicons/core-free-icons/ArrowUp01Icon";
import CodeIcon from "@hugeicons/core-free-icons/CodeIcon";
import FloppyDiskIcon from "@hugeicons/core-free-icons/FloppyDiskIcon";
import { HugeiconsIcon } from "@hugeicons/react";
import CodeMirror, { type ReactCodeMirrorRef } from "@uiw/react-codemirror";
import { useRef } from "react";
import type { JsonObject } from "./modelDashboard";

export const PROVIDER_API_PRESETS = [
  { value: "openai-completions", label: "openai-completions" },
  { value: "openai-responses", label: "openai-responses" },
  { value: "anthropic-messages", label: "anthropic-messages" },
  { value: "google-generative-ai", label: "google-generative-ai" },
] as const;

export const PROVIDER_FORM_KEYS = new Set(["baseUrl", "api", "apiKey", "name"]);

/** Pi 供应商表单 / JSON 双模式配置区（自 PiModelsPanel 拆出以保持单文件精简）。 */
export function PiProviderConfigSection({
  providerName,
  apiKey,
  baseUrl,
  currentApi,
  configText,
  parsedConfig,
  configError,
  mode,
  collapsed,
  dirty,
  busy,
  editorTheme,
  onToggleCollapse,
  onModeChange,
  onNameChange,
  onApiKeyChange,
  onConfigTextChange,
  onPatchConfig,
  onSave,
}: {
  providerName: string;
  apiKey: string;
  baseUrl: string;
  currentApi: string;
  configText: string;
  parsedConfig: JsonObject | null;
  configError: string;
  mode: "form" | "json";
  collapsed: boolean;
  dirty: boolean;
  busy: boolean;
  editorTheme: ReturnType<typeof import("@/modules/editor").useEditorThemeExt>;
  onToggleCollapse: () => void;
  onModeChange: (mode: "form" | "json") => void;
  onNameChange: (name: string) => void;
  onApiKeyChange: (key: string) => void;
  onConfigTextChange: (text: string) => void;
  onPatchConfig: (updater: (next: JsonObject) => void) => void;
  onSave: () => void;
}) {
  const editorRef = useRef<ReactCodeMirrorRef>(null);

  const apiOptions =
    currentApi && !PROVIDER_API_PRESETS.some((item) => item.value === currentApi)
      ? [...PROVIDER_API_PRESETS, { value: currentApi, label: currentApi }]
      : [...PROVIDER_API_PRESETS];
  const extraKeys = parsedConfig
    ? Object.keys(parsedConfig).filter((key) => !PROVIDER_FORM_KEYS.has(key))
    : [];

  return (
    <div
      className="space-y-2.5"
      onKeyDownCapture={(event) => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
          event.preventDefault();
          event.stopPropagation();
          if (!busy && dirty) onSave();
        }
        if (
          mode === "json" &&
          (event.ctrlKey || event.metaKey) &&
          event.key.toLowerCase() === "f"
        ) {
          event.preventDefault();
          event.stopPropagation();
          const view = editorRef.current?.view;
          if (view) openSearchPanel(view);
        }
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          aria-expanded={!collapsed}
          onClick={onToggleCollapse}
          className="flex items-center gap-1.5 text-left"
        >
          <span className="text-[11px] font-medium text-muted-foreground hover:text-foreground">
            供应商配置
          </span>
          {dirty && (
            <span
              className="size-1.5 rounded-full bg-[#8eacc9]"
              title="未保存"
            />
          )}
        </button>
        <div className="flex items-center gap-1">
          <Button
            size="icon-xs"
            variant="ghost"
            title={collapsed ? "展开供应商配置" : "折叠供应商配置"}
            aria-label={collapsed ? "展开供应商配置" : "折叠供应商配置"}
            onClick={onToggleCollapse}
          >
            <HugeiconsIcon
              icon={collapsed ? ArrowDown01Icon : ArrowUp01Icon}
              size={13}
            />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            disabled={!parsedConfig && mode === "json"}
            className={cn(mode === "json" && "bg-accent/70 text-foreground")}
            title={mode === "json" ? "切换为表单视图" : "切换为 JSON 编辑"}
            aria-label={mode === "json" ? "切换为表单视图" : "切换为 JSON 编辑"}
            onClick={() => {
              if (collapsed) onToggleCollapse();
              onModeChange(mode === "form" ? "json" : "form");
            }}
          >
            <HugeiconsIcon icon={CodeIcon} size={13} />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            disabled={busy || !dirty}
            title="保存供应商配置"
            aria-label="保存供应商配置"
            onClick={onSave}
          >
            <HugeiconsIcon icon={FloppyDiskIcon} size={13} />
          </Button>
        </div>
      </div>

      {!collapsed && (
        <>
          {mode === "form" && parsedConfig ? (
            <div className="space-y-2.5">
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <label className="space-y-1">
                  <span className="block text-[11px] text-muted-foreground">
                    名称
                  </span>
                  <Input
                    aria-label="供应商名称"
                    disabled={busy}
                    value={providerName}
                    className="px-2.5 text-[11px]"
                    onChange={(event) => onNameChange(event.target.value)}
                  />
                </label>
                <div className="space-y-1">
                  <span className="block text-[11px] text-muted-foreground">
                    API Key
                  </span>
                  <SettingSecretInput
                    ariaLabel="API Key"
                    toggleLabel="API Key"
                    disabled={busy}
                    value={apiKey}
                    className="pl-2.5"
                    onChange={onApiKeyChange}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <label className="space-y-1">
                  <span className="block text-[11px] text-muted-foreground">
                    Base URL
                  </span>
                  <Input
                    aria-label="Base URL"
                    disabled={busy}
                    value={baseUrl}
                    placeholder="https://api.example.com/v1"
                    className="px-2.5 font-mono text-[11px]"
                    onChange={(event) =>
                      onPatchConfig((next) => {
                        const val = event.target.value;
                        if (val) next.baseUrl = val;
                        else delete next.baseUrl;
                      })
                    }
                  />
                </label>
                <div className="space-y-1">
                  <span className="block text-[11px] text-muted-foreground">
                    协议
                  </span>
                  <SettingSelect
                    value={currentApi || "openai-completions"}
                    ariaLabel="协议"
                    className="w-full"
                    disabled={busy}
                    options={apiOptions}
                    onValueChange={(nextApi) =>
                      onPatchConfig((next) => {
                        next.api = nextApi;
                      })
                    }
                  />
                </div>
              </div>

              {extraKeys.length > 0 && (
                <button
                  type="button"
                  onClick={() => onModeChange("json")}
                  className="flex w-full items-center justify-between gap-2 rounded-md border border-border/40 bg-muted/20 px-2.5 py-1.5 text-left text-[11px] text-muted-foreground transition-colors hover:border-border/70 hover:text-foreground"
                >
                  <span className="truncate">
                    高级字段：{extraKeys.join("、")}
                  </span>
                  <span className="shrink-0 font-mono">JSON</span>
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-hidden rounded-lg border border-border/50">
              <CodeMirror
                ref={editorRef}
                value={configText}
                onChange={onConfigTextChange}
                height="180px"
                theme={editorTheme}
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

          {configError && (
            <p
              role="status"
              className="text-[11px] text-amber-600 dark:text-amber-300"
            >
              {configError}
            </p>
          )}
        </>
      )}
    </div>
  );
}
