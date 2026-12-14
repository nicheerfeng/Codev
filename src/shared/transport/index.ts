import { isTauri } from "@/shared/ipc";
import { readString, STORAGE_KEYS } from "@/lib/clientStorage";
import { WebRemoteTransport } from "./webRemote";

let activeRemoteTransport: WebRemoteTransport | null = null;

export function isDesktopShell(): boolean {
  return isTauri();
}

export function isRemoteSession(): boolean {
  return !isTauri() || activeRemoteTransport !== null;
}

export function getWebRemoteTransport(): WebRemoteTransport {
  if (!activeRemoteTransport) {
    activeRemoteTransport = new WebRemoteTransport({
      mode: isTauri() ? "remote-desktop" : "web-remote",
      tokenProvider: () => readString(STORAGE_KEYS.agentDeviceToken),
    });
  }
  return activeRemoteTransport;
}

export function configureRemoteDesktopTransport(
  options: { baseOrigin: string; tokenProvider: () => string } | null,
): void {
  if (!options) {
    activeRemoteTransport = null;
    return;
  }
  activeRemoteTransport = new WebRemoteTransport({
    mode: "remote-desktop",
    baseOrigin: options.baseOrigin,
    tokenProvider: options.tokenProvider,
  });
}

export {
  type CodevTransport,
  type HostDirEntry,
  type HostFileStat,
  type HostPtySessionInfo,
  type HostTextDocument,
  type HostWriteConflict,
  type HostWriteResult,
  OptimisticLockConflictError,
  type PtyStreamCallbacks,
  type PtyStreamHandle,
  type TransportMode,
} from "./types";
export { WebRemoteTransport } from "./webRemote";
