import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { confirmDialog } from "@/lib/confirmDialog";
import { cn } from "@/lib/utils";
import { VoiceSettingsPanel } from "@/modules/voice";
import { HOST_OPS, type HostOperation, onHostEvent } from "@/shared/host-rpc";
import {
  SettingGroup,
  SettingRow,
  SettingsShell,
} from "@/shared/ui-primitives";
import {
  AgentSettingsNavigation,
  AgentSettingsTabs,
  AUTOMATION_PANELS,
  CONNECTION_PANELS,
  HARNESS_PANELS,
  type AgentSettingsPanelId,
} from "./AgentSettingsNavigation";
import { HugeiconsIcon } from "@hugeicons/react";
import { BrowserSettingsPanel } from "./BrowserSettingsPanel";
import { BuiltinSkillsPanel } from "./BuiltinSkillsPanel";
import { CronSettingsCard } from "./CronSettingsCard";
import { BotSettingsPanel } from "./bot/BotSettingsPanel";
import { OrchestrationSettingsPanel } from "./OrchestrationSettingsPanel";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import {
  type CreatedDeviceToken,
  type Diagnosis,
  type PairedDevices as Devices,
  HarnessDocumentEditor,
  HarnessGeneralPanel,
  type PairingInfo as Pairing,
  type PolicyMap,
  type RemoteConfigPatch,
  RemoteSettingsPanel,
  type RemoteStatus as Remote,
  verdictMeta,
} from "./AgentSettingsPanels";
import { HarnessAssetsPanel } from "./HarnessAssetsPanel";
import { HarnessIcon } from "./HarnessIcon";
import { HarnessModelsPanel } from "./HarnessModelsPanel";
import { PiAssetsPanel } from "./PiAssetsPanel";
import { PiModelsPanel } from "./PiModelsPanel";
import { PiRustSettingsPanel } from "./PiRustSettingsPanel";
import {
  setAgentProjectColorSyncEnabled,
  useAgentProjectColorSyncEnabled,
} from "./projectColors";
import {
  setAgentReminderPreference,
  useAgentReminderPreferences,
} from "./reminders/preferences";
import { previewAgentSound } from "./reminders/sound";
import { useAgentStore } from "./store";
import type { Harness } from "./types";

type DocsInfo = {
  piAppendSystemPath: string;
  piAppendSystem: string;
  piRustAppendSystemPath: string;
  piRustAppendSystem: string | null;
  piRustAppendSystemError: string | null;
  piModelsPath: string;
  piModelsProviders: string[];
  codexAgentsPath: string;
  codexAgents: string;
  antigravityAgentsPath: string;
  antigravityAgents: string;
};

type HarnessTab = "overview" | "models" | "capabilities" | "advanced";
type CapabilityTab = "skills" | "plugins";

const HARNESS_TABS: ReadonlyArray<readonly [HarnessTab, string]> = [
  ["overview", "概览"],
  ["models", "模型"],
  ["capabilities", "能力"],
  ["advanced", "高级"],
];

const CAPABILITY_TABS: ReadonlyArray<readonly [CapabilityTab, string]> = [
  ["skills", "技能"],
  ["plugins", "插件"],
];

