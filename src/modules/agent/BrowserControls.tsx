import { useEffect, useState } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import Globe02Icon from "@hugeicons/core-free-icons/Globe02Icon";
import { Button } from "@/components/ui/button";
import { isTauri } from "@/shared/ipc";
import { browserTabAction, browserControl, browserTasks, listenBrowserTasks } from "@/shared/host-rpc";
import type { BrowserControl, BrowserGrant, BrowserTask } from "@/shared/host-rpc";
import { webTabTitle } from "@/shared/web-url";
import { useAgentStore } from "./store";
import { isBusy } from "./types";

const supported = () => isTauri() && navigator.userAgent.includes("Windows");

function useBrowserTasks() {
  const [tasks, setTasks] = useState<BrowserTask[]>([]);
  useEffect(() => {
    if (!supported()) return;
    let active = true;
    let received = false;
    const listener = listenBrowserTasks((next) => {
      received = true;
      if (active) setTasks(next);
    });
    void listener.then(() => browserTasks()).then((next) => {
      if (active && !received) setTasks(next);
    }).catch(useAgentStore.getState().report);
    return () => {
      active = false;
      void listener.then((dispose) => dispose());
    };
  }, []);
  return tasks;
}

export function useThreadBrowser(id: string) {
  return useBrowserTasks().find((task) => task.sessionId === id);
}

function TaskControls({ task }: { task: BrowserTask }) {
  const control = (command: BrowserControl) =>
    void browserControl(task.id, command).catch(useAgentStore.getState().report);
  return (
    <div className="flex min-w-0 items-center gap-1 text-xs">
      <span className={task.paused ? "size-1.5 shrink-0 rounded-full bg-amber-500" : "size-1.5 shrink-0 rounded-full bg-teal-500"} />
      <span role="status" className="truncate" title={task.activity}>
        {task.agent.replace(/^acp:/, "")} · {task.activity}
      </span>
      <Button type="button" variant="ghost" size="sm" className="h-6 px-1.5 text-xs"
        title={task.paused ? "允许 Agent 继续操作" : "暂停 Agent，手动操作后可交还"}
        onClick={() => control(task.paused ? "resume" : "pause")}>
        {task.paused ? "交还" : "暂停"}
      </Button>
      <Button type="button" variant="outline" size="sm" className="h-6 px-1.5 text-xs"
        title="解除此线程的浏览器授权，保留网页" onClick={() => control("takeover")}>接管</Button>
    </div>
  );
}

export function BrowserGrantButton({ sessionId, grant, disabled }: {
  sessionId: string;
  grant?: BrowserGrant;
  disabled: boolean;
}) {
  if (!supported()) return null;
  return (
    <Button type="button" variant={grant ? "secondary" : "ghost"} size="icon-sm"
      aria-label="为此线程连接浏览器" aria-pressed={!!grant}
      title={grant ? "取消连接" : "允许此线程持续操作内嵌浏览器，直到你接管"}
      disabled={disabled && !grant}
      onClick={() => useAgentStore.getState().setDraft(sessionId, {
        browser: grant ? undefined : { tabId: null, url: null },
      })}>
      <HugeiconsIcon icon={Globe02Icon} size={15} strokeWidth={1.8} />
    </Button>
  );
}

export function BrowserNotice({ sessionId, grant, task }: {
  sessionId: string; grant?: BrowserGrant; task?: BrowserTask;
}) {
  const [expanded, setExpanded] = useState(false);
  if (!task && !grant) return null;
  return (
    <div className="mx-2 mb-1 rounded-md bg-accent/60 px-2 py-1 text-xs">
      {task && <>
        <div className="flex flex-wrap items-center justify-between gap-1">
          <button type="button" aria-expanded={expanded}
            className="flex h-6 items-center gap-1.5 rounded px-1 hover:bg-background/80"
            onClick={() => setExpanded(!expanded)}>
            <HugeiconsIcon icon={Globe02Icon} size={14} />
            浏览器 · {task.tabs.length} 个页面
            <span aria-hidden="true">{expanded ? "▴" : "▾"}</span>
          </button>
          <TaskControls task={task} />
        </div>
        {expanded && (
          <div className="my-1 border-t border-border/60 pt-1">
            {!task.tabs.length && <p className="p-1 text-muted-foreground">已连接。下次打开网址时会新建页面。</p>}
            {task.tabs.map((page) => (
              <div key={page.id} className="flex items-center gap-1 rounded px-1 hover:bg-background/70">
                <button type="button" className="flex min-w-0 flex-1 items-center gap-2 py-1 text-left"
                  title={page.url} aria-current={task.active === page.id ? "page" : undefined}
                  onClick={() => browserTabAction(page.id, false)}>
                  <span className={task.active === page.id ? "text-teal-500" : "text-muted-foreground"}>{task.active === page.id ? "●" : "○"}</span>
                  <span className="truncate">{page.title || webTabTitle(page.url)}</span>
                  <span className="ml-auto shrink-0 text-[10px] text-muted-foreground">
                    {page.loading ? "加载中" : page.owner === "user" ? "你共享的" : "Agent"}
                  </span>
                </button>
                <button type="button" className="size-6 rounded hover:bg-accent"
                  aria-label={"关闭页面 " + (page.title || page.url)} title="关闭页面"
                  onClick={() => browserTabAction(page.id, true)}>×</button>
              </div>
            ))}
          </div>
        )}
      </>}
      {grant && <div className="flex items-center gap-2 py-1">
        <HugeiconsIcon icon={Globe02Icon} size={14} />
        <span className="min-w-0 flex-1" title="发送后持续授权到接管或退出 Codev，浏览器共用登录状态">
          {grant.url ? "共享 " + webTabTitle(grant.url) : "连接浏览器"} · 持续至接管 · 共用登录状态
        </span>
        <button type="button" className="shrink-0 text-muted-foreground hover:text-foreground"
          onClick={() => useAgentStore.getState().setDraft(sessionId, { browser: undefined })}>取消</button>
      </div>}
    </div>
  );
}

export function WebAgentControl({ tabId, url }: { tabId: number; url: string }) {
  const task = useBrowserTasks().find((t) => t.tabs.some((page) => page.id === tabId));
  const session = useAgentStore((s) => s.selected ? s.views[s.selected] : null);
  const selected = useAgentStore((s) => s.selected ? s.drafts[s.selected]?.browser?.tabId === tabId : false);
  if (!supported()) return null;
  if (task) return <TaskControls task={task} />;
  if (!session || session.readOnly) return null;
  const busy = isBusy(session);
  return (
    <Button type="button" variant={selected ? "secondary" : "ghost"} size="sm"
      className="h-7 shrink-0 gap-1 px-2 text-xs" aria-pressed={selected}
      disabled={busy}
      title={busy ? "请等待本轮结束" : "附加到「" + session.title + "」，发送后持续授权至接管"}
      onClick={() => useAgentStore.getState().setDraft(session.id, {
        browser: selected ? undefined : { tabId, url },
      })}>
      <HugeiconsIcon icon={Globe02Icon} size={14} />
      {selected ? "已附加" : "交给 Agent"}
    </Button>
  );
}
