import { Button } from "@/components/ui/button";
import { browserControl, browserTabAction } from "@/shared/browser-view";
import type { BrowserControl, BrowserTask } from "@/shared/host-rpc";
import { webTabTitle } from "@/shared/web-url";
import { useAgentStore } from "./store";

function control(task: BrowserTask, command: BrowserControl) {
  void browserControl(task.id, command).catch(useAgentStore.getState().report);
}
const small = "h-6 shrink-0 px-1.5 text-xs";

function TaskControls({ task }: { task: BrowserTask }) {
  return <div className="flex min-w-0 flex-wrap items-center gap-1 text-xs">
    <span className={`size-1.5 shrink-0 rounded-full ${task.paused ? "bg-amber-500" : task.actionId ? "bg-teal-500" : "bg-muted-foreground"}`} />
    <span role="status" className="max-w-44 truncate" title={task.activity}>
      {task.agent.replace(/^acp:/, "")} · {task.activity}
    </span>
    <Button type="button" variant="outline" size="sm" className={small}
      onClick={() => control(task, task.paused ? "resume" : "pause")}>
      {!task.paused ? "我来操作" : task.running ? "继续任务" : "交还网页"}
    </Button>
    <Button type="button" variant="outline" size="sm" className={small} title="关闭浏览器接入，保留网页"
      onClick={() => control(task, "end")}>结束</Button>
  </div>;
}

export function BrowserActivity({ task }: { task: BrowserTask }) {
  const { handoff, workingTab } = task;
  const page = task.tabs.find(p => p.id === workingTab);
  return <>
    <div className="flex flex-wrap items-center justify-between gap-1">
      {page ? (
        <button
          type="button"
          className="min-w-0 max-w-56 truncate rounded px-1 text-left text-muted-foreground hover:bg-background hover:underline"
          title={`查看工作页 · ${page.url}`}
          onClick={() => browserTabAction(page.id)}
        >
          🌐 {page.title || webTabTitle(page.url)}
        </button>
      ) : (
        <span className="px-1 text-muted-foreground">🌐 浏览器已接入</span>
      )}
      <TaskControls task={task} />
    </div>
    {handoff && <div role="status" className="mt-1 rounded border border-amber-500/50 p-2">
      <p className="break-words">{handoff}</p>
      {!task.running && <p className="text-muted-foreground">交还后发送下一条消息继续。</p>}
    </div>}
  </>;
}
