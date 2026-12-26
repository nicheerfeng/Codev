import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { confirmDialog } from "@/lib/confirmDialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { HugeiconsIcon } from "@hugeicons/react";
import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import ArrowUp01Icon from "@hugeicons/core-free-icons/ArrowUp01Icon";
import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon";
import CodeIcon from "@hugeicons/core-free-icons/CodeIcon";
import DragDropVerticalIcon from "@hugeicons/core-free-icons/DragDropVerticalIcon";
import FloppyDiskIcon from "@hugeicons/core-free-icons/FloppyDiskIcon";
import PlusSignIcon from "@hugeicons/core-free-icons/PlusSignIcon";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import ViewIcon from "@hugeicons/core-free-icons/ViewIcon";
import ViewOffIcon from "@hugeicons/core-free-icons/ViewOffIcon";
import CodeMirror, { type ReactCodeMirrorRef } from "@uiw/react-codemirror";
import { json } from "@codemirror/lang-json";
import { openSearchPanel } from "@codemirror/search";
import { EditorView } from "@codemirror/view";
import { useEditorThemeExt } from "@/modules/editor";
import { PiModelCard } from "./PiModelCard";
import {
  MODEL_EXAMPLE,
  PROVIDER_EXAMPLE,
  duplicateModel,
  joinModelConfig,
  mergeCardSave,
  modelDraftLabel,
  parseConfigObject,
  splitModelConfig,
  type JsonObject,
  type ModelDashboard,
  type ProviderDraft,
} from "./modelDashboard";
import {
  getProviderOrderStorageKey,
  hitTestProviderItem,
  loadProviderOrder,
  reorderProviderIds,
  saveProviderOrder,
  sortByProviderOrder,
} from "./providerOrder";
import { useAgentStore } from "./store";
import {
  SettingNote,
  SettingSectionHeader,
  SettingSelect,
  usePointerReorder,
} from "@/shared/ui-primitives";
import { HOST_OPS } from "@/shared/host-rpc";

type ModelFile = { path: string; content: string | null };

const PROVIDER_API_PRESETS = [
  { value: "openai-completions", label: "openai-completions" },
  { value: "openai-responses", label: "openai-responses" },
  { value: "anthropic-messages", label: "anthropic-messages" },
  { value: "google-generative-ai", label: "google-generative-ai" },
] as const;

const PROVIDER_FORM_KEYS = new Set(["baseUrl", "api", "apiKey", "name"]);

function tryParseObject(text: string): JsonObject | null {
  try {
    return parseConfigObject(text, "服务商配置");
  } catch {
    return null;
  }
}

function publicConfig(provider: ProviderDraft) {
  const config = parseConfigObject(provider.text, "服务商配置");
  delete config.name;
  if (typeof config.apiKey === "string") delete config.apiKey;
  return JSON.stringify(config, null, 2);
}

function apiKey(provider: ProviderDraft) {
  const value = parseConfigObject(provider.text, "服务商配置").apiKey;
  return typeof value === "string" ? value : undefined;
}

