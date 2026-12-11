import { useSyncExternalStore } from "react";
import { STORAGE_KEYS, readString, writeString } from "@/lib/clientStorage";
import {
  getOrderedDisplayRoots,
  rootBasename,
  rootColor,
} from "@/modules/explorer/lib/rootColors";
import type { WorkspaceOrganization } from "@/modules/explorer/lib/workspaceOrganization";
import { isChatWorkspace, type Workspace } from "./types";

export type AgentProjectColorMap = Record<string, string>;

const listeners = new Set<() => void>();
let memoryEnabled = true;

function normalizeCwd(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

function readFlag(): boolean {
  try {
    if (typeof localStorage !== "undefined") {
      return readString(STORAGE_KEYS.agentProjectColorSync, "1") !== "0";
    }
  } catch {
    /* ignore restricted storage */
  }
  return memoryEnabled;
}

export function isAgentProjectColorSyncEnabled(): boolean {
  return readFlag();
}

export function setAgentProjectColorSyncEnabled(enabled: boolean): void {
  memoryEnabled = enabled;
  writeString(STORAGE_KEYS.agentProjectColorSync, enabled ? "1" : "0");
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeAgentProjectColorSync(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAgentProjectColorSyncEnabled(): boolean {
  return useSyncExternalStore(
    subscribeAgentProjectColorSync,
    isAgentProjectColorSyncEnabled,
    isAgentProjectColorSyncEnabled,
  );
}

/**
 * 仅在左侧工作区根目录名与 Agent 项目标题完全一致时，生成同步颜色映射。
 * 若左侧存在多个同名不同路径目录，优先匹配路径相同的条目，否则取展示顺序靠前者。
 */
export function matchAgentProjectColors(
  workspaces: Workspace[],
  explorerRoots: string[],
  organization: WorkspaceOrganization,
): { colors: AgentProjectColorMap; matchedCount: number } {
  const orderedRoots = getOrderedDisplayRoots(explorerRoots, organization);
  const byExactName = new Map<
    string,
    Array<{ normCwd: string; color: string }>
  >();

  for (const root of orderedRoots) {
    const exactName = rootBasename(root);
    const color = rootColor(root, orderedRoots);
    const entry = { normCwd: normalizeCwd(root), color };
    const list = byExactName.get(exactName);
    if (list) list.push(entry);
    else byExactName.set(exactName, [entry]);
  }

  const colors: AgentProjectColorMap = {};
  for (const workspace of workspaces) {
    if (isChatWorkspace(workspace)) continue;
    const candidates = byExactName.get(workspace.title);
    if (!candidates || candidates.length === 0) continue;
    const normWsCwd = normalizeCwd(workspace.cwd);
    const matched =
      candidates.find((item) => item.normCwd === normWsCwd) ?? candidates[0];
    colors[workspace.id] = matched.color;
  }

  return {
    colors,
    matchedCount: Object.keys(colors).length,
  };
}
