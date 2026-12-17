import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { dirty, isMarkdown, tabLabel } from "./remoteTabs";
import type { useRemoteTabs } from "./useRemoteTabs";

export function RemoteFileTabs({
  files,
}: {
  files: ReturnType<typeof useRemoteTabs>;
}) {
  const { current, tabs, open, close, patch, load, save } = files;
  const active = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (current?.id != null)
      active.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [current?.id]);

  if (!current)
    return <span className="text-xs text-muted-foreground">未选择文件</span>;
  return (
    <>
      <nav
        aria-label="打开的文件"
        className="reader-scrollbar flex h-full min-w-0 flex-1 items-stretch overflow-x-auto"
      >
        {tabs.map((tab) => {
          const selected = current.id === tab.id;
          const label = tabLabel(tab.path, tabs);
          return (
            <div
              key={tab.id}
              className={`flex max-w-48 shrink-0 items-center border-b-2 pl-2 ${selected ? "border-primary bg-background text-foreground" : "border-transparent text-muted-foreground hover:bg-accent/50"}`}
            >
              <button
                type="button"
                ref={selected ? active : null}
                title={tab.path}
                aria-current={selected ? "page" : undefined}
                className="h-full min-w-0 truncate text-left text-xs"
                onClick={() => open(tab.path)}
              >
                {dirty(tab) && (
                  <span
                    className="mr-1 text-primary"
                    role="img"
                    aria-label="未保存"
                  >
                    ●
                  </span>
                )}
                {label}
              </button>
              <button
                type="button"
                disabled={tab.saving}
                aria-label={`关闭 ${label}`}
                className="mx-0.5 size-7 shrink-0 rounded text-base text-muted-foreground hover:bg-accent hover:text-foreground"
                onClick={() => close(tab)}
              >
                ×
              </button>
            </div>
          );
        })}
      </nav>
      {current.kind === "text" && (
        <div className="flex shrink-0 items-center gap-1">
          {isMarkdown(current.path) && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => patch(current.id, { preview: !current.preview })}
            >
              {current.preview ? "原文" : "预览"}
            </Button>
          )}
          <Button
            size="xs"
            variant="ghost"
            title="重新加载"
            aria-label="重新加载"
            disabled={current.saving}
            onClick={() => void load(current, true)}
          >
            ↻
          </Button>
          <Button
            size="xs"
            disabled={!dirty(current) || current.saving}
            onClick={() => void save(current)}
          >
            {current.saving ? "保存中…" : "保存"}
          </Button>
        </div>
      )}
    </>
  );
}
