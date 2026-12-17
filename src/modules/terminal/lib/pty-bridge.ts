import { currentWorkspaceEnv } from "@/modules/workspace";
import { Channel, ptyClose, ptyOpen, ptyResize, ptyWrite } from "@/shared/ipc";

const textEncoder = new TextEncoder();

export type PtyHandlers = {
  onData: (bytes: Uint8Array) => void;
  onExit?: (code: number) => void;
};

export type PtySession = {
  id: number;
  claim: (cols: number, rows: number) => void;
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
  let closed = false;
  let owns = true;
  let taking: Promise<void> | undefined;
  let controlVersion = 0;
  let writes = Promise.resolve();
  const releaseHandlers = () => { onData.onmessage = () => {}; };

  // Ordered frames from the same Channel prevent exit overtaking the last output.
  onData.onmessage = (buf) => {
    const frame = new DataView(buf);
    switch (frame.getUint8(0)) {
      case 0:
        handlers.onData(new Uint8Array(buf, 1));
        break;
      case 1:
        closed = true;
        handlers.onExit?.(frame.getInt32(1, true));
        releaseHandlers();
        break;
      case 2:
        controlVersion++;
        owns = Boolean(frame.getUint8(1));
        break;
    }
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
  });

  return {
    id,
    // Raw bytes + id header: no JSON round-trip on the per-keystroke path.
    claim: (cols, rows) => {
      if (closed || owns || taking || !cols || !rows) return;
      const version = controlVersion;
      taking = ptyResize(id, cols, rows, true)
        .then((ok) => {
          // A newer control frame can already have transferred ownership away.
          if (ok && controlVersion === version) owns = true;
        })
        .catch(() => {})
        .finally(() => { taking = undefined; });
    },
    write: (data) => {
      // Blocking workers may start out of order. Keep one in-flight write per PTY.
      const claim = taking;
      const pending = writes.then(async () => {
        if (claim) await claim;
        if (!closed) await ptyWrite(id, textEncoder.encode(data));
      });
      writes = pending.catch(() => {});
      return pending;
    },
    resize: async (c, r) => {
      if (taking) await taking;
      if (!closed && owns) await ptyResize(id, c, r, false);
    },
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
