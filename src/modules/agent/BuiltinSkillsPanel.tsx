import { Button } from "@/components/ui/button";
import { agentClient, HOST_OPS, type BuiltinSkillInfo } from "@/shared/host-rpc";
import { useEffect, useState } from "react";
import { toast } from "sonner";

function statusMeta(status: string): { label: string; cls: string } {
  switch (status) {
    case "enabled":
      return {
        label: "已开启",
        cls: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
      };
    case "on_demand":
      return {
        label: "按需可用",
        cls: "bg-sky-500/15 text-sky-600 dark:text-sky-400",
      };
    default:
      return {
        label: "已关闭",
        cls: "bg-muted text-muted-foreground",
      };
  }
}

export function BuiltinSkillsPanel({
  onJumpTab,
}: {
  onJumpTab: (tab: "browser" | "orchestration") => void;
}) {
  const [skills, setSkills] = useState<BuiltinSkillInfo[]>([]);
  const [selectedId, setSelectedId] = useState<string>("codev-agent");
  const [error, setError] = useState<string>("");

  useEffect(() => {
    let active = true;
    void agentClient
      .request<BuiltinSkillInfo[]>(HOST_OPS.hostBuiltinSkillsList, {})
      .then((list) => {
        if (!active) return;
        setSkills(list);
        setSelectedId((prev) =>
          list.some((s) => s.id === prev) ? prev : (list[0]?.id ?? ""),
        );
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      active = false;
    };
  }, []);

  const current = skills.find((s) => s.id === selectedId) ?? skills[0];

  return (
    <section className="space-y-4">
      <p className="text-xs leading-relaxed text-muted-foreground">
        以下 3 把内置技能均由 <code>codev-host</code> 单源内嵌并按需物化至本地技能目录，只读预览直接读取宿主当前版本。
      </p>
      {error && (
        <div
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
        >
          {error}
        </div>
      )}
      <div className="grid gap-2.5 sm:grid-cols-3">
        {skills.map((skill) => {
          const meta = statusMeta(skill.status);
          const active = skill.id === current?.id;
          return (
            <button
              key={skill.id}
              type="button"
              className={`flex flex-col gap-1.5 rounded-lg border p-3 text-left transition-colors ${
                active
                  ? "border-primary/50 bg-accent/60"
                  : "border-border/70 bg-muted/20 hover:bg-accent/40"
              }`}
              onClick={() => setSelectedId(skill.id)}
            >
              <div className="flex items-center gap-2">
                <span className="truncate text-xs font-medium text-foreground">
                  {skill.name}
                </span>
                <span
                  className={`ml-auto shrink-0 rounded px-1.5 py-0.5 text-[10px] ${meta.cls}`}
                >
                  {meta.label}
                </span>
              </div>
              <code className="text-[10px] text-muted-foreground">
                {skill.cliCommand}
              </code>
              <p className="line-clamp-2 text-[11px] leading-snug text-muted-foreground">
                {skill.summary}
              </p>
            </button>
          );
        })}
      </div>

      {current && (
        <div className="space-y-2 rounded-lg border border-border/70 bg-muted/20 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-foreground">
              {current.name}（<code>{current.id}</code>）
            </span>
            <div className="ml-auto flex items-center gap-1.5">
              <Button
                type="button"
                size="xs"
                variant="outline"
                className="h-6 px-2 text-[11px]"
                onClick={() => {
                  void navigator.clipboard
                    .writeText(current.path)
                    .then(() => toast.success("已复制技能文件路径"))
                    .catch(() => toast.error("复制失败"));
                }}
              >
                复制路径
              </Button>
              {current.settingsTab && (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  className="h-6 px-2 text-[11px]"
                  onClick={() => {
                    if (
                      current.settingsTab === "browser" ||
                      current.settingsTab === "orchestration"
                    ) {
                      onJumpTab(current.settingsTab);
                    }
                  }}
                >
                  前往配置
                </Button>
              )}
            </div>
          </div>
          <p className="break-all font-mono text-[10px] text-muted-foreground">
            {current.path}
          </p>
          <pre className="reader-scrollbar max-h-80 overflow-y-auto whitespace-pre-wrap break-words rounded border border-border/60 bg-background/60 p-3 font-mono text-[11px] leading-relaxed text-foreground/90">
            {current.content}
          </pre>
        </div>
      )}
    </section>
  );
}
