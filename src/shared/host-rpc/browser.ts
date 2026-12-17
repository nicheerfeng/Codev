import { listen } from "@tauri-apps/api/event";
import type { BrowserControl, BrowserTask, BrowserOpen } from "./generated/contracts";
import { invokeIpc } from "@/shared/ipc";

export const browserTasks = () => invokeIpc<BrowserTask[]>("browser_tasks");
export const browserControl = (id: string, command: BrowserControl) =>
  invokeIpc<void>("browser_control", { id, command });
export const browserFocus = (tabId: number) => invokeIpc<void>("browser_focus", { tabId });

const local = "codev:browser-tab-action";
export function browserTabAction(tabId: number, close: boolean) {
  window.dispatchEvent(new CustomEvent(local, { detail: { tabId, close } }));
}
export function onBrowserTabAction(handler: (id: number, close: boolean) => void) {
  const listener = (e: Event) => {
    const { tabId, close } = (e as CustomEvent<{ tabId: number; close: boolean }>).detail;
    handler(tabId, close);
  };
  window.addEventListener(local, listener);
  return () => window.removeEventListener(local, listener);
}

export const listenBrowserTasks = (receive: (tasks: BrowserTask[]) => void) =>
  listen<BrowserTask[]>("codev:browser-tasks", ({ payload }) => receive(payload));
export const listenBrowserOpen = (open: (request: BrowserOpen) => number | null | undefined) =>
  listen<BrowserOpen>("codev:browser-open", ({ payload }) => {
    const result = open(payload);
    if (result === undefined) return;
    const tabId = result ?? -1;
    void invokeIpc<void>("browser_tab_ready", { request: payload.request, tabId });
  });
