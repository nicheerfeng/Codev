import { readJson, STORAGE_KEYS, writeJson } from "@/lib/clientStorage";
import {
  normalizeAgentOrganization,
  type AgentOrganization,
} from "./projectGroups";
import type { SessionManualAnchors } from "./sidebarOrder";

export const WS_ORDER_KEY = STORAGE_KEYS.agentWorkspaceOrder;
export const SESSION_ANCHORS_KEY = STORAGE_KEYS.agentSessionManualOrder;
export const ORGANIZATION_KEY = STORAGE_KEYS.agentProjectOrganization;
export const CHAT_GROUP_ID = "__chat__";
export const SESSION_PAGE = 5;
export const SESSION_MORE = 50;

export type Organization = AgentOrganization;

export function readOrganization(): Organization {
  return normalizeAgentOrganization(
    readJson<Record<string, unknown>>(ORGANIZATION_KEY, {}),
  );
}

export function readOrder(key: string): string[] {
  const raw = readJson<unknown>(key, []);
  return Array.isArray(raw)
    ? raw.filter((v): v is string => typeof v === "string")
    : [];
}

export function readSessionAnchors(key: string): SessionManualAnchors {
  const raw = readJson<unknown>(key, {});
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const result: SessionManualAnchors = {};
  for (const [id, entry] of Object.entries(raw)) {
    if (
      entry &&
      typeof entry === "object" &&
      typeof (entry as { sortTime?: unknown }).sortTime === "number" &&
      Number.isFinite((entry as { sortTime: number }).sortTime) &&
      typeof (entry as { baseUpdatedAt?: unknown }).baseUpdatedAt ===
        "number" &&
      Number.isFinite((entry as { baseUpdatedAt: number }).baseUpdatedAt)
    ) {
      result[id] = {
        sortTime: (entry as { sortTime: number }).sortTime,
        baseUpdatedAt: (entry as { baseUpdatedAt: number }).baseUpdatedAt,
      };
    }
  }
  return result;
}

export function saveSessionAnchors(key: string, anchors: SessionManualAnchors) {
  writeJson(key, anchors);
}

export function saveOrder(key: string, order: string[]) {
  writeJson(key, order);
}
