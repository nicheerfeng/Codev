import { useEffect, useState } from "react";
import { confirmDialog } from "@/lib/confirmDialog";
import { HugeiconsIcon } from "@hugeicons/react";
import FloppyDiskIcon from "@hugeicons/core-free-icons/FloppyDiskIcon";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import ViewIcon from "@hugeicons/core-free-icons/ViewIcon";
import ViewOffIcon from "@hugeicons/core-free-icons/ViewOffIcon";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  SettingCard,
  SettingRow,
  SettingSectionHeader,
} from "@/shared/ui-primitives";
import {
  listVoiceConfig,
  readVoiceGeminiSecret,
  readVoiceSecret,
  saveVoiceConfig,
} from "./native";
import { notifyVoiceScopeConfigChanged } from "./output";
import {
  VOICE_OPTIONS,
  isProviderAsrEnabled,
  normalizeVoiceDraft,
  resolveAsrProvider,
  toggleProviderAsr,
  type AsrConfig,
  type TtsConfig,
  type VoiceConfigInput,
  type VoiceScopeView,
} from "./types";

const SCOPE = "pi" as const;

function ProviderCardHeader({
  title,
  subtitle,
  badge,
}: {
  title: string;
  subtitle: string;
  badge?: string;
}) {
  return (
    <div className="flex items-center justify-between gap-3 bg-muted/45 px-4 py-2.5">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <h4 className="text-xs font-semibold text-foreground">{title}</h4>
          {badge && (
            <span className="inline-flex h-4 items-center rounded-full border border-accent/30 bg-accent/15 px-1.5 text-[10px] font-medium text-accent">
              {badge}
            </span>
          )}
        </div>
        <p className="mt-0.5 text-[11px] text-muted-foreground">{subtitle}</p>
      </div>
    </div>
  );
}

function SecretInputRow({
  id,
  title,
  value,
  placeholder,
  show,
  disabled,
  onChange,
  onToggleShow,
}: {
  id: string;
  title: string;
  value: string;
  placeholder: string;
  show: boolean;
  disabled: boolean;
  onChange: (next: string) => void;
  onToggleShow: () => void;
}) {
  return (
    <SettingRow htmlFor={id} title={title}>
      <div className="flex items-center gap-2">
        <Input
          id={id}
          type={show ? "text" : "password"}
          value={value}
          placeholder={placeholder}
          disabled={disabled}
          autoComplete="off"
          onChange={(event) => onChange(event.target.value)}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={disabled}
          aria-label={show ? `隐藏 ${title}` : `查看 ${title}`}
          title={show ? `隐藏 ${title}` : `查看 ${title}`}
          onClick={onToggleShow}
        >
          <HugeiconsIcon icon={show ? ViewOffIcon : ViewIcon} size={14} />
        </Button>
      </div>
    </SettingRow>
  );
}

