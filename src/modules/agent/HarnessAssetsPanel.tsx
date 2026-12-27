import { Button } from "@/components/ui/button";
import { useT } from "@/lib/i18n";
import { HOST_OPS } from "@/shared/host-rpc";
import {
  SettingCard,
  SettingCountBadge,
  SettingNote,
  SettingSectionHeader,
  SettingSegmentedControl,
} from "@/shared/ui-primitives";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type AgentAssetItem,
  AssetListCard,
  groupAssetsBySource,
} from "./assetListShared";
import {
  getProviderOrderStorageKey,
  loadProviderOrder,
  sortByProviderOrder,
} from "./providerOrder";
import { useAgentStore } from "./store";

export function HarnessAssetsPanel({
  harnessId,
  kind,
}: {
  harnessId: string;
  kind: "models" | "skills" | "plugins";
}) {
  const t = useT();
  const [items, setItems] = useState<AgentAssetItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [activeSource, setActiveSource] = useState("");
  const requestId = useRef(0);
  const refresh = useCallback(async () => {
    const current = ++requestId.current;
    setBusy(true);
    setError("");
    try {
      const result = await useAgentStore
        .getState()
        .command<{ items: AgentAssetItem[] }>(HOST_OPS.harnessAssetsList, {
          harnessId,
          kind,
        });
      if (requestId.current === current) setItems(result.items);
    } catch (failure) {
      if (requestId.current === current) {
        setItems([]);
        setError(failure instanceof Error ? failure.message : String(failure));
      }
    } finally {
      if (requestId.current === current) setBusy(false);
    }
  }, [harnessId, kind]);
  useEffect(() => {
    void refresh();
    return () => {
      requestId.current += 1;
    };
  }, [refresh]);

  const groups = useMemo(() => {
    const grouped = groupAssetsBySource(items, t);
    if (kind !== "models") return grouped;
    const order = loadProviderOrder(getProviderOrderStorageKey("pi"));
    return sortByProviderOrder(grouped, ([provider]) => provider, order);
  }, [items, kind, t]);
  const isModelGroups = kind === "models" && groups.length > 0;
  const useSegmented =
    (kind === "skills" || kind === "plugins") && groups.length > 1;
  const selectedSource =
    groups.some(([source]) => source === activeSource)
      ? activeSource
      : (groups[0]?.[0] ?? "");
  const visibleItems = useSegmented
    ? (groups.find(([source]) => source === selectedSource)?.[1] ?? [])
    : items;
  const title = t(
    { models: "Models", skills: "Skills", plugins: "Plugins" }[kind],
  );

  return (
    <section className="space-y-4">
      <SettingSectionHeader
        title={title}
        actions={
          <>
            {useSegmented && (
              <SettingSegmentedControl
                ariaLabel={t("{title} source").replace("{title}", title)}
                value={selectedSource}
                onChange={setActiveSource}
                options={groups.map(([source]) => ({
                  value: source,
                  label: source,
                }))}
              />
            )}
            <Button
              size="icon-sm"
              variant="ghost"
              disabled={busy}
              title={t("Refresh")}
              aria-label={t("Refresh")}
              onClick={() => void refresh()}
            >
              <HugeiconsIcon
                icon={Refresh01Icon}
                size={14}
                className={busy ? "animate-spin" : undefined}
              />
            </Button>
          </>
        }
      />
      {error && (
        <SettingNote tone="destructive" role="alert">
          {error}
        </SettingNote>
      )}
      {!error && !items.length && (
        <SettingNote>
          {busy
            ? t("Loading items…")
            : t("No {title}").replace("{title}", title)}
        </SettingNote>
      )}
      {isModelGroups ? (
        <SettingCard>
          {groups.map(([provider, models]) => {
            const modelNames = models.map((item) => item.name).join(" · ");
            return (
              <div
                key={provider}
                className="flex min-h-[42px] items-center gap-2.5 px-3.5 py-2"
              >
                <span className="max-w-[180px] shrink-0 truncate text-[12.5px] font-medium text-foreground/90">
                  {provider}
                </span>
                <SettingCountBadge
                  count={models.length}
                  title={t("{count} models").replace(
                    "{count}",
                    String(models.length),
                  )}
                  ariaLabel={t("{count} models").replace(
                    "{count}",
                    String(models.length),
                  )}
                />
                <span
                  title={modelNames}
                  className="min-w-0 flex-1 truncate text-right font-mono text-[11px] text-muted-foreground/70"
                >
                  {modelNames}
                </span>
              </div>
            );
          })}
        </SettingCard>
      ) : (
        visibleItems.length > 0 && <AssetListCard items={visibleItems} />
      )}
    </section>
  );
}
