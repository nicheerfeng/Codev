import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { confirmDialog } from "@/lib/confirmDialog";
import {
  useVoiceConfig,
  VoiceSettingsPanel,
  type VoiceSettingsHandle,
} from "@/modules/voice";
import { HOST_OPS, type HostOperation, onHostEvent } from "@/shared/host-rpc";
import {
  SettingCard,
  SettingRow,
  SettingSectionHeader,
} from "@/shared/ui-primitives";
import {
  AgentSettingsNavigation,
  type AgentSettingsPanelId,
  AgentSettingsTabs,
  HARNESS_PANELS,
} from "./AgentSettingsNavigation";
import Book02Icon from "@hugeicons/core-free-icons/Book02Icon";
import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { BrowserSettingsRow } from "./BrowserSettingsPanel";
import { BuiltinSkillsPanel } from "./BuiltinSkillsPanel";
import { CronSettingsCard } from "./CronSettingsCard";
import { BotManualDialog } from "./bot/BotManualDialog";
import { BotSettingsPanel } from "./bot/BotSettingsPanel";
import { OrchestrationSettingsPanel } from "./OrchestrationSettingsPanel";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  type CreatedDeviceToken,
  type PairedDevices as Devices,
  type Diagnosis,
  HarnessDocumentEditor,
  HarnessGeneralPanel,
  type PairingInfo as Pairing,
  type PolicyMap,
  type RemoteStatus as Remote,
  type RemoteConfigPatch,
  RemoteSettingsPanel,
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

type HarnessTab = "general" | "models" | "skills" | "plugins";

