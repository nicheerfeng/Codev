import { ipcWorkspaceAuthorize, ipcWorkspaceCurrentDir } from "@/shared/ipc";
import { currentWorkspaceEnv } from "./env";

export function workspaceCurrentDir(): Promise<string> {
  return ipcWorkspaceCurrentDir();
}

export function workspaceAuthorize(path: string): Promise<string> {
  return ipcWorkspaceAuthorize(path, currentWorkspaceEnv());
}
