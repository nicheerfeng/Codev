import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";
import {
  isAgentReminderEnabled,
  setAgentReminderPreference,
} from "./reminders/preferences";
import { isDesktopWindowFocused } from "./reminders/visibility";

let permissionAsked = false;

export function agentNotifyEnabled(): boolean {
  return isAgentReminderEnabled("notify");
}

export function setAgentNotifyEnabled(enabled: boolean): void {
  setAgentReminderPreference("notify", enabled);
}

async function ensurePermission(): Promise<boolean> {
  try {
    if (await isPermissionGranted()) return true;
    if (permissionAsked) return false;
    permissionAsked = true;
    return (await requestPermission()) === "granted";
  } catch {
    return false;
  }
}

async function windowIsForeground(): Promise<boolean> {
  try {
    const win = getCurrentWindow();
    const [visible, focused, minimized] = await Promise.all([
      win.isVisible(),
      win.isFocused(),
      win.isMinimized(),
    ]);
    return visible && focused && !minimized && !document.hidden;
  } catch {
    return isDesktopWindowFocused();
  }
}

export async function notifyAgentTurnFinished(input: {
  sessionTitle: string;
  workspaceTitle?: string;
  failed?: boolean;
  kind?: "finished" | "failed" | "waiting";
  preview?: string;
  mobile?: boolean;
}): Promise<void> {
  if (!agentNotifyEnabled()) return;
  const kind = input.kind ?? (input.failed ? "failed" : "finished");
  const project = input.workspaceTitle || "Agent 工作区";
  const title =
    kind === "failed"
      ? `${project} · 执行失败`
      : kind === "waiting"
        ? `${project} · 等待确认`
        : `${project} · 回复完成`;
  const detail = [input.sessionTitle, input.preview]
    .filter(Boolean)
    .join(" — ")
    .slice(0, 140);
  if (input.mobile) {
    if (
      typeof Notification !== "undefined" &&
      Notification.permission === "granted" &&
      typeof document !== "undefined" &&
      document.hidden
    ) {
      try {
        new Notification(title, { body: detail || title, icon: "/logo.png" });
      } catch {
        /* optional web notification */
      }
    }
    return;
  }
  if (await windowIsForeground()) return;
  if (!(await ensurePermission())) return;
  try {
    sendNotification({ title, body: detail || title });
  } catch {
    /* optional notification */
  }
}
