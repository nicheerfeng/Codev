import { isTauri, openExternalUrl } from "@/shared/ipc";

export interface PlatformCapabilities {
  readonly isDesktopShell: boolean;
  readonly isSecureContext: boolean;
  readonly supportsNativeFileDialog: boolean;
  readonly supportsChildWebview: boolean;
  readonly supportsNativeDragDrop: boolean;
  readonly supportsClipboardWrite: boolean;
  openExternalUrl(url: string): Promise<void>;
}

export function getPlatformCapabilities(): PlatformCapabilities {
  const desktop = isTauri();
  const secure =
    desktop ||
    (typeof window !== "undefined" &&
      (window.isSecureContext ||
        window.location.hostname === "localhost" ||
        window.location.hostname === "127.0.0.1"));
  return {
    isDesktopShell: desktop,
    isSecureContext: secure,
    supportsNativeFileDialog: desktop,
    supportsChildWebview: desktop,
    supportsNativeDragDrop: desktop,
    supportsClipboardWrite:
      secure && typeof navigator !== "undefined" && Boolean(navigator.clipboard),
    openExternalUrl,
  };
}

/**
 * Splits state persistence clearly into Host-Authoritative vs Device-Local scopes
 * so viewport sizing, active tabs, and split ratios on a phone never overwrite desktop layout.
 */
export type StateOwnership = "host-authoritative" | "device-local";

export const STATE_OWNERSHIP_MAP = {
  workspaces: "host-authoritative",
  workspaceOrganization: "host-authoritative",
  agentSessions: "host-authoritative",
  ptySessions: "host-authoritative",
  vcsSnapshots: "host-authoritative",
  forgeInboxes: "host-authoritative",
  notepad: "host-authoritative",
  viewportLayout: "device-local",
  activeTabs: "device-local",
  fontSize: "device-local",
  sidebarCollapsed: "device-local",
} as const satisfies Record<string, StateOwnership>;
