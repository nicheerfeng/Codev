import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { confirmDialog } from "@/lib/confirmDialog";
import { useT } from "@/lib/i18n";
import {
  useVoiceConfig,
  VoiceSettingsPanel,
  type VoiceSettingsHandle,
} from "@/modules/voice";
import { HOST_OPS, type HostOperation, onHostEvent } from "@/shared/host-rpc";
import { isTauri, listenTauriEvent, TAURI_EVENTS } from "@/shared/ipc";
import {
  SettingCard,
  SettingRow,
  SettingSection,
} from "@/shared/ui-primitives";
import {
  AgentSettingsNavigation,
  type AgentSettingsPanelId,
  AgentSettingsTabs,
  EVOLUTION_PANELS,
  HARNESS_PANELS,
} from "./AgentSettingsNavigation";
import { getCurrentWindow } from "@tauri-apps/api/window";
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
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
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

type HarnessDocEntry = {
  harnessId: string;
  target: string;
  label: string;
  path: string;
  content: string | null;
  error: string | null;
};

type DocsInfo = {
  docs?: HarnessDocEntry[];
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

const PANEL_HEADER_META: Record<
  string,
  { title: string; mode?: string; detail?: string; translateTitle?: boolean }
> = {
  pi: { title: "Pi", mode: "Native", detail: "Native RPC" },
  "pi-rust": {
    title: "Pi Rust",
    mode: "Embedded",
    detail: "Embedded Rust runtime",
  },
  "acp:codex": { title: "Codex", mode: "ACP", detail: "Codex CLI (ACP)" },
  "acp:antigravity": {
    title: "Antigravity",
    mode: "ACP",
    detail: "Antigravity CLI (ACP)",
  },
  voice: { title: "Voice", translateTitle: true },
  general: { title: "Environment (+Web)", translateTitle: true },
  bot: { title: "Bot Steward", translateTitle: true },
  orchestration: { title: "Agent Orchestration", translateTitle: true },
  cron: { title: "Scheduled Tasks", translateTitle: true },
  skills: { title: "Built-in Skills", translateTitle: true },
  remote: { title: "Remote Access", translateTitle: true },
};

function normalizeDocs(docs: DocsInfo): HarnessDocEntry[] {
  if (Array.isArray(docs.docs)) return docs.docs;
  return [
    {
      harnessId: "pi",
      target: "piAppendSystem",
      label: "Pi global appended instructions",
      path: docs.piAppendSystemPath,
      content: docs.piAppendSystem,
      error: null,
    },
    {
      harnessId: "pi-rust",
      target: "piRustAppendSystem",
      label: "Pi Rust global appended instructions",
      path: docs.piRustAppendSystemPath,
      content: docs.piRustAppendSystem,
      error: docs.piRustAppendSystemError,
    },
    {
      harnessId: "acp:codex",
      target: "codexAgents",
      label: "Codex global instructions",
      path: docs.codexAgentsPath,
      content: docs.codexAgents,
      error: null,
    },
    {
      harnessId: "acp:antigravity",
      target: "antigravityAgents",
      label: "Antigravity global instructions",
      path: docs.antigravityAgentsPath,
      content: docs.antigravityAgents,
      error: null,
    },
  ];
}

type HarnessTab = "general" | "models" | "skills" | "plugins";

const HARNESS_TABS: ReadonlyArray<readonly [HarnessTab, string]> = [
  ["models", "Models"],
  ["general", "Runtime"],
  ["skills", "Skills"],
  ["plugins", "Plugins"],
];

const ALL_PANEL_IDS = new Set<string>([
  ...HARNESS_PANELS.map((p) => p.id),
  ...EVOLUTION_PANELS.map((p) => p.id),
]);

export function AgentSettings({
  open,
  onClose,
  initialPanel = "pi",
  mode = "dialog",
}: {
  open: boolean;
  onClose: () => void;
  initialPanel?: AgentSettingsPanelId;
  mode?: "dialog" | "window";
}) {
  const t = useT();
  const isWindowMode = mode === "window";
  const connection = useAgentStore((s) => s.connection);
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
  const [docDrafts, setDocDrafts] = useState<Record<string, string>>({});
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
      const normalized = normalizeDocs(docs);
      setDocsInfo({ ...docs, docs: normalized });
      setDocDrafts(
        Object.fromEntries(
          normalized.map((entry) => [entry.target, entry.content ?? ""]),
        ),
      );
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
  }, [open, initialPanel]);

  const canQueryHost = open && (!isWindowMode || connection === "connected");
  useEffect(() => {
    if (!canQueryHost) return;
    setSettingsError("");
    void refresh();
    void loadDocs();
  }, [canQueryHost, refresh, loadDocs]);

  useEffect(() => {
    if (!isWindowMode || !isTauri()) return;
    const unlisten = listenTauriEvent<string>(
      TAURI_EVENTS.agentSettingsPanel,
      ({ payload }) => {
        if (typeof payload !== "string" || !ALL_PANEL_IDS.has(payload)) return;
        const next = payload as AgentSettingsPanelId;
        if (next === "pi") setModelsOpened(true);
        if (next === "voice") setVoiceOpened(true);
        setPanel(next);
      },
    );
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, [isWindowMode]);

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
    const docEntries = docsInfo ? normalizeDocs(docsInfo) : [];
    const docsDirty = docEntries.some(
      (entry) =>
        entry.content != null &&
        (docDrafts[entry.target] ?? "") !== entry.content,
    );
    if (
      (modelsDirty || acpModelsDirty || voiceDirty || docsDirty) &&
      !(await confirmDialog(t("You have unsaved settings. Close anyway?"), {
        title: t("Unsaved changes title"),
        kind: "warning",
      }))
    )
      return;
    setModelsDirty(false);
    setAcpModelsDirty(false);
    setVoiceDirty(false);
    onClose();
  };

  const saveDocument = async (target: string, content: string) => {
    const entry = docsInfo
      ? normalizeDocs(docsInfo).find((item) => item.target === target)
      : undefined;
    if (!entry || entry.content == null) return;
    if (
      await act(HOST_OPS.harnessDocsSave, {
        target,
        content,
        expected: entry.content,
      })
    ) {
      setDocsInfo((value) => {
        if (!value) return value;
        const nextDocs = normalizeDocs(value).map((item) =>
          item.target === target ? { ...item, content } : item,
        );
        return { ...value, docs: nextDocs };
      });
      toast.success(t("Saved"));
    }
  };

  const docEntries = docsInfo ? normalizeDocs(docsInfo) : [];
  const docByHarness = (harnessId: string) =>
    docEntries.find((entry) => entry.harnessId === harnessId);

  const isHarnessPanel = HARNESS_PANELS.some(({ id }) => id === panel);
  const activeTab: HarnessTab =
    panel === "pi" ? piTab : (acpTabs[panel] ?? (panel === "pi-rust" ? "general" : "models"));
  const showPiModels = panel === "pi" && activeTab === "models";

  const meta = PANEL_HEADER_META[panel];
  const headerInfo = meta
    ? {
        title: meta.translateTitle ? t(meta.title) : meta.title,
        mode: meta.mode ? t(meta.mode) : "",
        detail: meta.detail ? t(meta.detail) : "",
      }
    : { title: t("Agent Settings"), mode: "", detail: "" };

  const handleHeaderPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (!isWindowMode || e.button !== 0 || !isTauri()) return;
    const target = e.target as HTMLElement | null;
    if (
      target?.closest(
        "button, input, select, textarea, a, [role='tab'], [role='tablist'], [role='switch'], [data-slot='button']",
      )
    ) {
      return;
    }
    void getCurrentWindow().startDragging().catch(() => {});
  };

  const activeDevices = devices.devices.filter((d) => !d.revoked);
  const content = (
    <>
      <div className="agent-settings-layout">
          <AgentSettingsNavigation
            panel={panel}
            diagnoses={diagnoses}
            remoteEnabled={remote.enabled}
            voiceEnabled={voiceEnabled}
            windowMode={isWindowMode}
            onSelect={(id) => {
              if (id === "pi") setModelsOpened(true);
              if (id === "voice") setVoiceOpened(true);
              setPanel(id);
            }}
          />

          <div className="agent-settings-main">
            <header
              className="agent-settings-header"
              data-dialog-drag-handle={isWindowMode ? undefined : ""}
              data-tauri-drag-region={isWindowMode ? true : undefined}
              onPointerDown={isWindowMode ? handleHeaderPointerDown : undefined}
            >
              {isHarnessPanel ? (
                <AgentSettingsTabs
                  title={`${headerInfo.title} ${t("Settings")}`}
                  tabs={HARNESS_TABS.map(([id, key]) => [id, t(key)] as const)}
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
                      title={t("Refresh")}
                      aria-label={t("Refresh")}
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
                      {t("Save")}
                    </Button>
                  </>
                )}
                {panel === "remote" && remote.enabled && (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    className="text-muted-foreground hover:text-foreground"
                    title={t(
                      "Disconnect all active remote connections and invalidate session cookies",
                    )}
                    onClick={() =>
                      void act(HOST_OPS.hostRemoteDisconnectAll, {}).then((ok) => {
                        if (ok) {
                          toast.success(
                            t("Disconnected all active remote sessions"),
                          );
                        }
                      })
                    }
                  >
                    {t("Disconnect all")}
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
                    {t("Guide")}
                  </Button>
                )}
                {isHarnessPanel && (
                  <div
                    className="hidden sm:flex shrink-0 flex-col items-center justify-center gap-1 select-none text-foreground"
                    title={
                      diagnoses[panel]
                        ? `${headerInfo.title} · ${headerInfo.detail} · ${verdictMeta(diagnoses[panel], t).label}`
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
                  aria-label={t("Close")}
                  title={t("Close")}
                  onClick={() => void close()}
                  className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground/75 transition-colors outline-none hover:bg-destructive/15 hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring/50"
                >
                  <HugeiconsIcon icon={Cancel01Icon} size={14} strokeWidth={1.75} />
                </button>
              </div>
            </header>

            <div className="agent-settings-body reader-scrollbar">
              <div
                key={isWindowMode ? (canQueryHost ? "host-ready" : "host-boot") : "dialog"}
                className="agent-settings-content"
              >
                {settingsError && (
                  <div
                    role="alert"
                    className="agent-global-error rounded-xl border border-destructive/30"
                  >
                    <span>{settingsError}</span>
                    <button
                      type="button"
                      aria-label={t("Dismiss error")}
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
                {open && panel === "pi-rust" && activeTab === "general" && (() => {
                  const doc = docByHarness("pi-rust");
                  const target = doc?.target ?? "piRustAppendSystem";
                  const draft = docDrafts[target] ?? "";
                  return (
                    <>
                      <PiRustSettingsPanel />
                      <HarnessDocumentEditor
                        config={{
                          id: "agent-pi-rust-instructions",
                          label: t(doc?.label ?? "Pi Rust global appended instructions"),
                          path: doc?.path,
                          value: draft,
                          savedValue: doc?.content ?? undefined,
                          disabled: !doc || doc.content == null,
                          onChange: (value) =>
                            setDocDrafts((prev) => ({ ...prev, [target]: value })),
                          onSave: () => void saveDocument(target, draft),
                        }}
                      />
                      {doc?.error && (
                        <p role="alert" className="text-xs text-destructive">
                          {doc.error}
                        </p>
                      )}
                    </>
                  );
                })()}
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
                    const isVisible =
                      panel === harness.id && activeTab === "general";
                    if (!isVisible) return null;
                    const doc = docByHarness(harness.id);
                    const docConfig = doc
                      ? {
                          id: `agent-${harness.id.replace(":", "-")}-instructions`,
                          label: t(doc.label),
                          path: doc.path,
                          value: docDrafts[doc.target] ?? "",
                          savedValue: doc.content ?? undefined,
                          disabled: doc.content == null,
                          onChange: (value: string) =>
                            setDocDrafts((prev) => ({
                              ...prev,
                              [doc.target]: value,
                            })),
                          onSave: () =>
                            void saveDocument(
                              doc.target,
                              docDrafts[doc.target] ?? "",
                            ),
                        }
                      : undefined;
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
                    <SettingSection title={t("Reminders")}>
                      <SettingCard>
                        <SettingRow
                          htmlFor="agent-badge-switch"
                          title={t("Taskbar unread badge")}
                          info={t("Show unread count on icon and tabs")}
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
                          title={t("Completion & confirmation sound")}
                          info={t(
                            "Play when a background run finishes, fails, or awaits confirmation",
                          )}
                          control={
                            <div className="flex items-center gap-2">
                              <Button
                                type="button"
                                variant="outline"
                                size="xs"
                                className="border-border/50 text-muted-foreground hover:text-foreground"
                                onClick={() => previewAgentSound()}
                              >
                                {t("Preview")}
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
                          title={t("Desktop notifications")}
                          info={t("Notify when window is unfocused")}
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
                    </SettingSection>

                    <SettingSection title={t("Workspace & collaboration")}>
                      <SettingCard>
                        <SettingRow
                          htmlFor="agent-project-color-sync-switch"
                          title={t("Sync sidebar workspace colors")}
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
                    </SettingSection>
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
                        t(
                          "Stop remote access and clear all paired devices and settings?",
                        ),
                        {
                          title: t("Clear remote configuration"),
                          kind: "warning",
                          okLabel: t("Clear"),
                          cancelLabel: t("Cancel"),
                        },
                      ).then((confirmed) => {
                        if (!confirmed) return;
                        void act(HOST_OPS.hostRemoteReset).then((ok) => {
                          if (!ok) return;
                          setPair(null);
                          setQr("");
                          setAddress("");
                          setPort("7331");
                          toast.success(
                            t("Remote access configuration cleared"),
                          );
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
      </>
  );

  if (isWindowMode) {
    return (
      <div className="codev-settings-surface agent-settings-window">
        {content}
      </div>
    );
  }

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
        className="codev-settings-surface agent-settings-dialog sm:max-w-5xl"
      >
        <DialogTitle className="sr-only">{t("Agent Settings")}</DialogTitle>
        <DialogDescription className="sr-only">
          {t("Configure agents, capabilities, and workspace connections")}
        </DialogDescription>
        {content}
      </DialogContent>
    </Dialog>
  );
}
