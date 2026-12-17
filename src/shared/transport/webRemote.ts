import { agentClient, HOST_OPS, type GrepMatch, type SearchHit, type TextLinePreviewWindow } from "@/shared/host-rpc";
import {
  type CodevTransport,
  type HostDirEntry,
  type HostFileStat,
  type HostPtySessionInfo,
  type HostTextDocument,
  type HostWriteConflict,
  type HostWriteResult,
  OptimisticLockConflictError,
  type PtyStreamCallbacks,
  type PtyStreamHandle,
  type TransportMode,
} from "./types";

function getWsBaseUrl(baseOrigin?: string): string {
  const origin =
    baseOrigin?.trim() ||
    (typeof window !== "undefined" ? window.location.origin : "");
  return origin.replace(/^http/i, "ws").replace(/\/+$/, "");
}

function getHttpBaseUrl(baseOrigin?: string): string {
  const origin =
    baseOrigin?.trim() ||
    (typeof window !== "undefined" ? window.location.origin : "");
  return origin.replace(/\/+$/, "");
}

/**
 * Tri-plane remote transport:
 * - Plane A: JSON-RPC over `/v1/ws` via `agentClient`
 * - Plane B: Binary PTY WS over `/v1/pty/{id}/ws?cursor=<u64>` with auto-reconnect & ack backpressure
 * - Plane C: HTTP blob, paged preview, text (If-Match) and upload
 */
export class WebRemoteTransport implements CodevTransport {
  readonly mode: TransportMode;
  readonly isDesktopShell: boolean;
  readonly isRemoteSession = true;
  private readonly baseOrigin?: string;
  private readonly tokenProvider?: () => string;

  constructor(options?: {
    mode?: TransportMode;
    baseOrigin?: string;
    tokenProvider?: () => string;
  }) {
    this.mode = options?.mode ?? "web-remote";
    this.isDesktopShell = this.mode === "remote-desktop";
    this.baseOrigin = options?.baseOrigin;
    this.tokenProvider = options?.tokenProvider;
  }

  private authHeaders(extra?: Record<string, string>): Record<string, string> {
    const headers: Record<string, string> = { ...(extra ?? {}) };
    const tok = this.tokenProvider?.();
    if (tok) headers.Authorization = `Bearer ${tok}`;
    return headers;
  }

  async ensureSessionCookie(): Promise<void> {
    const base = getHttpBaseUrl(this.baseOrigin);
    await fetch(`${base}/v1/auth/session`, {
      method: "POST",
      credentials: "same-origin",
      headers: this.authHeaders(),
    }).catch(() => {});
  }

  async listHostRoots(): Promise<string[]> {
    const res = await agentClient.request<{ roots: string[] }>(
      HOST_OPS.fsRoots,
      {},
    );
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
    return agentClient.request<HostDirEntry[]>(HOST_OPS.fsReadDir, {
      path,
      showHidden,
    });
  }

  async stat(path: string): Promise<HostFileStat> {
    return agentClient.request<HostFileStat>(HOST_OPS.fsStat, { path });
  }

  async searchFiles(root: string, query: string, requestId: string) {
    const { hits } = await agentClient.request<{ hits: SearchHit[] }>(
      HOST_OPS.fsSearch, { root, query, requestId, limit: 101 },
    );
    return hits;
  }

  async grep(root: string, pattern: string, requestId: string) {
    const { matches } = await agentClient.request<{ matches: GrepMatch[] }>(
      HOST_OPS.fsGrep, { root, pattern, requestId, limit: 101 },
    );
    return matches;
  }

  async cancelSearch(requestId: string) {
    await agentClient.request(HOST_OPS.fsSearchCancel, { requestId });
  }

  async previewText(path: string, line: number, offset: number, signal: AbortSignal): Promise<TextLinePreviewWindow> {
    const params = new URLSearchParams({ path, line: String(line), offset: String(offset) });
    const res = await fetch(`${getHttpBaseUrl(this.baseOrigin)}/v1/fs/preview?${params}`, {
      signal, credentials: "same-origin", headers: this.authHeaders(),
    });
    if (!res.ok) {
      const error = await res.json().catch(() => null);
      throw new Error(error?.error ?? `读取预览失败 (${res.status})`);
    }
    return res.json();
  }

  async readText(path: string, force = false): Promise<HostTextDocument> {
    const base = getHttpBaseUrl(this.baseOrigin);
    const params = new URLSearchParams({ path });
    if (force) params.set("force", "true");
    const resp = await fetch(`${base}/v1/fs/text?${params.toString()}`, {
      credentials: "same-origin",
      headers: this.authHeaders(),
    });
    if (!resp.ok) {
      const err = (await resp.json().catch(() => null)) as {
        error?: string;
      } | null;
      throw new Error(err?.error ?? `读取文件失败 (${resp.status})`);
    }
    return (await resp.json()) as HostTextDocument;
  }

  async writeText(
    path: string,
    content: string,
    options?: { expectedEtag?: string; expectedMtime?: number; encoding?: string },
  ): Promise<HostWriteResult> {
    const base = getHttpBaseUrl(this.baseOrigin);
    const params = new URLSearchParams({ path });
    const headers = this.authHeaders({ "Content-Type": "text/plain; charset=utf-8" });
    if (options?.encoding) headers["X-Codev-Encoding"] = options.encoding;
    if (options?.expectedEtag) {
      headers["If-Match"] = `"${options.expectedEtag.replace(/^"|"$/g, "")}"`;
    }
    const resp = await fetch(`${base}/v1/fs/text?${params.toString()}`, {
      method: "PUT",
      credentials: "same-origin",
      headers,
      body: content,
    });
    if (resp.status === 409) {
      const conflict = (await resp.json()) as HostWriteConflict;
      throw new OptimisticLockConflictError(conflict);
    }
    if (!resp.ok) {
      const err = (await resp.json().catch(() => null)) as {
        error?: string;
      } | null;
      throw new Error(err?.error ?? `保存文件失败 (${resp.status})`);
    }
    return (await resp.json()) as HostWriteResult;
  }

