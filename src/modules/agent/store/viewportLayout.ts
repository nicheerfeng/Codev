import {
  emitHostEvent,
  isBusy,
  type SessionView,
} from "@/shared/host-rpc";

export const MAX_AGENT_VIEWPORTS = 6;
export const MAX_WARM_BG_VIEWS = 2;

const warmViewOrder: string[] = [];

export function touchWarmView(id: string) {
  const index = warmViewOrder.indexOf(id);
  if (index >= 0) warmViewOrder.splice(index, 1);
  warmViewOrder.push(id);
}

export function resetWarmViewOrder() {
  warmViewOrder.length = 0;
}

export function syncOpened(
  slots: Array<string | null>,
  selected: string | null,
): string[] {
  const result: string[] = [];
  for (const id of slots) {
    if (id && !result.includes(id)) result.push(id);
  }
  if (selected && !result.includes(selected)) result.push(selected);
  return result;
}

function isProtectedView(
  id: string,
  view: SessionView,
  slots: Array<string | null>,
  selected: string | null,
  inflightPrompts: Record<string, number>,
): boolean {
  return (
    selected === id ||
    slots.includes(id) ||
    isBusy(view) ||
    (view.pendingRequests?.length ?? 0) > 0 ||
    (inflightPrompts[id] ?? 0) > 0
  );
}

export function pruneViewsMap(
  views: Record<string, SessionView>,
  slots: Array<string | null>,
  selected: string | null,
  inflightPrompts: Record<string, number>,
  previousViews?: Record<string, SessionView>,
): { views: Record<string, SessionView>; evictedIds: string[] } {
  const nextViews: Record<string, SessionView> = {};
  const bgIdleIds: string[] = [];
  for (const [id, view] of Object.entries(views)) {
    if (isProtectedView(id, view, slots, selected, inflightPrompts)) {
      nextViews[id] = view;
    } else {
      bgIdleIds.push(id);
    }
  }
  if (bgIdleIds.length > MAX_WARM_BG_VIEWS) {
    const orderMap = new Map(warmViewOrder.map((id, index) => [id, index]));
    bgIdleIds.sort(
      (a, b) => (orderMap.get(a) ?? -1) - (orderMap.get(b) ?? -1),
    );
    const keepStart = bgIdleIds.length - MAX_WARM_BG_VIEWS;
    for (let i = keepStart; i < bgIdleIds.length; i += 1) {
      const id = bgIdleIds[i];
      nextViews[id] = views[id];
    }
  } else {
    for (const id of bgIdleIds) {
      nextViews[id] = views[id];
    }
  }
  const source = previousViews ?? views;
  const evictedIds = Object.keys(source).filter((id) => !(id in nextViews));
  for (const id of evictedIds) {
    const index = warmViewOrder.indexOf(id);
    if (index >= 0) warmViewOrder.splice(index, 1);
  }
  return { views: nextViews, evictedIds };
}

export function notifyEvictedViews(evictedIds: string[]) {
  if (evictedIds.length > 0) {
    emitHostEvent("views.evicted", { sessionIds: evictedIds });
  }
}

export function canAcceptViewportSlot(slots: Array<string | null>): boolean {
  return (
    slots.length <= 1 ||
    slots.includes(null) ||
    slots.length < MAX_AGENT_VIEWPORTS
  );
}
