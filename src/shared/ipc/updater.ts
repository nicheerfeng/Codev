import { invokeIpc } from "./core";

export type InstallMode =
  | "windowsPortable"
  | "windowsNsis"
  | "linuxAppImage"
  | "externalManual";

export type UpdaterPhase =
  | "idle"
  | "checking"
  | "upToDate"
  | "available"
  | "downloading"
  | "ready"
  | "installing"
  | "error";

export type UpdaterSnapshot = {
  phase: UpdaterPhase;
  currentVersion: string;
  latestVersion: string | null;
  releaseName: string | null;
  publishedAt: string | null;
  notes: string | null;
  releaseUrl: string | null;
  installMode: InstallMode;
  canInPlaceUpdate: boolean;
  assetName: string | null;
  downloadedBytes: number;
  totalBytes: number | null;
  sha256Verified: boolean;
  stagedPath: string | null;
  error: string | null;
};

export function updaterGetState(): Promise<UpdaterSnapshot> {
  return invokeIpc<UpdaterSnapshot>("updater_get_state");
}

export function updaterCheck(autoDownload: boolean): Promise<UpdaterSnapshot> {
  return invokeIpc<UpdaterSnapshot>("updater_check", { autoDownload });
}

export function updaterDownload(): Promise<UpdaterSnapshot> {
  return invokeIpc<UpdaterSnapshot>("updater_download");
}

export function updaterCancelDownload(): Promise<void> {
  return invokeIpc<void>("updater_cancel_download");
}

export function updaterInstallAndRestart(): Promise<void> {
  return invokeIpc<void>("updater_install_and_restart");
}
