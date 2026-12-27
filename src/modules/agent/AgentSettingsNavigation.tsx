import { useT } from "@/lib/i18n";
import {
  SettingSegmentedControl,
  SettingStatusDot,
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
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useMemo, type HTMLAttributes, type PointerEvent as ReactPointerEvent } from "react";
import { isTauri } from "@/shared/ipc";
import { type Diagnosis, verdictMeta } from "./AgentSettingsPanels";
import { HarnessIcon } from "./HarnessIcon";

export const HARNESS_PANELS = [
  { id: "pi", label: "Pi" },
  { id: "pi-rust", label: "Pi Rust" },
  { id: "acp:codex", label: "Codex" },
  { id: "acp:antigravity", label: "Antigravity" },
] as const;

export const CAPABILITY_PANELS = [
  { id: "bot", label: "Bot Steward", icon: BotIcon },
  { id: "orchestration", label: "Agent Orchestration", icon: WorkflowSquare01Icon },
  { id: "cron", label: "Scheduled Tasks", icon: Clock01Icon },
  { id: "skills", label: "Built-in Skills", icon: SparklesIcon },
] as const;

export const WORKSPACE_PANELS = [
  { id: "voice", label: "Voice", icon: VolumeHighIcon },
  { id: "remote", label: "Remote Access", icon: Wifi01Icon },
  { id: "general", label: "Environment (+Web)", icon: Globe02Icon },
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
  windowMode = false,
  onSelect,
}: {
  panel: string;
  diagnoses: Record<string, Diagnosis>;
  remoteEnabled: boolean;
  voiceEnabled?: boolean;
  windowMode?: boolean;
  onSelect: (id: AgentSettingsPanelId) => void;
}) {
  const t = useT();
  const sections = useMemo<SettingsSidebarNavSection[]>(
    () => [
      {
        label: t("Agents"),
        items: HARNESS_PANELS.map(({ id, label }) => ({
          id,
          label,
          icon: <HarnessIcon harnessId={id} size={15} />,
          trailing: diagnoses[id] ? (
            <SettingStatusDot tone={verdictMeta(diagnoses[id], t).tone} />
          ) : undefined,
        })),
      },
      {
        label: t("Agent Enhancements"),
        items: CAPABILITY_PANELS.map(({ id, label, icon }) => ({
          id,
          label: t(label),
          icon: <HugeiconsIcon icon={icon} size={15} />,
        })),
      },
      {
        label: t("Agent Connections"),
        items: WORKSPACE_PANELS.map(({ id, label, icon }) => ({
          id,
          label: t(label),
          icon: <HugeiconsIcon icon={icon} size={15} />,
          trailing:
            id === "remote" && remoteEnabled ? (
              <SettingStatusDot
                tone="active"
                title={t("Remote access is enabled")}
              />
            ) : id === "voice" && voiceEnabled ? (
              <SettingStatusDot tone="active" title={t("Voice is enabled")} />
            ) : undefined,
        })),
      },
    ],
    [diagnoses, remoteEnabled, voiceEnabled, t],
  );

  const headerProps: HTMLAttributes<HTMLDivElement> = windowMode
    ? ({
        "data-tauri-drag-region": true,
        onPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => {
          if (e.button !== 0 || !isTauri()) return;
          void getCurrentWindow().startDragging().catch(() => {});
        },
      } as HTMLAttributes<HTMLDivElement>)
    : ({ "data-dialog-drag-handle": "" } as HTMLAttributes<HTMLDivElement>);

  return (
    <SettingsSidebarNav
      title={t("Agent Settings")}
      ariaLabel={t("Agent settings navigation")}
      sections={sections}
      activeId={panel}
      onSelect={(id) => onSelect(id as AgentSettingsPanelId)}
      className="agent-settings-nav reader-scrollbar"
      headerProps={headerProps}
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
