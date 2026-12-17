import { beforeEach, expect, it, vi } from "vitest";
import { openPty } from "./pty-bridge";

const ipc = vi.hoisted(() => ({
  ptyOpen: vi.fn(),
  ptyWrite: vi.fn(),
  ptyResize: vi.fn(),
  ptyClose: vi.fn(),
}));

vi.mock("@/modules/workspace", () => ({ currentWorkspaceEnv: () => null }));
vi.mock("@/shared/ipc", () => ({ ...ipc, Channel: class {} }));

beforeEach(() => {
  vi.resetAllMocks();
  ipc.ptyOpen.mockResolvedValue(7);
});

async function attached() {
  const pty = await openPty(80, 24, { onData: vi.fn() });
  const control = (owns: boolean) =>
    ipc.ptyOpen.mock.calls[0][0].onData.onmessage(
      new Uint8Array([2, Number(owns), 80, 0, 24, 0]).buffer,
    );
  control(false);
  return { pty, control };
}

it("waits for takeover once and serializes input before the control frame arrives", async () => {
  const { pty } = await attached();
  let confirm!: (ok: boolean) => void;
  ipc.ptyResize.mockReturnValueOnce(new Promise((r) => { confirm = r; }));
  let finish!: () => void;
  ipc.ptyWrite.mockReturnValueOnce(new Promise<void>((r) => { finish = r; }));
  pty.claim(90, 24);
  const first = pty.write("a");
  const second = pty.write("b");
  const resize = pty.resize(100, 24);
  await Promise.resolve();
  expect(ipc.ptyWrite).not.toHaveBeenCalled();
  confirm(true);
  await resize;
  pty.claim(100, 24);
  expect(ipc.ptyResize.mock.calls).toEqual([[7, 90, 24, true], [7, 100, 24, false]]);
  expect(ipc.ptyWrite).toHaveBeenCalledTimes(1);
  finish();
  await Promise.all([first, second]);
  expect(ipc.ptyWrite.mock.calls.map(([, bytes]) => new TextDecoder().decode(bytes))).toEqual(["a", "b"]);
});

it("keeps a newer loss of control even if an earlier takeover resolves later", async () => {
  const { pty, control } = await attached();
  ipc.ptyResize.mockResolvedValue(true);
  pty.claim(90, 24);
  control(true);
  control(false);
  await pty.resize(100, 24);
  expect(ipc.ptyResize).toHaveBeenCalledTimes(1);
});
