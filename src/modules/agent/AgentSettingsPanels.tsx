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
        description={
          config.path ? (
            <span className="font-mono text-[10px]">{config.path}</span>
          ) : undefined
        }
        control={
          <Button
            size="sm"
            variant={dirty ? "default" : "outline"}
            disabled={!dirty}
            onClick={config.onSave}
          >
            保存
          </Button>
        }
      >
        <Textarea
          id={config.id}
          rows={8}
          disabled={config.disabled}
          value={config.value}
          placeholder="在此输入该代理的全局附加系统指令（Markdown）…"
          className="min-h-44 bg-background/80 font-mono text-xs leading-relaxed"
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
  const readMode = typeof policy?.read === "string" ? policy.read : "allow";
  const permissionMode = policy?.permission ?? "ask";
  const allowOutside =
    policy?.allowOutsideWorkspace ?? permissionMode === "allow_all";

  return (
    <div className="space-y-4">
      <SettingCard>
        <SettingRow
          htmlFor={`agent-quick-create-${harness.id}`}
          title="快捷新建按钮"
          info="悬停项目或聊天栏时显示"
          control={
            <Switch
              id={`agent-quick-create-${harness.id}`}
              checked={quickCreateEnabled}
              onCheckedChange={onToggleQuickCreate}
            />
          }
        />
        <SettingRow
          title="运行环境"
          description={
            <div className="space-y-0.5 font-mono text-[11px]">
              <div className="break-all">
                {diagnosis?.resolvedPath ||
                  (diagnosis ? "未找到启动程序" : "正在定位程序…")}
              </div>
              {harness.capabilities?.providerConfigMode === "codex" && diagnosis?.codexBinary && (
                <div className="break-all text-[10px] text-muted-foreground/85">
                  生效 Codex 内核（{diagnosis.codexBinary.sourceLabel}
                  {diagnosis.codexBinary.version
                    ? ` ${diagnosis.codexBinary.version}`
                    : ""}
                  ）：{diagnosis.codexBinary.path}
                </div>
              )}
              {harness.capabilities?.providerConfigMode === "codex" &&
                diagnosis?.codexCliPath &&
                diagnosis.codexCliPath !== diagnosis?.codexBinary?.path && (
                  <div className="break-all text-[10px] text-muted-foreground/75">
                    本机全局 CLI：{diagnosis.codexCliPath}
                  </div>
                )}
            </div>
          }
        />
        <HarnessRuntimeUpdateRow
          harnessId={harness.id}
          onUpdated={onRefresh}
        />
        {harness.kind === "acp" && (
          <>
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
                      write: policy?.write ?? "allow",
                      permission: value,
                      allowOutsideWorkspace:
                        value === "allow_all" || value === "allow_read"
                          ? true
                          : (policy?.allowOutsideWorkspace ?? false),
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
                      write: policy?.write ?? "allow",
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
                  value={policy?.write ?? "allow"}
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
          </>
        )}
      </SettingCard>

      {diagnosis?.hints?.length ? (
        <SettingNote
          tone={diagnosis.verdict === "ready" ? "default" : "warning"}
        >
          {diagnosis.hints[0]}
        </SettingNote>
      ) : null}

      {docConfig && <HarnessDocumentEditor config={docConfig} />}
    </div>
  );
}
