import { moveDisplayedItem } from "./sidebarOrder";

export type AgentProjectGroup = {
  id: string;
  name: string;
};

export type AgentOrganization = {
  groups: AgentProjectGroup[];
  projectGroups: Record<string, string>;
  groupOrder?: string[];
};

/** 规范化 Agent 项目组排序；当无自定义组或保持默认顺序时省略 groupOrder 字段。 */
function resolveAgentGroupOrder(
  groups: AgentProjectGroup[],
  rawOrder?: unknown,
): string[] | undefined {
  if (groups.length === 0) return undefined;
  const defaultOrder = ["", ...groups.map((group) => group.id)];
  if (!Array.isArray(rawOrder)) return undefined;
  const valid = new Set(defaultOrder);
  const seen = new Set<string>();
  const resolved: string[] = [];
  for (const item of rawOrder) {
    if (typeof item !== "string" || !valid.has(item) || seen.has(item)) {
      continue;
    }
    seen.add(item);
    resolved.push(item);
  }
  for (const id of defaultOrder) {
    if (seen.has(id)) continue;
    seen.add(id);
    resolved.push(id);
  }
  const matchesDefault =
    resolved.length === defaultOrder.length &&
    resolved.every((id, index) => id === defaultOrder[index]);
  return matchesDefault ? undefined : resolved;
}

export function normalizeAgentOrganization(raw: unknown): AgentOrganization {
  const value =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const groups = Array.isArray(value.groups)
    ? value.groups.filter(
        (group: unknown): group is AgentProjectGroup =>
          typeof group === "object" &&
          group !== null &&
          typeof (group as { id?: unknown }).id === "string" &&
          typeof (group as { name?: unknown }).name === "string",
      )
    : [];
  const projectGroups =
    value.projectGroups &&
    typeof value.projectGroups === "object" &&
    !Array.isArray(value.projectGroups)
      ? (value.projectGroups as Record<string, string>)
      : {};
  const groupOrder = resolveAgentGroupOrder(groups, value.groupOrder);
  return {
    groups,
    projectGroups,
    ...(groupOrder ? { groupOrder } : {}),
  };
}

/** 按当前展示顺序返回 Agent 项目分组（含默认项目组）。 */
export function getVisibleAgentGroups(
  organization: AgentOrganization,
  defaultGroup: AgentProjectGroup = { id: "", name: "项目" },
): AgentProjectGroup[] {
  if (organization.groups.length === 0) return [defaultGroup];
  const byId = new Map<string, AgentProjectGroup>([
    [defaultGroup.id, defaultGroup],
    ...organization.groups.map((group) => [group.id, group] as const),
  ]);
  const order = organization.groupOrder ?? [
    defaultGroup.id,
    ...organization.groups.map((group) => group.id),
  ];
  const seen = new Set<string>();
  const result: AgentProjectGroup[] = [];
  for (const id of order) {
    if (seen.has(id)) continue;
    const group = byId.get(id);
    if (!group) continue;
    seen.add(id);
    result.push(group);
  }
  for (const group of [defaultGroup, ...organization.groups]) {
    if (seen.has(group.id)) continue;
    seen.add(group.id);
    result.push(group);
  }
  return result;
}

export function upsertAgentGroup(
  organization: AgentOrganization,
  value: AgentProjectGroup,
): AgentOrganization {
  const exists = organization.groups.some((group) => group.id === value.id);
  const groups = exists
    ? organization.groups.map((group) =>
        group.id === value.id ? value : group,
      )
    : [...organization.groups, value];
  const groupOrder =
    !exists && organization.groupOrder
      ? resolveAgentGroupOrder(groups, [...organization.groupOrder, value.id])
      : resolveAgentGroupOrder(groups, organization.groupOrder);
  return {
    ...organization,
    groups,
    ...(groupOrder ? { groupOrder } : {}),
  };
}

export function dissolveAgentGroup(
  organization: AgentOrganization,
  groupId: string,
): AgentOrganization {
  const groups = organization.groups.filter((item) => item.id !== groupId);
  const projectGroups = Object.fromEntries(
    Object.entries(organization.projectGroups).filter(([, id]) => id !== groupId),
  );
  const groupOrder = resolveAgentGroupOrder(
    groups,
    organization.groupOrder?.filter((id) => id !== groupId),
  );
  return {
    groups,
    projectGroups,
    ...(groupOrder ? { groupOrder } : {}),
  };
}

