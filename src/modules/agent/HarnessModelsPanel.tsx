import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { confirmDialog } from "@/lib/confirmDialog";
import { useT } from "@/lib/i18n";
import { HugeiconsIcon } from "@hugeicons/react";
import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon";
import PlusSignIcon from "@hugeicons/core-free-icons/PlusSignIcon";
import Tick02Icon from "@hugeicons/core-free-icons/Tick02Icon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import {
  SettingNote,
  SettingSecretInput,
  SettingSectionHeader,
  SettingStatusDot,
  usePointerReorder,
} from "@/shared/ui-primitives";
import {
  AgyMigrationDialog,
  type AgyMigrationStatus,
} from "./AgyMigrationDialog";
import { ModelDiscoveryPicker } from "./ModelDiscoveryPicker";
import { ProviderCardItem } from "./ProviderCardItem";
import {
  getProviderOrderStorageKey,
  hitTestProviderItem,
  loadProviderOrder,
  reorderProviderIds,
  saveProviderOrder,
  sortByProviderOrder,
} from "./providerOrder";
import { useAgentStore } from "./store";
import { HOST_OPS } from "@/shared/host-rpc";

type Fields = { name: string; baseUrl: string; model: string; models: string[]; hasKey: boolean };
type Provider = Fields & { id: string };
type NativeConfig = {
  status: "read" | "missing" | "unavailable" | "invalid";
  providerId?: string;
  providerName?: string;
  baseUrl?: string | null;
  model?: string | null;
  models?: string[];
  hasKey?: boolean;
  revision?: string;
};
type Inventory = { active: string; items: Provider[]; native?: NativeConfig | null; canImport: boolean };
type Resource = Fields & {
  id: string;
  kind: "official" | "native" | "managed";
  description: string;
};
type Draft = { resource: Resource; fields: Fields; apiKey: string };
type Notice = { text: string; error?: boolean };
const OFFICIAL = "@official";
const NEW = "@new";

function modelNames(model: string, models: string[] = []) {
  return Array.from(new Set([model, ...models].filter(Boolean)));
}

function getResources(
  data: Inventory,
  codex: boolean,
  t: (text: string) => string,
): Resource[] {
  const resources: Resource[] = [];
  const native = data.native;
  const hasNativeRoute = native?.status === "read" &&
    (native.providerId !== "openai" || !!native.baseUrl);
  if (codex) {
    resources.push({
      id: hasNativeRoute ? OFFICIAL : "",
      kind: "official",
      name: "OpenAI Official",
      description: t("Use Codex CLI login account"),
      baseUrl: "",
      model: !hasNativeRoute ? native?.model ?? "" : "",
      models: [],
      hasKey: false,
    });
    if (hasNativeRoute) {
      resources.push({
        id: "",
        kind: "native",
        name:
          native.providerName ||
          native.providerId ||
          t("Codex native resource"),
        baseUrl: native.baseUrl ?? "",
        description: t("From native Codex config"),
        model: native.model ?? "",
        models: modelNames(native.model ?? "", native.models),
        hasKey: !!native.hasKey,
      });
    }
  } else {
    resources.push({
      id: OFFICIAL,
      kind: "official",
      name: "Antigravity Official",
      description: t("Use Antigravity CLI login account"),
      baseUrl: "",
      model: "",
      models: [],
      hasKey: false,
    });
  }
  return resources.concat(data.items.map((item) => ({
    ...item,
    kind: "managed",
    description: "",
    models: modelNames(item.model, item.models),
  })));
}

