import { useSyncExternalStore } from "react";
import { readJson, STORAGE_KEYS, writeJson } from "@/lib/clientStorage";
import {
  agentClient,
  HOST_OPS,
  isHostConnected,
  onHostEvent,
} from "@/shared/host-rpc";
import { isRemoteSession } from "@/shared/transport";
import { rootCollapseKey } from "./rootCollapse";

export const DEFAULT_WORKSPACE_GROUP_ID = "";
export const DEFAULT_WORKSPACE_GROUP_NAME = "默认分类";

export type WorkspaceProjectGroup = {
  id: string;
  name: string;
};

export type WorkspaceOrganization = {
  groups: WorkspaceProjectGroup[];
  rootGroups: Record<string, string>;
  collapsedGroups: string[];
  groupOrder?: string[];
};

/** 规范化分类展示顺序；当保持默认顺序（默认分类置顶 + 创建顺序）或无自定义分类时省略该字段。 */
function resolveGroupOrder(
  groups: WorkspaceProjectGroup[],
  rawOrder?: unknown,
): string[] | undefined {
  if (groups.length === 0) return undefined;
  const defaultOrder = [
    DEFAULT_WORKSPACE_GROUP_ID,
    ...groups.map((group) => group.id),
  ];
  if (!Array.isArray(rawOrder)) return undefined;
  const validIds = new Set(defaultOrder);
  const seen = new Set<string>();
  const resolved: string[] = [];
  for (const item of rawOrder) {
    if (typeof item !== "string" || !validIds.has(item) || seen.has(item)) {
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

export const EMPTY_WORKSPACE_ORGANIZATION: WorkspaceOrganization = {
  groups: [],
  rootGroups: {},
  collapsedGroups: [],
};

/** 规范化工作区项目分类配置，过滤非法条目与失效引用。 */
export function normalizeWorkspaceOrganization(
  raw: unknown,
): WorkspaceOrganization {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return EMPTY_WORKSPACE_ORGANIZATION;
  }
  const source = raw as Record<string, unknown>;
  const seenGroupIds = new Set<string>();
  const groups: WorkspaceProjectGroup[] = [];
  if (Array.isArray(source.groups)) {
    for (const item of source.groups) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const rawId = (item as { id?: unknown }).id;
      const rawName = (item as { name?: unknown }).name;
      if (typeof rawId !== "string" || typeof rawName !== "string") continue;
      const id = rawId.trim();
      const name = rawName.trim();
      if (!id || !name || seenGroupIds.has(id)) continue;
      seenGroupIds.add(id);
      groups.push({ id, name });
    }
  }

  const rootGroups: Record<string, string> = {};
  if (
    source.rootGroups &&
    typeof source.rootGroups === "object" &&
    !Array.isArray(source.rootGroups)
  ) {
    for (const [rawPath, rawGroupId] of Object.entries(source.rootGroups)) {
      if (typeof rawGroupId !== "string") continue;
      const key = rootCollapseKey(rawPath);
      if (!key || !rawGroupId || !seenGroupIds.has(rawGroupId)) continue;
      rootGroups[key] = rawGroupId;
    }
  }

  const collapsedSet = new Set<string>();
  if (Array.isArray(source.collapsedGroups)) {
    for (const item of source.collapsedGroups) {
      if (typeof item !== "string") continue;
      if (item === DEFAULT_WORKSPACE_GROUP_ID || seenGroupIds.has(item)) {
        collapsedSet.add(item);
      }
    }
  }

  const groupOrder = resolveGroupOrder(groups, source.groupOrder);

  return {
    groups,
    rootGroups,
    collapsedGroups: [...collapsedSet],
    ...(groupOrder ? { groupOrder } : {}),
  };
}

const orgListeners = new Set<() => void>();
let cachedOrgJson = "";
let cachedOrgSnapshot: WorkspaceOrganization = EMPTY_WORKSPACE_ORGANIZATION;

export function readWorkspaceOrganization(): WorkspaceOrganization {
  return normalizeWorkspaceOrganization(
    readJson<unknown>(STORAGE_KEYS.workspaceProjectOrganization, {}),
  );
}

function getWorkspaceOrganizationSnapshot(): WorkspaceOrganization {
  const next = readWorkspaceOrganization();
  const nextJson = JSON.stringify(next);
  if (nextJson !== cachedOrgJson) {
    cachedOrgJson = nextJson;
    cachedOrgSnapshot = next;
  }
  return cachedOrgSnapshot;
}

export function isWorkspaceOrgEmpty(org: WorkspaceOrganization): boolean {
  return (
    org.groups.length === 0 &&
    Object.keys(org.rootGroups).length === 0 &&
    org.collapsedGroups.length === 0
  );
}

export function applyWorkspaceOrganizationLocal(
  organization: WorkspaceOrganization,
): WorkspaceOrganization {
  const normalized = normalizeWorkspaceOrganization(organization);
  writeJson(STORAGE_KEYS.workspaceProjectOrganization, normalized);
  cachedOrgJson = JSON.stringify(normalized);
  cachedOrgSnapshot = normalized;
  for (const listener of orgListeners) {
    listener();
  }
  return normalized;
}

export function writeWorkspaceOrganization(
  organization: WorkspaceOrganization,
): void {
  const normalized = applyWorkspaceOrganizationLocal(organization);
  if (isHostConnected()) {
    void agentClient
      .request(HOST_OPS.hostOrgSet, {
        scope: "workspace",
        organization: normalized,
      })
      .catch(() => {});
  }
}

let workspaceOrgHostSyncStarted = false;

async function pullWorkspaceOrgFromHost(): Promise<void> {
  if (!isHostConnected()) return;
  try {
    const raw = await agentClient.request<unknown>(HOST_OPS.hostOrgGet, {
      scope: "workspace",
    });
    const hostOrg = normalizeWorkspaceOrganization(raw);
    const localOrg = readWorkspaceOrganization();
    if (!isWorkspaceOrgEmpty(hostOrg)) {
      if (JSON.stringify(hostOrg) !== JSON.stringify(localOrg)) {
        applyWorkspaceOrganizationLocal(hostOrg);
      }
      return;
    }
    if (!isRemoteSession() && !isWorkspaceOrgEmpty(localOrg)) {
      void agentClient
        .request(HOST_OPS.hostOrgSet, {
          scope: "workspace",
          organization: localOrg,
        })
        .catch(() => {});
      return;
    }
    if (isRemoteSession() && !isWorkspaceOrgEmpty(localOrg)) {
      applyWorkspaceOrganizationLocal(hostOrg);
    }
  } catch {
    // Ignore transient host errors; keep current local snapshot.
  }
}

export function ensureWorkspaceOrganizationHostSync(): void {
  if (workspaceOrgHostSyncStarted) return;
  workspaceOrgHostSyncStarted = true;
  onHostEvent("host.org.changed", (event) => {
    if (event.scope !== "workspace") return;
    const next = normalizeWorkspaceOrganization(event.organization);
    const local = readWorkspaceOrganization();
    if (JSON.stringify(next) !== JSON.stringify(local)) {
      applyWorkspaceOrganizationLocal(next);
    }
  });
  agentClient.onReady(() => {
    void pullWorkspaceOrgFromHost();
  });
  if (isHostConnected()) {
    void pullWorkspaceOrgFromHost();
  }
}

export function subscribeWorkspaceOrganization(listener: () => void) {
  orgListeners.add(listener);
  ensureWorkspaceOrganizationHostSync();
  return () => {
    orgListeners.delete(listener);
  };
}

export function useWorkspaceOrganization(): WorkspaceOrganization {
  return useSyncExternalStore(
    subscribeWorkspaceOrganization,
    getWorkspaceOrganizationSnapshot,
    getWorkspaceOrganizationSnapshot,
  );
}

/** 解析工作区根目录所属分类；未归类或分类已失效时回退到既有默认分类。 */
export function getRootGroupId(
  organization: WorkspaceOrganization,
  root: string,
): string {
  const key = rootCollapseKey(root);
  const groupId = organization.rootGroups[key];
  if (groupId && organization.groups.some((group) => group.id === groupId)) {
    return groupId;
  }
  return DEFAULT_WORKSPACE_GROUP_ID;
}

/** 当存在自定义项目分类时按自定义顺序返回分类列表（无自定义顺序时默认分类在首位）。 */
export function getVisibleWorkspaceGroups(
  organization: WorkspaceOrganization,
): WorkspaceProjectGroup[] {
  if (organization.groups.length === 0) return [];
  const defaultGroup: WorkspaceProjectGroup = {
    id: DEFAULT_WORKSPACE_GROUP_ID,
    name: DEFAULT_WORKSPACE_GROUP_NAME,
  };
  const byId = new Map<string, WorkspaceProjectGroup>([
    [DEFAULT_WORKSPACE_GROUP_ID, defaultGroup],
    ...organization.groups.map((group) => [group.id, group] as const),
  ]);
  const order = organization.groupOrder ?? [
    DEFAULT_WORKSPACE_GROUP_ID,
    ...organization.groups.map((group) => group.id),
  ];
  const seen = new Set<string>();
  const result: WorkspaceProjectGroup[] = [];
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

export function createWorkspaceGroup(
  organization: WorkspaceOrganization,
  name: string,
  id: string = crypto.randomUUID(),
): {
  organization: WorkspaceOrganization;
  group: WorkspaceProjectGroup | null;
} {
  const trimmedName = name.trim();
  const trimmedId = id.trim();
  if (!trimmedName || !trimmedId) {
    return { organization, group: null };
  }
  if (organization.groups.some((group) => group.id === trimmedId)) {
    return { organization, group: null };
  }
  const group = { id: trimmedId, name: trimmedName };
  const groups = [...organization.groups, group];
  const groupOrder = organization.groupOrder
    ? resolveGroupOrder(groups, [...organization.groupOrder, group.id])
    : undefined;
  return {
    group,
    organization: {
      ...organization,
      groups,
      ...(groupOrder ? { groupOrder } : {}),
    },
  };
}

export function renameWorkspaceGroup(
  organization: WorkspaceOrganization,
  groupId: string,
  name: string,
): WorkspaceOrganization {
  const trimmedName = name.trim();
  if (!groupId || !trimmedName) return organization;
  let changed = false;
  const groups = organization.groups.map((group) => {
    if (group.id !== groupId) return group;
    if (group.name === trimmedName) return group;
    changed = true;
    return { ...group, name: trimmedName };
  });
  return changed ? { ...organization, groups } : organization;
}

/** 解散自定义分类，将其中的工作区根目录归还到既有默认分类。 */
export function dissolveWorkspaceGroup(
  organization: WorkspaceOrganization,
  groupId: string,
): WorkspaceOrganization {
  if (!groupId || !organization.groups.some((group) => group.id === groupId)) {
    return organization;
  }
  const groups = organization.groups.filter((group) => group.id !== groupId);
  const rootGroups: Record<string, string> = {};
  for (const [key, owner] of Object.entries(organization.rootGroups)) {
    if (owner !== groupId) rootGroups[key] = owner;
  }
  const collapsedGroups = organization.collapsedGroups.filter(
    (id) => id !== groupId,
  );
  const groupOrder = resolveGroupOrder(
    groups,
    organization.groupOrder?.filter((id) => id !== groupId),
  );
  return {
    groups,
    rootGroups,
    collapsedGroups,
    ...(groupOrder ? { groupOrder } : {}),
  };
}

/** 按可见分类间隙拖拽调整分类展示顺序（含默认分类）。 */
export function reorderWorkspaceGroups(
  organization: WorkspaceOrganization,
  sourceGroupId: string,
  gap: number,
): WorkspaceOrganization {
  const order = getVisibleWorkspaceGroups(organization).map((g) => g.id);
  const from = order.indexOf(sourceGroupId);
  if (from < 0) return organization;
  const bounded = Math.max(0, Math.min(gap, order.length));
  const to = bounded > from ? bounded - 1 : bounded;
  if (from === to) return organization;
  const nextOrder = order.filter((id) => id !== sourceGroupId);
  nextOrder.splice(to, 0, sourceGroupId);
  const groupOrder = resolveGroupOrder(organization.groups, nextOrder);
  if (!groupOrder) {
    const { groupOrder: _removed, ...rest } = organization;
    return rest;
  }
  return {
    ...organization,
    groupOrder,
  };
}

/** 将工作区根目录指派到指定分类（"" 表示默认分类），并可选自动展开目标分类。 */
export function assignRootToGroup(
  organization: WorkspaceOrganization,
  root: string,
  targetGroupId: string,
  expandTarget = true,
): WorkspaceOrganization {
  const key = rootCollapseKey(root);
  if (!key) return organization;
  const resolvedGroupId =
    targetGroupId &&
    organization.groups.some((group) => group.id === targetGroupId)
      ? targetGroupId
      : DEFAULT_WORKSPACE_GROUP_ID;

  const currentGroupId = getRootGroupId(organization, root);
  const nextRootGroups = { ...organization.rootGroups };
  if (resolvedGroupId === DEFAULT_WORKSPACE_GROUP_ID) {
    delete nextRootGroups[key];
  } else {
    nextRootGroups[key] = resolvedGroupId;
  }

  const nextCollapsed = expandTarget
    ? organization.collapsedGroups.filter((id) => id !== resolvedGroupId)
    : organization.collapsedGroups;

  if (
    currentGroupId === resolvedGroupId &&
    nextCollapsed.length === organization.collapsedGroups.length &&
    (resolvedGroupId === DEFAULT_WORKSPACE_GROUP_ID
      ? !(key in organization.rootGroups)
      : organization.rootGroups[key] === resolvedGroupId)
  ) {
    return organization;
  }

  return {
    ...organization,
    rootGroups: nextRootGroups,
    collapsedGroups: nextCollapsed,
  };
}

export function migrateRenamedRootInOrganization(
  organization: WorkspaceOrganization,
  fromRoot: string,
  toRoot: string,
): WorkspaceOrganization {
  const fromKey = rootCollapseKey(fromRoot);
  const toKey = rootCollapseKey(toRoot);
  if (!fromKey || !toKey || fromKey === toKey) return organization;
  const owner = organization.rootGroups[fromKey];
  if (!owner) return organization;
  const nextRootGroups = { ...organization.rootGroups };
  delete nextRootGroups[fromKey];
  nextRootGroups[toKey] = owner;
  return {
    ...organization,
    rootGroups: nextRootGroups,
  };
}

export function removeRootFromOrganization(
  organization: WorkspaceOrganization,
  root: string,
): WorkspaceOrganization {
  const key = rootCollapseKey(root);
  if (!key || !(key in organization.rootGroups)) return organization;
  const nextRootGroups = { ...organization.rootGroups };
  delete nextRootGroups[key];
  return {
    ...organization,
    rootGroups: nextRootGroups,
  };
}

export function setGroupCollapsed(
  organization: WorkspaceOrganization,
  groupId: string,
  collapsed: boolean,
): WorkspaceOrganization {
  const exists = organization.collapsedGroups.includes(groupId);
  if (exists === collapsed) return organization;
  return {
    ...organization,
    collapsedGroups: collapsed
      ? [...organization.collapsedGroups, groupId]
      : organization.collapsedGroups.filter((id) => id !== groupId),
  };
}

export function expandAllWorkspaceGroups(
  organization: WorkspaceOrganization,
): WorkspaceOrganization {
  if (organization.collapsedGroups.length === 0) return organization;
  return { ...organization, collapsedGroups: [] };
}

export function collapseAllWorkspaceGroups(
  organization: WorkspaceOrganization,
): WorkspaceOrganization {
  const visibleIds = getVisibleWorkspaceGroups(organization).map((g) => g.id);
  if (visibleIds.length === 0) return organization;
  return { ...organization, collapsedGroups: visibleIds };
}

/** 计算将根目录卡片移动到目标分类及位置时，对应的扁平 `roots` 重排 gap；无需移动顺序时返回 null。 */
export function computeFlatGapForGroupMove(
  roots: string[],
  organization: WorkspaceOrganization,
  source: string,
  targetGroupId: string,
  gap: number,
): number | null {
  const fromFlat = roots.indexOf(source);
  if (fromFlat < 0) return null;

  const resolvedGroupId =
    targetGroupId &&
    organization.groups.some((group) => group.id === targetGroupId)
      ? targetGroupId
      : DEFAULT_WORKSPACE_GROUP_ID;

  const currentGroupId = getRootGroupId(organization, source);
  const targetRoots = roots.filter(
    (root) => getRootGroupId(organization, root) === resolvedGroupId,
  );
  const fromInTarget =
    currentGroupId === resolvedGroupId ? targetRoots.indexOf(source) : -1;

  const boundedGap = Math.max(0, Math.min(gap, targetRoots.length));
  if (
    fromInTarget >= 0 &&
    (boundedGap === fromInTarget || boundedGap === fromInTarget + 1)
  ) {
    return null;
  }

  const remainingInTarget = targetRoots.filter((root) => root !== source);
  if (remainingInTarget.length === 0) {
    return null;
  }

  const targetSlot =
    fromInTarget >= 0 && boundedGap > fromInTarget
      ? boundedGap - 1
      : Math.min(boundedGap, remainingInTarget.length);

  const flatWithoutSource = roots.filter((root) => root !== source);
  const after = remainingInTarget[targetSlot];
  const before = remainingInTarget[targetSlot - 1];

  let toFlat: number;
  if (after !== undefined) {
    toFlat = flatWithoutSource.indexOf(after);
  } else if (before !== undefined) {
    toFlat = flatWithoutSource.indexOf(before) + 1;
  } else {
    return null;
  }

  if (toFlat < 0 || toFlat === fromFlat) return null;
  return toFlat > fromFlat ? toFlat + 1 : toFlat;
}
