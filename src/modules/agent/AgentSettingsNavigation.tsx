import { cn } from "@/lib/utils";
import {
  SettingSegmentedControl,
  SettingsSidebarNav,
  type SettingsSidebarNavSection,
} from "@/shared/ui-primitives";
import BotIcon from "@hugeicons/core-free-icons/BotIcon";
import Clock01Icon from "@hugeicons/core-free-icons/Clock01Icon";
import Globe02Icon from "@hugeicons/core-free-icons/Globe02Icon";
import SparklesIcon from "@hugeicons/core-free-icons/SparklesIcon";
import VolumeHighIcon from "@hugeicons/core-free-icons/VolumeHighIcon";
import Wifi01Icon from "@hugeicons/core-free-icons/Wifi01Icon";
import WorkflowSquare01Icon from "@hugeicons/core-free-icons/WorkflowSquare01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { useMemo, type HTMLAttributes } from "react";
import { type Diagnosis, verdictMeta } from "./AgentSettingsPanels";
import { HarnessIcon } from "./HarnessIcon";

export const HARNESS_PANELS = [
  { id: "pi", label: "Pi" },
  { id: "pi-rust", label: "Pi Rust" },
  { id: "acp:codex", label: "Codex" },
  { id: "acp:antigravity", label: "Antigravity" },
] as const;

export const CAPABILITY_PANELS = [
  { id: "bot", label: "Bot 管家", icon: BotIcon },
  { id: "orchestration", label: "智能体编排", icon: WorkflowSquare01Icon },
  { id: "cron", label: "定时任务", icon: Clock01Icon },
  { id: "skills", label: "内置技能", icon: SparklesIcon },
] as const;

export const WORKSPACE_PANELS = [
  { id: "voice", label: "语音", icon: VolumeHighIcon },
  { id: "remote", label: "远程连接", icon: Wifi01Icon },
  { id: "general", label: "环境感知（+Web）", icon: Globe02Icon },
] as const;

export const EVOLUTION_PANELS = [
  ...CAPABILITY_PANELS,
  ...WORKSPACE_PANELS,
] as const;

export type AgentSettingsPanelId =
  | (typeof HARNESS_PANELS)[number]["id"]
  | (typeof EVOLUTION_PANELS)[number]["id"];

export function AgentSettingsNavigation({
  panel,
  diagnoses,
  remoteEnabled,
  voiceEnabled = false,
  onSelect,
}: {
  panel: string;
  diagnoses: Record<string, Diagnosis>;
  remoteEnabled: boolean;
  voiceEnabled?: boolean;
  onSelect: (id: AgentSettingsPanelId) => void;
}) {
  const sections = useMemo<SettingsSidebarNavSection[]>(
    () => [
      {
        label: "智能体",
        items: HARNESS_PANELS.map(({ id, label }) => ({
          id,
          label,
          icon: <HarnessIcon harnessId={id} size={15} />,
          trailing: diagnoses[id] ? (
            <span
              aria-hidden="true"
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                verdictMeta(diagnoses[id]).dot,
              )}
            />
          ) : undefined,
        })),
      },
      {
        label: "智能体增强",
        items: CAPABILITY_PANELS.map(({ id, label, icon }) => ({
          id,
          label,
          icon: <HugeiconsIcon icon={icon} size={15} />,
        })),
      },
      {
        label: "智能体连接",
        items: WORKSPACE_PANELS.map(({ id, label, icon }) => ({
          id,
          label,
          icon: <HugeiconsIcon icon={icon} size={15} />,
          trailing:
            id === "remote" && remoteEnabled ? (
              <span
                title="远程连接已开启"
                className="size-1.5 shrink-0 rounded-full bg-emerald-500"
              />
            ) : id === "voice" && voiceEnabled ? (
              <span
                title="语音已启用"
                className="size-1.5 shrink-0 rounded-full bg-emerald-500"
              />
            ) : undefined,
        })),
      },
    ],
    [diagnoses, remoteEnabled, voiceEnabled],
  );

  return (
    <SettingsSidebarNav
      title="Agent 设置"
      ariaLabel="Agent 设置导航"
      sections={sections}
      activeId={panel}
      onSelect={(id) => onSelect(id as AgentSettingsPanelId)}
      className="agent-settings-nav reader-scrollbar"
      headerProps={
        { "data-dialog-drag-handle": "" } as HTMLAttributes<HTMLDivElement>
      }
    />
  );
}

export function AgentSettingsTabs<T extends string>({
  title,
  tabs,
  value,
  onSelect,
}: {
  title: string;
  tabs: ReadonlyArray<readonly [T, string]>;
  value: T;
  onSelect: (id: T) => void;
}) {
  return (
    <SettingSegmentedControl
      role="tablist"
      ariaLabel={title}
      value={value}
      onChange={onSelect}
      options={tabs.map(([id, label]) => ({ value: id, label }))}
    />
  );
}
