import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/lib/confirmDialog";
import { HOST_OPS } from "@/shared/host-rpc";
import {
  SettingCard,
  SettingNote,
  SettingRow,
  SettingSectionHeader,
  SettingSegmentedControl,
} from "@/shared/ui-primitives";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  type AgentAssetItem,
  AssetListCard,
  groupAssetsBySource,
} from "./assetListShared";
import {
  isRecommendedPluginInstalled,
  RECOMMENDED_PI_PLUGINS,
} from "./recommendedPlugins";
import { useAgentStore } from "./store";

export function PiAssetsPanel({ kind }: { kind: "skills" | "plugins" }) {
  const [items, setItems] = useState<AgentAssetItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<"installed" | "recommended">("installed");
  const [skillSource, setSkillSource] = useState("");
  const refresh = useCallback(async () => {
    setBusy(true);
    try {
      const result = await useAgentStore
        .getState()
        .command<{ items: AgentAssetItem[] }>(HOST_OPS.piAssetsList, { kind });
      setItems(result.items);
      setError("");
    } catch (value) {
      setError(String(value));
    } finally {
      setBusy(false);
    }
  }, [kind]);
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

  const groups = useMemo(() => groupAssetsBySource(items), [items]);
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
              <SettingSegmentedControl
                ariaLabel="技能来源"
                value={activeSkillSource}
                onChange={setSkillSource}
                options={groups.map(([source]) => ({
                  value: source,
                  label: source,
                }))}
              />
            )}
            {kind === "plugins" && (
              <SettingSegmentedControl<"installed" | "recommended">
                ariaLabel="插件视图"
                value={tab}
                onChange={setTab}
                options={[
                  { value: "installed", label: "已安装" },
                  { value: "recommended", label: "推荐安装" },
                ]}
              />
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
            visibleItems.length > 0 && <AssetListCard items={visibleItems} />
          ) : (
            groups.map(([source, groupItems]) => (
              <div key={source} className="space-y-2">
                <SettingSectionHeader title={source} />
                <AssetListCard items={groupItems} />
              </div>
            ))
          )}
        </>
      )}
    </section>
  );
}
