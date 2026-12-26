import { useState } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import FloppyDiskIcon from "@hugeicons/core-free-icons/FloppyDiskIcon";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type { Harness } from "@/shared/host-rpc";
import {
  SettingCard,
  SettingNote,
  SettingRow,
  SettingSelect,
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

export function verdictMeta(diagnosis?: Diagnosis) {
  switch (diagnosis?.verdict) {
    case "ready":
      return {
        label: "程序已定位",
        dot: "bg-emerald-500",
        pill: "border-emerald-500/35 bg-emerald-500/12 text-emerald-600 dark:text-emerald-400",
      };
    case "needs_auth":
      return {
        label: "未检测到常见凭据",
        dot: "bg-amber-500",
        pill: "border-amber-500/35 bg-amber-500/12 text-amber-700 dark:text-amber-300",
      };
    case "needs_config":
      return {
        label: "未检测到 models.json",
        dot: "bg-amber-500",
        pill: "border-amber-500/35 bg-amber-500/12 text-amber-700 dark:text-amber-300",
      };
    case "missing_binary":
      return {
        label: "未定位程序",
        dot: "bg-destructive",
        pill: "border-destructive/35 bg-destructive/10 text-destructive",
      };
    default:
      return {
        label: "正在检查…",
        dot: "bg-muted-foreground/45",
        pill: "border-border/70 bg-muted/50 text-muted-foreground",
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
              <span
                className="size-1.5 rounded-full bg-amber-500"
                title="未保存"
                aria-label="未保存"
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
            title="保存"
            aria-label="保存"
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
          placeholder="在此输入该代理的全局附加系统指令（Markdown）…"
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
  const [permissionsOpen, setPermissionsOpen] = useState(false);
  const readMode = typeof policy?.read === "string" ? policy.read : "allow";
  const permissionMode = policy?.permission ?? "ask";
  const writeMode = policy?.write ?? "allow";
  const allowOutside = policy?.allowOutsideWorkspace ?? false;
  const permissionLabelMap: Record<string, string> = {
    ask: "执行前询问",
    allow_read: "自动允许读取",
    allow_all: "全部自动允许",
    deny: "自动拒绝",
  };
  const writeLabelMap: Record<string, string> = {
    allow: "允许写入",
    ask: "写入前询问",
    deny: "禁止写入",
  };
  const permissionSummary = [
    permissionLabelMap[permissionMode] ?? permissionMode,
    allowOutside ? "跨目录" : "仅工作区",
    writeLabelMap[writeMode] ?? writeMode,
  ].join(" · ");

  const runtimeInfoParts: string[] = [
    diagnosis?.resolvedPath ||
      (diagnosis ? "未找到启动程序" : "正在定位程序…"),
  ];
  if (
    harness.capabilities?.providerConfigMode === "codex" &&
    diagnosis?.codexBinary
  ) {
    const meta = [diagnosis.codexBinary.sourceLabel, diagnosis.codexBinary.version]
      .filter(Boolean)
      .join(" ");
    runtimeInfoParts.push(
      `生效 Codex 内核${meta ? `（${meta}）` : ""}：${diagnosis.codexBinary.path}`,
    );
  }
  if (
    harness.capabilities?.providerConfigMode === "codex" &&
    diagnosis?.codexCliPath &&
    diagnosis.codexCliPath !== diagnosis?.codexBinary?.path
  ) {
    runtimeInfoParts.push(`本机全局 CLI：${diagnosis.codexCliPath}`);
  }
  const runtimeInfo = runtimeInfoParts.join("\n");

  return (
    <div className="space-y-4">
      <SettingCard>
        <SettingRow
          htmlFor={`agent-quick-create-${harness.id}`}
          title="集成到Agent项目"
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
        <div className="overflow-hidden rounded-xl border border-border/70 bg-card/40">
          <button
            type="button"
            aria-expanded={permissionsOpen}
            onClick={() => setPermissionsOpen((v) => !v)}
            className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-xs transition-colors hover:bg-accent/35"
          >
            <HugeiconsIcon
              icon={permissionsOpen ? ArrowDown01Icon : ArrowRight01Icon}
              size={13}
              className="text-muted-foreground"
            />
            <span className="font-medium text-foreground">权限策略</span>
            <span className="ml-auto text-[11px] text-muted-foreground">
              {permissionSummary}
            </span>
          </button>
          {permissionsOpen && (
            <div className="border-t border-border/60 p-3">
              <SettingCard>
                <SettingRow
                  title="权限审批"
                  info="工具、命令与跨目录访问策略"
                  control={
                    <SettingSelect
                      value={permissionMode}
                      width="medium"
                      ariaLabel={`${harness.displayName} 权限审批`}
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
                        { value: "ask", label: "执行前询问" },
                        { value: "allow_read", label: "自动允许读取" },
                        { value: "allow_all", label: "全部自动允许" },
                        { value: "deny", label: "自动拒绝" },
                      ]}
                    />
                  }
                />
                <SettingRow
                  htmlFor={`agent-outside-ws-${harness.id}`}
                  title="允许跨工作区文件读写"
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
                  title="写文件策略"
                  control={
                    <SettingSelect
                      value={writeMode}
                      width="medium"
                      ariaLabel={`${harness.displayName} 写文件策略`}
                      onValueChange={(value) =>
                        void onSavePolicy(harness.id, {
                          read: readMode,
                          write: value,
                          permission: permissionMode,
                          allowOutsideWorkspace: allowOutside,
                        })
                      }
                      options={[
                        { value: "allow", label: "自动允许" },
                        { value: "ask", label: "执行前询问" },
                        { value: "deny", label: "禁止写入" },
                      ]}
                    />
                  }
                />
              </SettingCard>
            </div>
          )}
        </div>
      )}

      {diagnosis?.verdict !== "ready" && diagnosis?.hints?.length ? (
        <SettingNote tone="warning">{diagnosis.hints[0]}</SettingNote>
      ) : null}

      {docConfig && <HarnessDocumentEditor config={docConfig} />}
    </div>
  );
}
