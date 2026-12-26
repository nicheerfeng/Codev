const ORDER_STORAGE_PREFIX = "codev:agent-provider-order:";

export function getProviderOrderStorageKey(harnessId: string): string {
  return `${ORDER_STORAGE_PREFIX}${harnessId}`;
}

export function loadProviderOrder(storageKey: string): string[] {
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string");
  } catch {
    return [];
  }
}

export function saveProviderOrder(storageKey: string, order: string[]): void {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(order));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export function sortByProviderOrder<T>(
  items: T[],
  getId: (item: T) => string,
  order: string[],
): T[] {
  if (!order.length || items.length <= 1) return items;
  const rank = new Map(order.map((id, index) => [id, index]));
  return [...items].sort((a, b) => {
    const rankA = rank.get(getId(a)) ?? Number.MAX_SAFE_INTEGER;
    const rankB = rank.get(getId(b)) ?? Number.MAX_SAFE_INTEGER;
    return rankA - rankB;
  });
}

export function reorderProviderIds(
  currentIds: string[],
  fromId: string,
  toId: string,
): string[] {
  if (fromId === toId) return currentIds;
  const fromIndex = currentIds.indexOf(fromId);
  const toIndex = currentIds.indexOf(toId);
  if (fromIndex === -1 || toIndex === -1) return currentIds;
  const next = [...currentIds];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

export function hitTestProviderItem(
  listEl: HTMLElement | null,
  clientY: number,
  draggingId: string,
): string | null {
  if (!listEl) return null;
  const items = listEl.querySelectorAll<HTMLElement>("[data-provider-id]");
  for (const item of items) {
    const id = item.dataset.providerId;
    if (!id) continue;
    const rect = item.getBoundingClientRect();
    if (clientY >= rect.top && clientY <= rect.bottom) {
      return id === draggingId ? null : id;
    }
  }
  return null;
}