  async createFile(path: string): Promise<void> {
    await agentClient.request(HOST_OPS.fsCreateFile, { path });
  }

  async createDir(path: string): Promise<void> {
    await agentClient.request(HOST_OPS.fsCreateDir, { path });
  }

  async rename(from: string, to: string): Promise<void> {
    await agentClient.request(HOST_OPS.fsRename, { from, to });
  }

  async deleteEntry(path: string): Promise<void> {
    await agentClient.request(HOST_OPS.fsDelete, { path });
  }

  resolveBlobUrl(path: string): string {
    const base = getHttpBaseUrl(this.baseOrigin);
    const params = new URLSearchParams({ path });
    return `${base}/v1/fs/blob?${params.toString()}`;
  }

  async uploadFile(dir: string, file: File): Promise<HostWriteResult> {
    const base = getHttpBaseUrl(this.baseOrigin);
    const params = new URLSearchParams({ dir, name: file.name });
    const resp = await fetch(`${base}/v1/fs/upload?${params.toString()}`, {
      method: "POST",
      credentials: "same-origin",
      headers: this.authHeaders(),
      body: file,
    });
    if (!resp.ok) {
      const err = (await resp.json().catch(() => null)) as {
        error?: string;
      } | null;
      throw new Error(err?.error ?? `上传文件失败 (${resp.status})`);
    }
    return (await resp.json()) as HostWriteResult;
  }

  async listPtys(): Promise<HostPtySessionInfo[]> {
    const res = await agentClient.request<{ sessions: HostPtySessionInfo[] }>(
      HOST_OPS.ptyList,
      {},
    );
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
    await agentClient.request(HOST_OPS.ptyClose, { id });
  }

  attachPtyStream(
    id: number,
    callbacks: PtyStreamCallbacks,
    initialCursor = 0,
  ): PtyStreamHandle {
    let cursor = initialCursor;
    let closed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;
    const encoder = new TextEncoder();

    const connect = () => {
      if (closed) return;
      callbacks.onStateChange?.(attempt === 0 ? "connecting" : "reconnecting");
      const base = getWsBaseUrl(this.baseOrigin);
      const url = `${base}/v1/pty/${id}/ws?cursor=${cursor}`;
      const tok = this.tokenProvider?.();
      const protocols = tok ? ["codev-pty", `codev-token.${tok}`] : ["codev-pty"];
      const socket = new WebSocket(url, protocols);
      socket.binaryType = "arraybuffer";
      ws = socket;

      socket.onopen = () => {
        if (closed || ws !== socket) return;
        attempt = 0;
        callbacks.onStateChange?.("open");
      };

      socket.onmessage = (event) => {
        if (closed || ws !== socket) return;
        if (event.data instanceof ArrayBuffer) {
          const buf = new Uint8Array(event.data);
          if (buf.byteLength < 8) return;
          const view = new DataView(buf.buffer, buf.byteOffset, 8);
          const hi = view.getUint32(0, false);
          const lo = view.getUint32(4, false);
          const endSeq = hi * 0x100000000 + lo;
          if (endSeq <= cursor) return;
          callbacks.onData(buf.subarray(8), endSeq, () => {
            if (closed || ws !== socket) return;
            cursor = endSeq;
            if (socket.readyState === WebSocket.OPEN) {
              socket.send(JSON.stringify({ type: "ack", seq: endSeq }));
            }
          });
          return;
        }
        if (typeof event.data === "string") {
          try {
            const msg = JSON.parse(event.data) as {
              type?: string;
              code?: number;
              resetSeq?: number;
              owns?: boolean;
              cols?: number;
              rows?: number;
              message?: string;
            };
            if (msg.type === "exit") {
              closed = true;
              callbacks.onExit?.(msg.code ?? 0);
            } else if (msg.type === "control") {
              callbacks.onControl(Boolean(msg.owns), Number(msg.cols), Number(msg.rows));
            } else if (msg.type === "lagged") {
              callbacks.onLagged?.(msg.resetSeq ?? cursor, msg.message);
            }
          } catch {
            // ignore malformed control frames
          }
        }
      };

      socket.onclose = () => {
        if (ws !== socket) return;
        ws = null;
        if (closed) {
          callbacks.onStateChange?.("closed");
          return;
        }
        callbacks.onStateChange?.("reconnecting");
        const delay = Math.min(8000, 400 * 2 ** Math.min(attempt, 4));
        attempt += 1;
        reconnectTimer = setTimeout(connect, delay);
      };
    };

    connect();

    return {
      sessionId: id,
      write(bytes: Uint8Array | string) {
        if (ws?.readyState !== WebSocket.OPEN) return;
        const payload =
          typeof bytes === "string"
            ? encoder.encode(bytes)
            : new Uint8Array(bytes);
        ws.send(payload.buffer);
      },
      resize(cols: number, rows: number, force = false) {
        if (ws?.readyState !== WebSocket.OPEN) return;
        ws.send(JSON.stringify({ type: "resize", cols, rows, force }));
      },
      close() {
        closed = true;
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        ws?.close();
        ws = null;
      },
    };
  }

  async loadHostNotepad(): Promise<string> {
    const res = await agentClient.request<{ content: string }>(
      HOST_OPS.hostNotepadLoad,
      {},
    );
    return res.content ?? "";
  }

  async saveHostNotepad(content: string): Promise<void> {
    await agentClient.request(HOST_OPS.hostNotepadSave, { content });
  }
}
