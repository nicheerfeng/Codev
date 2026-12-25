import { useSyncExternalStore } from "react";
import { HOST_OPS, type HostOperation } from "./protocolOps";
import type {
  ConnectionOptions,
  Frame,
  HostErrorCode,
  HostSnapshot,
} from "./types";

export class HostRequestError extends Error {
  readonly code: HostErrorCode;
  readonly retryable: boolean;

  constructor(
    message: string,
    code: HostErrorCode = "INTERNAL",
    retryable = false,
  ) {
    super(message);
    this.name = "HostRequestError";
    this.code = code;
    this.retryable = retryable;
  }
}

type WireCommand = {
  requestId: string;
  operation: HostOperation;
  sessionId?: string;
  instanceId?: string | null;
  payload: unknown;
};
type Pending = {
  command: WireCommand;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  serverId: string | null;
};

let hostConnectionState = "disconnected";
const connectionListeners = new Set<() => void>();

function setHostConnectionState(next: string) {
  if (hostConnectionState === next) return;
  hostConnectionState = next;
  for (const listener of connectionListeners) listener();
}

export function getHostConnectionState(): string {
  return hostConnectionState;
}

export function isHostConnected(): boolean {
  return hostConnectionState === "connected";
}

function subscribeHostConnection(listener: () => void): () => void {
  connectionListeners.add(listener);
  return () => {
    connectionListeners.delete(listener);
  };
}

export function useHostConnected(): boolean {
  return useSyncExternalStore(
    subscribeHostConnection,
    isHostConnected,
    isHostConnected,
  );
}

