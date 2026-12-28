/**
 * Unified client-side storage layer with registered keys and safe JSON helpers.
 * Consolidates scattered `localStorage` access into a single typed façade so UI
 * preferences and caches stay predictable, testable, and safe under restricted contexts.
 */

export const STORAGE_KEYS = {
  agentSelected: "codev.agent.selected",
  agentSlots: "codev.agent.slots",
  agentDrafts: "codev.agent.drafts",
  agentWorkspaceOrder: "codev.agent.workspaceOrder",
  workspaceProjectOrganization: "codev.workspace.projectOrganization",
  agentSessionOrder: "codev.agent.sessionOrder",
  agentSessionManualOrder: "codev.agent.sessionManualOrder",
  agentProjectOrganization: "codev.agent.projectOrganization",
  agentBrowserEnabled: "codev.agent.browserEnabled",
  agentProjectColorSync: "codev.agent.projectColorSync",
  agentProjectHarnesses: "codev.agent.projectHarnesses",
  agentSidebarWidth: "codev.agent.sidebar.width",
  remoteLayout: "codev.remote.layout",
  agentWelcomeDismissed: "codev.agent.welcomeDismissed",
  agentNotify: "codev.agent.notify",
  agentSound: "codev.agent.sound",
  agentTaskbarBadge: "codev.agent.taskbarBadge",
  agentDeviceToken: "codev.agent.deviceToken",
  agentSkipAutoSso: "codev.agent.skipAutoSso",
  agentPromptHistoryPrefix: "codev.agent.prompts:",
  commandPaletteMru: "codev-palette-mru",
  themeFastMode: "codev-ui-theme-shadow",
  themeFastId: "codev-ui-theme-id-shadow",
  settingsFastBgKind: "codev-ui-bg-kind-shadow",
  settingsFastBgImageId: "codev-ui-bg-image-shadow",
  glassFastBackdropMode: "codev-ui-glass-mode-shadow",
  glassFastPresetId: "codev-ui-glass-preset-shadow",
  glassFastImageId: "codev-ui-glass-image-shadow",
  glassFastBlurPx: "codev-ui-glass-blur-shadow",
  glassFastDimOpacity: "codev-ui-glass-dim-shadow",
  webRecentUrls: "codev.web.recentUrls.v1",
  updaterDismissedVersion: "codev.updater.dismissedVersion",
  botUi: "codev.bot.ui.v1",
  botQueue: "codev.bot.pending.v1",
  botFanouts: "codev.bot.fanouts.v1",
  botSidebar: "codev.bot.sidebar.v1",
} as const;

export function readString(key: string, fallback = ""): string {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

export function readNullableString(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeString(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* ignore quota / restricted storage errors */
  }
}

export function removeKey(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    /* ignore restricted storage errors */
  }
}

export function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* ignore quota / restricted storage errors */
  }
}