/** 按可见分组间隙调整 Agent 项目组顺序（含默认项目组）。 */
export function reorderAgentGroups(
  organization: AgentOrganization,
  sourceGroupId: string,
  gap: number,
): AgentOrganization {
  const order = getVisibleAgentGroups(organization).map((group) => group.id);
  const from = order.indexOf(sourceGroupId);
  if (from < 0) return organization;
  const bounded = Math.max(0, Math.min(gap, order.length));
  const to = bounded > from ? bounded - 1 : bounded;
  if (from === to) return organization;
  const nextOrder = order.filter((id) => id !== sourceGroupId);
  nextOrder.splice(to, 0, sourceGroupId);
  const groupOrder = resolveAgentGroupOrder(organization.groups, nextOrder);
  if (!groupOrder) {
    const { groupOrder: _removed, ...rest } = organization;
    return rest;
  }
  return {
    ...organization,
    groupOrder,
  };
}

/** 解析 Agent 项目所属有效分组（无效组或未分组统一返回 "" 表示“项目”组）。 */
export function resolveAgentProjectGroupId(
  organization: AgentOrganization,
  workspaceId: string,
): string {
  const raw = organization.projectGroups[workspaceId];
  if (raw && organization.groups.some((group) => group.id === raw)) {
    return raw;
  }
  return "";
}

/** 将 Agent 项目分配到指定分组（"" 表示默认“项目”组）。 */
export function assignAgentProjectGroup(
  organization: AgentOrganization,
  workspaceId: string,
  targetGroupId: string,
): AgentOrganization {
  const resolved =
    targetGroupId &&
    organization.groups.some((group) => group.id === targetGroupId)
      ? targetGroupId
      : "";
  const current = resolveAgentProjectGroupId(organization, workspaceId);
  if (
    current === resolved &&
    (resolved !== "" || !(workspaceId in organization.projectGroups))
  ) {
    return organization;
  }
  const projectGroups = { ...organization.projectGroups };
  if (resolved === "") {
    delete projectGroups[workspaceId];
  } else {
    projectGroups[workspaceId] = resolved;
  }
  return {
    ...organization,
    projectGroups,
  };
}

/** 处理 Agent 项目在组内重排或跨组移动（支持“项目”与自定义组双向拖拽）。 */
export function moveAgentWorkspaceAcrossGroups({
  organization,
  wsOrder,
  orderedWorkspaceIds,
  sourceId,
  targetGroupId,
  gap,
}: {
  organization: AgentOrganization;
  wsOrder: string[];
  orderedWorkspaceIds: string[];
  sourceId: string;
  targetGroupId: string;
  gap: number;
}): {
  organization: AgentOrganization;
  wsOrder: string[];
  changed: boolean;
} {
  const resolvedTarget =
    targetGroupId &&
    organization.groups.some((group) => group.id === targetGroupId)
      ? targetGroupId
      : "";
  const sourceGroup = resolveAgentProjectGroupId(organization, sourceId);
  const baseOrder = [...new Set([...wsOrder, ...orderedWorkspaceIds])];
  const targetVisibleIds = orderedWorkspaceIds.filter(
    (id) => resolveAgentProjectGroupId(organization, id) === resolvedTarget,
  );

  if (sourceGroup === resolvedTarget) {
    const nextOrder = moveDisplayedItem(
      baseOrder,
      targetVisibleIds,
      sourceId,
      gap,
    );
    if (nextOrder === baseOrder) {
      return { organization, wsOrder, changed: false };
    }
    return { organization, wsOrder: nextOrder, changed: true };
  }

  const nextOrganization = assignAgentProjectGroup(
    organization,
    sourceId,
    resolvedTarget,
  );
  if (targetVisibleIds.length === 0) {
    const ensuredOrder = baseOrder.includes(sourceId)
      ? baseOrder
      : [...baseOrder, sourceId];
    return {
      organization: nextOrganization,
      wsOrder: ensuredOrder,
      changed: true,
    };
  }

  const boundedGap = Math.max(0, Math.min(gap, targetVisibleIds.length));
  const nextOrder = baseOrder.filter((id) => id !== sourceId);
  const after = targetVisibleIds[boundedGap];
  const before = targetVisibleIds[boundedGap - 1];
  const insertAt = after
    ? nextOrder.indexOf(after)
    : before
      ? nextOrder.indexOf(before) + 1
      : nextOrder.length;
  nextOrder.splice(insertAt < 0 ? nextOrder.length : insertAt, 0, sourceId);
  return {
    organization: nextOrganization,
    wsOrder: nextOrder,
    changed: true,
  };
}
