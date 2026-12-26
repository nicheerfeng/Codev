import { useEffect, useImperativeHandle, useState, type RefObject } from "react";
import { confirmDialog } from "@/lib/confirmDialog";
import { cn } from "@/lib/utils";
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

function ProviderStatus({ active, label }: { active: boolean; label: string }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 text-[11px]",
        active ? "text-foreground/75" : "text-muted-foreground/60",
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          active ? "bg-emerald-500/80" : "bg-muted-foreground/40",
        )}
      />
      {label}
    </span>
  );
}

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
      toast.success("语音配置已保存");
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
    void confirmDialog("有未保存的语音设置，确定刷新？", {
      title: "未保存的更改",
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
        正在读取语音配置…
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
      ? "当前输入 · 朗读已开"
      : mimoAsrOn
        ? "当前输入"
        : draft.tts.enabled
          ? "朗读已开"
          : "未启用";

  const content = (
    <div className="space-y-3">
      {!hideHeader && (
        <SettingSectionHeader
          title="语音"
          actions={
            <div className="flex items-center gap-1.5">
              <Button
                size="icon-sm"
                variant="ghost"
                disabled={busy}
                title="刷新"
                aria-label="刷新"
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
                保存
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
        title="小米 MiMo"
        defaultOpen={mimoActive || !geminiAsrOn}
        summary={<ProviderStatus active={mimoActive} label={mimoStatusLabel} />}
      >
        <SettingRow htmlFor="voice-mimo-key" title="API Key">
          <SettingSecretInput
            id="voice-mimo-key"
            toggleLabel="API Key"
            value={key}
            placeholder="输入 API Key"
            show={showKey}
            disabled={busy}
            onChange={setKey}
            onToggleShow={toggleShowKey}
          />
        </SettingRow>
        <SettingRow
          htmlFor="voice-mimo-asr-switch"
          title="语音输入"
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
              aria-label="启用小米 MiMo 语音输入"
            />
          }
        />
        {mimoAsrOn && (
          <SettingRow
            indented
            title="识别语言"
            control={
              <SettingSelect<AsrConfig["language"]>
                value={draft.asr.language}
                ariaLabel="识别语言"
                disabled={busy}
                onValueChange={(language) => updateAsr({ language })}
                options={[
                  { value: "zh", label: "中文" },
                  { value: "en", label: "英文" },
                  { value: "auto", label: "自动检测" },
                ]}
              />
            }
          />
        )}
        <SettingRow
          htmlFor="voice-mimo-tts-switch"
          title="语音播放"
          control={
            <Switch
              id="voice-mimo-tts-switch"
              checked={draft.tts.enabled}
              onCheckedChange={(enabled) => updateTts({ enabled })}
              disabled={busy}
              aria-label="启用语音播放"
            />
          }
        />
        {draft.tts.enabled && (
          <>
            <SettingRow
              indented
              title="朗读音色"
              control={
                <SettingSelect
                  value={draft.tts.voice}
                  ariaLabel="朗读音色"
                  disabled={busy}
                  onValueChange={(voice) => updateTts({ voice })}
                  options={VOICE_OPTIONS.map(([id, label]) => ({
                    value: id,
                    label,
                  }))}
                />
              }
            />
            <SettingRow
              indented
              title="播放方式"
              control={
                <SettingSelect<TtsConfig["mode"]>
                  value={draft.tts.mode}
                  ariaLabel="播放方式"
                  disabled={busy}
                  onValueChange={(mode) => updateTts({ mode })}
                  options={[
                    { value: "manual", label: "点击播放" },
                    { value: "auto", label: "自动播放" },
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
          <ProviderStatus
            active={geminiAsrOn}
            label={geminiAsrOn ? "当前输入" : "未启用"}
          />
        }
      >
        <SettingRow htmlFor="voice-gemini-key" title="API Key">
          <SettingSecretInput
            id="voice-gemini-key"
            toggleLabel="API Key"
            value={geminiKey}
            placeholder="输入 API Key"
            show={showGeminiKey}
            disabled={busy}
            onChange={setGeminiKey}
            onToggleShow={toggleShowGeminiKey}
          />
        </SettingRow>
        <SettingRow
          htmlFor="voice-gemini-asr-switch"
          title="语音输入"
          info="实时流式转写，自动检测语言"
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
              aria-label="启用 Gemini Live 语音输入"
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
