import {
  Channel,
  convertFileSrc,
  invoke,
  isTauri,
  type InvokeArgs,
  type InvokeOptions,
} from "@tauri-apps/api/core";

export { Channel, convertFileSrc, isTauri };

export type IpcWorkspaceEnv =
  | { kind: "local" }
  | { kind: "wsl"; distro: string };

export function invokeIpc<T>(
  cmd: string,
  args?: InvokeArgs,
  options?: InvokeOptions,
): Promise<T> {
  return invoke<T>(cmd, args, options);
}

/**
 * Open an external HTTP(S) URL safely across both Tauri desktop and Web remote shells.
 */
export async function openExternalUrl(url: string): Promise<void> {
  const trimmed = url.trim();
  if (!trimmed) return;
  if (isTauri()) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(trimmed);
    return;
  }
  window.open(trimmed, "_blank", "noopener,noreferrer");
}
