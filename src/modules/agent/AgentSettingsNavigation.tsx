import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import BotIcon from "@hugeicons/core-free-icons/BotIcon";
import Clock01Icon from "@hugeicons/core-free-icons/Clock01Icon";
import Globe02Icon from "@hugeicons/core-free-icons/Globe02Icon";
import Settings01Icon from "@hugeicons/core-free-icons/Settings01Icon";
import SparklesIcon from "@hugeicons/core-free-icons/SparklesIcon";
import Wifi01Icon from "@hugeicons/core-free-icons/Wifi01Icon";
import WorkflowSquare01Icon from "@hugeicons/core-free-icons/WorkflowSquare01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { type Diagnosis, verdictMeta } from "./AgentSettingsPanels";
import { HarnessIcon } from "./HarnessIcon";

export const HARNESS_PANELS = [
  { id: "pi", label: "Pi" },
  { id: "pi-rust", label: "Pi Rust" },
  { id: "acp:codex", label: "Codex" },
  { id: "acp:antigravity", label: "Antigravity" },
] as const;

export const EVOLUTION_PANELS = [
  { id: "general", label: "通用", icon: Settings01Icon },
  { id: "bot", label: "Bot 管家", icon: BotIcon },
  { id: "orchestration", label: "子代理编排", icon: WorkflowSquare01Icon },
  { id: "cron", label: "定时任务（cron）", icon: Clock01Icon },
  { id: "skills", label: "内置技能", icon: SparklesIcon },
  { id: "browser", label: "浏览器", icon: Globe02Icon },
  { id: "remote", label: "远程连接", icon: Wifi01Icon },
] as const;

export type AgentSettingsPanelId =
  | (typeof HARNESS_PANELS)[number]["id"]
  | (typeof EVOLUTION_PANELS)[number]["id"];

export function AgentSettingsNavigation({ panel, diagnoses, remoteEnabled, onSelect }: {
  panel: string;
  diagnoses: Record<string, Diagnosis>;
  remoteEnabled: boolean;
  onSelect: (id: AgentSettingsPanelId) => void;
}) {
  const itemProps = (id: AgentSettingsPanelId) => ({
    variant: panel === id ? "secondary" as const : "ghost" as const,
    className: cn(
      "w-full justify-start gap-2 px-2.5 text-xs",
      panel === id ? "font-medium text-foreground" : "text-muted-foreground",
    ),
    onClick: () => onSelect(id),
  });
  return (
    <nav className="agent-settings-nav reader-scrollbar" aria-label="Agent 设置导航">
      <div className="agent-settings-brand" data-dialog-drag-handle="">
        <h2>Agent 设置</h2>
      </div>
      <div className="agent-settings-nav-section">
        <span className="agent-settings-nav-label">代理</span>
        {HARNESS_PANELS.map(({ id, label }) => (
          <Button key={id} size="sm" {...itemProps(id)}>
            <HarnessIcon harnessId={id} size={15} />
            <span className="flex-1 truncate text-left">{label}</span>
            {diagnoses[id] && (
              <span aria-hidden="true" className={cn(
                "size-1.5 shrink-0 rounded-full", verdictMeta(diagnoses[id]).dot,
              )} />
            )}
          </Button>
        ))}
      </div>
      <div className="agent-settings-nav-section">
        <span className="agent-settings-nav-label">无限进化</span>
        {EVOLUTION_PANELS.map(({ id, label, icon }) => (
          <Button key={id} size="sm" {...itemProps(id)}>
            <HugeiconsIcon icon={icon} size={15} />
            <span className="flex-1 truncate text-left">{label}</span>
            {id === "remote" && remoteEnabled && (
              <span title="远程连接已开启" className="size-1.5 shrink-0 rounded-full bg-emerald-500" />
            )}
          </Button>
        ))}
      </div>
    </nav>
  );
}

export function AgentSettingsTabs<T extends string>({ title, tabs, value, onSelect }: {
  title: string;
  tabs: ReadonlyArray<readonly [T, string]>;
  value: T;
  onSelect: (id: T) => void;
}) {
  return (
    <div
      className="inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-border/75 bg-muted/40 p-0.5"
      role="tablist"
      aria-label={title}
    >
      {tabs.map(([id, label]) => (
        <Button
          key={id}
          role="tab"
          aria-selected={value === id}
          size="xs"
          variant={value === id ? "secondary" : "ghost"}
          className={cn("px-2.5 text-xs", value === id ? "font-medium shadow-xs" : "text-muted-foreground")}
          onClick={() => onSelect(id)}
        >
          {label}
        </Button>
      ))}
    </div>
  );
}