const HARNESS_TABS: ReadonlyArray<readonly [HarnessTab, string]> = [
  ["models", "模型"],
  ["general", "运行"],
  ["skills", "技能"],
  ["plugins", "插件"],
];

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
  const [piTab, setPiTab] = useState<HarnessTab>("models");
  const [acpTabs, setAcpTabs] = useState<Record<string, HarnessTab>>({});
  const [modelsOpened, setModelsOpened] = useState(initialPanel === "pi");
  const [modelsDirty, setModelsDirty] = useState(false);
  const [acpModelsDirty, setAcpModelsDirty] = useState(false);
  const [voiceOpened, setVoiceOpened] = useState(initialPanel === "voice");
  const [voiceDirty, setVoiceDirty] = useState(false);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const voiceActionRef = useRef<VoiceSettingsHandle | null>(null);
  const voiceConfig = useVoiceConfig();
  const voiceEnabled = Boolean(
    voiceConfig?.asr.enabled || voiceConfig?.tts.enabled,
  );
  const [botManualOpen, setBotManualOpen] = useState(false);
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
    if (!open) {
      setBotManualOpen(false);
      return;
    }
    setPanel(initialPanel);
    if (initialPanel === "pi") setModelsOpened(true);
    if (initialPanel === "voice") setVoiceOpened(true);
    setSettingsError("");
    setDocsInfo(null);
    setDiagnoses({});
    void refresh();
    void loadDocs();
  }, [open, initialPanel, refresh, loadDocs]);

  useEffect(() => {
    if (panel !== "bot") setBotManualOpen(false);
  }, [panel]);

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
  const activeTab: HarnessTab =
    panel === "pi" ? piTab : (acpTabs[panel] ?? (panel === "pi-rust" ? "general" : "models"));
  const showPiModels = panel === "pi" && activeTab === "models";

  const headerInfo = (() => {
    switch (panel) {
      case "pi":
        return { title: "Pi", mode: "原生", detail: "原生 RPC" };
      case "pi-rust":
        return { title: "Pi Rust", mode: "内嵌", detail: "内嵌 Rust 运行时" };
      case "acp:codex":
        return { title: "Codex", mode: "ACP", detail: "Codex CLI (ACP)" };
      case "acp:antigravity":
        return { title: "Antigravity", mode: "ACP", detail: "Antigravity CLI (ACP)" };
      case "voice":
        return { title: "语音", mode: "", detail: "" };
      case "general":
        return { title: "环境感知（+Web）", mode: "", detail: "" };
      case "bot":
        return { title: "Bot 管家", mode: "", detail: "" };
      case "orchestration":
        return { title: "智能体编排", mode: "", detail: "" };
      case "cron":
        return { title: "定时任务", mode: "", detail: "" };
      case "skills":
        return { title: "内置技能", mode: "", detail: "" };
      case "remote":
        return { title: "远程连接", mode: "", detail: "" };
      default:
        return { title: "Agent 设置", mode: "", detail: "" };
    }
  })();

  const activeDevices = devices.devices.filter((d) => !d.revoked);
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!value) void close();
      }}
    >
      <DialogContent
        draggable
        showCloseButton={false}
        className="agent-settings-dialog sm:max-w-5xl"
      >
        <DialogTitle className="sr-only">Agent 设置</DialogTitle>
        <DialogDescription className="sr-only">
          配置代理、能力与工作区连接
        </DialogDescription>
        <div className="agent-settings-layout">
          <AgentSettingsNavigation
            panel={panel}
            diagnoses={diagnoses}
            remoteEnabled={remote.enabled}
            voiceEnabled={voiceEnabled}
            onSelect={(id) => {
              if (id === "pi") setModelsOpened(true);
              if (id === "voice") setVoiceOpened(true);
              setPanel(id);
            }}
          />

          <div className="agent-settings-main">
            <header className="agent-settings-header" data-dialog-drag-handle="">
              {isHarnessPanel ? (
                <AgentSettingsTabs
                  title={`${headerInfo.title} 设置`}
                  tabs={HARNESS_TABS}
                  value={activeTab}
                  onSelect={(id) => {
                    if (panel === "pi") setPiTab(id);
                    else setAcpTabs((current) => ({ ...current, [panel]: id }));
                  }}
                />
              ) : (
                <h1 className="truncate text-[13px] font-medium text-foreground/90">
                  {headerInfo.title}
                </h1>
              )}

              <div className="flex shrink-0 items-center gap-2">
                {panel === "voice" && (
                  <>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      disabled={voiceBusy}
                      title="刷新"
                      aria-label="刷新"
                      onClick={() => voiceActionRef.current?.refresh()}
                    >
                      <HugeiconsIcon
                        icon={Refresh01Icon}
                        size={14}
                        className={voiceBusy ? "animate-spin" : undefined}
                      />
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      disabled={voiceBusy || !voiceDirty}
                      onClick={() => voiceActionRef.current?.save()}
                    >
                      保存
                    </Button>
                  </>
                )}
                {panel === "remote" && remote.enabled && (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    className="text-muted-foreground hover:text-foreground"
                    title="断开所有在线远端连接并使会话 Cookie 失效"
                    onClick={() =>
                      void act(HOST_OPS.hostRemoteDisconnectAll, {}).then((ok) => {
                        if (ok) toast.success("已断开全部在线远端会话");
                      })
                    }
                  >
                    断开全部
                  </Button>
                )}
                {panel === "bot" && (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    className="text-muted-foreground hover:text-foreground"
                    onClick={() => setBotManualOpen(true)}
                  >
                    <HugeiconsIcon icon={Book02Icon} size={13} />
                    说明书
                  </Button>
                )}
                {isHarnessPanel && (
                  <div
                    className="hidden sm:flex shrink-0 flex-col items-center justify-center gap-1 select-none text-foreground"
                    title={
                      diagnoses[panel]
                        ? `${headerInfo.title} · ${headerInfo.detail} · ${verdictMeta(diagnoses[panel]).label}`
                        : `${headerInfo.title} · ${headerInfo.detail}`
                    }
                  >
                    <span className="inline-flex items-center justify-center">
                      <HarnessIcon harnessId={panel} size={16} />
                    </span>
                    <span className="text-[11px] leading-none tracking-tight text-muted-foreground/75">
                      {headerInfo.mode}
                    </span>
                  </div>
                )}
                <button
                  type="button"
                  aria-label="关闭"
                  title="关闭"
                  onClick={() => void close()}
                  className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground/75 transition-colors outline-none hover:bg-destructive/15 hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring/50"
                >
                  <HugeiconsIcon icon={Cancel01Icon} size={14} strokeWidth={1.75} />
                </button>
              </div>
            </header>

            <div className="agent-settings-body reader-scrollbar">
              <div className="agent-settings-content">
                {settingsError && (
                  <div
                    role="alert"
                    className="agent-global-error rounded-xl border border-destructive/30"
                  >
                    <span>{settingsError}</span>
                    <button
                      type="button"
                      aria-label="关闭错误"
                      onClick={() => setSettingsError("")}
                    >
                      ×
                    </button>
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
                {(panel === "acp:codex" || panel === "acp:antigravity") &&
                  (acpTabs[panel] === "skills" ||
                    acpTabs[panel] === "plugins") && (
                    <HarnessAssetsPanel
                      key={`${panel}:${acpTabs[panel]}`}
                      harnessId={panel}
                      kind={acpTabs[panel]}
                    />
                  )}
                {open && modelsOpened && (
                  <div hidden={!showPiModels}>
                    <PiModelsPanel onDirtyChange={setModelsDirty} />
                  </div>
                )}
                {panel === "pi" &&
                  (piTab === "skills" || piTab === "plugins") && (
                    <PiAssetsPanel kind={piTab} />
                  )}

                {open && panel === "pi-rust" && activeTab !== "general" && (
                  <HarnessAssetsPanel key={activeTab} harnessId={panel} kind={activeTab} />
                )}
                {open && panel === "pi-rust" && activeTab === "general" && (
                  <>
                    <PiRustSettingsPanel />
                    <HarnessDocumentEditor
                      config={{
                        id: "agent-pi-rust-instructions",
                        label: "Pi Rust 全局追加指令",
                        path: docsInfo?.piRustAppendSystemPath,
                        value: piRustAppendDraft,
                        savedValue: docsInfo?.piRustAppendSystem ?? undefined,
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
                      <p role="alert" className="text-xs text-destructive">
                        {docsInfo.piRustAppendSystemError}
                      </p>
                    )}
                  </>
                )}
                {HARNESS_PANELS.filter(({ id }) => id !== "pi-rust").map(
                  ({ id, label }) => {
                    const found = harnesses.find((item) => item.id === id);
                    const providerMode =
                      found?.capabilities.providerConfigMode ??
                      (id === "pi" ? "pi" : id === "acp:codex" ? "codex" : "antigravity");
                    const harness = found ?? {
                      id,
                      displayName: label,
                      kind: id === "pi" ? ("nativePi" as const) : ("acp" as const),
                      capabilities: { providerConfigMode: providerMode },
                    };
                    const docConfig =
                      providerMode === "pi" && !found?.capabilities.isDesktopOnlyManaged
                        ? {
                            id: "agent-pi-instructions",
                            label: "Pi 全局追加指令",
                            path: docsInfo?.piAppendSystemPath,
                            value: piAppendDraft,
                            savedValue: docsInfo?.piAppendSystem,
                            disabled: !docsInfo,
                            onChange: setPiAppendDraft,
                            onSave: () => void saveDocument("piAppendSystem", piAppendDraft),
                          }
                        : providerMode === "codex"
                          ? {
                              id: "agent-codex-instructions",
                              label: "Codex 全局指令",
                              path: docsInfo?.codexAgentsPath,
                              value: codexAgentsDraft,
                              savedValue: docsInfo?.codexAgents,
                              disabled: !docsInfo,
                              onChange: setCodexAgentsDraft,
                              onSave: () =>
                                void saveDocument(
                                  "codexAgents",
                                  codexAgentsDraft,
                                ),
                            }
                          : {
                              id: "agent-antigravity-instructions",
                              label: "Antigravity 全局指令",
                              path: docsInfo?.antigravityAgentsPath,
                              value: antigravityAgentsDraft,
                              savedValue: docsInfo?.antigravityAgents,
                              disabled: !docsInfo,
                              onChange: setAntigravityAgentsDraft,
                              onSave: () =>
                                void saveDocument(
                                  "antigravityAgents",
                                  antigravityAgentsDraft,
                                ),
                            };
                    const isVisible =
                      panel === harness.id && activeTab === "general";
                    if (!isVisible) return null;
                    return (
                      <div key={harness.id}>
                        <HarnessGeneralPanel
                          harness={harness}
                          diagnosis={diagnoses[harness.id]}
                          policy={policies[harness.id]}
                          quickCreateEnabled={quickHarnesses.includes(
                            harness.id,
                          )}
                          onToggleQuickCreate={(enabled) => {
                            const next = enabled
                              ? Array.from(
                                  new Set([...quickHarnesses, harness.id]),
                                )
                              : quickHarnesses.filter(
                                  (item) => item !== harness.id,
                                );
                            void setQuickHarnesses(next).catch(showError);
                          }}
                          docConfig={docConfig}
                          onSavePolicy={async (harnessId, patch) => {
                            await act(HOST_OPS.hostPolicySet, {
                              harnessId,
                              ...patch,
                            });
                          }}
                          onRefresh={refresh}
                        />
                      </div>
                    );
                  },
                )}

                {panel === "general" && (
                  <div className="space-y-6">
                    <section className="space-y-2.5">
                      <SettingSectionHeader title="提醒" />
                      <SettingCard>
                        <SettingRow
                          htmlFor="agent-badge-switch"
                          title="任务栏待读角标"
                          info="图标与标签页显示未读数"
                          control={
                            <Switch
                              id="agent-badge-switch"
                              checked={reminderPrefs.badge}
                              onCheckedChange={(checked) => {
                                setAgentReminderPreference("badge", checked);
                              }}
                            />
                          }
                        />
                        <SettingRow
                          htmlFor="agent-sound-switch"
                          title="完成与确认提示音"
                          info="后台结束、失败或等待确认时播放"
                          control={
                            <div className="flex items-center gap-2">
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="h-6 border-border/50 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                                onClick={() => previewAgentSound()}
                              >
                                试听
                              </Button>
                              <Switch
                                id="agent-sound-switch"
                                checked={reminderPrefs.sound}
                                onCheckedChange={(checked) => {
                                  setAgentReminderPreference("sound", checked);
                                  if (checked) previewAgentSound();
                                }}
                              />
                            </div>
                          }
                        />
                        <SettingRow
                          htmlFor="agent-notify-switch"
                          title="桌面通知"
                          info="窗口未聚焦时推送"
                          control={
                            <Switch
                              id="agent-notify-switch"
                              checked={reminderPrefs.notify}
                              onCheckedChange={(checked) => {
                                setAgentReminderPreference("notify", checked);
                              }}
                            />
                          }
                        />
                      </SettingCard>
                    </section>

                    <section className="space-y-2.5">
                      <SettingSectionHeader title="工作区与协作" />
                      <SettingCard>
                        <SettingRow
                          htmlFor="agent-project-color-sync-switch"
                          title="同步左侧工作区颜色"
                          control={
                            <Switch
                              id="agent-project-color-sync-switch"
                              checked={projectColorSyncEnabled}
                              onCheckedChange={(checked) => {
                                setAgentProjectColorSyncEnabled(checked);
                              }}
                            />
                          }
                        />
                        <BrowserSettingsRow />
                      </SettingCard>
                    </section>
                  </div>
                )}

                {open && voiceOpened && (
                  <div hidden={panel !== "voice"}>
                    <VoiceSettingsPanel
                      embedded
                      hideHeader
                      actionRef={voiceActionRef}
                      onDirtyChange={setVoiceDirty}
                      onBusyChange={setVoiceBusy}
                    />
                  </div>
                )}

                {panel === "orchestration" && <OrchestrationSettingsPanel />}
                {panel === "cron" && <CronSettingsCard />}
                {panel === "skills" && <BuiltinSkillsPanel />}
                {panel === "bot" && (
                  <BotSettingsPanel />
                )}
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
              </div>
            </div>
          </div>
        </div>
        <BotManualDialog
          open={botManualOpen}
          onClose={() => setBotManualOpen(false)}
        />
      </DialogContent>
    </Dialog>
  );
}