/** 诊断状态：平时只是一个状态 pill，点开才显示路径与修复建议。 */
function DiagnosisPill({
  diagnosis,
  displayName,
  onRefresh,
}: {
  diagnosis: Diagnosis;
  displayName: string;
  onRefresh?: () => void | Promise<void>;
}) {
  const meta = verdictMeta(diagnosis);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            "inline-flex h-5 items-center gap-1.5 rounded-full border px-2 text-[11px] font-medium transition-opacity hover:opacity-85",
            meta.pill,
          )}
        >
          <span className={cn("size-1.5 rounded-full", meta.dot)} />
          {meta.label}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="max-w-96 gap-2 rounded-lg p-3 text-[11px] shadow-md"
      >
        <div className="text-[12px] font-medium text-foreground">
          {displayName} · {meta.label}
        </div>
        {diagnosis.hints[0] ? (
          <p className="leading-relaxed text-muted-foreground">
            {diagnosis.hints[0]}
          </p>
        ) : null}
        {diagnosis.resolvedPath ? (
          <p className="font-mono text-[11px] leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
            {diagnosis.resolvedPath}
          </p>
        ) : null}
        {onRefresh ? (
          <button
            type="button"
            className="self-start rounded-md border border-border/70 px-2 py-1 text-[11px] text-foreground transition-colors hover:bg-muted/50"
            onClick={() => void onRefresh()}
          >
            重新检测
          </button>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

export function AgentSettings({
  open,
  onClose,
  initialPanel = "pi",
}: {
  open: boolean;
  onClose: () => void;
  initialPanel?: AgentSettingsPanelId;
}) {
  const harnesses = useAgentStore((s) => s.harnesses);
  const quickHarnesses = useAgentStore((s) => s.quickHarnesses);
  const setQuickHarnesses = useAgentStore((s) => s.setQuickHarnesses);
  const [panel, setPanel] = useState<AgentSettingsPanelId>(initialPanel);
  const [piTab, setPiTab] = useState<HarnessTab>("overview");
  const [acpTabs, setAcpTabs] = useState<Record<string, HarnessTab>>({});
  const [capabilityTab, setCapabilityTab] = useState<
    Record<string, CapabilityTab>
  >({});
  const [modelsOpened, setModelsOpened] = useState(initialPanel === "pi");
  const [modelsDirty, setModelsDirty] = useState(false);
  const [acpModelsDirty, setAcpModelsDirty] = useState(false);
  const [voiceOpened, setVoiceOpened] = useState(false);
  const [voiceDirty, setVoiceDirty] = useState(false);
  const [settingsError, setSettingsError] = useState("");
  const [remote, setRemote] = useState<Remote>({ enabled: false });
  const [port, setPort] = useState("7331");
  const [devices, setDevices] = useState<Devices>({ devices: [], pending: [] });
  const [diagnoses, setDiagnoses] = useState<Record<string, Diagnosis>>({});
  const [policies, setPolicies] = useState<PolicyMap>({});
  const [docsInfo, setDocsInfo] = useState<DocsInfo | null>(null);
  const [piAppendDraft, setPiAppendDraft] = useState("");
  const [piRustAppendDraft, setPiRustAppendDraft] = useState("");
  const [codexAgentsDraft, setCodexAgentsDraft] = useState("");
  const [antigravityAgentsDraft, setAntigravityAgentsDraft] = useState("");
  const reminderPrefs = useAgentReminderPreferences();
  const projectColorSyncEnabled = useAgentProjectColorSyncEnabled();
  const [pair, setPair] = useState<Pairing | null>(null);
  const [qr, setQr] = useState("");
  const [address, setAddress] = useState("");
  const report = useAgentStore.getState().report;

  const showError = useCallback(
    (error: unknown) => {
      setSettingsError(String(error));
      report(error);
    },
    [report],
  );

  const applyDevices = useCallback((nextDevices: Devices) => {
    setDevices(nextDevices);
    if (nextDevices.hasActiveChallenge === false) {
      setPair(null);
    }
  }, []);

  const refreshRemote = useCallback(
    async (syncPort = false) => {
      try {
        const [nextRemote, nextDevices] = await Promise.all([
          useAgentStore.getState().command<Remote>(HOST_OPS.hostRemoteStatus),
          useAgentStore.getState().command<Devices>(HOST_OPS.hostDevices),
        ]);
        setRemote(nextRemote);
        if (syncPort) {
          const nextPort = nextRemote.port ?? nextRemote.configuredPort;
          if (typeof nextPort === "number" && nextPort > 0) {
            setPort(String(nextPort));
          }
        }
        applyDevices(nextDevices);
      } catch (e) {
        setSettingsError(String(e));
        report(e);
      }
    },
    [applyDevices, report],
  );

  const refresh = useCallback(async () => {
    try {
      const [remote, devices, diag, pol, harnesses] = await Promise.all([
        useAgentStore.getState().command<Remote>(HOST_OPS.hostRemoteStatus),
        useAgentStore.getState().command<Devices>(HOST_OPS.hostDevices),
        useAgentStore
          .getState()
          .command<{ items?: Diagnosis[] }>(HOST_OPS.harnessDiagnose),
        useAgentStore.getState().command<{
          policies?: PolicyMap;
        }>(HOST_OPS.hostPolicyGet),
        useAgentStore.getState().command<Harness[]>(HOST_OPS.harnessList),
      ]);
      useAgentStore.setState({ harnesses });
      setRemote(remote);
      const nextPort = remote.port ?? remote.configuredPort;
      if (typeof nextPort === "number" && nextPort > 0) {
        setPort(String(nextPort));
      }
      applyDevices(devices);
      setDiagnoses(
        Object.fromEntries((diag?.items ?? []).map((item) => [item.id, item])),
      );
      setPolicies(pol?.policies ?? {});
    } catch (e) {
      setSettingsError(String(e));
      report(e);
    }
  }, [applyDevices, report]);

  const loadDocs = useCallback(async () => {
    try {
      const docs = await useAgentStore
        .getState()
        .command<DocsInfo>(HOST_OPS.harnessDocsRead);
      setDocsInfo(docs);
      setPiAppendDraft(docs.piAppendSystem);
      setPiRustAppendDraft(docs.piRustAppendSystem ?? "");
      setCodexAgentsDraft(docs.codexAgents);
      setAntigravityAgentsDraft(docs.antigravityAgents);
    } catch (e) {
      setSettingsError(String(e));
      report(e);
    }
  }, [report]);

  useEffect(() => {
    if (!open) return;
    setPanel(initialPanel);
    setSettingsError("");
    setDocsInfo(null);
    setDiagnoses({});
    void refresh();
    void loadDocs();
  }, [open, initialPanel, refresh, loadDocs]);

  const inRemoteTab = open && panel === "remote";

  useEffect(() => {
    if (!open) return;
    return onHostEvent("host.devices.changed", (nextDevices) => {
      applyDevices(nextDevices);
    });
  }, [open, applyDevices]);

  useEffect(() => {
    if (!inRemoteTab) return;
    void refreshRemote();
    const timer = setInterval(() => {
      void refreshRemote();
    }, 2500);
    return () => clearInterval(timer);
  }, [inRemoteTab, refreshRemote]);

  useEffect(() => {
    if (!pair || !address) {
      setQr("");
      return;
    }
    let live = true;
    const link = `${address.replace(/\/$/, "")}/mobile.html#nonce=${encodeURIComponent(pair.nonce)}`;
    void import("qrcode")
      .then((module) => module.toDataURL(link, { width: 180, margin: 1 }))
      .then((url) => {
        if (live) setQr(url);
      })
      .catch(showError);
    return () => {
      live = false;
    };
  }, [pair, address, showError]);

  const act = async (operation: HostOperation, payload: unknown = {}) => {
    try {
      await useAgentStore.getState().command(operation, payload);
      if (
        operation.startsWith("host.remote.") ||
        operation.startsWith("host.device.")
      ) {
        await refreshRemote();
      } else {
        await refresh();
      }
      setSettingsError("");
      return true;
    } catch (e) {
      setSettingsError(String(e));
      report(e);
      return false;
    }
  };

  const close = async () => {
    const docsDirty =
      docsInfo &&
      (piAppendDraft !== docsInfo.piAppendSystem ||
        piRustAppendDraft !== (docsInfo.piRustAppendSystem ?? "") ||
        codexAgentsDraft !== docsInfo.codexAgents ||
        antigravityAgentsDraft !== docsInfo.antigravityAgents);
    if (
      (modelsDirty || acpModelsDirty || voiceDirty || docsDirty) &&
      !(await confirmDialog("有未保存的设置，确定关闭？", {
        title: "未保存的更改",
        kind: "warning",
      }))
    )
      return;
    setModelsDirty(false);
    setAcpModelsDirty(false);
    setVoiceDirty(false);
    onClose();
  };

  const saveDocument = async (
    target:
      | "piAppendSystem"
      | "piRustAppendSystem"
      | "codexAgents"
      | "antigravityAgents",
    content: string,
  ) => {
    if (!docsInfo || docsInfo[target] == null) return;
    if (
      await act(HOST_OPS.harnessDocsSave, {
        target,
        content,
        expected: docsInfo[target],
      })
    ) {
      setDocsInfo((value) => (value ? { ...value, [target]: content } : value));
      toast.success("已保存");
    }
  };

  const isHarnessPanel = HARNESS_PANELS.some(({ id }) => id === panel);
  const activePanelMeta = [...AUTOMATION_PANELS, ...CONNECTION_PANELS].find(
    ({ id }) => id === panel,
  );
  const activeTab: HarnessTab =
    panel === "pi" ? piTab : (acpTabs[panel] ?? "overview");
  const activeCapability: CapabilityTab = capabilityTab[panel] ?? "skills";
  const showPiModels =
    (panel === "pi" || panel === "pi-rust") && activeTab === "models";

  const headerInfo = (() => {
    switch (panel) {
      case "pi":
        return { title: "Pi", subtitle: "原生 RPC" };
      case "pi-rust":
        return { title: "Pi Rust", subtitle: "独立配置目录 · 同步 Pi 模型" };
      case "acp:codex":
        return { title: "Codex", subtitle: "OpenAI Codex CLI (ACP)" };
      case "acp:antigravity":
        return {
          title: "Antigravity",
          subtitle: "Google Antigravity CLI (ACP)",
        };
      case "general":
        return { title: "通用", subtitle: "提醒与项目外观" };
      case "bot":
        return {
          title: "Bot 管家",
          subtitle: "全局助手、桌面悬浮球与自动交接",
        };
      case "orchestration":
        return { title: "子代理编排", subtitle: "多代理协同调度与任务派发" };
      case "cron":
        return { title: "定时任务", subtitle: "系统内置与自定义定时任务" };
      case "skills":
        return { title: "内置技能", subtitle: "Codev 内置能力清单与状态" };
      case "browser":
        return { title: "浏览器", subtitle: "内嵌浏览器与页面交互能力" };
      case "remote":
        return {
          title: "远程连接",
          subtitle: "移动端配对、局域网服务与设备授权",
        };
      case "voice":
        return { title: "语音", subtitle: "语音输入与朗读" };
      default:
        return { title: "Agent 设置", subtitle: "" };
    }
  })();

  const activeDevices = devices.devices.filter((d) => !d.revoked);

  const setHarnessTab = (id: HarnessTab) => {
    if (panel === "pi") setPiTab(id);
    else setAcpTabs((current) => ({ ...current, [panel]: id }));
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!value) void close();
      }}
    >
      <DialogContent draggable className="agent-settings-dialog sm:max-w-none">
        <DialogTitle className="sr-only">Agent 设置</DialogTitle>
        <DialogDescription className="sr-only">
          配置代理、自动化能力与连接设备。
        </DialogDescription>
        <SettingsShell
          navigation={
            <AgentSettingsNavigation
              panel={panel}
              diagnoses={diagnoses}
              remoteEnabled={remote.enabled}
              onSelect={(id) => {
                if (id === "pi" || id === "pi-rust") setModelsOpened(true);
                if (id === "voice") setVoiceOpened(true);
                setPanel(id);
              }}
            />
          }
          header={
            <div
              className="flex min-w-0 flex-1 items-center gap-2.5"
              data-dialog-drag-handle=""
            >
              {isHarnessPanel && <HarnessIcon harnessId={panel} size={18} />}
              {!isHarnessPanel && activePanelMeta && (
                <HugeiconsIcon
                  icon={activePanelMeta.icon}
                  size={18}
                  className="shrink-0 text-muted-foreground"
                />
              )}
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <h1 className="settings-header-title truncate">
                    {headerInfo.title}
                  </h1>
                  {isHarnessPanel && diagnoses[panel] && (
                    <DiagnosisPill
                      diagnosis={diagnoses[panel]}
                      displayName={headerInfo.title}
                      onRefresh={refresh}
                    />
                  )}
                </div>
                {headerInfo.subtitle && (
                  <p className="settings-header-subtitle truncate">
                    {headerInfo.subtitle}
                  </p>
                )}
              </div>
            </div>
          }
        >
          {settingsError && (
            <div
              role="alert"
              className="setting-note flex items-center justify-between gap-2 border-destructive/25 bg-destructive/6 text-destructive"
            >
              <span>{settingsError}</span>
              <button
                type="button"
                aria-label="关闭错误"
                className="shrink-0 px-1 text-destructive/70 hover:text-destructive"
                onClick={() => setSettingsError("")}
              >
                ×
              </button>
            </div>
          )}

          {isHarnessPanel && (
            <div className="flex items-center">
              <AgentSettingsTabs
                title={`${headerInfo.title} 设置`}
                tabs={HARNESS_TABS}
                value={activeTab}
                onSelect={setHarnessTab}
              />
            </div>
          )}

          {/* 代理 · 概览 */}
          {panel === "pi-rust" && activeTab === "overview" && (
            <PiRustSettingsPanel />
          )}
          {HARNESS_PANELS.filter(
            ({ id }) => id !== "pi-rust" && id !== "pi",
          ).map(({ id, label }) => {
            const found = harnesses.find((item) => item.id === id);
            const providerMode =
              found?.capabilities.providerConfigMode ??
              (id === "acp:codex" ? "codex" : "antigravity");
            const harness = found ?? {
              id,
              displayName: label,
              kind: "acp" as const,
              capabilities: { providerConfigMode: providerMode },
            };
            if (panel !== harness.id || activeTab !== "overview") return null;
            return (
              <HarnessGeneralPanel
                key={harness.id}
                harness={harness}
                diagnosis={diagnoses[harness.id]}
                policy={policies[harness.id]}
                quickCreateEnabled={quickHarnesses.includes(harness.id)}
                onToggleQuickCreate={(enabled) => {
                  const next = enabled
                    ? Array.from(new Set([...quickHarnesses, harness.id]))
                    : quickHarnesses.filter((item) => item !== harness.id);
                  void setQuickHarnesses(next).catch(showError);
                }}
                onSavePolicy={async (harnessId, patch) => {
                  await act(HOST_OPS.hostPolicySet, {
                    harnessId,
                    ...patch,
                  });
                }}
                onRefresh={refresh}
              />
            );
          })}
          {panel === "pi" && activeTab === "overview" && (
            <HarnessGeneralPanel
              harness={
                harnesses.find((item) => item.id === "pi") ?? {
                  id: "pi",
                  displayName: "Pi",
                  kind: "nativePi" as const,
                  capabilities: { providerConfigMode: "pi" },
                }
              }
              diagnosis={diagnoses.pi}
              policy={policies.pi}
              quickCreateEnabled={quickHarnesses.includes("pi")}
              onToggleQuickCreate={(enabled) => {
                const next = enabled
                  ? Array.from(new Set([...quickHarnesses, "pi"]))
                  : quickHarnesses.filter((item) => item !== "pi");
                void setQuickHarnesses(next).catch(showError);
              }}
              onSavePolicy={async (harnessId, patch) => {
                await act(HOST_OPS.hostPolicySet, { harnessId, ...patch });
              }}
              onRefresh={refresh}
            />
          )}

          {/* 代理 · 模型 */}
          {open && modelsOpened && (panel === "pi" || panel === "pi-rust") && (
            <div hidden={!showPiModels}>
              <PiModelsPanel onDirtyChange={setModelsDirty} />
            </div>
          )}
          {(panel === "acp:codex" || panel === "acp:antigravity") &&
            activeTab === "models" && (
              <HarnessModelsPanel
                key={panel}
                harnessId={panel}
                onDirtyChange={setAcpModelsDirty}
              />
            )}

          {/* 代理 · 能力（技能 / 插件） */}
          {isHarnessPanel &&
            panel !== "pi-rust" &&
            activeTab === "capabilities" && (
              <>
                <div className="flex items-center">
                  <AgentSettingsTabs
                    title="能力类型"
                    tabs={CAPABILITY_TABS}
                    value={activeCapability}
                    onSelect={(id) =>
                      setCapabilityTab((current) => ({
                        ...current,
                        [panel]: id,
                      }))
                    }
                  />
                </div>
                {panel === "pi" ? (
                  <PiAssetsPanel kind={activeCapability} />
                ) : (
                  <HarnessAssetsPanel
                    key={`${panel}:${activeCapability}`}
                    harnessId={panel}
                    kind={activeCapability}
                  />
                )}
              </>
            )}
          {panel === "pi-rust" && activeTab === "capabilities" && (
            <>
              <div className="flex items-center">
                <AgentSettingsTabs
                  title="能力类型"
                  tabs={CAPABILITY_TABS}
                  value={activeCapability}
                  onSelect={(id) =>
                    setCapabilityTab((current) => ({
                      ...current,
                      "pi-rust": id,
                    }))
                  }
                />
              </div>
              <HarnessAssetsPanel
                key={activeCapability}
                harnessId="pi-rust"
                kind={activeCapability}
              />
            </>
          )}

          {/* 代理 · 高级（全局指令编辑区） */}
          {isHarnessPanel &&
            activeTab === "advanced" &&
            panel === "pi-rust" && (
              <>
                <HarnessDocumentEditor
                  config={{
                    id: "agent-pi-rust-instructions",
                    label: "Pi Rust 全局指令",
                    path: docsInfo?.piRustAppendSystemPath,
                    value: piRustAppendDraft,
                    savedValue: docsInfo?.piRustAppendSystem ?? "",
                    disabled: docsInfo?.piRustAppendSystem == null,
                    onChange: setPiRustAppendDraft,
                    onSave: () =>
                      void saveDocument(
                        "piRustAppendSystem",
                        piRustAppendDraft,
                      ),
                  }}
                />
                {docsInfo?.piRustAppendSystemError && (
                  <p role="alert" className="text-[11px] text-destructive">
                    {docsInfo.piRustAppendSystemError}
                  </p>
                )}
              </>
            )}
          {isHarnessPanel && activeTab === "advanced" && panel === "pi" && (
            <HarnessDocumentEditor
              config={{
                id: "agent-pi-instructions",
                label: "Pi 全局指令",
                path: docsInfo?.piAppendSystemPath,
                value: piAppendDraft,
                savedValue: docsInfo?.piAppendSystem ?? "",
                disabled: !docsInfo,
                onChange: setPiAppendDraft,
                onSave: () =>
                  void saveDocument("piAppendSystem", piAppendDraft),
              }}
            />
          )}
          {(panel === "acp:codex" || panel === "acp:antigravity") &&
            activeTab === "advanced" && (
              <HarnessDocumentEditor
                config={
                  panel === "acp:codex"
                    ? {
                        id: "agent-codex-instructions",
                        label: "Codex 全局指令",
                        path: docsInfo?.codexAgentsPath,
                        value: codexAgentsDraft,
                        savedValue: docsInfo?.codexAgents ?? "",
                        disabled: !docsInfo,
                        onChange: setCodexAgentsDraft,
                        onSave: () =>
                          void saveDocument("codexAgents", codexAgentsDraft),
                      }
                    : {
                        id: "agent-antigravity-instructions",
                        label: "Antigravity 全局指令",
                        path: docsInfo?.antigravityAgentsPath,
                        value: antigravityAgentsDraft,
                        savedValue: docsInfo?.antigravityAgents ?? "",
                        disabled: !docsInfo,
                        onChange: setAntigravityAgentsDraft,
                        onSave: () =>
                          void saveDocument(
                            "antigravityAgents",
                            antigravityAgentsDraft,
                          ),
                      }
                }
              />
            )}

          {/* 全局 · 通用 */}
          {panel === "general" && (
            <>
              <SettingGroup title="提醒">
                <SettingRow
                  htmlFor="agent-badge-switch"
                  title="任务栏待读角标"
                  control={
                    <Switch
                      id="agent-badge-switch"
                      checked={reminderPrefs.badge}
                      onCheckedChange={(checked) =>
                        setAgentReminderPreference("badge", checked)
                      }
                    />
                  }
                />
                <SettingRow
                  htmlFor="agent-sound-switch"
                  title="完成与确认提示音"
                  control={
                    <>
                      <button
                        type="button"
                        className="setting-text-button"
                        onClick={() => previewAgentSound()}
                      >
                        试听
                      </button>
                      <Switch
                        id="agent-sound-switch"
                        checked={reminderPrefs.sound}
                        onCheckedChange={(checked) => {
                          setAgentReminderPreference("sound", checked);
                          if (checked) previewAgentSound();
                        }}
                      />
                    </>
                  }
                />
                <SettingRow
                  htmlFor="agent-notify-switch"
                  title="系统通知"
                  hint="窗口未聚焦时推送系统通知"
                  control={
                    <Switch
                      id="agent-notify-switch"
                      checked={reminderPrefs.notify}
                      onCheckedChange={(checked) =>
                        setAgentReminderPreference("notify", checked)
                      }
                    />
                  }
                />
              </SettingGroup>
              <SettingGroup title="项目外观">
                <SettingRow
                  htmlFor="agent-project-color-sync-switch"
                  title="同步左侧工作区颜色"
                  control={
                    <Switch
                      id="agent-project-color-sync-switch"
                      checked={projectColorSyncEnabled}
                      onCheckedChange={(checked) =>
                        setAgentProjectColorSyncEnabled(checked)
                      }
                    />
                  }
                />
              </SettingGroup>
            </>
          )}

          {open && voiceOpened && (
            <div hidden={panel !== "voice"}>
              <VoiceSettingsPanel embedded onDirtyChange={setVoiceDirty} />
            </div>
          )}
          {panel === "browser" && <BrowserSettingsPanel />}
          {panel === "orchestration" && <OrchestrationSettingsPanel />}
          {panel === "cron" && <CronSettingsCard />}
          {panel === "skills" && <BuiltinSkillsPanel onJumpTab={setPanel} />}
          {panel === "bot" && <BotSettingsPanel />}
          {inRemoteTab && (
            <RemoteSettingsPanel
              remote={remote}
              port={port}
              pair={pair}
              qr={qr}
              address={address}
              devices={devices}
              activeDevices={activeDevices}
              onPortChange={setPort}
              onAddressChange={setAddress}
              onStartPair={() =>
                void useAgentStore
                  .getState()
                  .command<Pairing>(HOST_OPS.hostPairStart)
                  .then((nextPair) => {
                    setPair(nextPair);
                    setAddress(
                      nextPair.addresses.find(
                        (url) => !url.includes("127.0.0.1"),
                      ) ??
                        nextPair.addresses[0] ??
                        "",
                    );
                  })
                  .catch(showError)
              }
              onRefreshStatus={() => void refreshRemote(true)}
              onSaveConfig={async (patch: RemoteConfigPatch) => {
                const ok = await act(HOST_OPS.hostRemoteConfigSet, patch);
                if (ok && patch.port != null) {
                  setPort(String(patch.port));
                }
                return ok;
              }}
              onCreateToken={async (deviceName: string) => {
                try {
                  const created = await useAgentStore
                    .getState()
                    .command<CreatedDeviceToken>(
                      HOST_OPS.hostDeviceTokenCreate,
                      { deviceName },
                    );
                  await refreshRemote(false);
                  setSettingsError("");
                  return created;
                } catch (error) {
                  showError(error);
                  return null;
                }
              }}
              onReset={() => {
                void confirmDialog(
                  "确定停止远程连接服务并清空所有已配对设备与配置？",
                  {
                    title: "清空远程配置",
                    kind: "warning",
                    okLabel: "清空",
                    cancelLabel: "取消",
                  },
                ).then((confirmed) => {
                  if (!confirmed) return;
                  void act(HOST_OPS.hostRemoteReset).then((ok) => {
                    if (!ok) return;
                    setPair(null);
                    setQr("");
                    setAddress("");
                    setPort("7331");
                    toast.success("已清空远程连接配置");
                  });
                });
              }}
              onAct={act}
            />
          )}
        </SettingsShell>
      </DialogContent>
    </Dialog>
  );
}
