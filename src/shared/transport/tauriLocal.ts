import {
  agentClient,
  HOST_OPS,
  type GrepMatch,
  type NotepadSnapshot,
  type SearchHit,
  type TextLinePreviewWindow,
} from "@/shared/host-rpc";
import {
  appDbNotepadLoad,
  appDbNotepadSave,
  Channel,
  convertFileSrc,
  fsCreateDir,
  fsCreateFile,
  fsDelete,
  fsGrepInteractive,
  fsReadDir,
  fsReadFile,
  fsReadTextLinePreviews,
  fsRename,
  fsSearchCancel,
  fsSearchQuery,
  fsStat,
  fsWriteFile,
  ptyClose,
  ptyResize,
  ptyWrite,
} from "@/shared/ipc";
import type {
  CodevTransport,
  HostDirEntry,
  HostFileStat,
  HostPtySessionInfo,
  HostTextDocument,
  HostWriteResult,
  PtyStreamCallbacks,
  PtyStreamHandle,
} from "./types";

interface RawFsDirEntry {
  name: string;
  kind?: "file" | "dir" | "symlink";
  isDir?: boolean;
  isSymlink?: boolean;
  size?: number;
  mtime?: number;
  modifiedAt?: number;
}

interface RawFsStat {
  kind?: "file" | "dir" | "symlink";
  isDir?: boolean;
  isSymlink?: boolean;
  size?: number;
  mtime?: number;
  modifiedAt?: number;
}

interface RawFsReadFile {
  kind: string;
  content?: string;
  size?: number;
  encoding?: string | null;
}

function mapKind(entry: {
  kind?: "file" | "dir" | "symlink";
  isDir?: boolean;
  isSymlink?: boolean;
}): "file" | "dir" | "symlink" {
  if (entry.kind) return entry.kind;
  if (entry.isSymlink) return "symlink";
  return entry.isDir ? "dir" : "file";
}

/**
 * Local Tauri desktop implementation of `CodevTransport`.
 * Routes filesystem and notepad operations over typed Tauri IPC (`@/shared/ipc`)
 * while delegating host-authoritative queries (roots, PTY listing) to `agentClient`.
 */
export class TauriLocalTransport implements CodevTransport {
  readonly mode = "tauri-local" as const;
  readonly isDesktopShell = true;
  readonly isRemoteSession = false;

  async listHostRoots(): Promise<string[]> {
    const res = await agentClient.request<{ roots: string[] }>(HOST_OPS.fsRoots, {});
    return res.roots ?? [];
  }

  async browseHostDir(
    path?: string,
    showHidden = false,
  ): Promise<{ path: string; entries: HostDirEntry[] }> {
    return agentClient.request<{ path: string; entries: HostDirEntry[] }>(
      HOST_OPS.fsBrowseDir,
      { path: path ?? "", showHidden },
    );
  }

  async readDir(path: string, showHidden = false): Promise<HostDirEntry[]> {
    const entries = await fsReadDir<RawFsDirEntry[]>({ path, showHidden });
    return entries.map((e) => ({
      name: e.name,
      kind: mapKind(e),
      size: e.size ?? 0,
      mtime: e.mtime ?? e.modifiedAt ?? 0,
    }));
  }

  async stat(path: string): Promise<HostFileStat> {
    const info = await fsStat<RawFsStat>({ path });
    return {
      size: info.size ?? 0,
      mtime: info.mtime ?? info.modifiedAt ?? 0,
      kind: mapKind(info),
    };
  }

  async searchFiles(root: string, query: string, requestId: string): Promise<SearchHit[]> {
    const collected: SearchHit[] = [];
    const onBatch = new Channel<SearchHit[]>();
    onBatch.onmessage = (batch) => {
      if (Array.isArray(batch)) collected.push(...batch);
    };
    await fsSearchQuery({ requestId, root, query, onBatch });
    return collected;
  }

