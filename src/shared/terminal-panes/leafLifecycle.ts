let disposer: ((leafId: number) => void) | null = null;

/** Registered by the terminal module to dispose PTY slots when tabs close without creating a tabs -> terminal import cycle. */
export function registerTerminalLeafDisposer(fn: (leafId: number) => void): void {
  disposer = fn;
}

export function disposeTerminalLeaf(leafId: number): void {
  disposer?.(leafId);
}
