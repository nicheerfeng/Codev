import { invokeIpc, type IpcWorkspaceEnv } from "./core";

export function ipcWorkspaceCurrentDir(): Promise<string> {
  return invokeIpc<string>("workspace_current_dir");
}

export function ipcWorkspaceAuthorize(
  path: string,
  workspace?: IpcWorkspaceEnv,
): Promise<string> {
  return invokeIpc<string>("workspace_authorize", { path, workspace });
}

export function wslListDistros<T>(): Promise<T> {
  return invokeIpc<T>("wsl_list_distros");
}

export function wslHome(distro: string): Promise<string> {
  return invokeIpc<string>("wsl_home", { distro });
}

export function getLaunchDir(): Promise<string | null> {
  return invokeIpc<string | null>("get_launch_dir");
}

export function getLaunchFiles(): Promise<string[]> {
  return invokeIpc<string[]>("get_launch_files");
}

export function getPendingOpenTargets<T>(): Promise<T> {
  return invokeIpc<T>("get_pending_open_targets");
}