  async grep(root: string, pattern: string, _requestId: string): Promise<GrepMatch[]> {
    const res = await fsGrepInteractive<{ matches?: GrepMatch[] } | GrepMatch[]>({
      pattern,
      roots: [root],
      maxResults: 101,
    });
    return Array.isArray(res) ? res : (res.matches ?? []);
  }

  async cancelSearch(requestId: string): Promise<void> {
    await fsSearchCancel(requestId);
  }

  async previewText(
    path: string,
    line: number,
    offset: number,
    _signal: AbortSignal,
  ): Promise<TextLinePreviewWindow> {
    return fsReadTextLinePreviews<TextLinePreviewWindow>({
      path,
      startLine: line,
      startOffset: offset,
      maxLines: 80,
      previewChars: 400,
    });
  }

  async readText(path: string, force = false): Promise<HostTextDocument> {
    const res = await fsReadFile<RawFsReadFile>({ path, force });
    const stat = await this.stat(path).catch(() => ({ size: 0, mtime: 0, kind: "file" as const }));
    return {
      path,
      content: res.content ?? "",
      size: res.size ?? stat.size,
      mtime: stat.mtime,
      etag: `${stat.mtime}:${res.size ?? stat.size}`,
      binary: res.kind === "binary",
      encoding: res.encoding ?? null,
    };
  }

  async writeText(
    path: string,
    content: string,
    options?: { expectedEtag?: string; expectedMtime?: number; encoding?: string },
  ): Promise<HostWriteResult> {
    await fsWriteFile({ path, content, encoding: options?.encoding });
    const stat = await this.stat(path).catch(() => ({ size: content.length, mtime: Date.now(), kind: "file" as const }));
    return {
      mtime: stat.mtime,
      size: stat.size,
      etag: `${stat.mtime}:${stat.size}`,
    };
  }

  async createFile(path: string): Promise<void> {
    await fsCreateFile({ path });
  }

  async createDir(path: string): Promise<void> {
    await fsCreateDir({ path });
  }

  async rename(from: string, to: string): Promise<void> {
    await fsRename({ from, to });
  }

  async deleteEntry(path: string): Promise<void> {
    await fsDelete({ path });
  }

  resolveBlobUrl(path: string): string {
    return convertFileSrc(path);
  }

  async uploadFile(dir: string, file: File): Promise<HostWriteResult> {
    const text = await file.text();
    const sep = dir.endsWith("/") || dir.endsWith("\\") ? "" : "/";
    return this.writeText(`${dir}${sep}${file.name}`, text);
  }

  async listPtys(): Promise<HostPtySessionInfo[]> {
    const res = await agentClient.request<{ sessions: HostPtySessionInfo[] }>(HOST_OPS.ptyList, {});
    return res.sessions ?? [];
  }

  async openPty(options: {
    cols: number;
    rows: number;
    cwd?: string;
    shell?: string;
  }): Promise<HostPtySessionInfo> {
    return agentClient.request<HostPtySessionInfo>(HOST_OPS.ptyOpen, options);
  }

  async closePty(id: number): Promise<void> {
    await ptyClose(id);
  }

  attachPtyStream(
    id: number,
    callbacks: PtyStreamCallbacks,
    _initialCursor?: number,
  ): PtyStreamHandle {
    callbacks.onStateChange?.("open");
    const encoder = new TextEncoder();
    return {
      sessionId: id,
      write(bytes: Uint8Array | string) {
        const data = typeof bytes === "string" ? encoder.encode(bytes) : bytes;
        void ptyWrite(id, data).catch(() => {});
      },
      resize(cols: number, rows: number, force = false) {
        void ptyResize(id, cols, rows, force).catch(() => {});
      },
      close() {
        callbacks.onStateChange?.("closed");
      },
    };
  }

  async loadHostNotepad(): Promise<NotepadSnapshot> {
    const pad = await appDbNotepadLoad();
    return pad as NotepadSnapshot;
  }

  async saveHostNotepad(pad: NotepadSnapshot): Promise<number> {
    return appDbNotepadSave(pad);
  }
}
