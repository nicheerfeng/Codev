import { invokeIpc } from "./core";

export function webProbeUrl<T>(url: string): Promise<T> {
  return invokeIpc<T>("web_probe_url", { url });
}

export type WebChildOverlay = {
  holes: { x: number; y: number; width: number; height: number; radius: number }[];
  modal: boolean;
  clipOnly?: boolean;
};

export function webChildSync(args: {
  tabId: number;
  url: string;
  bounds: { x: number; y: number; width: number; height: number } | null;
  visible: boolean;
  overlay?: WebChildOverlay;
}) {
  return invokeIpc<{ tabId: number; url: string; state: "started" | "finished" } | null>("web_child_sync", args);
}

export function webChildNavigate(tabId: number, url: string): Promise<void> {
  return invokeIpc<void>("web_child_navigate", { tabId, url });
}

export function webChildReload(tabId: number): Promise<void> {
  return invokeIpc<void>("web_child_reload", { tabId });
}

export function webChildHistory(
  tabId: number,
  direction: "back" | "forward",
): Promise<void> {
  return invokeIpc<void>("web_child_history", { tabId, direction });
}

export function webChildClose(tabId: number): Promise<void> {
  return invokeIpc<void>("web_child_close", { tabId });
}

export function webChildPrune(liveTabIds: number[]): Promise<void> {
  return invokeIpc<void>("web_child_prune", { liveTabIds });
}
