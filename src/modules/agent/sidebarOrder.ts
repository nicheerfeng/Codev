export type SessionManualAnchor = {
  sortTime: number;
  baseUpdatedAt: number;
};

export type SessionManualAnchors = Record<string, SessionManualAnchor>;

/** 解析会话在自然时间排序下的有效时间键；若已有更新的真实交互，手动拖拽锚点自动失效。 */
export function effectiveSessionSortTime(
  session: { id: string; updatedAt: number },
  anchors: SessionManualAnchors,
): number {
  const anchor = anchors[session.id];
  if (anchor && session.updatedAt <= anchor.baseUpdatedAt) {
    return anchor.sortTime;
  }
  return session.updatedAt;
}

/** 清理已有新交互（updatedAt 前进）的过期拖拽锚点，让线程恢复自然时间流。 */
export function pruneExpiredSessionAnchors(
  sessions: Record<string, { updatedAt: number }>,
  anchors: SessionManualAnchors,
): SessionManualAnchors {
  let changed = false;
  const next: SessionManualAnchors = {};
  for (const [id, anchor] of Object.entries(anchors)) {
    const session = sessions[id];
    if (session && session.updatedAt > anchor.baseUpdatedAt) {
      changed = true;
      continue;
    }
    next[id] = anchor;
  }
  return changed ? next : anchors;
}

/** 默认按置顶 + 最后交互时间倒序排列，保留未过期的单条拖拽时间锚点。 */
export function sortSessionsNaturally<
  T extends { id: string; pinned: boolean; updatedAt: number },
>(list: T[], anchors: SessionManualAnchors): T[] {
  return [...list].sort(
    (a, b) =>
      Number(b.pinned) - Number(a.pinned) ||
      effectiveSessionSortTime(b, anchors) -
        effectiveSessionSortTime(a, anchors) ||
      b.updatedAt - a.updatedAt ||
      a.id.localeCompare(b.id),
  );
}

/** 为显式拖拽的会话生成相邻时间之间的排序锚点，不冻结其余线程的默认时间排序。 */
export function anchorDraggedSession(
  visible: Array<{ id: string; updatedAt: number }>,
  anchors: SessionManualAnchors,
  sourceId: string,
  gap: number,
): SessionManualAnchors {
  const from = visible.findIndex((item) => item.id === sourceId);
  if (from < 0) return anchors;
  const bounded = Math.max(0, Math.min(gap, visible.length));
  if (bounded === from || bounded === from + 1) return anchors;

  const remaining = visible.filter((item) => item.id !== sourceId);
  const to = bounded > from ? bounded - 1 : bounded;
  const before = remaining[to - 1];
  const after = remaining[to];
  const beforeTime = before
    ? effectiveSessionSortTime(before, anchors)
    : undefined;
  const afterTime = after
    ? effectiveSessionSortTime(after, anchors)
    : undefined;

  let sortTime: number;
  if (beforeTime !== undefined && afterTime !== undefined) {
    sortTime =
      beforeTime === afterTime
        ? beforeTime
        : beforeTime + (afterTime - beforeTime) / 2;
  } else if (afterTime !== undefined) {
    sortTime = afterTime + 1;
  } else if (beforeTime !== undefined) {
    sortTime = beforeTime - 1;
  } else {
    return anchors;
  }

  return {
    ...anchors,
    [sourceId]: {
      sortTime,
      baseUpdatedAt: visible[from].updatedAt,
    },
  };
}

/** 兼容工作区排序与既有单测：新进入运行的项写到保存顺序最前。 */
export function promoteLiveOrder(saved: string[], liveIds: string[]): string[] {
  if (!liveIds.length) return saved;
  const rank = new Map(saved.map((item, index) => [item, index]));
  const next = saved.filter((item) => !liveIds.includes(item));
  const ordered = [...liveIds].sort(
    (left, right) => (rank.get(left) ?? -1) - (rank.get(right) ?? -1),
  );
  return [...ordered, ...next];
}

/** 将显示列表的拖拽落点映射回基础顺序，仅移动用户拖拽的项目。 */
export function moveDisplayedItem(
  base: string[],
  visible: string[],
  source: string,
  gap: number,
): string[] {
  const from = visible.indexOf(source);
  if (from < 0 || !base.includes(source)) return base;
  const bounded = Math.max(0, Math.min(gap, visible.length));
  if (bounded === from || bounded === from + 1) return base;
  const remaining = visible.filter((id) => id !== source);
  const to = bounded > from ? bounded - 1 : bounded;
  const next = base.filter((id) => id !== source);
  const after = remaining[to];
  const before = remaining[to - 1];
  const index = after
    ? next.indexOf(after)
    : before
      ? next.indexOf(before) + 1
      : 0;
  next.splice(index, 0, source);
  return next;
}
