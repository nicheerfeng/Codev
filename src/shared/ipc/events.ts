import {
  emit,
  emitTo,
  listen,
  type EventCallback,
  type Options,
  type UnlistenFn,
} from "@tauri-apps/api/event";

export type { EventCallback, Options, UnlistenFn };

/**
 * Canonical Tauri window/backend event names shared across the frontend.
 * All `@tauri-apps/api/event` calls outside `src/shared/ipc/` must go through this facade.
 */
export const TAURI_EVENTS = {
  openTarget: "codev:open-target",
  openFile: "codev:open-file",
  botOrbStatus: "codev:bot-orb-status",
  botUiSync: "codev:bot-ui-sync",
  botOverlayData: "codev:bot-overlay-data",
  botFloatAction: "codev:bot-float-action",
  botFloatMoved: "codev:bot-float-moved",
  botTrayToggle: "codev:bot-tray-toggle",
  openBotSettings: "codev:open-bot-settings",
  agentSettingsPanel: "codev:agent-settings-panel",
  glassLuminance: "codev:glass-luminance",
  botOpenFile: "codev:bot-open-file",
  botJumpSession: "codev:bot-jump-session",
  fsPropertiesProgress: "fs:properties-progress",
  fsTransferProgress: "fs:transfer-progress",
  themeEdit: "codev://theme-edit",
  updaterState: "codev://updater-state",
  updaterInstallRequest: "codev://request-update-install",
  voice: "codev://voice",
  mainWindowRestored: "codev:main-window-restored",
  webChildNavigated: "codev:web-child-navigated",
  webChildLoad: "codev:web-child-load",
  webFrameNavFailed: "codev:web-frame-nav-failed",
  browserTasks: "codev:browser-tasks",
  browserOpen: "codev:browser-open",
} as const;

export type TauriEventName = (typeof TAURI_EVENTS)[keyof typeof TAURI_EVENTS];

export function listenTauriEvent<T>(
  event: string,
  handler: EventCallback<T>,
  options?: Options,
): Promise<UnlistenFn> {
  return listen<T>(event, handler, options);
}

export function emitTauriEvent(event: string, payload?: unknown): Promise<void> {
  return emit(event, payload);
}

export function emitTauriEventTo(
  target: string,
  event: string,
  payload?: unknown,
): Promise<void> {
  return emitTo(target, event, payload);
}
