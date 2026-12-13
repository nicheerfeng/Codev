import { currentWorkspaceEnv } from "@/modules/workspace";
import { Channel, ptyClose, ptyOpen, ptyResize, ptyWrite } from "@/shared/ipc";

const textEncoder = new TextEncoder();

export type PtyHandlers = {
  onData: (bytes: Uint8Array) => void;
  onExit?: (code: number) => void;
};

export type PtySession = {
  id: number;
  write: (data: string) => Promise<void>;
  resize: (cols: number, rows: number) => Promise<void>;
  close: () => Promise<void>;
};

export async function openPty(
  cols: number,
  rows: number,
  handlers: PtyHandlers,
  cwd?: string,
  shell?: string,
  paneId?: number,
): Promise<PtySession> {
  return openTerminal(cols, rows, handlers, {
    cwd: cwd ?? null,
    workspace: currentWorkspaceEnv(),
    shell: shell ?? null,
    paneId: paneId ?? null,
  });
}

async function openTerminal(
  cols: number,
  rows: number,
  handlers: PtyHandlers,
  options: Record<string, unknown>,
): Promise<PtySession> {
  // Raw bytes — no base64/JSON round-trip; messages arrive as ArrayBuffer.
  const onData = new Channel<ArrayBuffer>();
  const onExit = new Channel<number>();

  let released = false;
  const noop = () => {};
  const releaseHandlers = () => {
    if (released) return;
    released = true;
    onData.onmessage = noop;
    onExit.onmessage = noop;
  };

  onData.onmessage = (buf) => handlers.onData(new Uint8Array(buf));
  onExit.onmessage = (code) => {
    handlers.onExit?.(code);
    releaseHandlers();
  };

  const id = await ptyOpen({
    cols,
    rows,
    ...(options as {
      cwd?: string | null;
      workspace?: unknown;
      shell?: string | null;
      paneId?: number | null;
    }),
    onData,
    onExit,
  });

  let closed = false;

  return {
    id,
    // Raw bytes + id header: no JSON round-trip on the per-keystroke path.
    write: (data) => ptyWrite(id, textEncoder.encode(data)),
    resize: (c, r) => ptyResize(id, c, r),
    close: async () => {
      if (closed) return;
      closed = true;
      try {
        await ptyClose(id);
      } finally {
        releaseHandlers();
      }
    },
  };
}
