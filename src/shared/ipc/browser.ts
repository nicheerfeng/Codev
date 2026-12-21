import { invokeIpc } from "./core";

export function browserTasks<T = unknown>() {
  return invokeIpc<T>("browser_tasks");
}

export function browserControl(id: string, command: unknown) {
  return invokeIpc<void>("browser_control", { id, command });
}

export function browserExcerpt(tabId: number, mode: "pick" = "pick") {
  return invokeIpc<string>("browser_excerpt", { tabId, mode });
}

export function browserTabReady(request: string, tabId: number) {
  return invokeIpc<void>("browser_tab_ready", { request, tabId });
}
