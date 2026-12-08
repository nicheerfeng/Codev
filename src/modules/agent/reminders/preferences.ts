import { useSyncExternalStore } from "react";
import { STORAGE_KEYS, readString, writeString } from "@/lib/clientStorage";

export type AgentReminderKey = "badge" | "sound" | "notify";

export type AgentReminderPreferences = {
  badge: boolean;
  sound: boolean;
  notify: boolean;
};

const KEY_MAP: Record<AgentReminderKey, string> = {
  badge: STORAGE_KEYS.agentTaskbarBadge,
  sound: STORAGE_KEYS.agentSound,
  notify: STORAGE_KEYS.agentNotify,
};

const listeners = new Set<() => void>();
const memoryFallback: Partial<Record<AgentReminderKey, boolean>> = {};

function readFlag(key: AgentReminderKey): boolean {
  try {
    if (typeof localStorage !== "undefined") {
      return readString(KEY_MAP[key], "1") !== "0";
    }
  } catch {
    /* ignore restricted storage */
  }
  return memoryFallback[key] ?? true;
}

function readSnapshot(): AgentReminderPreferences {
  return {
    badge: readFlag("badge"),
    sound: readFlag("sound"),
    notify: readFlag("notify"),
  };
}

let cachedSnapshot: AgentReminderPreferences = readSnapshot();

function samePrefs(
  a: AgentReminderPreferences,
  b: AgentReminderPreferences,
): boolean {
  return a.badge === b.badge && a.sound === b.sound && a.notify === b.notify;
}

function refreshSnapshot(): AgentReminderPreferences {
  const next = readSnapshot();
  if (!samePrefs(cachedSnapshot, next)) {
    cachedSnapshot = next;
  }
  return cachedSnapshot;
}

export function getAgentReminderPreferences(): AgentReminderPreferences {
  return refreshSnapshot();
}

export function isAgentReminderEnabled(key: AgentReminderKey): boolean {
  return readFlag(key);
}

export function setAgentReminderPreference(
  key: AgentReminderKey,
  enabled: boolean,
): void {
  memoryFallback[key] = enabled;
  writeString(KEY_MAP[key], enabled ? "1" : "0");
  refreshSnapshot();
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeAgentReminderPreferences(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAgentReminderPreferences(): AgentReminderPreferences {
  return useSyncExternalStore(
    subscribeAgentReminderPreferences,
    getAgentReminderPreferences,
    getAgentReminderPreferences,
  );
}
