import { HugeiconsIcon } from "@hugeicons/react";
import FloppyDiskIcon from "@hugeicons/core-free-icons/FloppyDiskIcon";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useT } from "@/lib/i18n";
import type { Harness } from "@/shared/host-rpc";
import {
  SettingCard,
  SettingDisclosure,
  SettingNote,
  SettingRow,
  SettingSelect,
  SettingStatusDot,
  type SettingStatusTone,
} from "@/shared/ui-primitives";

import { HarnessRuntimeUpdateRow } from "./HarnessRuntimeUpdateRow";

export {
  type CreatedDeviceToken,
  type PairedDevices,
  type PairingInfo,
  type RemoteBindMode,
  type RemoteConfigPatch,
  RemoteSettingsPanel,
  type RemoteStatus,
} from "./RemoteSettingsPanel";

export type Diagnosis = {
  id: string;
  displayName: string;
  verdict: "ready" | "missing_binary" | "needs_config" | "needs_auth";
  installed: boolean;
  resolvedPath?: string | null;
  codexCliPath?: string | null;
  nodePath?: string | null;
  managedCodex?: boolean;
  managedCodexVersion?: string | null;
  codexBinary?: {
    path: string;
    version?: string | null;
    source: string;
    sourceLabel: string;
  } | null;
  hints: string[];
};

export type PolicyEntry = {
  read?: string;
  write?: string;
  permission?: string;
  allowOutsideWorkspace?: boolean;
};

export type PolicyMap = Record<string, PolicyEntry>;

export function verdictMeta(
  diagnosis?: Diagnosis,
  t: (text: string) => string = (text) => text,
): {
  label: string;
  tone: SettingStatusTone;
} {
  switch (diagnosis?.verdict) {
    case "ready":
      return {
        label: t("Executable located"),
        tone: "active",
      };
    case "needs_auth":
      return {
        label: t("No common credentials detected"),
        tone: "warning",
      };
    case "needs_config":
      return {
        label: t("models.json not detected"),
        tone: "warning",
      };
    case "missing_binary":
      return {
        label: t("Executable not found"),
        tone: "danger",
      };
    default:
      return {
        label: t("Checking status…"),
        tone: "muted",
      };
  }
}

export type HarnessDocumentConfig = {
  id: string;
  label: string;
  path?: string;
  value: string;
  savedValue?: string;
  disabled: boolean;
  onChange: (value: string) => void;
  onSave: () => void;
};

export function HarnessDocumentEditor({
  config,
}: {
  config: HarnessDocumentConfig;
}) {
  const t = useT();
  const dirty = !config.disabled && config.value !== (config.savedValue ?? "");
  return (
    <SettingCard>
      <SettingRow
        htmlFor={config.id}
        className="py-3.5"
        title={
          <span className="inline-flex items-center gap-1.5">
            <span>{config.label}</span>
            {dirty && (
              <SettingStatusDot
                tone="dirty"
                title={t("Unsaved")}
                ariaLabel={t("Unsaved")}
              />
            )}
          </span>
        }
        info={config.path}
        control={
          <Button
            size="icon-sm"
            variant="ghost"
            disabled={!dirty}
            title={t("Save")}
            aria-label={t("Save")}
            className={dirty ? "text-foreground" : "text-muted-foreground/60"}
            onClick={config.onSave}
          >
            <HugeiconsIcon icon={FloppyDiskIcon} size={14} />
          </Button>
        }
      >
        <Textarea
          id={config.id}
          disabled={config.disabled}
          value={config.value}
          placeholder={t(
            "Enter global appended system instructions (Markdown) for this agent…",
          )}
          className="reader-scrollbar h-[180px] resize-none overflow-y-auto bg-background/80 font-mono text-xs leading-relaxed"
          onChange={(event) => config.onChange(event.target.value)}
        />
      </SettingRow>
    </SettingCard>
  );
}

