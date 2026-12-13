import {
  getLaunchDir as ipcGetLaunchDir,
  getLaunchFiles as ipcGetLaunchFiles,
  getPendingOpenTargets as ipcGetPendingOpenTargets,
  ipcWorkspaceCurrentDir,
} from "@/shared/ipc";

let cached: string | undefined;
let explicitCached: string | undefined;

export type OpenTargetPayload = {
  dir: string | null;
  files: string[];
};

export async function initLaunchDir(): Promise<void> {
  const [explicit, fallbackDir] = await Promise.all([
    ipcGetLaunchDir().catch(() => null),
    ipcWorkspaceCurrentDir().catch(() => null),
  ]);
  explicitCached = explicit ? explicit.replace(/\\/g, "/") : undefined;
  const dir = explicit ?? fallbackDir;
  cached = dir ? dir.replace(/\\/g, "/") : undefined;
}

export function getLaunchDir(): string | undefined {
  return cached;
}

/** 返回首次启动时由外部路径显式传入的目录，不包含默认工作目录。 */
export function getExplicitLaunchDir(): string | undefined {
  return explicitCached;
}

/** 读取单实例转发期间暂存的外部打开请求。 */
export async function consumePendingOpenTargets(): Promise<
  OpenTargetPayload[]
> {
  return ipcGetPendingOpenTargets<OpenTargetPayload[]>().catch(() => []);
}

/**
 * Drains the files passed via the OS "Open With" action (CLI args on
 * Linux/Windows, macOS open-files event). Drained once so HMR / re-mounts
 * can't replay them. Returns [] when the app wasn't launched with a file.
 */
export async function consumeLaunchFiles(): Promise<string[]> {
  const files = await ipcGetLaunchFiles().catch(() => []);
  return files.map((f) => f.replace(/\\/g, "/"));
}
