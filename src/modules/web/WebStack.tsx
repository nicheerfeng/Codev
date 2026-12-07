import type { Tab, WebTab } from "@/modules/tabs";
import { useEffect, useState } from "react";
import { WebPane } from "./WebPane";

type Props = {
  tabs: Tab[];
  activeId: number;
  onNavigateWebTab: (id: number, url: string) => void;
};

/**
 * 保留已打开网页标签的 iframe 实例，在用户切换查看源码/终端后再切回时
 * 保持长连接与页面交互状态不断开。
 */
export function WebStack({ tabs, activeId, onNavigateWebTab }: Props) {
  const activeWeb = tabs.find(
    (tab): tab is WebTab =>
      tab.id === activeId && tab.kind === "web" && !tab.cold,
  );
  const [mountedIds, setMountedIds] = useState<number[]>([]);
  const webTabs = tabs.filter((tab): tab is WebTab => tab.kind === "web");
  const liveKey = webTabs.map((tab) => tab.id).join(",");
  const liveIds = new Set(webTabs.map((tab) => tab.id));
  const cachedIds = mountedIds.filter((id) => liveIds.has(id));
  const visibleIds = activeWeb
    ? [...new Set([...cachedIds, activeWeb.id])]
    : cachedIds;

  useEffect(() => {
    const activeIdValue = activeWeb?.id ?? null;
    const live = new Set(liveKey ? liveKey.split(",").map(Number) : []);
    setMountedIds((current) => {
      const next = current.filter((id) => live.has(id));
      if (activeIdValue !== null && !next.includes(activeIdValue)) {
        next.push(activeIdValue);
      }
      return next.length === current.length &&
        next.every((id, index) => id === current[index])
        ? current
        : next;
    });
  }, [activeWeb?.id, liveKey]);

  if (visibleIds.length === 0) return null;

  return (
    <div className="relative h-full w-full overflow-hidden">
      {visibleIds.map((id) => {
        const tab = tabs.find(
          (candidate): candidate is WebTab =>
            candidate.id === id && candidate.kind === "web",
        );
        if (!tab) return null;
        const active = activeWeb?.id === tab.id;
        return (
          <div
            key={tab.id}
            className="absolute inset-0"
            style={{
              visibility: active ? "visible" : "hidden",
              pointerEvents: active ? "auto" : "none",
            }}
            aria-hidden={!active}
            inert={!active}
          >
            <WebPane
              tabId={tab.id}
              url={tab.url}
              active={active}
              onNavigate={(nextUrl) => onNavigateWebTab(tab.id, nextUrl)}
            />
          </div>
        );
      })}
    </div>
  );
}
