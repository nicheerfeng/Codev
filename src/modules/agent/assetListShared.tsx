import { Button } from "@/components/ui/button";
import { SettingCard, SettingRow } from "@/shared/ui-primitives";
import Folder01Icon from "@hugeicons/core-free-icons/Folder01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { useAgentStore } from "./store";

export type AgentAssetItem = {
  name: string;
  path: string;
  source: string;
  status?: string | null;
};

export function formatAssetSourceLabel(source: string): string {
  return source === "共享" ? "多Agent共享" : source;
}

export function groupAssetsBySource(
  items: AgentAssetItem[],
): Array<[string, AgentAssetItem[]]> {
  const map = new Map<string, AgentAssetItem[]>();
  for (const item of items) {
    const key = formatAssetSourceLabel(item.source || "其他");
    const group = map.get(key);
    if (group) group.push(item);
    else map.set(key, [item]);
  }
  return Array.from(map.entries());
}

/** 统一资产列表卡片：名称 + 路径问号提示 + 可选状态 + 打开目录按钮。 */
export function AssetListCard({ items }: { items: AgentAssetItem[] }) {
  return (
    <SettingCard>
      {items.map((item) => (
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
  );
}
