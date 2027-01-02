import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { HOST_OPS, type HostOperation } from "@/shared/host-rpc";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import Search01Icon from "@hugeicons/core-free-icons/Search01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { useState } from "react";
import { choices, type SessionView } from "./types";

export function ComposerModelControls({
  session,
  nativePi,
  connected,
  starting,
  busy,
  modelOpen,
  modelLoading,
  modelLabel,
  activeModelName,
  modelPending,
  modelOrThinkingDisabled,
  configDisabled,
  modelConfigurationError,
  deferHint,
  onOpenModelPicker,
  onCloseModelPicker,
  onAction,
}: {
  session: SessionView;
  nativePi: boolean;
  connected: boolean;
  starting: boolean;
  busy: boolean;
  modelOpen: boolean;
  modelLoading: boolean;
  modelLabel: string;
  activeModelName?: string;
  modelPending: boolean;
  modelOrThinkingDisabled: boolean;
  configDisabled: boolean;
  modelConfigurationError?: string | null;
  deferHint: string;
  onOpenModelPicker: (open: boolean) => void;
  onCloseModelPicker: () => void;
  onAction: (operation: HostOperation, payload?: unknown) => Promise<unknown>;
}) {
  const [filter, setFilter] = useState("");

  return (
    <>
      {(nativePi || session.capabilities.supportsModelSelection) && (
        <Popover open={modelOpen} onOpenChange={onOpenModelPicker}>
          <PopoverTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              disabled={
                nativePi
                  ? !connected || starting || modelLoading || session.readOnly
                  : modelOrThinkingDisabled
              }
              className="agent-model-trigger"
              title={
                (session.model
                  ? `${session.model.provider ?? ""} / ${session.model.id}`
                  : "选择当前代理的模型") + deferHint
              }
            >
              {modelLabel}
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            className="w-64 max-w-[85vw] gap-1.5 rounded-xl p-2.5"
          >
            {nativePi && busy && activeModelName && (
              <p className="truncate px-1 text-[11px] text-muted-foreground">
                本轮使用：{activeModelName}
              </p>
            )}
            {modelConfigurationError && (
              <p role="status" className="px-1 text-xs text-destructive">
                {modelConfigurationError}
              </p>
            )}
            {nativePi && !session.instanceId && session.error && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void onAction(HOST_OPS.sessionConnect)}
              >
                重新连接当前会话
              </Button>
            )}
            <div className="flex items-center gap-1.5">
              <div className="relative min-w-0 flex-1">
                <HugeiconsIcon
                  icon={Search01Icon}
                  size={13}
                  className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground/75"
                />
                <Input
                  autoFocus
                  aria-label="搜索模型"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  className="h-7 w-full rounded-lg pl-7 pr-2 text-xs!"
                />
              </div>
              {nativePi && (
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className="size-7 shrink-0 text-muted-foreground hover:text-foreground"
                  disabled={modelLoading}
                  title={modelLoading ? "刷新中…" : "刷新模型列表"}
                  aria-label={modelLoading ? "刷新中…" : "刷新模型列表"}
                  onClick={() => onOpenModelPicker(true)}
                >
                  <HugeiconsIcon
                    icon={Refresh01Icon}
                    size={13}
                    className={modelLoading ? "animate-spin" : undefined}
                  />
                </Button>
              )}
            </div>
            {nativePi && !session.models.length && (
              <p className="p-1.5 text-xs text-muted-foreground">
                无可用模型，请检查模型配置。
              </p>
            )}
            <div className="reader-scrollbar max-h-64 overflow-y-auto">
              {session.models
                .filter((m) =>
                  `${m.provider ?? ""} ${m.name ?? ""} ${m.id}`
                    .toLowerCase()
                    .includes(filter.toLowerCase()),
                )
                .map((model) => (
                  <button
                    key={`${model.provider}:${model.id}`}
                    className="agent-model-option"
                    type="button"
                    disabled={modelLoading || Boolean(session.modelCatalogError)}
                    aria-current={
                      model.id === session.model?.id &&
                      model.provider === session.model?.provider
                    }
                    onClick={() => {
                      onCloseModelPicker();
                      void onAction(HOST_OPS.sessionModel, {
                        provider: model.provider,
                        modelId: model.id,
                      });
                    }}
                  >
                    <span>{model.name || model.id}</span>
                    <small>
                      {model.provider ? `${model.provider} / ` : ""}
                      {model.id}
                      {model.requiresReload ? " · 使用前加载新配置" : ""}
                    </small>
                  </button>
                ))}
            </div>
          </PopoverContent>
        </Popover>
      )}
      {(session.capabilities.supportsThinking ||
        modelPending ||
        (nativePi && session.modelPending)) && (
        <Select
          disabled={modelOrThinkingDisabled}
          value={session.thinkingLevel || undefined}
          onValueChange={(level) =>
            void onAction(HOST_OPS.sessionThinking, { level })
          }
        >
          <SelectTrigger
            size="sm"
            className="agent-composer-select"
            aria-label="思考等级"
            title={`思考等级${deferHint}`}
          >
            <SelectValue
              placeholder={modelPending ? "思考等级加载中…" : "思考等级"}
            >
              {modelPending && session.thinkingLevel
                ? session.thinkingLevel
                : undefined}
            </SelectValue>
          </SelectTrigger>
          <SelectContent position="popper" align="start">
            {session.thinkingLevels.map((level) => (
              <SelectItem key={level} value={level}>
                {level}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {session.configOptions
        .filter(
          (o) =>
            o.category !== "model" &&
            o.category !== "thought_level" &&
            o.category !== "thinking" &&
            !o.id.includes("thinking") &&
            o.id !== "model" &&
            !(
              session.capabilities.hidesModeConfigOption &&
              (o.id === "collaboration_mode" || o.id === "fast-mode")
            ),
        )
        .map((option) => {
          const optionChoices = choices(option);
          if (option.type === "boolean") {
            const checked = option.currentValue === "true";
            return (
              <label
                key={option.id}
                className="agent-setting-pill cursor-pointer"
                title={`${option.name}${deferHint}`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={configDisabled}
                  onChange={(e) =>
                    void onAction(HOST_OPS.sessionConfig, {
                      configId: option.id,
                      value: e.target.checked ? "true" : "false",
                    })
                  }
                />
                <span className="agent-setting-pill-label">{option.name}</span>
              </label>
            );
          }
          const selectableChoices = optionChoices.filter(
            (choice) => choice.value,
          );
          if (!selectableChoices.length) return null;
          return (
            <Select
              key={option.id}
              disabled={configDisabled}
              value={option.currentValue || undefined}
              onValueChange={(value) =>
                void onAction(HOST_OPS.sessionConfig, {
                  configId: option.id,
                  value,
                })
              }
            >
              <SelectTrigger
                size="sm"
                className="agent-composer-select"
                aria-label={option.name}
                title={`${option.name}${deferHint}`}
              >
                <SelectValue placeholder={option.name} />
              </SelectTrigger>
              <SelectContent position="popper" align="start">
                {selectableChoices.map((choice) => (
                  <SelectItem key={choice.value} value={choice.value}>
                    {choice.name || choice.label || choice.value}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          );
        })}
    </>
  );
}