export function VoiceSettingsPanel({
  embedded = false,
  onDirtyChange,
}: {
  embedded?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [value, setValue] = useState<VoiceScopeView | null>(null);
  const [draft, setDraft] = useState<VoiceConfigInput | null>(null);
  const [key, setKey] = useState("");
  const [savedKey, setSavedKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [geminiKey, setGeminiKey] = useState("");
  const [savedGeminiKey, setSavedGeminiKey] = useState("");
  const [showGeminiKey, setShowGeminiKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [path, setPath] = useState("");

  const dirty =
    !!value &&
    !!draft &&
    (JSON.stringify(draft) !== JSON.stringify(normalizeVoiceDraft(value)) ||
      key !== savedKey ||
      geminiKey !== savedGeminiKey);

  const load = async () => {
    setBusy(true);
    try {
      const all = await listVoiceConfig();
      const next = all[SCOPE];
      setValue(next);
      setDraft(normalizeVoiceDraft(next));
      setPath(all.path);
      const [secret, gSecret] = await Promise.all([
        next.hasKey ? readVoiceSecret(SCOPE) : Promise.resolve(""),
        next.hasGeminiKey ? readVoiceGeminiSecret(SCOPE) : Promise.resolve(""),
      ]);
      setKey(secret);
      setSavedKey(secret);
      setShowKey(false);
      setGeminiKey(gSecret);
      setSavedGeminiKey(gSecret);
      setShowGeminiKey(false);
      setMessage("");
    } catch (error) {
      setMessage(String(error));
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

  const save = async () => {
    setBusy(true);
    try {
      const payload: VoiceConfigInput = {
        ...draft,
        enabled: draft.asr.enabled || draft.tts.enabled,
        asr: { ...draft.asr, provider: resolveAsrProvider(draft) },
        key,
        geminiKey,
      };
      const all = await saveVoiceConfig(SCOPE, payload);
      const next = all[SCOPE];
      notifyVoiceScopeConfigChanged(next);
      setValue(next);
      setDraft(normalizeVoiceDraft(next));
      const [secret, gSecret] = await Promise.all([
        next.hasKey ? readVoiceSecret(SCOPE) : Promise.resolve(""),
        next.hasGeminiKey ? readVoiceGeminiSecret(SCOPE) : Promise.resolve(""),
      ]);
      setKey(secret);
      setSavedKey(secret);
      setShowKey(false);
      setGeminiKey(gSecret);
      setSavedGeminiKey(gSecret);
      setShowGeminiKey(false);
      setMessage("已保存");
      toast.success("Agent 语音配置已保存");
    } catch (error) {
      setMessage(String(error));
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

  const toggleShowKey = () =>
    void (async () => {
      if (showKey) {
        setShowKey(false);
        return;
      }
      if (!key && value.hasKey) setKey(await readVoiceSecret(SCOPE));
      setShowKey(true);
    })();

  const toggleShowGeminiKey = () =>
    void (async () => {
      if (showGeminiKey) {
        setShowGeminiKey(false);
        return;
      }
      if (!geminiKey && value.hasGeminiKey)
        setGeminiKey(await readVoiceGeminiSecret(SCOPE));
      setShowGeminiKey(true);
    })();

  const content = (
    <div className="space-y-4">
      <SettingSectionHeader
        title="语音输入与朗读"
        description="按服务商独立配置；两家的语音输入开关互斥，打开其中一个会自动关闭另一个"
        actions={
          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={confirmRefresh}
            >
              <HugeiconsIcon icon={Refresh01Icon} size={14} />
              刷新
            </Button>
            <Button size="sm" disabled={busy} onClick={() => void save()}>
              <HugeiconsIcon icon={FloppyDiskIcon} size={14} />
              保存
            </Button>
          </div>
        }
      />

      <SettingCard>
        <ProviderCardHeader
          title="小米 MiMo"
          subtitle="提供语音输入与助手回复朗读"
          badge={mimoAsrOn ? "当前输入" : undefined}
        />
        <SecretInputRow
          id="voice-mimo-key"
          title="API Key"
          value={key}
          placeholder="填写小米 MiMo API Key"
          show={showKey}
          disabled={busy}
          onChange={setKey}
          onToggleShow={toggleShowKey}
        />
        <SettingRow
          htmlFor="voice-mimo-asr-switch"
          title="语音输入"
          description="mimo-v2.5-asr · 录音结束后流式上屏"
          control={
            <div className="flex items-center gap-2">
              <Select
                value={draft.asr.language}
                onValueChange={(language) =>
                  updateAsr({ language: language as AsrConfig["language"] })
                }
                disabled={busy}
              >
                <SelectTrigger size="sm" aria-label="识别语言" className="w-24">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="zh">中文</SelectItem>
                  <SelectItem value="en">英文</SelectItem>
                  <SelectItem value="auto">自动检测</SelectItem>
                </SelectContent>
              </Select>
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
            </div>
          }
        />
        <SettingRow
          htmlFor="voice-mimo-tts-switch"
          title="语音播放"
          description="mimo-v2.5-tts · 助手回复朗读"
          control={
            <div className="flex items-center gap-2">
              <Select
                value={draft.tts.voice}
                onValueChange={(voice) => updateTts({ voice })}
                disabled={busy}
              >
                <SelectTrigger size="sm" aria-label="朗读音色" className="w-24">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {VOICE_OPTIONS.map(([id, label]) => (
                    <SelectItem key={id} value={id}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select
                value={draft.tts.mode}
                onValueChange={(mode) =>
                  updateTts({ mode: mode as TtsConfig["mode"] })
                }
                disabled={busy}
              >
                <SelectTrigger size="sm" aria-label="播放方式" className="w-28">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="manual">点击播放</SelectItem>
                  <SelectItem value="auto">自动播放</SelectItem>
                </SelectContent>
              </Select>
              <Switch
                id="voice-mimo-tts-switch"
                checked={draft.tts.enabled}
                onCheckedChange={(enabled) => updateTts({ enabled })}
                disabled={busy}
                aria-label="启用语音播放"
              />
            </div>
          }
        />
      </SettingCard>

      <SettingCard>
        <ProviderCardHeader
          title="Gemini Live"
          subtitle="Google AI Studio · 实时流式语音转文字（与小米输入互斥）"
          badge={geminiAsrOn ? "当前输入" : undefined}
        />
        <SecretInputRow
          id="voice-gemini-key"
          title="API Key"
          value={geminiKey}
          placeholder="填写 Google AI Studio API Key"
          show={showGeminiKey}
          disabled={busy}
          onChange={setGeminiKey}
          onToggleShow={toggleShowGeminiKey}
        />
        <SettingRow
          htmlFor="voice-gemini-asr-switch"
          title="语音输入"
          description="gemini-4-live WebSocket · 边说边转写，自动检测语言"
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
      </SettingCard>

      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span className="min-w-0 truncate font-mono text-[10px]" title={path}>
          {path ? `本地 DPAPI 加密存储：${path}` : "本地 DPAPI 加密存储"}
        </span>
        {message && <span>{message}</span>}
      </div>
    </div>
  );

  if (embedded) return content;

  return (
    <div className="reader-scrollbar min-h-0 flex-1 overflow-auto p-3 sm:p-4">
      {content}
    </div>
  );
}
