import { Button } from "@/components/ui/button";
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
import { SettingCard, SettingNote, SettingRow } from "@/shared/ui-primitives";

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
  harness: Pick<Harness, "id" | "displayName" | "kind">;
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
          title="在项目与聊天栏显示新建快捷入口"
          description={`开启后，悬停项目目录或聊天栏时将展示 ${harness.displayName} 的快速新建按钮；不影响运行中的线程监测。`}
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
              {harness.id === "acp:codex" && diagnosis?.codexBinary && (
                <div className="break-all text-[10px] text-muted-foreground/85">
                  生效 Codex 内核（{diagnosis.codexBinary.sourceLabel}
                  {diagnosis.codexBinary.version
                    ? ` ${diagnosis.codexBinary.version}`
                    : ""}
                  ）：{diagnosis.codexBinary.path}
                </div>
              )}
              {harness.id === "acp:codex" &&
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
              title="工具与跨目录权限审批"
              description="控制代理发起工具调用、命令执行或跨文件夹访问确认（session/request_permission）时是否由宿主自动放行。"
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
                    className="w-56"
                    aria-label={`${harness.displayName} 工具与跨目录权限`}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ask">执行前询问（默认安全）</SelectItem>
                    <SelectItem value="allow_read">
                      自动允许读取（含跨目录查文件）
                    </SelectItem>
                    <SelectItem value="allow_all">
                      全部自动允许（含命令与跨目录）
                    </SelectItem>
                    <SelectItem value="deny">自动拒绝敏感权限请求</SelectItem>
                  </SelectContent>
                </Select>
              }
            />
            <SettingRow
              htmlFor={`agent-outside-ws-${harness.id}`}
              title="允许跨工作区文件读写"
              description="开启后，宿主 fs/read_text_file 与 fs/write_text_file 回调允许访问当前工作区目录之外的路径。"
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
              title="ACP 宿主写文件策略"
              description="控制该代理通过 ACP fs/write_text_file 修改文件时的写入许可方式。"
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
                    className="w-56"
                    aria-label={`${harness.displayName} 写文件策略`}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="allow">
                      最大权限（自动允许写入）
                    </SelectItem>
                    <SelectItem value="ask">执行前询问</SelectItem>
                    <SelectItem value="deny">禁止代理写入</SelectItem>
                  </SelectContent>
                </Select>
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
