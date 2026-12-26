import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type { Harness } from "@/shared/host-rpc";
import {
  SettingEditor,
  SettingGroup,
  SettingRow,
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
    <SettingEditor
      id={config.id}
      title={config.label}
      path={config.path}
      dirty={dirty}
      disabled={config.disabled}
      onSave={config.onSave}
      onReset={() => config.onChange(config.savedValue ?? "")}
      status={config.disabled ? "不可用" : dirty ? "未保存" : "已保存"}
      hint="写入该代理的全局附加系统指令（Markdown），下次会话生效"
    >
      <Textarea
        id={config.id}
        rows={8}
        disabled={config.disabled}
        value={config.value}
        placeholder="在此输入全局附加系统指令…"
        className="min-h-44 bg-background/80 font-mono text-xs leading-relaxed"
        onChange={(event) => config.onChange(event.target.value)}
      />
    </SettingEditor>
  );
}

export function HarnessGeneralPanel({
  harness,
  diagnosis,
  policy,
  quickCreateEnabled,
  onToggleQuickCreate,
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
  onSavePolicy: (harnessId: string, patch: PolicyEntry) => Promise<void>;
  onRefresh?: () => void | Promise<void>;
}) {
  const readMode = typeof policy?.read === "string" ? policy.read : "allow";
  const permissionMode = policy?.permission ?? "ask";
  const allowOutside =
    policy?.allowOutsideWorkspace ?? permissionMode === "allow_all";
  const runtimePath =
    diagnosis?.resolvedPath || (diagnosis ? "未找到启动程序" : "正在定位程序…");

  return (
    <>
      <SettingGroup title="基础">
        <SettingRow
          htmlFor={`agent-quick-create-${harness.id}`}
          title="快捷新建按钮"
          hint="悬停项目或聊天栏时显示"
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
          description={<span className="font-mono">{runtimePath}</span>}
          hint={
            harness.capabilities?.providerConfigMode === "codex" &&
            diagnosis?.codexBinary
              ? `生效内核 ${diagnosis.codexBinary.sourceLabel}${diagnosis.codexBinary.version ? ` ${diagnosis.codexBinary.version}` : ""}：${diagnosis.codexBinary.path}`
              : undefined
          }
        />
        <HarnessRuntimeUpdateRow harnessId={harness.id} onUpdated={onRefresh} />
      </SettingGroup>
      {harness.kind === "acp" && (
        <SettingGroup title="权限">
          <SettingRow
            title="审批方式"
            control={
              <Select
                value={permissionMode}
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
              >
                <SelectTrigger
                  size="sm"
                  className="w-44"
                  aria-label={`${harness.displayName} 权限审批`}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ask">执行前询问</SelectItem>
                  <SelectItem value="allow_read">自动允许读取</SelectItem>
                  <SelectItem value="allow_all">全部自动允许</SelectItem>
                  <SelectItem value="deny">自动拒绝</SelectItem>
                </SelectContent>
              </Select>
            }
          />
          <SettingRow
            htmlFor={`agent-outside-ws-${harness.id}`}
            title="访问工作区外文件"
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
              <Select
                value={policy?.write ?? "allow"}
                onValueChange={(value) =>
                  void onSavePolicy(harness.id, {
                    read: readMode,
                    write: value,
                    permission: permissionMode,
                    allowOutsideWorkspace: allowOutside,
                  })
                }
              >
                <SelectTrigger
                  size="sm"
                  className="w-44"
                  aria-label={`${harness.displayName} 写文件策略`}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="allow">自动允许</SelectItem>
                  <SelectItem value="ask">执行前询问</SelectItem>
                  <SelectItem value="deny">禁止写入</SelectItem>
                </SelectContent>
              </Select>
            }
          />
        </SettingGroup>
      )}
    </>
  );
}
