import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentHostClient } from "./client";
import { HOST_OPS } from "./protocolOps";
import type { Frame } from "./types";

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readyState = FakeWebSocket.OPEN;
  sent: Array<Record<string, unknown>> = [];
  closed = false;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(
    public url: string,
    public protocols?: string[],
  ) {
    FakeWebSocket.instances.push(this);
  }

  send(raw: string) {
    this.sent.push(JSON.parse(raw));
  }

  close() {
    this.closed = true;
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.();
  }

  emit(payload: unknown) {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }
}

describe("AgentHostClient resync handling", () => {
  const originalWebSocket = globalThis.WebSocket;

  beforeEach(() => {
    FakeWebSocket.instances = [];
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeWebSocket;
  });

  afterEach(() => {
    (globalThis as unknown as { WebSocket: unknown }).WebSocket =
      originalWebSocket;
  });

  it("drops trailing out-of-order events while resync is in flight instead of closing the socket", async () => {
    const client = new AgentHostClient();
    const frames: Frame[] = [];
    const statuses: string[] = [];

    client.connect(
      { endpoint: "ws://127.0.0.1:9999/ws", token: "tok" },
      (frame) => frames.push(frame),
      (status) => statuses.push(status),
    );

    const socket = FakeWebSocket.instances[0];
    expect(socket).toBeDefined();

    socket.emit({
      type: "snapshot",
      snapshot: {
        protocolVersion: 1,
        serverId: "srv-1",
        sequence: 10,
        workspaces: [],
        sessions: [],
        harnesses: [],
      },
    });
    expect(statuses[statuses.length - 1]).toBe("connected");

    // Sequence gap (10 -> 12) triggers a single host.resync.
    socket.emit({
      type: "event",
      event: {
        protocolVersion: 1,
        sequence: 12,
        kind: "session.patch",
        payload: {},
      },
    });
    expect(socket.closed).toBe(false);
    expect(socket.sent).toHaveLength(1);
    expect(socket.sent[0]?.operation).toBe(HOST_OPS.hostResync);

    // Additional events arriving before resync finishes must NOT close the socket or duplicate resync.
    socket.emit({
      type: "event",
      event: {
        protocolVersion: 1,
        sequence: 13,
        kind: "session.patch",
        payload: {},
      },
    });
    socket.emit({
      type: "event",
      event: {
        protocolVersion: 1,
        sequence: 14,
        kind: "session.patch",
        payload: {},
      },
    });
    expect(socket.closed).toBe(false);
    expect(socket.sent).toHaveLength(1);

    // Complete host.resync response and verify recovery.
    const reqId = socket.sent[0]?.requestId;
    socket.emit({
      type: "response",
      requestId: reqId,
      ok: true,
      data: {
        protocolVersion: 1,
        serverId: "srv-1",
        sequence: 15,
        workspaces: [],
        sessions: [],
        harnesses: [],
      },
    });

    await vi.waitFor(() => {
      expect(frames.some((f) => f.type === "resync")).toBe(true);
    });
    expect(socket.closed).toBe(false);
    expect(statuses[statuses.length - 1]).toBe("connected");
    client.disconnect();
  });

  it("sends sinceSeq/serverId on reconnect, handles replay_ready, and reacts to resync_required", async () => {
    vi.useFakeTimers();
    try {
      const client = new AgentHostClient();
      const readyCalls = vi.fn();
      client.onReady(readyCalls);
      client.connect(
        { endpoint: "ws://127.0.0.1:9999/ws", token: "tok" },
        () => {},
        () => {},
      );
      const first = FakeWebSocket.instances[0];
      first.emit({
        type: "snapshot",
        snapshot: {
          protocolVersion: 1,
          serverId: "srv-abc",
          sequence: 42,
          workspaces: [],
          sessions: [],
          harnesses: [],
        },
      });
      expect(readyCalls).toHaveBeenCalledTimes(1);

      // Simulate unexpected drop (not disconnect).
      first.onclose?.();
      await vi.advanceTimersByTimeAsync(700);
      const second = FakeWebSocket.instances[1];
      expect(second).toBeDefined();
      expect(second.url).toContain("sinceSeq=42");
      expect(second.url).toContain("serverId=srv-abc");

      // Server finishes incremental replay with replay_ready.
      second.emit({
        type: "replay_ready",
        protocolVersion: 1,
        serverId: "srv-abc",
        sequence: 45,
      });
      expect(readyCalls).toHaveBeenCalledTimes(2);

      // Server signals bulk backpressure overflow via resync_required.
      second.emit({ type: "resync_required", sequence: 50 });
      expect(second.sent).toHaveLength(1);
      expect(second.sent[0]?.operation).toBe(HOST_OPS.hostResync);
      client.disconnect();
    } finally {
      vi.useRealTimers();
    }
  });
});
