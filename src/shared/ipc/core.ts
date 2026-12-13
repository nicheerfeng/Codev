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
