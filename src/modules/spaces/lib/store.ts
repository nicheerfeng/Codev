import { createTauriLazyStore } from "@/lib/tauriStore";
import type { WorkspaceEnv } from "@/modules/workspace";
import type { SerializedTab } from "./serialize";

export type SpaceMeta = {
  id: string;
  name: string;
  root: string | null;
  env: WorkspaceEnv;
  /** Opt-in accent, index into SPACE_COLORS. Undefined = theme primary. */
  color?: number;
  createdAt: number;
  updatedAt: number;
};

export type SpaceState = {
  tabs: SerializedTab[];
  activeTabIndex: number;
};

const STORE_PATH = "codev-spaces.json";
const KEY_SPACES = "spaces";
const KEY_ACTIVE = "activeId";
const KEY_HISTORY_RESET_VERSION = "workspaceHistoryResetVersion";
const WORKSPACE_HISTORY_RESET_VERSION = 1;
const STATE_PREFIX = "state:";
const stateKey = (id: string) => `${STATE_PREFIX}${id}`;

const store = createTauriLazyStore(STORE_PATH, { autoSave: 500 });

/** 清理本次界面重构前遗留的空间会话记录，仅执行一次。 */
export async function clearStaleWorkspaceHistory(): Promise<boolean> {
  try {
    const version = await store.get<number>(KEY_HISTORY_RESET_VERSION);
    if (version === WORKSPACE_HISTORY_RESET_VERSION) return false;
    await store.clear();
    await store.set(KEY_HISTORY_RESET_VERSION, WORKSPACE_HISTORY_RESET_VERSION);
    await store.save();
    return true;
  } catch {
    return false;
  }
}

export type LoadedSpaces = {
  spaces: SpaceMeta[];
  activeId: string | null;
  states: Map<string, SpaceState>;
};

export async function loadAll(): Promise<LoadedSpaces> {
  const entries = await store.entries();
  let spaces: SpaceMeta[] = [];
  let activeId: string | null = null;
  const states = new Map<string, SpaceState>();
  for (const [k, v] of entries) {
    if (k === KEY_SPACES) spaces = (v as SpaceMeta[]) ?? [];
    else if (k === KEY_ACTIVE) activeId = (v as string | null) ?? null;
    else if (k.startsWith(STATE_PREFIX)) {
      states.set(k.slice(STATE_PREFIX.length), v as SpaceState);
    }
  }
  return { spaces, activeId, states };
}

export async function saveSpacesList(spaces: SpaceMeta[]): Promise<void> {
  await store.set(KEY_SPACES, spaces);
}

export async function saveActiveId(id: string | null): Promise<void> {
  await store.set(KEY_ACTIVE, id);
}

export async function saveState(id: string, state: SpaceState): Promise<void> {
  await store.set(stateKey(id), state);
}

export async function deleteSpaceData(id: string): Promise<void> {
  await store.delete(stateKey(id));
}

export function newSpaceId(): string {
  return `sp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
