import { useEffect, useState } from "react";
import { confirmDialog } from "@/lib/confirmDialog";
import { HugeiconsIcon } from "@hugeicons/react";
import FloppyDiskIcon from "@hugeicons/core-free-icons/FloppyDiskIcon";
import Key01Icon from "@hugeicons/core-free-icons/Key01Icon";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import ViewIcon from "@hugeicons/core-free-icons/ViewIcon";
import ViewOffIcon from "@hugeicons/core-free-icons/ViewOffIcon";
import VolumeHighIcon from "@hugeicons/core-free-icons/VolumeHighIcon";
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
  resolveAsrProvider,
  type AsrConfig,
  type AsrProvider,
  type TtsConfig,
  type VoiceConfigInput,
  type VoiceScopeView,
} from "./types";

function cloneInput(value: VoiceScopeView): VoiceConfigInput {
  return {
    enabled: value.enabled,
    asr: { ...value.asr, provider: resolveAsrProvider(value) },
    tts: { ...value.tts },
  };
}

const SCOPE = "pi" as const;

function ProviderToggle({
  value,
  disabled,
  onChange,
}: {
  value: AsrProvider;
  disabled: boolean;
  onChange: (next: AsrProvider) => void;
}) {
  const options: Array<{ id: AsrProvider; label: string; title: string }> = [
    {
      id: "mimo",
      label: "小米 MiMo",
      title: "mimo-v2.5-asr：录音结束后流式上屏，使用小米 API Key",
    },
    {
      id: "gemini_live",
      label: "Gemini Live",
      title: "gemini-4-live WebSocket：边说边实时转写，使用 Google AI Studio Key",
    },
  ];
  return (
    <div
      role="group"
      aria-label="语音输入引擎"
      className="inline-flex rounded-md border border-border/70 bg-muted/40 p-0.5"
    >
      {options.map((item) => {
        const selected = value === item.id;
        return (
          <button
            key={item.id}
            type="button"
            disabled={disabled}
            title={item.title}
            aria-pressed={selected}
            onClick={() => onChange(item.id)}
            className={`rounded-sm px-2.5 py-1 text-[11px] font-medium transition-colors disabled:opacity-50 ${
              selected
                ? "bg-background text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {item.label}
          </button>
        );
      })}
    </div>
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
    (JSON.stringify(draft) !== JSON.stringify(cloneInput(value)) ||
      key !== savedKey ||
      geminiKey !== savedGeminiKey);

  const load = async () => {
    setBusy(true);
    try {
      const all = await listVoiceConfig();
      const next = all[SCOPE];
      setValue(next);
      setDraft(cloneInput(next));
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

  const provider = resolveAsrProvider(draft);

  const updateAsr = (change: Partial<AsrConfig>) => {
    setDraft((current) =>
      current ? { ...current, asr: { ...current.asr, ...change } } : current,
    );
  };
  const updateTts = (change: Partial<TtsConfig>) => {
    setDraft((current) =>
      current ? { ...current, tts: { ...current.tts, ...change } } : current,
    );
  };
  const save = async () => {
    setBusy(true);
    try {
      const all = await saveVoiceConfig(SCOPE, {
        ...draft,
        asr: { ...draft.asr, provider },
        key,
        geminiKey,
      });
      const next = all[SCOPE];
      notifyVoiceScopeConfigChanged(next);
      setValue(next);
      setDraft(cloneInput(next));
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

  const asrHint =
    provider === "gemini_live"
      ? "gemini-4-live WebSocket 实时流式输入（自动检测语言）"
      : "mimo-v2.5-asr 录音结束后 SSE 流式上屏";

  if (embedded) {
    return (
      <div className="space-y-4">
        <SettingSectionHeader
          title="语音输入与朗读"
          description="语音输入支持小米 MiMo 与 Gemini Live 二选一；朗读继续复用小米 API Key"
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
          <SettingRow
            htmlFor="voice-enabled-switch"
            title="启用语音功能"
            control={
              <Switch
                id="voice-enabled-switch"
                checked={draft.enabled}
                onCheckedChange={(enabled) =>
                  setDraft((current) =>
                    current ? { ...current, enabled } : current,
                  )
                }
                disabled={busy}
                aria-label="启用语音功能"
              />
            }
          />
          <SettingRow
            title="语音输入引擎"
            description="二者互斥，同时仅使用一种"
            control={
              <ProviderToggle
                value={provider}
                disabled={busy || !draft.enabled}
                onChange={(nextProvider) =>
                  updateAsr({ provider: nextProvider })
                }
              />
            }
          />
          {provider === "gemini_live" && (
            <SettingRow
              title="Gemini API Key"
              description={
                <span className="text-[10px] text-muted-foreground">
                  Google AI Studio Key（DPAPI 加密保存于本地）
                </span>
              }
            >
              <div className="flex items-center gap-2">
                <Input
                  type={showGeminiKey ? "text" : "password"}
                  value={geminiKey}
                  placeholder="填写 Google AI Studio API Key"
                  disabled={busy}
                  autoComplete="off"
                  onChange={(event) => setGeminiKey(event.target.value)}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={busy}
                  aria-label={
                    showGeminiKey ? "隐藏 Gemini API Key" : "查看 Gemini API Key"
                  }
                  title={
                    showGeminiKey ? "隐藏 Gemini API Key" : "查看 Gemini API Key"
                  }
                  onClick={toggleShowGeminiKey}
                >
                  <HugeiconsIcon
                    icon={showGeminiKey ? ViewOffIcon : ViewIcon}
                    size={14}
                  />
                </Button>
              </div>
            </SettingRow>
          )}
          <SettingRow
            title={
              provider === "gemini_live"
                ? "小米 API Key（朗读用）"
                : "小米 API Key"
            }
            description={
              <span className="font-mono text-[10px]" title={path}>
                {path}
              </span>
            }
          >
            <div className="flex items-center gap-2">
              <Input
                type={showKey ? "text" : "password"}
                value={key}
                placeholder="填写小米 MiMo API Key"
                disabled={busy}
                autoComplete="off"
                onChange={(event) => setKey(event.target.value)}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                disabled={busy}
                aria-label={showKey ? "隐藏 API Key" : "查看 API Key"}
                title={showKey ? "隐藏 API Key" : "查看 API Key"}
                onClick={toggleShowKey}
              >
                <HugeiconsIcon
                  icon={showKey ? ViewOffIcon : ViewIcon}
                  size={14}
                />
              </Button>
            </div>
          </SettingRow>
          <SettingRow
            title="语音输入"
            description={asrHint}
            control={
              <div className="flex items-center gap-2">
                {provider === "mimo" && (
                  <Select
                    value={draft.asr.language}
                    onValueChange={(language) =>
                      updateAsr({ language: language as AsrConfig["language"] })
                    }
                    disabled={busy || !draft.enabled}
                  >
                    <SelectTrigger
                      size="sm"
                      aria-label="识别语言"
                      className="w-24"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="zh">中文</SelectItem>
                      <SelectItem value="en">英文</SelectItem>
                      <SelectItem value="auto">自动检测</SelectItem>
                    </SelectContent>
                  </Select>
                )}
                <Switch
                  checked={draft.asr.enabled}
                  onCheckedChange={(enabled) => updateAsr({ enabled })}
                  disabled={busy || !draft.enabled}
                  aria-label="启用语音输入"
                />
              </div>
            }
          />
          <SettingRow
            title="语音播放"
            description="助手回复朗读（小米 MiMo TTS）"
            control={
              <div className="flex items-center gap-2">
                <Select
                  value={draft.tts.voice}
                  onValueChange={(voice) => updateTts({ voice })}
                  disabled={busy || !draft.enabled}
                >
                  <SelectTrigger
                    size="sm"
                    aria-label="朗读音色"
                    className="w-24"
                  >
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
                  disabled={busy || !draft.enabled}
                >
                  <SelectTrigger
                    size="sm"
                    aria-label="播放方式"
                    className="w-28"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="manual">点击播放</SelectItem>
                    <SelectItem value="auto">自动播放</SelectItem>
                  </SelectContent>
                </Select>
                <Switch
                  checked={draft.tts.enabled}
                  onCheckedChange={(enabled) => updateTts({ enabled })}
                  disabled={busy || !draft.enabled}
                  aria-label="启用语音播放"
                />
              </div>
            }
          />
        </SettingCard>
        {message && (
          <p className="text-[11px] text-muted-foreground">{message}</p>
        )}
      </div>
    );
  }

  return (
    <div className="reader-scrollbar min-h-0 flex-1 overflow-auto p-3 sm:p-4">
      <div className="mb-4 flex items-start gap-3">
        <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent/15 text-accent">
          <HugeiconsIcon icon={VolumeHighIcon} size={17} />
        </div>
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-medium">语音输入与朗读</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            语音输入支持小米 MiMo 与 Gemini Live 二选一；朗读继续复用小米 API Key
          </p>
        </div>
        <Switch
          checked={draft.enabled}
          onCheckedChange={(enabled) =>
            setDraft((current) => (current ? { ...current, enabled } : current))
          }
          disabled={busy}
          aria-label="启用语音功能"
        />
      </div>

      <section className="mb-3 flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 p-3">
        <div className="min-w-0">
          <h3 className="text-xs font-medium">语音输入引擎</h3>
          <p className="mt-0.5 text-[10px] text-muted-foreground">
            二者互斥，同时仅使用一种
          </p>
        </div>
        <ProviderToggle
          value={provider}
          disabled={busy || !draft.enabled}
          onChange={(nextProvider) => updateAsr({ provider: nextProvider })}
        />
      </section>

      {provider === "gemini_live" && (
        <section className="mb-3 space-y-2 rounded-lg border border-border/70 p-3">
          <div className="flex min-w-0 items-center gap-2">
            <HugeiconsIcon icon={Key01Icon} size={14} />
            <h3 className="shrink-0 text-xs font-medium">Gemini API Key</h3>
            <p className="min-w-0 flex-1 truncate text-right text-[10px] text-muted-foreground">
              Google AI Studio（DPAPI 加密）
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Input
              type={showGeminiKey ? "text" : "password"}
              value={geminiKey}
              placeholder="填写 Google AI Studio API Key"
              disabled={busy}
              autoComplete="off"
              onChange={(event) => setGeminiKey(event.target.value)}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={busy}
              aria-label={
                showGeminiKey ? "隐藏 Gemini API Key" : "查看 Gemini API Key"
              }
              title={
                showGeminiKey ? "隐藏 Gemini API Key" : "查看 Gemini API Key"
              }
              onClick={toggleShowGeminiKey}
            >
              <HugeiconsIcon
                icon={showGeminiKey ? ViewOffIcon : ViewIcon}
                size={14}
              />
            </Button>
          </div>
        </section>
      )}

      <section className="space-y-2 rounded-lg border border-border/70 p-3">
        <div className="flex min-w-0 items-center gap-2">
          <HugeiconsIcon icon={Key01Icon} size={14} />
          <h3 className="shrink-0 text-xs font-medium">
            {provider === "gemini_live"
              ? "小米 API Key（朗读用）"
              : "小米 API Key"}
          </h3>
          <p
            className="min-w-0 flex-1 truncate text-right text-[10px] text-muted-foreground"
            title={path}
          >
            {path}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Input
            type={showKey ? "text" : "password"}
            value={key}
            placeholder="填写小米 MiMo API Key"
            disabled={busy}
            autoComplete="off"
            onChange={(event) => setKey(event.target.value)}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={busy}
            aria-label={showKey ? "隐藏 API Key" : "查看 API Key"}
            title={showKey ? "隐藏 API Key" : "查看 API Key"}
            onClick={toggleShowKey}
          >
            <HugeiconsIcon icon={showKey ? ViewOffIcon : ViewIcon} size={14} />
          </Button>
        </div>
      </section>

      <div className="mt-3 grid grid-cols-1 gap-2">
        <section className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-border/70 p-3">
          <div className="min-w-0">
            <h3 className="shrink-0 text-xs font-medium">语音输入</h3>
            <p className="text-[10px] text-muted-foreground">{asrHint}</p>
          </div>
          {provider === "mimo" && (
            <Select
              value={draft.asr.language}
              onValueChange={(language) =>
                updateAsr({ language: language as AsrConfig["language"] })
              }
              disabled={busy || !draft.enabled}
            >
              <SelectTrigger aria-label="识别语言" className="w-24">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="zh">中文</SelectItem>
                <SelectItem value="en">英文</SelectItem>
                <SelectItem value="auto">自动检测</SelectItem>
              </SelectContent>
            </Select>
          )}
          <Switch
            checked={draft.asr.enabled}
            onCheckedChange={(enabled) => updateAsr({ enabled })}
            disabled={busy || !draft.enabled}
            className="ml-auto shrink-0"
            aria-label="启用语音输入"
          />
        </section>
        <section className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-border/70 p-3">
          <h3 className="shrink-0 text-xs font-medium">语音播放</h3>
          <Select
            value={draft.tts.voice}
            onValueChange={(voice) => updateTts({ voice })}
            disabled={busy || !draft.enabled}
          >
            <SelectTrigger aria-label="朗读音色" className="w-24">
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
            disabled={busy || !draft.enabled}
          >
            <SelectTrigger aria-label="播放方式" className="w-28">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="manual">点击播放</SelectItem>
              <SelectItem value="auto">自动播放</SelectItem>
            </SelectContent>
          </Select>
          <Switch
            checked={draft.tts.enabled}
            onCheckedChange={(enabled) => updateTts({ enabled })}
            disabled={busy || !draft.enabled}
            className="ml-auto shrink-0"
            aria-label="启用语音播放"
          />
        </section>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={busy} onClick={() => void save()}>
          <HugeiconsIcon icon={FloppyDiskIcon} size={14} />
          保存
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={confirmRefresh}
        >
          <HugeiconsIcon icon={Refresh01Icon} size={14} />
          刷新
        </Button>
        {message && (
          <span className="text-[10px] text-muted-foreground">{message}</span>
        )}
      </div>
    </div>
  );
}