export function HarnessModelsPanel({
  harnessId,
  onDirtyChange,
}: {
  harnessId: string;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const t = useT();
  const [data, setData] = useState<Inventory | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [modelInput, setModelInput] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [notices, setNotices] = useState<Record<string, Notice>>({});
  const [discovered, setDiscovered] = useState<string[]>([]);
  const [discoverQuery, setDiscoverQuery] = useState("");
  const [probing, setProbing] = useState(false);
  const [pendingApply, setPendingApply] = useState<string[]>([]);
  const [reload, setReload] = useState(0);
  const [migrationOpen, setMigrationOpen] = useState(false);
  const [migrationStatus, setMigrationStatus] =
    useState<AgyMigrationStatus | null>(null);
  const orderStorageKey = getProviderOrderStorageKey(harnessId);
  const [providerOrder, setProviderOrder] = useState<string[]>(() =>
    loadProviderOrder(orderStorageKey),
  );
  const listRef = useRef<HTMLUListElement | null>(null);
  const harness = useAgentStore((s) => s.harnesses.find((h) => h.id === harnessId));
  const codex = harness?.capabilities.providerConfigMode === "codex";
  const command = useAgentStore.getState().command;

  const refreshMigrationStatus = useCallback(async () => {
    if (codex) return null;
    try {
      const next = await command<AgyMigrationStatus>(
        HOST_OPS.harnessProvidersAgyMigrationStatus,
      );
      setMigrationStatus(next);
      return next;
    } catch {
      return null;
    }
  }, [codex, command]);

  useEffect(() => {
    if (!codex) {
      void refreshMigrationStatus();
    }
  }, [codex, refreshMigrationStatus]);

  useEffect(() => {
    setProviderOrder(loadProviderOrder(orderStorageKey));
  }, [orderStorageKey]);
  const dirty = !!draft && (
    draft.resource.id === NEW || !!draft.apiKey || !!modelInput.trim() ||
    draft.fields.name !== draft.resource.name ||
    draft.fields.baseUrl !== draft.resource.baseUrl ||
    draft.fields.model !== draft.resource.model ||
    JSON.stringify(draft.fields.models) !== JSON.stringify(draft.resource.models)
  );

  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);

  useEffect(() => {
    let current = true;
    command<Inventory>(HOST_OPS.harnessProvidersList, { harnessId })
      .then((result) => { if (current) setData(result); })
      .catch((error) => { if (current) setLoadError(String(error)); });
    return () => { current = false; };
  }, [command, harnessId, reload]);

  const notice = (id: string, text: string, error = false) =>
    setNotices((previous) => ({ ...previous, [id]: { text, error } }));

  const PROVIDER_OPS = {
    save: HOST_OPS.harnessProvidersSave,
    "native.save": HOST_OPS.harnessProvidersNativeSave,
    import: HOST_OPS.harnessProvidersImport,
    duplicate: HOST_OPS.harnessProvidersDuplicate,
    discover: HOST_OPS.harnessProvidersDiscover,
    remove: HOST_OPS.harnessProvidersRemove,
    activate: HOST_OPS.harnessProvidersActivate,
    reconnect: HOST_OPS.harnessProvidersReconnect,
  } as const;

  const run = async <T,>(
    id: string,
    op: keyof typeof PROVIDER_OPS,
    payload: Record<string, unknown> = {},
  ) => {
    setBusy(true);
    notice(id, "");
    try {
      return await command<T>(PROVIDER_OPS[op], { harnessId, ...payload });
    } catch (error) {
      notice(id, error instanceof Error ? error.message : String(error), true);
      return null;
    } finally {
      setBusy(false);
    }
  };

  const openEditor = async (resource: Resource | null) => {
    if (
      dirty &&
      !(await confirmDialog(t("Unsaved edits will be discarded. Continue?"), {
        title: t("Unsaved changes title"),
        kind: "warning",
        okLabel: t("Discard"),
        cancelLabel: t("Cancel"),
      }))
    )
      return;
    setModelInput("");
    setShowKey(false);
    setDiscovered([]);
    setDiscoverQuery("");
    if (!resource) { setDraft(null); return; }
    notice(resource.id, "");
    setDraft({ resource, fields: { ...resource }, apiKey: "" });
    return true;
  };

  const addResource = () => openEditor({
    id: NEW, kind: "managed", name: "", baseUrl: "", model: "",
    models: [], hasKey: false, description: "",
  });

  const setFields = (values: Partial<Fields>) =>
    setDraft((old) => old && ({ ...old, fields: { ...old.fields, ...values } }));

  const addModel = (name: string) => {
    const value = name.trim();
    if (!draft || !value) return;
    const fields = draft.fields;
    setFields({ models: modelNames("", [...fields.models, value]), model: fields.model || value });
    setModelInput("");
  };

  const save = async () => {
    if (!draft || !data) return;
    const { resource, fields, apiKey } = draft;
    const extra = modelInput.trim();
    const model = fields.model || extra;
    if (!model) {
      notice(resource.id, t("Please add at least one model"), true);
      return;
    }
    const payload = { ...fields, apiKey, model, models: modelNames(model, [...fields.models, extra]) };
    const result = await run<Inventory>(resource.id, resource.kind === "native" ? "native.save" : "save",
      resource.kind === "native" ? { ...payload, providerId: data.native?.providerId, revision: data.native?.revision } :
        { ...payload, id: resource.id === NEW ? "" : resource.id });
    if (!result) return;
    setData(result);
    setDraft(null);
    setModelInput("");
    setShowKey(false);
    const id = resource.id === NEW ? result.items[result.items.length - 1]?.id ?? NEW : resource.id;
    if (resource.id !== NEW && (codex ? result.active === id : true)) {
      setPendingApply((previous) => Array.from(new Set([...previous, id])));
    }
    notice(id, t("Saved"));
  };

  const activateResource = async (resource: Resource) => {
    const result = await run<Inventory>(resource.id, "activate", { id: resource.id });
    if (!result) return;
    setData(result);
    if (codex) {
      setPendingApply((previous) => previous.filter((id) => id !== resource.id));
    } else {
      setPendingApply([resource.id]);
    }
  };

  const apply = async (resource: Resource) => {
    const result = await run<{ count: number }>(resource.id, "reconnect", { id: resource.id });
    if (!result) return;
    setPendingApply((previous) => previous.filter((id) => id !== resource.id));
    notice(
      resource.id,
      result.count
        ? t("Reconnected {count} threads").replace(
            "{count}",
            String(result.count),
          )
        : t("Changes will apply on next connection"),
    );
  };

  const probe = async (resource: Resource) => {
    const editor = draft?.resource.id === resource.id ? draft : null;
    const apiKey = editor?.apiKey.trim();
    if (editor && !apiKey && (resource.id === NEW || editor.fields.baseUrl.trim() !== resource.baseUrl.trim())) {
      notice(resource.id, t("Enter API Key for this URL"), true);
      return;
    }
    const payload = editor && apiKey
      ? { baseUrl: editor.fields.baseUrl.trim(), apiKey }
      : { id: resource.id };
    setProbing(true);
    const result = await run<{ models: string[] }>(resource.id, "discover", payload);
    setProbing(false);
    if (!result || (!editor && !(await openEditor(resource)))) return;
    setDiscovered(modelNames("", result.models));
    notice(
      resource.id,
      t("Fetched {count} models").replace(
        "{count}",
        String(result.models.length),
      ),
    );
  };

  const duplicate = async (resource: Resource) => {
    const result = await run<Inventory>(resource.id, "duplicate", { id: resource.id });
    if (result) {
      setData(result);
      notice(resource.id, t("Copy created"));
    }
  };

  const remove = async (resource: Resource) => {
    if (
      !(await confirmDialog(
        t('Delete resource "{name}"?').replace("{name}", resource.name),
        {
          title: t("Delete resource"),
          kind: "warning",
          okLabel: t("Delete"),
          cancelLabel: t("Cancel"),
        },
      ))
    )
      return;
    const result = await run<Inventory>(resource.id, "remove", { id: resource.id });
    if (!result) return;
    setData(result);
    if (draft?.resource.id === resource.id) { setDraft(null); setModelInput(""); setShowKey(false); }
  };

  const importLegacy = async () => {
    const result = await run<Inventory>("@catalog", "import");
    if (result) {
      setData(result);
      notice("@catalog", t("Legacy resources imported"));
    }
  };

  const renderNotice = (id: string) => {
    const status = notices[id];
    if (!status?.text) return null;
    return (
      <div className="px-4 pb-3">
        <SettingNote
          tone={status.error ? "destructive" : "default"}
          role={status.error ? "alert" : "status"}
          className="px-3 py-2"
        >
          {status.text}
        </SettingNote>
      </div>
    );
  };

  const renderEditor = () => {
    if (!draft) return null;
    const { resource, fields } = draft;
    const suggestions = discovered.filter((name) => !fields.models.includes(name));
    const needsKey = resource.id === NEW || fields.baseUrl.trim() !== resource.baseUrl.trim();
    const canProbe = !!fields.baseUrl.trim() && (!needsKey || !!draft.apiKey.trim());
    const updateConnection = (baseUrl: string, apiKey: string) => {
      setDiscovered([]);
      notice(resource.id, "");
      setDraft({ ...draft, fields: { ...fields, baseUrl }, apiKey });
    };
    return (
      <form
        className={cn(
          "border-t border-border/35 bg-background/20 px-4 py-3.5",
          resource.id === NEW && "rounded-xl border border-border/60 bg-card/45",
        )}
        onSubmit={(event) => { event.preventDefault(); void save(); }}
      >
        {resource.id === NEW && (
          <div className="mb-3 flex items-center justify-between gap-2">
            <span className="text-[12px] font-medium text-foreground/90">
              {t("New provider")}
            </span>
          </div>
        )}
        <fieldset disabled={busy} className="space-y-3.5">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <label className="space-y-1">
              <span className="block text-[11px] text-muted-foreground">
                {t("Name")}
              </span>
              <Input
                id="agent-resource-name"
                required
                placeholder={t("e.g. relay / company gateway")}
                className="px-2.5 text-[11px]"
                value={fields.name}
                onChange={(e) => setFields({ name: e.target.value })}
              />
            </label>
            <div className="space-y-1">
              <span className="block text-[11px] text-muted-foreground">
                API Key
              </span>
              <SettingSecretInput
                id="agent-resource-key"
                toggleLabel="API Key"
                required={needsKey}
                placeholder={
                  fields.hasKey && !needsKey
                    ? t("Stored; leave blank to keep existing key")
                    : t("Enter API Key")
                }
                value={draft.apiKey}
                show={showKey}
                onToggleShow={() => setShowKey((prev) => !prev)}
                className="pl-2.5"
                onChange={(value) => updateConnection(fields.baseUrl, value)}
              />
            </div>
            <label className="space-y-1 sm:col-span-2">
              <span className="block text-[11px] text-muted-foreground">
                Base URL
              </span>
              <Input
                id="agent-resource-baseurl"
                required
                type="url"
                className="px-2.5 font-mono text-[11px]"
                value={fields.baseUrl}
                placeholder={codex ? "https://example.com/v1" : "https://example.com"}
                onChange={(e) => updateConnection(e.target.value, draft.apiKey)}
              />
            </label>
          </div>

          <div className="space-y-2.5 border-t border-border/35 pt-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-muted-foreground">
                {t("Model list")}
              </span>
              <Button type="button" size="xs" variant="outline" disabled={!canProbe || busy}
                onClick={() => void probe(resource)}>
                {probing ? t("Fetching…") : t("Fetch model list")}
              </Button>
            </div>

            {fields.models.length > 0 ? (
              <div className="divide-y divide-border/50 overflow-hidden rounded-lg border border-border/60 bg-card/60">
                {fields.models.map((model) => {
                  const isDefault = model === fields.model;
                  return (
                    <div
                      key={model}
                      className="flex items-center justify-between gap-2 px-3 py-1.5 text-xs"
                    >
                      <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-foreground">
                        {model}
                      </span>
                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          type="button"
                          size="xs"
                          variant={isDefault ? "secondary" : "ghost"}
                          disabled={isDefault}
                          className={cn(isDefault && "text-primary font-medium")}
                          onClick={() => setFields({ model })}
                        >
                          {isDefault && <HugeiconsIcon icon={Tick02Icon} size={12} />}
                          {isDefault ? t("Default") : t("Set as default")}
                        </Button>
                        <Button
                          type="button"
                          size="icon-xs"
                          variant="ghost"
                          aria-label={t("Remove model {model}").replace(
                            "{model}",
                            model,
                          )}
                          title={t("Remove model {model}").replace(
                            "{model}",
                            model,
                          )}
                          onClick={() => {
                            const models = fields.models.filter((value) => value !== model);
                            setFields({ models, model: isDefault ? models[0] ?? "" : fields.model });
                          }}
                        >
                          <HugeiconsIcon icon={Cancel01Icon} size={12} />
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="py-1 text-[11px] text-muted-foreground">
                {codex
                  ? t(
                      "Fetch models and click to add, or enter a model ID directly",
                    )
                  : t(
                      "Upstream catalog may be incomplete; you can enter a model ID directly",
                    )}
              </p>
            )}

            <div className="flex items-center gap-2">
              <Input
                aria-label={t("Add model")}
                value={modelInput}
                placeholder={
                  codex
                    ? t("Enter model ID (press Enter to add)")
                    : t(
                        "Enter model ID or display name (e.g. gemini-4-hydrogen)",
                      )
                }
                onChange={(e) => setModelInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    addModel(modelInput);
                  }
                }}
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!modelInput.trim()}
                onClick={() => addModel(modelInput)}
              >
                <HugeiconsIcon icon={PlusSignIcon} size={13} />
                {t("Add model")}
              </Button>
            </div>

            {!!suggestions.length && (
              <ModelDiscoveryPicker
                query={discoverQuery}
                onQueryChange={setDiscoverQuery}
                models={suggestions}
                onAdd={addModel}
                onClose={() => {
                  setDiscovered([]);
                  setDiscoverQuery("");
                }}
              />
            )}
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-border/50 pt-3">
            <Button type="button" size="sm" variant="ghost" onClick={() => void openEditor(null)}>
              {t("Cancel")}
            </Button>
            <Button type="submit" size="sm" disabled={!dirty}>
              {t("Save resource")}
            </Button>
          </div>
        </fieldset>
      </form>
    );
  };

  const rawResources = useMemo(
    () => (data ? getResources(data, codex, t) : []),
    [data, codex, t],
  );
  const resourceOrderKey = useCallback(
    (resource: Resource) =>
      resource.kind === "official"
        ? "@official"
        : resource.kind === "native"
          ? "@native"
          : resource.id,
    [],
  );
  const resources = useMemo(
    () => sortByProviderOrder(rawResources, resourceOrderKey, providerOrder),
    [rawResources, resourceOrderKey, providerOrder],
  );
  const orderedResourceIds = useMemo(
    () => resources.map(resourceOrderKey),
    [resources, resourceOrderKey],
  );
  const hitTestResource = useCallback(
    (_clientX: number, clientY: number, draggingId: string) =>
      hitTestProviderItem(listRef.current, clientY, draggingId),
    [],
  );
  const handleReorderResource = useCallback(
    (fromId: string, toId: string) => {
      const next = reorderProviderIds(orderedResourceIds, fromId, toId);
      setProviderOrder(next);
      saveProviderOrder(orderStorageKey, next);
    },
    [orderedResourceIds, orderStorageKey],
  );
  const { draggingId, overId, getItemProps } = usePointerReorder<string>({
    hitTest: hitTestResource,
    onReorder: handleReorderResource,
  });
  const active = data?.active === OFFICIAL && !resources.some((r) => r.id === OFFICIAL) ? "" : data?.active;
  return (
    <section className="space-y-4">
      <SettingSectionHeader
        title={t("Providers & models")}
        info={
          codex
            ? t(
                "Switch the active Codex provider; changes apply to threads after saving",
              )
            : t(
                "Official login and relays share ~/.gemini/antigravity-cli; relay keys stay isolated",
              )
        }
        actions={
          <>
            {data?.canImport && (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void importLegacy()}>
                {t("Import legacy")}
              </Button>
            )}
            {!codex && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => setMigrationOpen(true)}
              >
                {migrationStatus && migrationStatus.pendingSessionCount > 0
                  ? t("Migrate conversations ({count})").replace(
                      "{count}",
                      String(migrationStatus.pendingSessionCount),
                    )
                  : t("Migrate conversations")}
              </Button>
            )}
            <Button size="sm" variant="outline" disabled={busy || !data} onClick={addResource}>
              <HugeiconsIcon icon={PlusSignIcon} size={13} />
              {t("Add provider")}
            </Button>
          </>
        }
      />

      {notices["@catalog"]?.text && (
        <SettingNote
          tone={notices["@catalog"].error ? "destructive" : "default"}
          role={notices["@catalog"].error ? "alert" : "status"}
        >
          {notices["@catalog"].text}
        </SettingNote>
      )}

      {!data && (
        <SettingNote tone={loadError ? "destructive" : "default"} role={loadError ? "alert" : "status"}>
          <div className="flex items-center justify-between gap-3">
            <span>{loadError || t("Loading provider resources…")}</span>
            {loadError && (
              <Button size="xs" variant="outline" onClick={() => { setLoadError(""); setReload((value) => value + 1); }}>
                {t("Retry")}
              </Button>
            )}
          </div>
        </SettingNote>
      )}

      {data && codex && (data.native?.status === "invalid" || data.native?.status === "unavailable") && (
        <SettingNote tone="warning" role="alert">
          {data.native.status === "invalid"
            ? t("Invalid native Codex config; please check ~/.codex/config.toml")
            : t("Unable to read native Codex config")}
        </SettingNote>
      )}

      {draft?.resource.id === NEW && (
        <div className="space-y-2">
          {notices[NEW]?.text && (
            <SettingNote tone={notices[NEW].error ? "destructive" : "default"} role={notices[NEW].error ? "alert" : "status"}>
              {notices[NEW].text}
            </SettingNote>
          )}
          {renderEditor()}
        </div>
      )}

      <ul ref={listRef} className="space-y-2">
        {resources.map((resource, resourceIndex) => {
          const orderId = resourceOrderKey(resource);
          const isDragging = draggingId === orderId;
          const isDropTarget = !!draggingId && overId === orderId;
          const dragFromIndex = draggingId
            ? orderedResourceIds.indexOf(draggingId)
            : -1;
          const dropAfter = isDropTarget && dragFromIndex < resourceIndex;
          const dropBefore = isDropTarget && dragFromIndex > resourceIndex;
          const current = active === resource.id;
          const editing = draft?.resource.id === resource.id;
          const applicable = pendingApply.includes(resource.id) && (!codex || current);
          const editable = resource.kind !== "official";

          return (
            <ProviderCardItem
              key={orderId}
              orderId={orderId}
              name={resource.name}
              baseUrl={resource.baseUrl}
              modelCount={resource.models.length}
              expanded={editing}
              expandable={editable}
              disabled={busy}
              isDragging={isDragging}
              dropBefore={dropBefore}
              dropAfter={dropAfter}
              dragHandleProps={getItemProps(orderId)}
              onToggleExpand={() => void openEditor(editing ? null : resource)}
              leadingDot={
                current ? (
                  <SettingStatusDot
                    tone="active"
                    title={codex ? t("In use") : t("New thread default")}
                    ariaLabel={codex ? t("In use") : t("New thread default")}
                  />
                ) : undefined
              }
              titleMeta={
                resource.kind === "official" ? (
                  <span className="shrink-0 text-[11px] text-muted-foreground/60">
                    {t("Official login")}
                  </span>
                ) : resource.kind === "native" ? (
                  <span className="shrink-0 text-[11px] text-muted-foreground/60">
                    {t("Native config")}
                  </span>
                ) : undefined
              }
              actions={
                <>
                  {!current && (
                    <Button size="xs" variant="outline" disabled={busy} onClick={() => void activateResource(resource)}>
                      {t("Use")}
                    </Button>
                  )}
                  {applicable && (
                    <Button size="xs" variant="secondary" disabled={busy || editing} onClick={() => void apply(resource)}>
                      {t("Apply")}
                    </Button>
                  )}
                  {editable && (
                    <DropdownMenu modal={false}>
                      <DropdownMenuTrigger asChild>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          disabled={busy}
                          aria-label={t("More actions for {name}").replace(
                            "{name}",
                            resource.name,
                          )}
                          title={t("More actions")}
                          className="shrink-0 text-muted-foreground/70 hover:text-foreground"
                        >
                          ···
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="min-w-36 rounded-lg">
                        <DropdownMenuItem className="text-xs" onSelect={() => void probe(resource)}>
                          {t("Fetch model list")}
                        </DropdownMenuItem>
                        <DropdownMenuItem className="text-xs" onSelect={() => void duplicate(resource)}>
                          {t("Duplicate provider")}
                        </DropdownMenuItem>
                        {resource.kind === "managed" && (
                          <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              className="text-xs"
                              variant="destructive"
                              disabled={current}
                              onSelect={() => void remove(resource)}
                            >
                              {current
                                ? t("Cannot delete active provider")
                                : t("Delete provider")}
                            </DropdownMenuItem>
                          </>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </>
              }
            >
              {renderNotice(resource.id)}
              {editing && renderEditor()}
            </ProviderCardItem>
          );
        })}
      </ul>
      {!codex && (
        <AgyMigrationDialog
          open={migrationOpen}
          onOpenChange={setMigrationOpen}
          status={migrationStatus}
          onRefreshStatus={refreshMigrationStatus}
        />
      )}
    </section>
  );
}
