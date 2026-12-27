import {
  Channel,
  convertFileSrc,
  invoke,
  isTauri as isRawTauri,
  type InvokeArgs,
  type InvokeOptions,
} from "@tauri-apps/api/core";

const DESKTOP_WEBVIEW_LABELS = new Set([
  "main",
  "settings",
  "agent-settings",
  "agent-usage",
  "bot-workspace",
  "bot-float",
  "bot-overlay",
]);

export function isTrustedTauriWebview(): boolean {
  if (
    typeof document !== "undefined" &&
    document.documentElement?.dataset?.codevShell === "remote"
  ) {
    return false;
  }
  if (typeof window !== "undefined") {
    const label = (
      window as unknown as {
        __TAURI_INTERNALS__?: {
          metadata?: { currentWebview?: { label?: string } };
        };
      }
    ).__TAURI_INTERNALS__?.metadata?.currentWebview?.label;
    if (typeof label === "string" && !DESKTOP_WEBVIEW_LABELS.has(label)) {
      return false;
    }
  }
  return true;
}

export function isTauri(): boolean {
  return isRawTauri() && isTrustedTauriWebview();
}

export { Channel, convertFileSrc };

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