export function PiModelsPanel({
  onDirtyChange,
}: {
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [draft, setDraft] = useState<ModelDashboard | null>(null);
  const [saved, setSaved] = useState<ModelDashboard | null>(null);
  const [expandedKey, setExpandedKey] = useState("");
  const [expandedModelKey, setExpandedModelKey] = useState("");
  const [providerOrder, setProviderOrder] = useState<string[]>(() =>
    loadProviderOrder(getProviderOrderStorageKey("pi")),
  );
  const [configs, setConfigs] = useState<Record<string, string>>({});
  const [keys, setKeys] = useState<Record<string, string | undefined>>({});
  const [showKeyMap, setShowKeyMap] = useState<Record<string, boolean>>({});
  const [configCollapsedMap, setConfigCollapsedMap] = useState<
    Record<string, boolean>
  >({});
  const [providerModes, setProviderModes] = useState<
    Record<string, "form" | "json">
  >({});
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [reloadSeq, setReloadSeq] = useState(0);
  const [message, setMessage] = useState("");
  const [testResults, setTestResults] = useState<Record<string, string>>({});
  const [discoveredMap, setDiscoveredMap] = useState<Record<string, string[]>>(
    {},
  );
  const [discoveringKey, setDiscoveringKey] = useState("");
  const [discoverErrorMap, setDiscoverErrorMap] = useState<
    Record<string, string>
  >({});
  const [discoverQueryMap, setDiscoverQueryMap] = useState<
    Record<string, string>
  >({});
  const [discoverOpenMap, setDiscoverOpenMap] = useState<
    Record<string, boolean>
  >({});
  const expected = useRef<string | null>(null);
  const mounted = useRef(true);
  const listRef = useRef<HTMLUListElement | null>(null);
  const editorRefs = useRef<Record<string, ReactCodeMirrorRef | null>>({});
  const report = useAgentStore.getState().report;
  const editorTheme = useEditorThemeExt();
  const orderStorageKey = getProviderOrderStorageKey("pi");

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    setBusy(true);
    void useAgentStore
      .getState()
      .command<ModelFile>(HOST_OPS.piModelsRead)
      .then((file) => {
        if (!active) return;
        const dashboard = splitModelConfig(file.content ?? '{"providers":{}}');
        expected.current = file.content;
        setDraft(dashboard);
        setSaved(dashboard);
        setExpandedKey((prev) =>
          prev && dashboard.providers.some((item) => item.key === prev)
            ? prev
            : "",
        );
        setConfigs(
          Object.fromEntries(
            dashboard.providers.map((item) => [item.key, publicConfig(item)]),
          ),
        );
        setKeys(
          Object.fromEntries(
            dashboard.providers.map((item) => [item.key, apiKey(item)]),
          ),
        );
      })
      .catch((error) => {
        if (active) setMessage(String(error));
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [reloadSeq]);

  const dirty =
    !!draft &&
    !!saved &&
    (JSON.stringify(draft) !== JSON.stringify(saved) ||
      draft.providers.some((item) => {
        const previous = saved.providers.find(
          (value) => value.key === item.key,
        );
        return (
          !previous ||
          configs[item.key] !== publicConfig(previous) ||
          keys[item.key] !== apiKey(previous)
        );
      }));

  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

  const isProviderDirty = (item: ProviderDraft) => {
    const previous = saved?.providers.find((value) => value.key === item.key);
    return (
      !previous ||
      item.name !== previous.name ||
      configs[item.key] !== publicConfig(previous) ||
      keys[item.key] !== apiKey(previous)
    );
  };

  const updateProvider = (providerKey: string, change: Partial<ProviderDraft>) =>
    setDraft(
      (current) =>
        current && {
          ...current,
          providers: current.providers.map((item) =>
            item.key === providerKey ? { ...item, ...change } : item,
          ),
        },
    );

  const write = async (next: ModelDashboard) => {
    const content = joinModelConfig(next);
    const result = await useAgentStore
      .getState()
      .command<{ catalogError?: string | null }>(HOST_OPS.piModelsSave, {
        content,
        expected: expected.current,
      });
    expected.current = content;
    setSaved(next);
    setMessage(
      result.catalogError
        ? `已保存，但模型目录刷新失败：${result.catalogError}`
        : "已保存",
    );
  };

  const save = async (providerKey: string, modelKey?: string) => {
    if (!draft || !saved || busy) return;
    const provider = draft.providers.find((item) => item.key === providerKey);
    const savedProvider = saved.providers.find(
      (item) => item.key === providerKey,
    );
    if (!provider) return;
    setBusy(true);
    try {
      if (modelKey && savedProvider) {
        await write(mergeCardSave(draft, saved, providerKey, modelKey));
        return;
      }
      const config = parseConfigObject(
        configs[providerKey] ?? "{}",
        "服务商配置",
      );
      if ("models" in config) throw new Error("models 请在模型区编辑");
      delete config.name;
      const secret = keys[providerKey];
      if (secret !== undefined) config.apiKey = secret;
      const prepared = {
        ...draft,
        providers: draft.providers.map((item) =>
          item.key === providerKey
            ? {
                ...item,
                text: JSON.stringify({ name: item.name, ...config }, null, 2),
              }
            : item,
        ),
      };
      const next = mergeCardSave(prepared, saved, providerKey, modelKey);
      await write(next);
      if (!modelKey) {
        setDraft(prepared);
        if (!savedProvider) {
          setProviderOrder((prev) => {
            const updated = [
              provider.name,
              ...prev.filter((name) => name !== provider.name),
            ];
            saveProviderOrder(orderStorageKey, updated);
            return updated;
          });
        } else if (savedProvider.name !== provider.name) {
          setProviderOrder((prev) => {
            const idx = prev.indexOf(savedProvider.name);
            if (idx === -1) return prev;
            const updated = [...prev];
            updated[idx] = provider.name;
            saveProviderOrder(orderStorageKey, updated);
            return updated;
          });
        }
      }
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (providerKey: string, modelKey?: string) => {
    if (!draft || !saved || busy) return;
    if (!modelKey) {
      const target = draft.providers.find((item) => item.key === providerKey);
      const confirmed = await confirmDialog(
        `确定删除供应商“${target?.name ?? ""}”？`,
        {
          title: "删除供应商",
          kind: "warning",
          okLabel: "删除",
          cancelLabel: "取消",
        },
      );
      if (!confirmed) return;
    }
    const removeFrom = (value: ModelDashboard): ModelDashboard => ({
      ...value,
      providers: modelKey
        ? value.providers.map((item) =>
            item.key === providerKey
              ? {
                  ...item,
                  models: item.models.filter((model) => model.key !== modelKey),
                }
              : item,
          )
        : value.providers.filter((item) => item.key !== providerKey),
    });
    setBusy(true);
    try {
      const nextSaved = removeFrom(saved);
      if (JSON.stringify(nextSaved) !== JSON.stringify(saved))
        await write(nextSaved);
      const next = removeFrom(draft);
      setDraft(next);
      if (!modelKey && expandedKey === providerKey) setExpandedKey("");
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  };

  const addProvider = () => {
    if (!draft) return;
    let name = "provider";
    let index = 2;
    while (draft.providers.some((item) => item.name === name))
      name = `provider-${index++}`;
    const item: ProviderDraft = {
      key: crypto.randomUUID(),
      name,
      text: PROVIDER_EXAMPLE,
      hasModels: true,
      models: [],
    };
    setDraft({
      ...draft,
      hasProviders: true,
      providers: [item, ...draft.providers],
    });
    setConfigs((value) => ({ ...value, [item.key]: publicConfig(item) }));
    setKeys((value) => ({ ...value, [item.key]: undefined }));
    setExpandedKey(item.key);
  };

  const testModel = async (modelKey: string) => {
    if (!saved || testing) return;
    const job = saved.providers
      .flatMap((item) =>
        item.models.map((model) => ({ provider: item.name, model })),
      )
      .find((item) => item.model.key === modelKey);
    if (!job) {
      setMessage("请先保存需要测试的模型");
      return;
    }
    setTesting(true);
    try {
      const modelId = String(parseConfigObject(job.model.text, "模型").id ?? "");
      setTestResults((value) => ({ ...value, [modelKey]: "测试中…" }));
      const result = await useAgentStore
        .getState()
        .command<{ elapsedMs: number }>(HOST_OPS.piModelsTest, {
          provider: job.provider,
          modelId,
        });
      setTestResults((value) => ({
        ...value,
        [modelKey]: `可用 · ${result.elapsedMs} ms`,
      }));
    } catch (error) {
      setTestResults((value) => ({
        ...value,
        [modelKey]: `失败 · ${String(error)}`,
      }));
    } finally {
      setTesting(false);
    }
  };

  const getProviderOrderId = useCallback(
    (item: ProviderDraft) =>
      saved?.providers.find((value) => value.key === item.key)?.name ??
      item.name,
    [saved],
  );

  const orderedProviders = useMemo(() => {
    if (!draft) return [];
    const savedKeys = new Set(saved?.providers.map((item) => item.key) ?? []);
    const unsavedProviders = draft.providers.filter(
      (item) => !savedKeys.has(item.key),
    );
    const savedProviders = draft.providers.filter((item) =>
      savedKeys.has(item.key),
    );
    return [
      ...unsavedProviders,
      ...sortByProviderOrder(savedProviders, getProviderOrderId, providerOrder),
    ];
  }, [draft, saved, getProviderOrderId, providerOrder]);

  const orderedProviderIds = useMemo(
    () => orderedProviders.map(getProviderOrderId),
    [orderedProviders, getProviderOrderId],
  );

  const hitTestProvider = useCallback(
    (_clientX: number, clientY: number, draggingId: string) =>
      hitTestProviderItem(listRef.current, clientY, draggingId),
    [],
  );

  const handleReorderProvider = useCallback(
    (fromId: string, toId: string) => {
      const next = reorderProviderIds(orderedProviderIds, fromId, toId);
      setProviderOrder(next);
      saveProviderOrder(orderStorageKey, next);
    },
    [orderedProviderIds, orderStorageKey],
  );

  const { draggingId, overId, getItemProps } = usePointerReorder<string>({
    hitTest: hitTestProvider,
    onReorder: handleReorderProvider,
  });

  useEffect(() => {
    if (!draggingId) return;
    setExpandedKey((prev) => {
      if (!prev) return "";
      const expanded = draft?.providers.find((item) => item.key === prev);
      return expanded && getProviderOrderId(expanded) === draggingId ? "" : prev;
    });
  }, [draggingId, draft, getProviderOrderId]);

  const discoverModels = async (
    providerKey: string,
    baseUrl: string,
    secret: string | undefined,
    api: string,
  ) => {
    const trimmedUrl = baseUrl.trim();
    const trimmedKey = (secret ?? "").trim();
    setDiscoverOpenMap((prev) => ({ ...prev, [providerKey]: true }));
    if (!trimmedUrl) {
      setDiscoverErrorMap((prev) => ({
        ...prev,
        [providerKey]: "请先填写 Base URL",
      }));
      return;
    }
    if (!trimmedKey) {
      setDiscoverErrorMap((prev) => ({
        ...prev,
        [providerKey]: "请先填写明文 API Key",
      }));
      return;
    }
    setDiscoveringKey(providerKey);
    setDiscoverErrorMap((prev) => ({ ...prev, [providerKey]: "" }));
    try {
      const result = await useAgentStore
        .getState()
        .command<{ models: string[] }>(HOST_OPS.harnessProvidersDiscover, {
          harnessId:
            api === "google-generative-ai" ? "acp:antigravity" : "acp:codex",
          baseUrl: trimmedUrl,
          apiKey: trimmedKey,
        });
      const unique = Array.from(
        new Set(result.models.map((item) => item.trim()).filter(Boolean)),
      );
      setDiscoveredMap((prev) => ({ ...prev, [providerKey]: unique }));
      setDiscoverQueryMap((prev) => ({ ...prev, [providerKey]: "" }));
    } catch (error) {
      setDiscoveredMap((prev) => ({ ...prev, [providerKey]: [] }));
      setDiscoverErrorMap((prev) => ({
        ...prev,
        [providerKey]: error instanceof Error ? error.message : String(error),
      }));
    } finally {
      setDiscoveringKey("");
    }
  };

  if (!draft || !saved)
    return <SettingNote>{message || "正在读取模型配置…"}</SettingNote>;

  return (
    <section className="space-y-4">
      <SettingSectionHeader
        title="供应商与模型"
        info="~/.pi/agent/models.json"
        actions={
          <div className="flex items-center gap-1.5">
            <Button
              size="icon-sm"
              variant="ghost"
              disabled={busy || testing}
              title="重新读取配置"
              aria-label="重新读取配置"
              onClick={() => {
                if (!dirty) {
                  setReloadSeq((value) => value + 1);
                  return;
                }
                void confirmDialog("重新读取会放弃未保存的模型配置，继续？", {
                  title: "重新读取配置",
                  kind: "warning",
                }).then((confirmed) => {
                  if (confirmed) setReloadSeq((value) => value + 1);
                });
              }}
            >
              <HugeiconsIcon icon={Refresh01Icon} size={14} />
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy || testing}
              onClick={addProvider}
            >
              <HugeiconsIcon icon={PlusSignIcon} size={13} />
              添加供应商
            </Button>
          </div>
        }
      />

      {message && <SettingNote role="status">{message}</SettingNote>}

      {draft.providers.length === 0 ? (
        <SettingNote>暂无供应商，点击右上角「添加供应商」创建配置</SettingNote>
      ) : (
        <ul ref={listRef} className="space-y-2">
          {orderedProviders.map((provider, providerIndex) => {
            const orderId = getProviderOrderId(provider);
            const isDragging = draggingId === orderId;
            const isDropTarget = !!draggingId && overId === orderId;
            const dragFromIndex = draggingId
              ? orderedProviderIds.indexOf(draggingId)
              : -1;
            const dropAfter = isDropTarget && dragFromIndex < providerIndex;
            const dropBefore = isDropTarget && dragFromIndex > providerIndex;
            const expanded = expandedKey === provider.key;
            const savedProvider = saved.providers.find(
              (item) => item.key === provider.key,
            );
            const providerDirty = isProviderDirty(provider);
            const hasModelDirty = provider.models.some(
              (model) =>
                savedProvider?.models.find((item) => item.key === model.key)
                  ?.text !== model.text,
            );
            const anyDirty = providerDirty || hasModelDirty;
            const parsedConfig = tryParseObject(configs[provider.key] ?? "{}");
            const configError = !parsedConfig
              ? "供应商配置：JSON 格式错误"
              : "models" in parsedConfig
                ? "models 请在模型区编辑"
                : "";
            const mode: "form" | "json" = parsedConfig
              ? (providerModes[provider.key] ?? "form")
              : "json";
            const baseUrl =
              typeof parsedConfig?.baseUrl === "string"
                ? parsedConfig.baseUrl
                : "";
            const currentApi =
              typeof parsedConfig?.api === "string" ? parsedConfig.api : "";
            const apiOptions =
              currentApi &&
              !PROVIDER_API_PRESETS.some((item) => item.value === currentApi)
                ? [
                    ...PROVIDER_API_PRESETS,
                    { value: currentApi, label: currentApi },
                  ]
                : [...PROVIDER_API_PRESETS];
            const extraKeys = parsedConfig
              ? Object.keys(parsedConfig).filter(
                  (key) => !PROVIDER_FORM_KEYS.has(key),
                )
              : [];
            const showKey = !!showKeyMap[provider.key];
            const configCollapsed = !!configCollapsedMap[provider.key];

            const patchProviderConfig = (
              updater: (next: JsonObject) => void,
            ) => {
              if (!parsedConfig) return;
              const next: JsonObject = { ...parsedConfig };
              updater(next);
              setConfigs((value) => ({
                ...value,
                [provider.key]: JSON.stringify(next, null, 2),
              }));
            };

            return (
              <li
                key={provider.key}
                data-provider-id={orderId}
                className={cn(
                  "relative overflow-hidden rounded-xl border transition-colors",
                  expanded
                    ? "border-border/75 bg-card/55"
                    : "border-border/45 bg-card/35 hover:border-border/70",
                  isDragging && "opacity-50 border-border/80",
                  dropBefore && "border-t-2 border-t-primary/70",
                  dropAfter && "border-b-2 border-b-primary/70",
                )}
              >
                <div className="flex items-center gap-1.5 px-2.5 py-1.5">
                  <button
                    type="button"
                    aria-label={`拖拽排序 ${provider.name}`}
                    title="按住拖拽排序"
                    className="flex size-5 shrink-0 cursor-grab items-center justify-center rounded text-muted-foreground/35 transition-colors hover:bg-muted/40 hover:text-muted-foreground/80 active:cursor-grabbing touch-none"
                    {...getItemProps(orderId)}
                  >
                    <HugeiconsIcon icon={DragDropVerticalIcon} size={13} />
                  </button>
                  <button
                    type="button"
                    aria-expanded={expanded}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    onClick={() =>
                      setExpandedKey((prev) =>
                        prev === provider.key ? "" : provider.key,
                      )
                    }
                  >
                    <HugeiconsIcon
                      icon={expanded ? ArrowDown01Icon : ArrowRight01Icon}
                      size={14}
                      className="shrink-0 text-muted-foreground/70"
                    />
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <span className="shrink-0 truncate text-[13px] font-medium text-foreground/90 max-w-[180px]">
                        {provider.name}
                      </span>
                      {anyDirty && (
                        <span
                          role="img"
                          aria-label="未保存"
                          title="未保存"
                          className="size-1.5 shrink-0 rounded-full bg-[#8eacc9]"
                        />
                      )}
                      {baseUrl && (
                        <span
                          title={baseUrl}
                          className="min-w-0 max-w-[260px] truncate font-mono text-[10.5px] text-muted-foreground/55"
                        >
                          {baseUrl}
                        </span>
                      )}
                      <span
                        title={`${provider.models.length} 个模型`}
                        aria-label={`${provider.models.length} 个模型`}
                        className="inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full border border-border/50 bg-muted/40 px-1 text-[10px] font-medium tabular-nums text-muted-foreground/80"
                      >
                        {provider.models.length}
                      </span>
                    </div>
                  </button>

                  <DropdownMenu modal={false}>
                    <DropdownMenuTrigger asChild>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        disabled={busy || testing}
                        aria-label={`${provider.name} 的更多操作`}
                        title="更多操作"
                        className="shrink-0 text-muted-foreground/70 hover:text-foreground"
                      >
                        ···
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="min-w-32 rounded-lg">
                      <DropdownMenuItem
                        className="text-xs"
                        variant="destructive"
                        onSelect={() => void remove(provider.key)}
                      >
                        删除供应商
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>

                {expanded && (
                  <div className="space-y-4 border-t border-border/35 bg-background/20 px-4 py-3.5">
                    <div
                      className="space-y-2.5"
                      onKeyDownCapture={(event) => {
                        if (
                          (event.ctrlKey || event.metaKey) &&
                          event.key.toLowerCase() === "s"
                        ) {
                          event.preventDefault();
                          event.stopPropagation();
                          if (!busy && !testing && providerDirty)
                            void save(provider.key);
                        }
                        if (
                          mode === "json" &&
                          (event.ctrlKey || event.metaKey) &&
                          event.key.toLowerCase() === "f"
                        ) {
                          event.preventDefault();
                          event.stopPropagation();
                          const view = editorRefs.current[provider.key]?.view;
                          if (view) openSearchPanel(view);
                        }
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          aria-expanded={!configCollapsed}
                          onClick={() =>
                            setConfigCollapsedMap((prev) => ({
                              ...prev,
                              [provider.key]: !prev[provider.key],
                            }))
                          }
                          className="flex items-center gap-1.5 text-left"
                        >
                          <span className="text-[11px] font-medium text-muted-foreground hover:text-foreground">
                            供应商配置
                          </span>
                          {providerDirty && (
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
                            title={
                              configCollapsed
                                ? "展开供应商配置"
                                : "折叠供应商配置"
                            }
                            aria-label={
                              configCollapsed
                                ? "展开供应商配置"
                                : "折叠供应商配置"
                            }
                            onClick={() =>
                              setConfigCollapsedMap((prev) => ({
                                ...prev,
                                [provider.key]: !prev[provider.key],
                              }))
                            }
                          >
                            <HugeiconsIcon
                              icon={
                                configCollapsed
                                  ? ArrowDown01Icon
                                  : ArrowUp01Icon
                              }
                              size={13}
                            />
                          </Button>
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            disabled={!parsedConfig && mode === "json"}
                            className={cn(
                              mode === "json" && "bg-accent/70 text-foreground",
                            )}
                            title={
                              mode === "json"
                                ? "切换为表单视图"
                                : "切换为 JSON 编辑"
                            }
                            aria-label={
                              mode === "json"
                                ? "切换为表单视图"
                                : "切换为 JSON 编辑"
                            }
                            onClick={() => {
                              if (configCollapsed) {
                                setConfigCollapsedMap((prev) => ({
                                  ...prev,
                                  [provider.key]: false,
                                }));
                              }
                              setProviderModes((prev) => ({
                                ...prev,
                                [provider.key]:
                                  mode === "form" ? "json" : "form",
                              }));
                            }}
                          >
                            <HugeiconsIcon icon={CodeIcon} size={13} />
                          </Button>
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            disabled={busy || testing || !providerDirty}
                            title="保存供应商配置"
                            aria-label="保存供应商配置"
                            onClick={() => void save(provider.key)}
                          >
                            <HugeiconsIcon icon={FloppyDiskIcon} size={13} />
                          </Button>
                        </div>
                      </div>

                      {!configCollapsed && (
                        <>
                          {mode === "form" && parsedConfig ? (
                            <div className="space-y-2.5">
                              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                                <label className="space-y-1">
                                  <span className="block text-[10px] text-muted-foreground">
                                    名称
                                  </span>
                                  <Input
                                    aria-label="供应商名称"
                                    disabled={busy || testing}
                                    value={provider.name}
                                    className="h-7 text-[11px]"
                                    onChange={(event) =>
                                      updateProvider(provider.key, {
                                        name: event.target.value,
                                      })
                                    }
                                  />
                                </label>
                                <div className="space-y-1">
                                  <span className="block text-[10px] text-muted-foreground">
                                    API Key
                                  </span>
                                  <div className="relative">
                                    <Input
                                      aria-label="API Key"
                                      disabled={busy || testing}
                                      type={showKey ? "text" : "password"}
                                      value={keys[provider.key] ?? ""}
                                      autoComplete="off"
                                      className="h-7 pr-9 font-mono text-[11px]"
                                      onChange={(event) =>
                                        setKeys((value) => ({
                                          ...value,
                                          [provider.key]: event.target.value,
                                        }))
                                      }
                                    />
                                    <Button
                                      size="icon-xs"
                                      variant="ghost"
                                      className="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground/70 hover:bg-transparent hover:text-foreground"
                                      aria-label={
                                        showKey ? "隐藏 API Key" : "显示 API Key"
                                      }
                                      title={
                                        showKey ? "隐藏 API Key" : "显示 API Key"
                                      }
                                      onClick={() =>
                                        setShowKeyMap((prev) => ({
                                          ...prev,
                                          [provider.key]: !prev[provider.key],
                                        }))
                                      }
                                    >
                                      <HugeiconsIcon
                                        icon={showKey ? ViewOffIcon : ViewIcon}
                                        size={13}
                                      />
                                    </Button>
                                  </div>
                                </div>
                              </div>

                              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                                <label className="space-y-1">
                                  <span className="block text-[10px] text-muted-foreground">
                                    Base URL
                                  </span>
                                  <Input
                                    aria-label="Base URL"
                                    disabled={busy || testing}
                                    value={baseUrl}
                                    placeholder="https://api.example.com/v1"
                                    className="h-7 font-mono text-[11px]"
                                    onChange={(event) =>
                                      patchProviderConfig((next) => {
                                        const val = event.target.value;
                                        if (val) next.baseUrl = val;
                                        else delete next.baseUrl;
                                      })
                                    }
                                  />
                                </label>
                                <div className="space-y-1">
                                  <span className="block text-[10px] text-muted-foreground">
                                    协议
                                  </span>
                                  <SettingSelect
                                    value={currentApi || "openai-completions"}
                                    ariaLabel="协议"
                                    className="w-full"
                                    disabled={busy || testing}
                                    options={apiOptions}
                                    onValueChange={(nextApi) =>
                                      patchProviderConfig((next) => {
                                        next.api = nextApi;
                                      })
                                    }
                                  />
                                </div>
                              </div>

                              {extraKeys.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setProviderModes((prev) => ({
                                      ...prev,
                                      [provider.key]: "json",
                                    }))
                                  }
                                  className="flex w-full items-center justify-between gap-2 rounded-md border border-border/40 bg-muted/20 px-2.5 py-1.5 text-left text-[10px] text-muted-foreground transition-colors hover:border-border/70 hover:text-foreground"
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
                                ref={(node) => {
                                  editorRefs.current[provider.key] = node;
                                }}
                                value={configs[provider.key] ?? ""}
                                onChange={(text) =>
                                  setConfigs((value) => ({
                                    ...value,
                                    [provider.key]: text,
                                  }))
                                }
                                height="180px"
                                theme={editorTheme}
                                extensions={[json(), EditorView.lineWrapping]}
                                editable={!busy && !testing}
                                basicSetup={{
                                  highlightActiveLine: false,
                                  highlightSelectionMatches: false,
                                  foldGutter: true,
                                }}
                              />
                            </div>
                          )}

                          {configError && (
                            <p role="status" className="text-[11px] text-amber-600 dark:text-amber-300">
                              {configError}
                            </p>
                          )}
                        </>
                      )}
                    </div>

                    <div className="space-y-2.5 border-t border-border/35 pt-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-muted-foreground">
                          模型清单
                        </span>
                        <div className="flex items-center gap-1.5">
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={
                              busy ||
                              testing ||
                              discoveringKey === provider.key ||
                              !baseUrl.trim()
                            }
                            title={
                              !baseUrl.trim()
                                ? "请先填写 Base URL"
                                : "从上游获取可用模型清单"
                            }
                            onClick={() =>
                              void discoverModels(
                                provider.key,
                                baseUrl,
                                keys[provider.key],
                                currentApi,
                              )
                            }
                          >
                            <HugeiconsIcon
                              icon={Refresh01Icon}
                              size={12}
                              className={
                                discoveringKey === provider.key
                                  ? "animate-spin"
                                  : undefined
                              }
                            />
                            {discoveringKey === provider.key
                              ? "获取中…"
                              : "获取模型"}
                          </Button>
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={busy || testing}
                            onClick={() => {
                              const newKey = crypto.randomUUID();
                              updateProvider(provider.key, {
                                hasModels: true,
                                models: [
                                  { key: newKey, text: MODEL_EXAMPLE },
                                  ...provider.models,
                                ],
                              });
                              setExpandedModelKey(newKey);
                            }}
                          >
                            <HugeiconsIcon icon={PlusSignIcon} size={12} />
                            新增模型
                          </Button>
                        </div>
                      </div>

                      {discoverOpenMap[provider.key] && (() => {
                        const existingIds = new Set(
                          provider.models
                            .map((m) => {
                              const p = tryParseObject(m.text);
                              return typeof p?.id === "string"
                                ? p.id.trim()
                                : "";
                            })
                            .filter(Boolean),
                        );
                        const discovered = discoveredMap[provider.key] ?? [];
                        const query = (
                          discoverQueryMap[provider.key] ?? ""
                        )
                          .trim()
                          .toLowerCase();
                        const available = discovered.filter(
                          (id) => !existingIds.has(id),
                        );
                        const filtered = query
                          ? available.filter((id) =>
                              id.toLowerCase().includes(query),
                            )
                          : available;
                        const discoverError =
                          discoverErrorMap[provider.key] ?? "";
                        const isFetching = discoveringKey === provider.key;
                        return (
                          <div className="space-y-2 rounded-lg border border-border/45 bg-muted/20 p-2.5">
                            <div className="flex items-center gap-2">
                              <Input
                                aria-label="搜索模型 ID"
                                value={discoverQueryMap[provider.key] ?? ""}
                                placeholder="搜索模型 ID…"
                                className="h-7 flex-1 font-mono text-[11px]"
                                onChange={(event) =>
                                  setDiscoverQueryMap((prev) => ({
                                    ...prev,
                                    [provider.key]: event.target.value,
                                  }))
                                }
                              />
                              {!isFetching && !discoverError && (
                                <span className="shrink-0 text-[10px] text-muted-foreground/70">
                                  可选 {filtered.length}
                                </span>
                              )}
                              <Button
                                type="button"
                                size="icon-xs"
                                variant="ghost"
                                aria-label="关闭候选模型"
                                title="关闭"
                                onClick={() =>
                                  setDiscoverOpenMap((prev) => ({
                                    ...prev,
                                    [provider.key]: false,
                                  }))
                                }
                              >
                                <HugeiconsIcon icon={Cancel01Icon} size={12} />
                              </Button>
                            </div>
                            {discoverError ? (
                              <p
                                role="status"
                                className="text-[11px] text-amber-600 dark:text-amber-300"
                              >
                                {discoverError}
                              </p>
                            ) : isFetching ? (
                              <p className="text-[11px] text-muted-foreground/70">
                                正在从上游获取模型清单…
                              </p>
                            ) : filtered.length === 0 ? (
                              <p className="text-[11px] text-muted-foreground/70">
                                {discovered.length === 0
                                  ? "未获取到可用模型"
                                  : query
                                    ? "没有匹配的未添加模型"
                                    : "返回的模型均已添加"}
                              </p>
                            ) : (
                              <div className="reader-scrollbar flex max-h-32 flex-wrap gap-1.5 overflow-y-auto">
                                {filtered.map((modelId) => (
                                  <button
                                    key={modelId}
                                    type="button"
                                    onClick={() => {
                                      const newKey = crypto.randomUUID();
                                      updateProvider(provider.key, {
                                        hasModels: true,
                                        models: [
                                          {
                                            key: newKey,
                                            text: JSON.stringify(
                                              { id: modelId },
                                              null,
                                              2,
                                            ),
                                          },
                                          ...provider.models,
                                        ],
                                      });
                                    }}
                                    className="inline-flex items-center gap-1 rounded-md border border-border/60 bg-background/60 px-2 py-0.5 font-mono text-[10.5px] text-foreground/90 transition-colors hover:border-primary/50 hover:bg-accent"
                                  >
                                    <span className="text-muted-foreground">+</span>
                                    <span>{modelId}</span>
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })()}

                      {provider.models.length === 0 ? (
                        <p className="py-1 text-[11px] text-muted-foreground/70">
                          暂无模型，点击右侧「新增模型」或「获取模型」添加
                        </p>
                      ) : (
                        <div className="space-y-1.5">
                          {provider.models.map((model) => {
                            const label = modelDraftLabel(model);
                            const modelExpanded = expandedModelKey === model.key;
                            return (
                              <PiModelCard
                                key={model.key}
                                label={`模型 ${label.detail}`}
                                expanded={modelExpanded}
                                onToggleExpand={() =>
                                  setExpandedModelKey((prev) =>
                                    prev === model.key ? "" : model.key,
                                  )
                                }
                                title={
                                  <span
                                    className="block truncate"
                                    title={label.detail}
                                  >
                                    {label.title}
                                  </span>
                                }
                                text={model.text}
                                error={label.valid ? "" : label.detail}
                                dirty={
                                  savedProvider?.models.find(
                                    (item) => item.key === model.key,
                                  )?.text !== model.text
                                }
                                busy={busy || testing}
                                onChange={(text) =>
                                  updateProvider(provider.key, {
                                    models: provider.models.map((item) =>
                                      item.key === model.key
                                        ? { ...item, text }
                                        : item,
                                    ),
                                  })
                                }
                                onSave={() =>
                                  void save(provider.key, model.key)
                                }
                                onRemove={() =>
                                  void remove(provider.key, model.key)
                                }
                                onDuplicate={() => {
                                  try {
                                    const copy = duplicateModel(provider, model);
                                    updateProvider(provider.key, {
                                      models: [copy, ...provider.models],
                                    });
                                    setExpandedModelKey(copy.key);
                                  } catch (error) {
                                    report(error);
                                  }
                                }}
                                onTest={() => void testModel(model.key)}
                                testStatus={testResults[model.key]}
                              />
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
