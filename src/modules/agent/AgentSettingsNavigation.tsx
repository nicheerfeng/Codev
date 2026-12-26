import { cn } from "@/lib/utils";
import {
  SettingsNavItem,
  SettingsNavSection,
  SettingsSearch,
  type SettingsSearchItem,
} from "@/shared/ui-primitives";
import BotIcon from "@hugeicons/core-free-icons/BotIcon";
import Clock01Icon from "@hugeicons/core-free-icons/Clock01Icon";
import Globe02Icon from "@hugeicons/core-free-icons/Globe02Icon";
import Settings01Icon from "@hugeicons/core-free-icons/Settings01Icon";
import SparklesIcon from "@hugeicons/core-free-icons/SparklesIcon";
import VolumeHighIcon from "@hugeicons/core-free-icons/VolumeHighIcon";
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

export const AUTOMATION_PANELS = [
  { id: "general", label: "通用", icon: Settings01Icon },
  { id: "bot", label: "Bot 管家", icon: BotIcon },
  { id: "orchestration", label: "子代理编排", icon: WorkflowSquare01Icon },
  { id: "cron", label: "定时任务（cron）", icon: Clock01Icon },
  { id: "skills", label: "内置技能", icon: SparklesIcon },
  { id: "browser", label: "浏览器", icon: Globe02Icon },
] as const;

export const CONNECTION_PANELS = [
  { id: "remote", label: "远程连接", icon: Wifi01Icon },
  { id: "voice", label: "语音", icon: VolumeHighIcon },
] as const;

/** 兼容旧导出：所有非代理面板，按导航顺序排列。 */
export const EVOLUTION_PANELS = [
  ...AUTOMATION_PANELS,
  ...CONNECTION_PANELS,
] as const;

export type AgentSettingsPanelId =
  | (typeof HARNESS_PANELS)[number]["id"]
  | (typeof EVOLUTION_PANELS)[number]["id"];

export function AgentSettingsNavigation({
  panel,
  diagnoses,
  remoteEnabled,
  onSelect,
}: {
  panel: string;
  diagnoses: Record<string, Diagnosis>;
  remoteEnabled: boolean;
  onSelect: (id: AgentSettingsPanelId) => void;
}) {
  const searchItems: SettingsSearchItem[] = [
    ...HARNESS_PANELS.map((item) => ({
      id: item.id,
      label: item.label,
      group: "代理",
      keywords: "agent proxy 模型",
    })),
    ...EVOLUTION_PANELS.map((item) => ({
      id: item.id,
      label: item.label,
      group: "全局",
    })),
  ];

  return (
    <>
      <div className="settings-nav-brand" data-dialog-drag-handle="">
        <h2>Agent 设置</h2>
      </div>
      <SettingsSearch
        items={searchItems}
        onSelect={(id) => onSelect(id as AgentSettingsPanelId)}
        placeholder="搜索设置…"
      />
      <SettingsNavSection label="代理">
        {HARNESS_PANELS.map(({ id, label }) => {
          const diagnosis = diagnoses[id];
          return (
            <SettingsNavItem
              key={id}
              active={panel === id}
              label={label}
              icon={<HarnessIcon harnessId={id} size={15} />}
              trailing={
                diagnosis ? (
                  <span
                    aria-hidden="true"
                    className={cn(
                      "size-1.5 shrink-0 rounded-full",
                      verdictMeta(diagnosis).dot,
                    )}
                  />
                ) : undefined
              }
              onClick={() => onSelect(id)}
            />
          );
        })}
      </SettingsNavSection>
      <SettingsNavSection label="自动化与能力">
        {AUTOMATION_PANELS.map(({ id, label, icon }) => (
          <SettingsNavItem
            key={id}
            active={panel === id}
            label={label}
            icon={<HugeiconsIcon icon={icon} size={15} strokeWidth={1.75} />}
            onClick={() => onSelect(id)}
          />
        ))}
      </SettingsNavSection>
      <SettingsNavSection label="连接与设备">
        {CONNECTION_PANELS.map(({ id, label, icon }) => (
          <SettingsNavItem
            key={id}
            active={panel === id}
            label={label}
            icon={<HugeiconsIcon icon={icon} size={15} strokeWidth={1.75} />}
            trailing={
              id === "remote" && remoteEnabled ? (
                <span
                  title="远程连接已开启"
                  className="size-1.5 shrink-0 rounded-full bg-emerald-500"
                />
              ) : undefined
            }
            onClick={() => onSelect(id)}
          />
        ))}
      </SettingsNavSection>
    </>
  );
}

/** 轻量分段页签（代理页内 / 能力子分段）。 */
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
    <div className="settings-subnav" role="tablist" aria-label={title}>
      {tabs.map(([id, label]) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={value === id}
          className="settings-subnav-item"
          onClick={() => onSelect(id)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
