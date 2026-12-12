import { useEffect, useSyncExternalStore } from "react";

type LockEntry = {
  id: number;
  reason?: string;
};

let nextLockId = 1;
const activeLocks = new Map<number, LockEntry>();
const listeners = new Set<() => void>();

function notifyListeners() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): number {
  return activeLocks.size;
}

/**
 * Acquires a reference-counted overlay lock. Calling the returned release
 * function more than once is a safe no-op.
 */
export function acquireOverlayLock(reason?: string): () => void {
  const id = nextLockId++;
  activeLocks.set(id, { id, reason });
  notifyListeners();

  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (activeLocks.delete(id)) {
      notifyListeners();
    }
  };
}

/**
 * Holds an overlay lock while `active` is `true` and releases on deactivate or unmount.
 */
export function useOverlayLock(active: boolean, reason?: string): void {
  useEffect(() => {
    if (!active) return;
    return acquireOverlayLock(reason);
  }, [active, reason]);
}

/**
 * Current number of mounted/active blocking overlays.
 */
export function useOverlayLockCount(): number {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Declarative guard component that holds an overlay lock for its mounted lifetime.
 */
export function OverlayLockGuard({ reason }: { reason?: string }) {
  useOverlayLock(true, reason);
  return null;
}

export function getOverlayLockCount(): number {
  return activeLocks.size;
}

export function resetOverlayLocksForTest(): void {
  activeLocks.clear();
  notifyListeners();
}
