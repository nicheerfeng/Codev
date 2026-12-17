import { afterEach, expect, it, vi } from "vitest";
import { WebRemoteTransport } from "./webRemote";

vi.mock("@/shared/host-rpc", () => ({ agentClient: {}, HOST_OPS: {} }));

class Socket {
  static OPEN = 1;
  static last: Socket;
  readyState = 1;
  send = vi.fn();
  onmessage!: (event: { data: ArrayBuffer | string }) => void;
  onclose!: () => void;
  constructor(public url: string) {
    Socket.last = this;
  }
  close() {
    this.readyState = 3;
    this.onclose();
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("resumes after the consumed byte, ignoring late frames and unconfirmed snapshots", () => {
  vi.stubGlobal("WebSocket", Socket);
  vi.useFakeTimers();
  const onData = vi.fn();
  const onControl = vi.fn();
  const stream = new WebRemoteTransport({ baseOrigin: "https://example.test" })
    .attachPtyStream(2, { onData, onControl });
  const first = Socket.last;
  const bytes = new Uint8Array([0, 0, 0, 0, 0, 0, 0, 2, 65, 66]);
  first.onmessage({ data: bytes.buffer });
  expect(first.send).not.toHaveBeenCalled();
  onData.mock.calls[0][2]();
  expect(first.send).toHaveBeenCalledWith(JSON.stringify({ type: "ack", seq: 2 }));
  first.onmessage({ data: JSON.stringify({ type: "lagged", resetSeq: 999 }) });
  first.close();
  vi.advanceTimersByTime(1000);
  expect(Socket.last.url).toContain("cursor=2");
  first.onmessage({ data: JSON.stringify({ type: "control", owns: true }) });
  expect(onControl).not.toHaveBeenCalled();
  Socket.last.onmessage({ data: bytes.buffer });
  expect(onData).toHaveBeenCalledTimes(1);
  stream.close();
});
