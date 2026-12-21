import { useState } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import Globe02Icon from "@hugeicons/core-free-icons/Globe02Icon";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { isTauri } from "@/shared/ipc";
import { browserControl, pickBrowserElement, useBrowserView } from "@/shared/browser-view";
import type { BrowserGrant, BrowserTask } from "@/shared/host-rpc";
import { useAgentStore } from "./store";
import { isBusy } from "./types";
import { BrowserActivity } from "./BrowserActivity";

const supported = () => isTauri() && navigator.userAgent.includes("Windows");

export function useThreadBrowser(id: string) {
  return useBrowserView(s => s.tasks.find(task => task.sessionId === id));
}

/**
 * Resolve the effective BrowserGrant right before sending a prompt:
 * if user enabled browser access without pinning a specific tab, automatically pick
 * the currently viewed free web tab (or the first free web tab); otherwise let Agent open one.
 */
export function resolveBrowserGrantForSend(
  grant?: BrowserGrant,
  existingTask?: BrowserTask,
): BrowserGrant | undefined {
  if (!useAgentStore.getState().browserEnabled) return undefined;
  // Also auto-attach a free open web tab when the existing browser task has no working tab yet.
  if (!grant && (!existingTask || existingTask.workingTab != null || existingTask.tabs.length > 0)) {
    return undefined;
  }
  const { pages, tasks, viewed } = useBrowserView.getState();
  const isOccupied = (tabId: number) => tasks.some(t => t.tabs.some(p => p.id === tabId));
  if (grant?.tabId != null) {
    const pinned = pages.find(p => p.id === grant.tabId);
    if (pinned && !isOccupied(pinned.id)) return { tabId: pinned.id, url: pinned.url };
  }
  const activePage = viewed != null ? pages.find(p => p.id === viewed && !isOccupied(p.id)) : undefined;
  const fallbackPage = activePage ?? pages.find(p => !isOccupied(p.id));
  if (fallbackPage) return { tabId: fallbackPage.id, url: fallbackPage.url };
  return grant ? { tabId: null, url: null } : undefined;
}

export function BrowserGrantButton({ sessionId, grant, task, disabled }: {
  sessionId: string; grant?: BrowserGrant; task?: BrowserTask; disabled: boolean;
}) {
  const enabled = useAgentStore(s => s.browserEnabled);
  if (!enabled || !supported()) return null;
  const active = Boolean(task || grant);
  const toggle = () => {
    if (task) {
      void browserControl(task.id, "end").catch(useAgentStore.getState().report);
      useAgentStore.getState().setDraft(sessionId, { browser: undefined });
      return;
    }
    if (grant) {
      useAgentStore.getState().setDraft(sessionId, { browser: undefined });
      return;
    }
    useAgentStore.getState().setDraft(sessionId, { browser: { tabId: null, url: null } });
  };
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant={active ? "secondary" : "ghost"}
          size="icon-sm"
          aria-label="浏览器接入"
          aria-pressed={active}
          className={active ? "text-teal-500" : undefined}
          disabled={disabled && !active}
          onClick={toggle}
        >
          <HugeiconsIcon icon={Globe02Icon} size={15} />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" className="block max-w-60 text-left">
        {active ? "已开启浏览器接入（点击关闭）" : "开启浏览器接入"}
      </TooltipContent>
    </Tooltip>
  );
}

export function BrowserNotice({ task }: {
  sessionId: string; grant?: BrowserGrant; task?: BrowserTask;
}) {
  if (!task) return null;
  return <div className="mx-2 mb-1 rounded-md bg-accent/60 px-2 py-1 text-xs">
    <BrowserActivity task={task} />
  </div>;
}

function PickElementButton({ tabId, sessionId }: { tabId: number; sessionId: string }) {
  const [pending, setPending] = useState(false);
  const pick = async () => {
    setPending(true);
    try {
      const text = await pickBrowserElement(tabId);
      const store = useAgentStore.getState();
      if (!text || store.selected !== sessionId || !store.views[sessionId] || store.views[sessionId].readOnly) return;
      const draft = store.drafts[sessionId]?.text ?? "";
      const untrusted = text.split(/\r?\n/).map(line => `> ${line}`).join("\n");
      store.setDraft(sessionId, { text: `${draft}${draft ? "\n" : ""}${untrusted}\n` });
    } catch (error) { useAgentStore.getState().report(error); }
    finally { setPending(false); }
  };
  return <Button type="button" variant="outline" size="sm" className="h-7 shrink-0 px-1.5 text-xs" disabled={pending}
    title="选择网页元素，添加到草稿" onClick={() => void pick()}>
    {pending ? "选择元素 · Esc 取消" : "指给 Agent"}
  </Button>;
}

export function WebAgentControl({ tabId, url }: { tabId: number; url: string }) {
  const task = useBrowserView(s => s.tasks.find(t => t.tabs.some(page => page.id === tabId)));
  const session = useAgentStore(s => s.selected ? s.views[s.selected] : null);
  const selected = useAgentStore(s => s.selected ? s.drafts[s.selected]?.browser?.tabId === tabId : false);
  const enabled = useAgentStore(s => s.browserEnabled);
  if (!enabled || !supported()) return null;
  const canAttach = session && !session.readOnly;
  return <>
    {canAttach && (!task?.running || task.paused) && <PickElementButton key={session.id} tabId={tabId} sessionId={session.id} />}
    {task && task.workingTab !== tabId && (
      <Button type="button" variant="ghost" size="sm" className="h-6 shrink-0 px-1.5 text-xs"
        onClick={() => void browserControl(task.id, { target: tabId }).catch(useAgentStore.getState().report)}>
        指定此页
      </Button>
    )}
    {!task && canAttach &&
      <Button type="button" variant={selected ? "secondary" : "ghost"} size="sm"
        className="h-7 shrink-0 gap-1 px-2 text-xs" aria-pressed={selected} disabled={isBusy(session)}
        title={`指定此网页给「${session.title}」`}
        onClick={() => useAgentStore.getState().setDraft(session.id, { browser: selected ? undefined : { tabId, url } })}>
        <HugeiconsIcon icon={Globe02Icon} size={14} />{selected ? "已指定此页" : "交给 Agent"}
      </Button>}
  </>;
}
