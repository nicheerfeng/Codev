import { useCallback, useEffect, useMemo, useState } from "react";
import { confirmDialog } from "@/lib/confirmDialog";
import { HugeiconsIcon } from "@hugeicons/react";
import Folder01Icon from "@hugeicons/core-free-icons/Folder01Icon";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { Button } from "@/components/ui/button";
import {
  RECOMMENDED_PI_PLUGINS,
  isRecommendedPluginInstalled,
} from "./recommendedPlugins";
import {
  SettingCard,
  SettingNote,
  SettingRow,
  SettingSectionHeader,
} from "@/shared/ui-primitives";
import { useAgentStore } from "./store";
import { HOST_OPS } from "@/shared/host-rpc";

type Asset = { name: string; path: string; source: string };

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

export function PiAssetsPanel({ kind }: { kind: "skills" | "plugins" }) {
  const workspaceId = useAgentStore((state) => state.workspaceId);
  const [items, setItems] = useState<Asset[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<"installed" | "recommended">("installed");
  const [skillSource, setSkillSource] = useState("");
  const refresh = useCallback(async () => {
    setBusy(true);
    try {
      const result = await useAgentStore
        .getState()
        .command<{ items: Asset[] }>(HOST_OPS.piAssetsList, { kind, workspaceId });
      setItems(result.items);
      setError("");
    } catch (value) {
      setError(String(value));
    } finally {
      setBusy(false);
    }
  }, [kind, workspaceId]);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  const install = async (name: string) => {
    if (
      !(await confirmDialog(`安装插件 ${name}？`, {
        title: "安装插件",
        okLabel: "安装",
        cancelLabel: "取消",
      }))
    )
      return;
    setBusy(true);
    try {
      await useAgentStore
        .getState()
        .command(HOST_OPS.piPluginsInstall, { package: name });
      await refresh();
    } catch (value) {
      setError(String(value));
      setBusy(false);
    }
  };

  const groups = useMemo(() => groupBySource(items), [items]);
  const activeSkillSource =
    groups.some(([source]) => source === skillSource)
      ? skillSource
      : (groups[0]?.[0] ?? "");
  const visibleItems =
    kind === "skills" && activeSkillSource
      ? (groups.find(([source]) => source === activeSkillSource)?.[1] ?? [])
      : items;
  const title = kind === "skills" ? "技能" : "插件";

  return (
    <section className="space-y-4">
      <SettingSectionHeader
        title={title}
        actions={
          <>
            {kind === "skills" && groups.length > 1 && (
              <div className="inline-flex items-center rounded-lg border border-border/75 bg-muted/40 p-0.5">
                {groups.map(([source]) => (
                  <Button
                    key={source}
                    size="xs"
                    variant={activeSkillSource === source ? "secondary" : "ghost"}
                    onClick={() => setSkillSource(source)}
                  >
                    {source}
                  </Button>
                ))}
              </div>
            )}
            {kind === "plugins" && (
              <div className="inline-flex items-center rounded-lg border border-border/75 bg-muted/40 p-0.5">
                <Button
                  size="xs"
                  variant={tab === "installed" ? "secondary" : "ghost"}
                  onClick={() => setTab("installed")}
                >
                  已安装
                </Button>
                <Button
                  size="xs"
                  variant={tab === "recommended" ? "secondary" : "ghost"}
                  onClick={() => setTab("recommended")}
                >
                  推荐安装
                </Button>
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

      {kind === "plugins" && tab === "recommended" ? (
        <SettingCard>
          {RECOMMENDED_PI_PLUGINS.map((plugin) => {
            const installed = isRecommendedPluginInstalled(
              plugin.package,
              items.map((item) => ({ name: item.name, spec: item.name })),
            );
            return (
              <SettingRow
                key={plugin.package}
                title={plugin.name}
                description={plugin.summary}
                control={
                  <Button
                    size="sm"
                    variant={installed ? "ghost" : "outline"}
                    disabled={busy || installed}
                    onClick={() => void install(plugin.package)}
                  >
                    {installed ? "已安装" : "安装"}
                  </Button>
                }
              />
            );
          })}
        </SettingCard>
      ) : (
        <>
          {!items.length && !busy && <SettingNote>暂无{title}</SettingNote>}
          {kind === "skills" ? (
            visibleItems.length > 0 && (
              <SettingCard>
                {visibleItems.map((item) => (
                  <SettingRow
                    key={`${item.source}:${item.path}:${item.name}`}
                    title={item.name}
                    info={item.path || undefined}
                    control={
                      item.path && (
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
                      )
                    }
                  />
                ))}
              </SettingCard>
            )
          ) : (
            groups.map(([source, groupItems]) => (
              <div key={source} className="space-y-2">
                <SettingSectionHeader title={source} />
                <SettingCard>
                  {groupItems.map((item) => (
                    <SettingRow
                      key={`${item.source}:${item.path}:${item.name}`}
                      title={item.name}
                      info={item.path || undefined}
                      control={
                        item.path && (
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
                        )
                      }
                    />
                  ))}
                </SettingCard>
              </div>
            ))
          )}
        </>
      )}
    </section>
  );
}