// crypto.randomUUID requires a secure context; LAN HTTP still provides getRandomValues.
const requestId = () =>
  typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : Array.from(crypto.getRandomValues(new Uint8Array(24)), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("");

/** Transport only: it never interprets Pi or ACP events and never owns a running process. */
export class AgentHostClient {
  private socket: WebSocket | null = null;
  private options: ConnectionOptions | null = null;
  private pending = new Map<string, Pending>();
  private sequence = 0;
  private serverId: string | null = null;
  private ready = false;
  private stopped = false;
  private reconnect: ReturnType<typeof setTimeout> | null = null;
  private attempts = 0;
  private resyncing = false;
  private frame: (frame: Frame) => void = () => {};
  private status: (state: string, error?: string) => void = () => {};
  private listeners = new Set<() => void>();
  private wakeAttached = false;

  private onWake = () => {
    if (this.stopped || !this.options) return;
    if (
      typeof document !== "undefined" &&
      document.visibilityState === "hidden"
    ) {
      return;
    }
    if (!this.socket || this.socket.readyState === WebSocket.CLOSED) {
      if (this.reconnect) {
        clearTimeout(this.reconnect);
        this.reconnect = null;
      }
      this.open();
    }
  };

  private attachWakeListeners() {
    if (this.wakeAttached || typeof window === "undefined") return;
    this.wakeAttached = true;
    window.addEventListener("online", this.onWake);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.onWake);
    }
  }

  private detachWakeListeners() {
    if (!this.wakeAttached || typeof window === "undefined") return;
    this.wakeAttached = false;
    window.removeEventListener("online", this.onWake);
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.onWake);
    }
  }

  private buildEndpoint(): string {
    const base = this.options?.endpoint ?? "";
    if (!base || this.sequence <= 0 || !this.serverId) return base;
    const sep = base.includes("?") ? "&" : "?";
    return `${base}${sep}sinceSeq=${this.sequence}&serverId=${encodeURIComponent(this.serverId)}`;
  }

  private finalizeReady(socket: WebSocket, previousServerId: string | null) {
    this.ready = true;
    this.attempts = 0;
    this.updateStatus("connected");
    for (const [id, request] of this.pending) {
      if (
        request.serverId &&
        previousServerId &&
        request.serverId !== this.serverId
      ) {
        clearTimeout(request.timer);
        this.pending.delete(id);
        request.reject(new Error("服务已经重启，请确认会话状态后重新操作"));
      } else {
        request.serverId = this.serverId;
        socket.send(JSON.stringify(request.command));
      }
    }
    for (const listener of this.listeners) listener();
  }

  private updateStatus(state: string, error?: string) {
    if (this === agentClient) setHostConnectionState(state);
    this.status(state, error);
  }

  private requestResync(socket: WebSocket) {
    if (socket.readyState !== WebSocket.OPEN) {
      socket.close();
      return;
    }
    if (this.resyncing) {
      // Another out-of-order event arrived while a resync snapshot is already in flight.
      // Drop it and let the pending snapshot reconcile sequence state instead of severing the socket.
      return;
    }
    this.resyncing = true;
    this.updateStatus("reconnecting", "正在同步会话快照");
    void this.request<HostSnapshot>(HOST_OPS.hostResync)
      .then((snapshot) => {
        if (
          this.socket !== socket ||
          !snapshot ||
          snapshot.protocolVersion !== 1
        )
          return;
        this.sequence = snapshot.sequence;
        this.serverId = snapshot.serverId;
        this.frame({ type: "resync", snapshot });
        this.updateStatus("connected");
        for (const listener of this.listeners) listener();
      })
      .catch(() => {
        if (this.socket === socket) socket.close();
      })
      .finally(() => {
        this.resyncing = false;
      });
  }

  connect(
    options: ConnectionOptions,
    frame: (frame: Frame) => void,
    status: (state: string, error?: string) => void,
  ) {
    const sameTarget =
      this.options?.endpoint === options.endpoint &&
      this.options?.token === options.token;
    this.options = options;
    this.frame = frame;
    this.status = status;
    this.stopped = false;
    if (sameTarget && this.socket && this.socket.readyState < WebSocket.CLOSING) {
      if (this.socket.readyState === WebSocket.OPEN && this.ready) {
        if (this.resyncing) {
          this.updateStatus("reconnecting", "正在同步会话快照");
        } else {
          this.requestResync(this.socket);
        }
      } else {
        this.updateStatus(this.attempts ? "reconnecting" : "connecting");
      }
      return;
    }
    if (!sameTarget && this.socket) {
      const previous = this.socket;
      this.ready = false;
      this.socket = null;
      previous.close();
    }
    this.open();
  }
  private open() {
    if (!this.options || this.stopped) return;
    this.attachWakeListeners();
    this.updateStatus(this.attempts ? "reconnecting" : "connecting");
    const socket = new WebSocket(this.buildEndpoint(), [
      "codev-events",
      `codev-token.${this.options.token}`,
    ]);
    this.socket = socket;
    socket.onmessage = (message) => {
      if (socket !== this.socket) return;
      let data: Record<string, unknown>;
      try {
        data = JSON.parse(message.data);
      } catch {
        return;
      }
      if (data.type === "response") {
        const id = String(data.requestId);
        const pending = this.pending.get(id);
        if (!pending) return;
        clearTimeout(pending.timer);
        this.pending.delete(id);
        if (data.ok) pending.resolve(data.data);
        else {
          const code =
            typeof data.errorCode === "string"
              ? (data.errorCode as HostErrorCode)
              : "INTERNAL";
          pending.reject(
            new HostRequestError(
              String(data.error ?? "主机请求失败"),
              code,
              Boolean(data.retryable),
            ),
          );
        }
        return;
      }
      if (data.type === "snapshot" || data.type === "resync") {
        const typed = data as unknown as Extract<
          Frame,
          { type: "snapshot" | "resync" }
        >;
        if (typed.snapshot.protocolVersion !== 1) {
          this.updateStatus("failed", "主机协议版本不兼容，请同步更新客户端");
          this.disconnect();
          return;
        }
        const previous = this.serverId;
        this.serverId = typed.snapshot.serverId;
        this.sequence = typed.snapshot.sequence;
        this.frame(typed);
        this.finalizeReady(socket, previous);
        return;
      }
      if (data.type === "replay_ready") {
        const msg = data as unknown as Extract<Frame, { type: "replay_ready" }>;
        if (msg.protocolVersion !== 1) {
          this.updateStatus("failed", "主机协议版本不兼容，请同步更新客户端");
          this.disconnect();
          return;
        }
        if (this.serverId && msg.serverId !== this.serverId) {
          this.requestResync(socket);
          return;
        }
        const previous = this.serverId;
        this.serverId = msg.serverId;
        this.sequence = Math.max(this.sequence, msg.sequence);
        this.finalizeReady(socket, previous);
        return;
      }
      if (data.type === "resync_required") {
        this.requestResync(socket);
        return;
      }
      if (data.type === "event") {
        const typed = data as unknown as Extract<Frame, { type: "event" }>;
        if (this.resyncing) return;
        if (typed.event.sequence <= this.sequence) return;
        if (typed.event.sequence !== this.sequence + 1) {
          this.requestResync(socket);
          return;
        }
        this.sequence = typed.event.sequence;
        this.frame(typed);
      }
    };
    socket.onclose = () => {
      if (socket !== this.socket) return;
      this.ready = false;
      this.socket = null;
      if (this.stopped) return;
      this.updateStatus("reconnecting", "与代理主机连接中断，正在重连");
      const delay = Math.min(15000, 600 * 2 ** Math.min(this.attempts++, 5));
      this.reconnect = setTimeout(() => this.open(), delay);
    };
    socket.onerror = () =>
      this.updateStatus("reconnecting", "无法连接主机，请检查服务、地址和设备授权");
  }
  onReady(listener: () => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  async request<T = unknown>(
    operation: HostOperation,
    payload: unknown = {},
    sessionId?: string,
    instanceId?: string | null,
  ): Promise<T> {
    if (!this.options || this.stopped) throw new Error("请先连接代理主机");
    if (!this.ready) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.listeners.delete(connected);
          reject(new Error("等待代理主机连接超时"));
        }, 30000);
        const connected = () => {
          clearTimeout(timer);
          this.listeners.delete(connected);
          resolve();
        };
        this.listeners.add(connected);
      });
    }
    const command: WireCommand = {
      requestId: requestId(),
      operation,
      sessionId,
      instanceId,
      payload,
    };
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () => {
          this.pending.delete(command.requestId);
          reject(new Error(`${operation} 响应超时，请检查会话状态`));
        },
        operation === HOST_OPS.sessionCompact || operation === HOST_OPS.usageSync
          ? 3600000
          : operation === HOST_OPS.piPluginsInstall ||
              operation === HOST_OPS.piRustInstall
            ? 190000
            : 150000,
      );
      this.pending.set(command.requestId, {
        command,
        resolve: (value) => resolve(value as T),
        reject,
        timer,
        serverId: this.serverId,
      });
      if (this.socket?.readyState === WebSocket.OPEN)
        this.socket.send(JSON.stringify(command));
    });
  }
  disconnect() {
    this.stopped = true;
    this.ready = false;
    this.detachWakeListeners();
    if (this.reconnect) clearTimeout(this.reconnect);
    this.reconnect = null;
    this.socket?.close();
    this.socket = null;
    if (this === agentClient) setHostConnectionState("disconnected");
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("客户端已断开"));
    }
    this.pending.clear();
  }
}
export const agentClient = new AgentHostClient();
