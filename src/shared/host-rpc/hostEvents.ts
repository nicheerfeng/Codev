import type {
  BlackboardRow,
  BotActorRow,
  CronSettings,
  FreedomInboxRow,
  NotepadChanged,
  PtySessionInfo,
  ScheduleRow,
} from "./generated/contracts";
/**
 * Lightweight typed event bus bridging `agent_host` WebSocket push events to domain stores
 * (`vcs`, `forge`, `agent`, etc.) without direct store-to-store imports.
 */

import type {
  ForgeInboxSnapshot,
  PairedDevices,
  VcsSnapshot,
} from "./types";

export type BotChangedEventPayload = {
  actors?: BotActorRow[];
  blackboard?: BlackboardRow[];
  inbox?: FreedomInboxRow[];
  config?: Record<string, unknown>;
  [key: string]: unknown;
};

export type CronChangedEventPayload = {
  settings?: CronSettings;
  jobs?: ScheduleRow[];
  [key: string]: unknown;
};

export type CronTriggeredEventPayload = {
  jobId?: string;
  triggeredAt?: number;
  [key: string]: unknown;
};

type HostEventMap = {
  "host.notepad.changed": NotepadChanged;
  "host.org.changed": { scope: "workspace" | "agent"; organization: unknown };
  "pty.changed": { sessions: PtySessionInfo[] };
  "host.snapshot": {
    vcsSnapshots?: VcsSnapshot[];
    forgeInboxes?: ForgeInboxSnapshot[];
  };
  "vcs.changed": { snapshot: VcsSnapshot };
  "forge.updated": { inbox: ForgeInboxSnapshot };
  "host.devices.changed": PairedDevices;
  "views.evicted": { sessionIds: string[] };
  "agent.focusSession": { cwd: string; sessionId: string };
  "bot.changed": BotChangedEventPayload;
  "cron.changed": CronChangedEventPayload;
  "cron.triggered": CronTriggeredEventPayload;
};

type Listener<K extends keyof HostEventMap> = (
  payload: HostEventMap[K],
) => void;

const listeners: {
  [K in keyof HostEventMap]: Set<Listener<K>>;
} = {
  "host.notepad.changed": new Set(),
  "host.org.changed": new Set(),
  "pty.changed": new Set(),
  "host.snapshot": new Set(),
  "vcs.changed": new Set(),
  "forge.updated": new Set(),
  "host.devices.changed": new Set(),
  "views.evicted": new Set(),
  "agent.focusSession": new Set(),
  "bot.changed": new Set(),
  "cron.changed": new Set(),
  "cron.triggered": new Set(),
};

export function onHostEvent<K extends keyof HostEventMap>(
  event: K,
  listener: Listener<K>,
): () => void {
  listeners[event].add(listener);
  return () => {
    listeners[event].delete(listener);
  };
}

export function emitHostEvent<K extends keyof HostEventMap>(
  event: K,
  payload: HostEventMap[K],
): void {
  for (const listener of listeners[event]) {
    try {
      listener(payload);
    } catch (error) {
      console.warn(`[hostEvents] listener error on ${event}:`, error);
    }
  }
}
