import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import Folder01Icon from "@hugeicons/core-free-icons/Folder01Icon";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { Button } from "@/components/ui/button";
import {
  SettingCard,
  SettingNote,
  SettingRow,
  SettingSectionHeader,
} from "@/shared/ui-primitives";
import { HOST_OPS } from "@/shared/host-rpc";
import {
  getProviderOrderStorageKey,
  loadProviderOrder,
  sortByProviderOrder,
} from "./providerOrder";
import { useAgentStore } from "./store";

type Asset = { name: string; path: string; source: string; status?: string | null };

function formatSourceLabel(source: string): string {
  return source === "共享" ? "多Agent共享" : source;
}

function groupBySource(items: Asset[]): Array<[string, Asset[]]> {
  const map = new Map<string, Asset[]>();
  for (const item of items) {
    const key = formatSourceLabel(item.source || "其他");
    const group = map.get(key);
    if (group) group.push(item);
    else map.set(key, [item]);
  }
  return Array.from(map.entries());
}

export function HarnessAssetsPanel({
  harnessId,
  kind,
}: {
  harnessId: string;
  kind: "models" | "skills" | "plugins";
}) {
  const [items, setItems] = useState<Asset[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [activeSource, setActiveSource] = useState("");
  const requestId = useRef(0);
  const refresh = useCallback(async () => {
    const current = ++requestId.current;
    setBusy(true);
    setError("");
    try {
      const result = await useAgentStore.getState().command<{ items: Asset[] }>(
        HOST_OPS.harnessAssetsList,
        { harnessId, kind },
      );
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
    const grouped = groupBySource(items);
    if (kind !== "models") return grouped;
    const order = loadProviderOrder(getProviderOrderStorageKey("pi"));
    return sortByProviderOrder(grouped, ([provider]) => provider, order);
  }, [items, kind]);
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
  const title = { models: "模型", skills: "技能", plugins: "插件" }[kind];

  return (
    <section className="space-y-4">
      <SettingSectionHeader
        title={title}
        actions={
          <>
            {useSegmented && (
              <div className="inline-flex items-center rounded-lg border border-border/75 bg-muted/40 p-0.5">
                {groups.map(([source]) => (
                  <Button
                    key={source}
                    size="xs"
                    variant={selectedSource === source ? "secondary" : "ghost"}
                    onClick={() => setActiveSource(source)}
                  >
                    {source}
                  </Button>
                ))}
              </div>
            )}
            <Button
              size="icon-sm"
              variant="ghost"
              disabled={busy}
              title="刷新"
              aria-label="刷新"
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
        <SettingNote>{busy ? "正在读取…" : `暂无${title}`}</SettingNote>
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
                <span
                  title={`${models.length} 个模型`}
                  aria-label={`${models.length} 个模型`}
                  className="inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full border border-border/50 bg-muted/40 px-1 text-[10px] font-medium tabular-nums text-muted-foreground/80"
                >
                  {models.length}
                </span>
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
        visibleItems.length > 0 && (
          <SettingCard>
            {visibleItems.map((item) => (
              <SettingRow
                key={`${item.source}:${item.path}:${item.name}`}
                title={item.name}
                info={item.path || undefined}
                control={
                  <>
                    {item.status && (
                      <span className="text-[11px] text-muted-foreground/65">
                        {item.status}
                      </span>
                    )}
                    {item.path && (
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        title="打开位置"
                        aria-label={`打开 ${item.name} 位置`}
                        className="text-muted-foreground/75 hover:text-foreground"
                        onClick={() =>
                          void revealItemInDir(item.path).catch(
                            useAgentStore.getState().report,
                          )
                        }
                      >
                        <HugeiconsIcon icon={Folder01Icon} size={14} />
                      </Button>
                    )}
                  </>
                }
              />
            ))}
          </SettingCard>
        )
      )}
    </section>
  );
}
