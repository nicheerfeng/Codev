import type { AgentMessage, SessionView } from "@/shared/host-rpc";

const TRANSIENT_RAW_KINDS = new Set([
  "pending_user_echo",
  "pending_steer",
  "error_notice",
]);

let sessionResyncHandler: ((sessionId: string) => void) | null = null;
const resyncInflight = new Set<string>();

export function setSessionResyncHandler(
  handler: ((sessionId: string) => void) | null,
): void {
  sessionResyncHandler = handler;
  if (!handler) {
    resyncInflight.clear();
  }
}

export function requestSessionResync(sessionId: string): void {
  if (!sessionResyncHandler || !sessionId || resyncInflight.has(sessionId)) {
    return;
  }
  resyncInflight.add(sessionId);
  queueMicrotask(() => {
    try {
      sessionResyncHandler?.(sessionId);
    } finally {
      resyncInflight.delete(sessionId);
    }
  });
}

function isTransientMessage(message: AgentMessage): boolean {
  return TRANSIENT_RAW_KINDS.has(message.rawKind);
}

function isCompactionUpdate(
  previous: SessionView,
  next: SessionView,
): boolean {
  const prevCompaction = previous.statuses?.compaction;
  const nextCompaction = next.statuses?.compaction;
  if (!nextCompaction || typeof nextCompaction !== "object") return false;
  const nextOutcome = (nextCompaction as Record<string, unknown>).outcome;
  if (nextOutcome !== "completed") return false;
  return nextCompaction !== prevCompaction;
}

/**
 * Insert a dropped message back before the first message that followed it in `previous`,
 * or append to the tail if no following message survived.
 */
function mergeHeldMessages(
  previousMessages: AgentMessage[],
  nextMessages: AgentMessage[],
  droppedIds: Set<string>,
): AgentMessage[] {
  const result = [...nextMessages];
  for (let i = 0; i < previousMessages.length; i += 1) {
    const held = previousMessages[i];
    if (!droppedIds.has(held.id)) continue;
    let insertAt = result.length;
    for (let j = i + 1; j < previousMessages.length; j += 1) {
      const followerId = previousMessages[j].id;
      const pos = result.findIndex((m) => m.id === followerId);
      if (pos >= 0) {
        insertAt = pos;
        break;
      }
    }
    result.splice(insertAt, 0, held);
  }
  return result;
}

/**
 * Self-healing VanishGuard inspired by Alma's threadStateLedger (PM-011).
 *
 * When a same-instance update shrinks `messages` without an explicit reset,
 * truncation, history reload, or compaction completion, durable messages are
 * restored in relative position and a background resync is requested.
 */
export function guardUnexpectedMessageVanish(
  previous: SessionView | undefined,
  next: SessionView,
  reason?: string,
): { view: SessionView; vanishedCount: number } {
  if (
    !previous ||
    previous.instanceId !== next.instanceId ||
    next.truncated ||
    reason === "reset" ||
    reason === "history_reload" ||
    previous.messages.length === 0 ||
    next.messages.length >= previous.messages.length ||
    isCompactionUpdate(previous, next)
  ) {
    return { view: next, vanishedCount: 0 };
  }

  const nextIds = new Set(next.messages.map((m) => m.id));
  const droppedDurable = previous.messages.filter(
    (m) => !nextIds.has(m.id) && !isTransientMessage(m),
  );
  if (droppedDurable.length === 0) {
    return { view: next, vanishedCount: 0 };
  }

  const droppedIds = new Set(droppedDurable.map((m) => m.id));
  const restored = mergeHeldMessages(
    previous.messages,
    next.messages,
    droppedIds,
  );
  console.warn(
    `[VanishGuard] session=${next.id} dropped ${droppedDurable.length} durable message(s) without reset/compaction; restoring and scheduling resync`,
  );
  return {
    view: {
      ...next,
      messages: restored,
      _messageOrder: restored.map((m) => m.id),
    },
    vanishedCount: droppedDurable.length,
  };
}
