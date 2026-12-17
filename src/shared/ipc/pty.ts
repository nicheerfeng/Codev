import { type Channel, invokeIpc } from "./core";

export function ptyOpen(args: {
  cols: number;
  rows: number;
  onData: Channel<ArrayBuffer>;
  cwd?: string | null;
  workspace?: unknown;
  shell?: string | null;
  paneId?: number | null;
}): Promise<number> {
  return invokeIpc<number>("pty_open", args);
}

export function ptyWrite(id: number, bytes: Uint8Array): Promise<void> {
  return invokeIpc<void>("pty_write", bytes, {
    headers: { "x-pty-id": String(id) },
  });
}

export function ptyResize(
  id: number,
  cols: number,
  rows: number,
  force: boolean,
): Promise<boolean> {
  return invokeIpc<boolean>("pty_resize", { id, cols, rows, force });
}

export function ptyClose(id: number): Promise<void> {
  return invokeIpc<void>("pty_close", { id });
}

export function ptyCloseAll(): Promise<void> {
  return invokeIpc<void>("pty_close_all");
}

export function ptyHasForegroundProcess(id: number): Promise<boolean> {
  return invokeIpc<boolean>("pty_has_foreground_process", { id });
}

export function ptyHasForegroundJob(id: number): Promise<boolean> {
  return invokeIpc<boolean>("pty_has_foreground_job", { id });
}

export function historyList(query: string, limit = 200): Promise<string[]> {
  return invokeIpc<string[]>("history_list", { query, limit });
}
