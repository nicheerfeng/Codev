import { STORAGE_KEYS, writeString } from "@/lib/clientStorage";
import type { Draft } from "./types";

const DRAFT_SAVE_DEBOUNCE_MS = 300;
let draftSaveTimer: ReturnType<typeof setTimeout> | null = null;
let pendingDrafts: Record<string, Draft> | null = null;
let draftFlushRegistered = false;

function serializeDraftsForStorage(drafts: Record<string, Draft>): string {
  const sanitized: Record<string, Draft> = {};
  for (const [id, draft] of Object.entries(drafts)) {
    const files = draft.files ?? [];
    if (!draft.text && files.length === 0 && !draft.sessionRefs?.length) continue;
    // Strip binary/base64 images from localStorage to avoid main-thread stalls & quota exhaustion.
    sanitized[id] = { text: draft.text, images: [], files, sessionRefs: draft.sessionRefs };
  }
  return JSON.stringify(sanitized);
}

export function flushPendingDraftSave(): void {
  if (draftSaveTimer !== null) {
    clearTimeout(draftSaveTimer);
    draftSaveTimer = null;
  }
  if (pendingDrafts !== null) {
    writeString(
      STORAGE_KEYS.agentDrafts,
      serializeDraftsForStorage(pendingDrafts),
    );
    pendingDrafts = null;
  }
}

export function scheduleSaveDrafts(drafts: Record<string, Draft>): void {
  pendingDrafts = drafts;
  if (!draftFlushRegistered && typeof window !== "undefined") {
    draftFlushRegistered = true;
    window.addEventListener("beforeunload", flushPendingDraftSave);
    window.addEventListener("pagehide", flushPendingDraftSave);
  }
  if (draftSaveTimer !== null) clearTimeout(draftSaveTimer);
  draftSaveTimer = setTimeout(flushPendingDraftSave, DRAFT_SAVE_DEBOUNCE_MS);
}