export function HarnessGeneralPanel({
  harness,
  diagnosis,
  policy,
  quickCreateEnabled,
  onToggleQuickCreate,
  docConfig,
  onSavePolicy,
  onRefresh,
}: {
  harness: Pick<Harness, "id" | "displayName" | "kind"> & {
    capabilities?: Partial<Harness["capabilities"]>;
  };
  diagnosis?: Diagnosis;
  policy?: PolicyEntry;
  quickCreateEnabled: boolean;
  onToggleQuickCreate: (enabled: boolean) => void;
  docConfig?: HarnessDocumentConfig;
  onSavePolicy: (harnessId: string, patch: PolicyEntry) => Promise<void>;
  onRefresh?: () => void | Promise<void>;
}) {
  const t = useT();
  const readMode = typeof policy?.read === "string" ? policy.read : "allow";
  const permissionMode = policy?.permission ?? "allow_all";
  const writeMode = policy?.write ?? "allow";
  const allowOutside = policy?.allowOutsideWorkspace ?? true;
  const permissionLabelMap: Record<string, string> = {
    ask: t("Ask before running"),
    allow_read: t("Auto-allow reads"),
    allow_all: t("Auto-allow all"),
    deny: t("Auto-deny"),
  };
  const writeLabelMap: Record<string, string> = {
    allow: t("Allow writes"),
    ask: t("Ask before writing"),
    deny: t("Deny writes"),
  };
  const permissionSummary = [
    permissionLabelMap[permissionMode] ?? permissionMode,
    allowOutside ? t("Cross-directory") : t("Workspace only"),
    writeLabelMap[writeMode] ?? writeMode,
  ].join(" · ");

  const runtimeInfoParts: string[] = [
    diagnosis?.resolvedPath ||
      (diagnosis ? t("Launcher not found") : t("Locating executable…")),
  ];
  if (
    harness.capabilities?.providerConfigMode === "codex" &&
    diagnosis?.codexBinary
  ) {
    const meta = [diagnosis.codexBinary.sourceLabel, diagnosis.codexBinary.version]
      .filter(Boolean)
      .join(" ");
    runtimeInfoParts.push(
      `${t("Active Codex kernel")}${meta ? `（${meta}）` : ""}：${diagnosis.codexBinary.path}`,
    );
  }
  if (
    harness.capabilities?.providerConfigMode === "codex" &&
    diagnosis?.codexCliPath &&
    diagnosis.codexCliPath !== diagnosis?.codexBinary?.path
  ) {
    runtimeInfoParts.push(`${t("Local global CLI")}：${diagnosis.codexCliPath}`);
  }
  const runtimeInfo = runtimeInfoParts.join("\n");

  return (
    <div className="space-y-4">
      <SettingCard>
        <SettingRow
          htmlFor={`agent-quick-create-${harness.id}`}
          title={t("Integrate into Agent projects")}
          control={
            <Switch
              id={`agent-quick-create-${harness.id}`}
              checked={quickCreateEnabled}
              onCheckedChange={onToggleQuickCreate}
            />
          }
        />
        <HarnessRuntimeUpdateRow
          harnessId={harness.id}
          info={runtimeInfo}
          onUpdated={onRefresh}
        />
      </SettingCard>

      {harness.kind === "acp" && (
        <SettingDisclosure
          title={t("Permission policy")}
          summary={permissionSummary}
        >
          <SettingRow
            title={t("Permission approval")}
            info={t("Tool, command, and cross-directory access policy")}
            control={
              <SettingSelect
                value={permissionMode}
                width="medium"
                ariaLabel={`${harness.displayName} ${t("Permission approval")}`}
                onValueChange={(value) =>
                  void onSavePolicy(harness.id, {
                    read: readMode,
                    write: writeMode,
                    permission: value,
                    allowOutsideWorkspace:
                      value === "allow_all" || value === "allow_read"
                        ? true
                        : allowOutside,
                  })
                }
                options={[
                  { value: "ask", label: t("Ask before running") },
                  { value: "allow_read", label: t("Auto-allow reads") },
                  { value: "allow_all", label: t("Auto-allow all") },
                  { value: "deny", label: t("Auto-deny") },
                ]}
              />
            }
          />
          <SettingRow
            htmlFor={`agent-outside-ws-${harness.id}`}
            title={t("Allow cross-workspace file access")}
            control={
              <Switch
                id={`agent-outside-ws-${harness.id}`}
                checked={allowOutside}
                onCheckedChange={(checked) =>
                  void onSavePolicy(harness.id, {
                    read: readMode,
                    write: writeMode,
                    permission: permissionMode,
                    allowOutsideWorkspace: checked,
                  })
                }
              />
            }
          />
          <SettingRow
            title={t("Write file policy")}
            control={
              <SettingSelect
                value={writeMode}
                width="medium"
                ariaLabel={`${harness.displayName} ${t("Write file policy")}`}
                onValueChange={(value) =>
                  void onSavePolicy(harness.id, {
                    read: readMode,
                    write: value,
                    permission: permissionMode,
                    allowOutsideWorkspace: allowOutside,
                  })
                }
                options={[
                  { value: "allow", label: t("Auto-allow") },
                  { value: "ask", label: t("Ask before running") },
                  { value: "deny", label: t("Deny writes") },
                ]}
              />
            }
          />
        </SettingDisclosure>
      )}

      {diagnosis?.verdict !== "ready" && diagnosis?.hints?.length ? (
        <SettingNote tone="warning">{diagnosis.hints[0]}</SettingNote>
      ) : null}

      {docConfig && <HarnessDocumentEditor config={docConfig} />}
    </div>
  );
}
