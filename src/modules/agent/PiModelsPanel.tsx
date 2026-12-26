import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { confirmDialog } from "@/lib/confirmDialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { HugeiconsIcon } from "@hugeicons/react";
import PlusSignIcon from "@hugeicons/core-free-icons/PlusSignIcon";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import { useEditorThemeExt } from "@/modules/editor";
import { ModelDiscoveryPicker } from "./ModelDiscoveryPicker";
import { PiModelCard } from "./PiModelCard";
import { PiProviderConfigSection } from "./PiProviderConfigSection";
import { ProviderCardItem } from "./ProviderCardItem";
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
  usePointerReorder,
} from "@/shared/ui-primitives";
import { HOST_OPS } from "@/shared/host-rpc";

type ModelFile = { path: string; content: string | null };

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
              <ProviderCardItem
                key={provider.key}
                orderId={orderId}
                name={provider.name}
                baseUrl={baseUrl}
                modelCount={provider.models.length}
                expanded={expanded}
                isDragging={isDragging}
                dropBefore={dropBefore}
                dropAfter={dropAfter}
                dragHandleProps={getItemProps(orderId)}
                onToggleExpand={() =>
                  setExpandedKey((prev) =>
                    prev === provider.key ? "" : provider.key,
                  )
                }
                titleMeta={
                  anyDirty ? (
                    <span
                      role="img"
                      aria-label="未保存"
                      title="未保存"
                      className="size-1.5 shrink-0 rounded-full bg-[#8eacc9]"
                    />
                  ) : undefined
                }
                actions={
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
                }
              >
                {expanded && (
                  <div className="space-y-4 border-t border-border/35 bg-background/20 px-4 py-3.5">
                    <PiProviderConfigSection
                      providerName={provider.name}
                      apiKey={keys[provider.key] ?? ""}
                      baseUrl={baseUrl}
                      currentApi={currentApi}
                      configText={configs[provider.key] ?? ""}
                      parsedConfig={parsedConfig}
                      configError={configError}
                      mode={mode}
                      collapsed={configCollapsed}
                      dirty={providerDirty}
                      busy={busy || testing}
                      editorTheme={editorTheme}
                      onToggleCollapse={() =>
                        setConfigCollapsedMap((prev) => ({
                          ...prev,
                          [provider.key]: !prev[provider.key],
                        }))
                      }
                      onModeChange={(nextMode) =>
                        setProviderModes((prev) => ({
                          ...prev,
                          [provider.key]: nextMode,
                        }))
                      }
                      onNameChange={(name) =>
                        updateProvider(provider.key, { name })
                      }
                      onApiKeyChange={(key) =>
                        setKeys((value) => ({
                          ...value,
                          [provider.key]: key,
                        }))
                      }
                      onConfigTextChange={(text) =>
                        setConfigs((value) => ({
                          ...value,
                          [provider.key]: text,
                        }))
                      }
                      onPatchConfig={patchProviderConfig}
                      onSave={() => void save(provider.key)}
                    />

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
                        const available = discovered.filter(
                          (id) => !existingIds.has(id),
                        );
                        return (
                          <ModelDiscoveryPicker
                            query={discoverQueryMap[provider.key] ?? ""}
                            onQueryChange={(q) =>
                              setDiscoverQueryMap((prev) => ({
                                ...prev,
                                [provider.key]: q,
                              }))
                            }
                            models={available}
                            totalDiscovered={discovered.length}
                            loading={discoveringKey === provider.key}
                            error={discoverErrorMap[provider.key] ?? ""}
                            onClose={() =>
                              setDiscoverOpenMap((prev) => ({
                                ...prev,
                                [provider.key]: false,
                              }))
                            }
                            onAdd={(modelId) => {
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
                          />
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
              </ProviderCardItem>
            );
          })}
        </ul>
      )}
    </section>
  );
}
