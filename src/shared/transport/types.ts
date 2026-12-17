export type TransportMode = "tauri-local" | "web-remote" | "remote-desktop";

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

export interface HostPtySessionInfo {
  id: number;
  cwd: string;
  shell: string;
  cols: number;
  rows: number;
  totalWrittenBytes: number;
  exited: boolean;
  exitCode: number | null;
  activeController: string | null;
}

export interface PtyStreamHandle {
  readonly sessionId: number;
  write(bytes: Uint8Array | string): void;
  resize(cols: number, rows: number, force?: boolean): void;
  close(): void;
}

export interface PtyStreamCallbacks {
  onData: (chunk: Uint8Array, endSeq: number) => void;
  onExit?: (code: number) => void;
  onLagged?: (resetSeq: number, message?: string) => void;
  onStateChange?: (state: "connecting" | "open" | "reconnecting" | "closed") => void;
}

export interface CodevTransport {
  readonly mode: TransportMode;
  readonly isDesktopShell: boolean;
  readonly isRemoteSession: boolean;

  listHostRoots(): Promise<string[]>;
  browseHostDir(
    path?: string,
    showHidden?: boolean,
  ): Promise<{ path: string; entries: HostDirEntry[] }>;

  readDir(path: string, showHidden?: boolean): Promise<HostDirEntry[]>;
  stat(path: string): Promise<HostFileStat>;
  readText(path: string, force?: boolean): Promise<HostTextDocument>;
  writeText(
    path: string,
    content: string,
    options?: { expectedEtag?: string; expectedMtime?: number; encoding?: string },
  ): Promise<HostWriteResult>;
  createFile(path: string): Promise<void>;
  createDir(path: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  deleteEntry(path: string): Promise<void>;
  resolveBlobUrl(path: string): string;
  uploadFile(dir: string, file: File): Promise<HostWriteResult>;

  listPtys(): Promise<HostPtySessionInfo[]>;
  openPty(options: {
    cols: number;
    rows: number;
    cwd?: string;
    shell?: string;
  }): Promise<HostPtySessionInfo>;
  closePty(id: number): Promise<void>;
  attachPtyStream(
    id: number,
    callbacks: PtyStreamCallbacks,
    initialCursor?: number,
  ): PtyStreamHandle;

  loadHostNotepad(): Promise<string>;
  saveHostNotepad(content: string): Promise<void>;
}
