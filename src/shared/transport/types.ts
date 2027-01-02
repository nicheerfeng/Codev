import type { PtySessionInfo } from "@/shared/host-rpc";

export type HostPtySessionInfo = PtySessionInfo;

export type TransportMode = "web-remote" | "remote-desktop";

export interface HostDirEntry {
  name: string;
  kind: "file" | "dir" | "symlink";
  size: number;
  mtime: number;
}

export interface HostFileStat {
  size: number;
  mtime: number;
  kind: "file" | "dir" | "symlink";
}

export interface HostTextDocument {
  path: string;
  content: string;
  size: number;
  mtime: number;
  etag: string;
  binary: boolean;
  encoding?: string | null;
}

export interface HostWriteResult {
  mtime: number;
  size: number;
  etag: string;
}

export interface HostWriteConflict {
  currentMtime: number;
  currentSize: number;
  currentEtag: string;
  message: string;
}

export class OptimisticLockConflictError extends Error {
  readonly conflict: HostWriteConflict;
  constructor(conflict: HostWriteConflict) {
    super(conflict.message);
    this.name = "OptimisticLockConflictError";
    this.conflict = conflict;
  }
}

export interface PtyStreamHandle {
  readonly sessionId: number;
  write(bytes: Uint8Array | string): void;
  resize(cols: number, rows: number, force?: boolean): void;
  close(): void;
}

export interface PtyStreamCallbacks {
  onData: (chunk: Uint8Array, endSeq: number, consumed: () => void) => void;
  onControl: (owns: boolean, cols: number, rows: number) => void;
  onExit?: (code: number) => void;
  onLagged?: (resetSeq: number, message?: string) => void;
  onStateChange?: (state: "connecting" | "open" | "reconnecting" | "closed") => void;
}
