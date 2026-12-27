import { useEffect, useImperativeHandle, useState, type RefObject } from "react";
import { confirmDialog } from "@/lib/confirmDialog";
import { useT } from "@/lib/i18n";
import { HugeiconsIcon } from "@hugeicons/react";
import FloppyDiskIcon from "@hugeicons/core-free-icons/FloppyDiskIcon";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  SettingDisclosure,
  SettingNote,
  SettingRow,
  SettingSecretInput,
  SettingSectionHeader,
  SettingSelect,
  SettingStatusText,
} from "@/shared/ui-primitives";
import {
  listVoiceConfig,
  readVoiceGeminiSecret,
  readVoiceSecret,
  saveVoiceConfig,
} from "./native";
import { notifyVoiceConfigChanged } from "./output";
import {
  VOICE_OPTIONS,
  isProviderAsrEnabled,
  normalizeVoiceDraft,
  resolveAsrProvider,
  toggleProviderAsr,
  type AsrConfig,
  type TtsConfig,
  type VoiceConfigInput,
  type VoiceConfigView,
} from "./types";

export type VoiceSettingsHandle = {
  refresh: () => void;
  save: () => void;
};

export function VoiceSettingsPanel({
  embedded = false,
  hideHeader = false,
  actionRef,
  onDirtyChange,
  onBusyChange,
}: {
  embedded?: boolean;
  hideHeader?: boolean;
  actionRef?: RefObject<VoiceSettingsHandle | null>;
  onDirtyChange?: (dirty: boolean) => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const t = useT();
  const [value, setValue] = useState<VoiceConfigView | null>(null);
  const [draft, setDraft] = useState<VoiceConfigInput | null>(null);
  const [key, setKey] = useState("");
  const [savedKey, setSavedKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [geminiKey, setGeminiKey] = useState("");
  const [savedGeminiKey, setSavedGeminiKey] = useState("");
  const [showGeminiKey, setShowGeminiKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const dirty =
    !!value &&
    !!draft &&
    (JSON.stringify(draft) !== JSON.stringify(normalizeVoiceDraft(value)) ||
      key !== savedKey ||
      geminiKey !== savedGeminiKey);

  const load = async () => {
    setBusy(true);
    try {
      const next = await listVoiceConfig();
      setValue(next);
      setDraft(normalizeVoiceDraft(next));
      const [secret, gSecret] = await Promise.all([
        next.hasKey ? readVoiceSecret() : Promise.resolve(""),
        next.hasGeminiKey ? readVoiceGeminiSecret() : Promise.resolve(""),
      ]);
      setKey(secret);
      setSavedKey(secret);
      setShowKey(false);
      setGeminiKey(gSecret);
      setSavedGeminiKey(gSecret);
      setShowGeminiKey(false);
      setError("");
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: load the stored configuration once
  useEffect(() => {
    void load();
  }, []);

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);

  const save = async () => {
    if (!draft) return;
    setBusy(true);
    try {
      const payload: VoiceConfigInput = {
        ...draft,
        enabled: draft.asr.enabled || draft.tts.enabled,
        asr: { ...draft.asr, provider: resolveAsrProvider(draft) },
        key,
        geminiKey,
      };
      const next = await saveVoiceConfig(payload);
      notifyVoiceConfigChanged(next);
      setValue(next);
      setDraft(normalizeVoiceDraft(next));
      const [secret, gSecret] = await Promise.all([
        next.hasKey ? readVoiceSecret() : Promise.resolve(""),
        next.hasGeminiKey ? readVoiceGeminiSecret() : Promise.resolve(""),
      ]);
      setKey(secret);
      setSavedKey(secret);
      setShowKey(false);
      setGeminiKey(gSecret);
      setSavedGeminiKey(gSecret);
      setShowGeminiKey(false);
      setError("");
      toast.success(t("Voice config saved"));
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const confirmRefresh = () => {
    if (!dirty) {
      void load();
      return;
    }
    void confirmDialog(t("You have unsaved voice settings. Reload anyway?"), {
      title: t("Unsaved changes title"),
      kind: "warning",
    }).then((confirmed) => {
      if (confirmed) void load();
    });
  };

  useImperativeHandle(actionRef, () => ({
    refresh: confirmRefresh,
    save: () => void save(),
  }));

  if (!value || !draft) {
    return (
      <div className="p-4 text-xs text-muted-foreground">
        {t("Reading voice config…")}
      </div>
    );
  }

  const mimoAsrOn = isProviderAsrEnabled(draft, "mimo");
  const geminiAsrOn = isProviderAsrEnabled(draft, "gemini_live");

  const updateAsr = (change: Partial<AsrConfig>) => {
    setDraft((current) =>
      current ? { ...current, asr: { ...current.asr, ...change } } : current,
    );
  };
  const updateTts = (change: Partial<TtsConfig>) => {
    setDraft((current) => {
      if (!current) return current;
      const nextTts = { ...current.tts, ...change };
      return {
        ...current,
        enabled: current.asr.enabled || nextTts.enabled,
        tts: nextTts,
      };
    });
  };

  const toggleShowKey = () =>
    void (async () => {
      if (showKey) {
        setShowKey(false);
        return;
      }
      if (!key && value.hasKey) setKey(await readVoiceSecret());
      setShowKey(true);
    })();

  const toggleShowGeminiKey = () =>
    void (async () => {
      if (showGeminiKey) {
        setShowGeminiKey(false);
        return;
      }
      if (!geminiKey && value.hasGeminiKey)
        setGeminiKey(await readVoiceGeminiSecret());
      setShowGeminiKey(true);
    })();

  const mimoActive = mimoAsrOn || draft.tts.enabled;
  const mimoStatusLabel =
    mimoAsrOn && draft.tts.enabled
      ? t("Active input · playback on")
      : mimoAsrOn
        ? t("Active input")
        : draft.tts.enabled
          ? t("Playback on")
          : t("Disabled");

  const content = (
    <div className="space-y-3">
      {!hideHeader && (
        <SettingSectionHeader
          title={t("Voice")}
          actions={
            <div className="flex items-center gap-1.5">
              <Button
                size="icon-sm"
                variant="ghost"
                disabled={busy}
                title={t("Refresh")}
                aria-label={t("Refresh")}
                onClick={confirmRefresh}
              >
                <HugeiconsIcon
                  icon={Refresh01Icon}
                  size={14}
                  className={busy ? "animate-spin" : undefined}
                />
              </Button>
              <Button
                size="xs"
                disabled={busy || !dirty}
                onClick={() => void save()}
              >
                <HugeiconsIcon icon={FloppyDiskIcon} size={13} />
                {t("Save")}
              </Button>
            </div>
          }
        />
      )}

      {error && (
        <SettingNote tone="destructive" role="alert">
          {error}
        </SettingNote>
      )}

      <SettingDisclosure
        title={t("Xiaomi MiMo")}
        defaultOpen={mimoActive || !geminiAsrOn}
        summary={
          <SettingStatusText
            tone={mimoActive ? "active" : "muted"}
            label={mimoStatusLabel}
          />
        }
      >
        <SettingRow htmlFor="voice-mimo-key" title="API Key">
          <SettingSecretInput
            id="voice-mimo-key"
            toggleLabel="API Key"
            value={key}
            placeholder={t("Enter API Key")}
            show={showKey}
            disabled={busy}
            onChange={setKey}
            onToggleShow={toggleShowKey}
          />
        </SettingRow>
        <SettingRow
          htmlFor="voice-mimo-asr-switch"
          title={t("Voice input")}
          control={
            <Switch
              id="voice-mimo-asr-switch"
              checked={mimoAsrOn}
              onCheckedChange={(enabled) =>
                setDraft((current) =>
                  current
                    ? toggleProviderAsr(current, "mimo", enabled)
                    : current,
                )
              }
              disabled={busy}
              aria-label={t("Enable Xiaomi MiMo voice input")}
            />
          }
        />
        {mimoAsrOn && (
          <SettingRow
            indented
            title={t("Recognition language")}
            control={
              <SettingSelect<AsrConfig["language"]>
                value={draft.asr.language}
                ariaLabel={t("Recognition language")}
                disabled={busy}
                onValueChange={(language) => updateAsr({ language })}
                options={[
                  { value: "zh", label: t("Chinese") },
                  { value: "en", label: t("English") },
                  { value: "auto", label: t("Auto detect") },
                ]}
              />
            }
          />
        )}
        <SettingRow
          htmlFor="voice-mimo-tts-switch"
          title={t("Voice playback")}
          control={
            <Switch
              id="voice-mimo-tts-switch"
              checked={draft.tts.enabled}
              onCheckedChange={(enabled) => updateTts({ enabled })}
              disabled={busy}
              aria-label={t("Enable voice playback")}
            />
          }
        />
        {draft.tts.enabled && (
          <>
            <SettingRow
              indented
              title={t("Playback voice")}
              control={
                <SettingSelect
                  value={draft.tts.voice}
                  ariaLabel={t("Playback voice")}
                  disabled={busy}
                  onValueChange={(voice) => updateTts({ voice })}
                  options={VOICE_OPTIONS.map(([id, label]) => ({
                    value: id,
                    label: id === "mimo_default" ? t(label) : label,
                  }))}
                />
              }
            />
            <SettingRow
              indented
              title={t("Playback mode")}
              control={
                <SettingSelect<TtsConfig["mode"]>
                  value={draft.tts.mode}
                  ariaLabel={t("Playback mode")}
                  disabled={busy}
                  onValueChange={(mode) => updateTts({ mode })}
                  options={[
                    { value: "manual", label: t("Click to play") },
                    { value: "auto", label: t("Auto play") },
                  ]}
                />
              }
            />
          </>
        )}
      </SettingDisclosure>

      <SettingDisclosure
        title="Gemini Live"
        defaultOpen={geminiAsrOn || Boolean(geminiKey)}
        summary={
          <SettingStatusText
            tone={geminiAsrOn ? "active" : "muted"}
            label={geminiAsrOn ? t("Active input") : t("Disabled")}
          />
        }
      >
        <SettingRow htmlFor="voice-gemini-key" title="API Key">
          <SettingSecretInput
            id="voice-gemini-key"
            toggleLabel="API Key"
            value={geminiKey}
            placeholder={t("Enter API Key")}
            show={showGeminiKey}
            disabled={busy}
            onChange={setGeminiKey}
            onToggleShow={toggleShowGeminiKey}
          />
        </SettingRow>
        <SettingRow
          htmlFor="voice-gemini-asr-switch"
          title={t("Voice input")}
          info={t(
            "Realtime streaming transcription with auto language detection",
          )}
          control={
            <Switch
              id="voice-gemini-asr-switch"
              checked={geminiAsrOn}
              onCheckedChange={(enabled) =>
                setDraft((current) =>
                  current
                    ? toggleProviderAsr(current, "gemini_live", enabled)
                    : current,
                )
              }
              disabled={busy}
              aria-label={t("Enable Gemini Live voice input")}
            />
          }
        />
      </SettingDisclosure>
    </div>
  );

  if (embedded) return content;

  return (
    <div className="reader-scrollbar min-h-0 flex-1 overflow-auto p-3 sm:p-4">
      {content}
    </div>
  );
}
