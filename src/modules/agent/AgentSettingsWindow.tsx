import {
  focusSessionInMainFromBot,
  isTauri,
  openAgentSettingsWindow,
  openFileInMainFromBot,
} from "@/shared/ipc";
import { AgentAuxiliaryWindowShell } from "./AgentAuxiliaryWindowShell";
import { AgentSettings } from "./AgentSettings";
import {
  EVOLUTION_PANELS,
  HARNESS_PANELS,
  type AgentSettingsPanelId,
} from "./AgentSettingsNavigation";
import { BotWorkspaceView } from "./bot/BotWorkspaceView";
import { UsageDialog } from "./UsageDialog";

const VALID_PANELS = new Set<string>([
  ...HARNESS_PANELS.map((p) => p.id),
  ...EVOLUTION_PANELS.map((p) => p.id),
]);

function normalizePanel(raw: string | null | undefined): AgentSettingsPanelId {
  if (raw && VALID_PANELS.has(raw)) {
    return raw as AgentSettingsPanelId;
  }
  return "pi";
}

export function AgentSettingsWindow({
  initialPanel,
}: {
  initialPanel?: string | null;
}) {
  return (
    <AgentAuxiliaryWindowShell>
      {({ onClose }) => (
        <AgentSettings
          open
          mode="window"
          initialPanel={normalizePanel(initialPanel)}
          onClose={onClose}
        />
      )}
    </AgentAuxiliaryWindowShell>
  );
}

export function AgentUsageWindow() {
  return (
    <AgentAuxiliaryWindowShell>
      {({ onClose }) => <UsageDialog open mode="window" onClose={onClose} />}
    </AgentAuxiliaryWindowShell>
  );
}

export function BotWorkspaceWindow() {
  return (
    <AgentAuxiliaryWindowShell>
      {({ onClose }) => (
        <BotWorkspaceView
          mode="window"
          onClose={onClose}
          onOpenSettings={() => {
            if (isTauri()) {
              void openAgentSettingsWindow("bot").catch((err) => {
                console.warn("[bot-workspace] openAgentSettingsWindow failed:", err);
              });
            }
          }}
          onOpenFile={(path) => {
            if (isTauri()) {
              void openFileInMainFromBot(path).catch((err) => {
                console.warn("[bot-workspace] openFileInMainFromBot failed:", err);
              });
            }
          }}
          onJumpToSession={(sessionId) => {
            if (isTauri()) {
              void focusSessionInMainFromBot(sessionId).catch((err) => {
                console.warn("[bot-workspace] focusSessionInMainFromBot failed:", err);
              });
            }
          }}
        />
      )}
    </AgentAuxiliaryWindowShell>
  );
}
