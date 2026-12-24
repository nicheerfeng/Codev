import { create } from "zustand";
import type {
  BrowserControl,
  BrowserOpen,
  BrowserTask,
} from "@/shared/host-rpc";
import {
  browserControl as ipcBrowserControl,
  browserExcerpt,
  browserTabReady,
  browserTasks, listenTauriEvent, TAURI_EVENTS } from "@/shared/ipc";

export const browserControl = (id: string, command: BrowserControl) =>
  ipcBrowserControl(id, command);

export const pickBrowserElement = (tabId: number) =>
  browserExcerpt(tabId, "pick");

type Page = { id: number; url: string; title: string };
type View = {
  tasks: BrowserTask[];
  pages: Page[];
  follow: string | null;
  viewed: number | null;
};

// Host projections are immutable. Only the viewing preference belongs to this store.
export const useBrowserView = create<View>(() => ({
  tasks: [],
  pages: [],
  follow: null,
  viewed: null,
}));

type TabAction = { tabId: number; close: boolean; reopen?: string };
const local = "codev:browser-tab-action";

export function browserTabAction(
  tabId: number,
  close = false,
  reopen?: string,
) {
  window.dispatchEvent(
    new CustomEvent<TabAction>(local, { detail: { tabId, close, reopen } }),
  );
}

export function onBrowserTabAction(
  handler: (id: number, close: boolean, reopen?: string) => void,
) {
  const listener = (e: Event) => {
    const { tabId, close, reopen } = (e as CustomEvent<TabAction>).detail;
    handler(tabId, close, reopen);
  };
  window.addEventListener(local, listener);
  return () => window.removeEventListener(local, listener);
}

export function followBrowser(task: BrowserTask | null) {
  useBrowserView.setState({ follow: task?.id ?? null });
  if (task?.workingTab != null) browserTabAction(task.workingTab);
}

export function updateBrowserView(pages: Page[], viewed: number | null) {
  const { tasks, follow, viewed: previous } = useBrowserView.getState();
  const target = tasks.find((t) => t.id === follow)?.workingTab;
  const left = previous !== viewed && viewed !== target;
  useBrowserView.setState({ pages, viewed, follow: left ? null : follow });
}

export function projectBrowserTasks(tasks: BrowserTask[]) {
  const { follow, tasks: previous } = useBrowserView.getState();
  const task = tasks.find((t) => t.id === follow);
  useBrowserView.setState({ tasks, follow: task?.id ?? null });
  if (
    task?.workingTab != null &&
    previous.find((t) => t.id === follow)?.workingTab !== task.workingTab
  ) {
    browserTabAction(task.workingTab);
  }
}

export function subscribeBrowserTasks() {
  let disposed = false;
  let received = false;
  const listener = listenTauriEvent<BrowserTask[]>(
    TAURI_EVENTS.browserTasks,
    ({ payload }) => {
      received = true;
      if (!disposed) projectBrowserTasks(payload);
    },
  );
  void listener
    .then(() => browserTasks<BrowserTask[]>())
    .then((tasks) => {
      if (!disposed && !received) projectBrowserTasks(tasks);
    })
    .catch(console.warn);
  return () => {
    disposed = true;
    void listener.then((off) => off());
  };
}

export const listenBrowserOpen = (
  open: (request: BrowserOpen) => number | null | undefined,
) =>
  listenTauriEvent<BrowserOpen>(TAURI_EVENTS.browserOpen, ({ payload }) => {
    const result = open(payload);
    if (result === undefined || !payload.request) return;
    const tabId = result ?? -1;
    void browserTabReady(payload.request, tabId);
  });
