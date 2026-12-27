export type VoiceMode = "manual" | "auto";

export type AsrProvider = "mimo" | "gemini_live";

export type AsrConfig = {
  language: "zh" | "en" | "auto";
  enabled: boolean;
  provider?: AsrProvider;
};

export type TtsConfig = {
  voice: string;
  mode: VoiceMode;
  enabled: boolean;
};

export type VoiceConfigView = {
  enabled: boolean;
  asr: AsrConfig;
  tts: TtsConfig;
  hasKey: boolean;
  hasGeminiKey?: boolean;
  path: string;
};

export type VoiceConfigInput = {
  enabled: boolean;
  asr: AsrConfig;
  tts: TtsConfig;
  key?: string;
  geminiKey?: string;
};

export type VoiceStreamEvent = {
  streamId: number;
  kind: "asr" | "tts";
  text?: string | null;
  audio?: string | null;
  done: boolean;
  error?: string | null;
};

export const VOICE_OPTIONS = [
  ["mimo_default", "Default"],
  ["冰糖", "冰糖"],
  ["茉莉", "茉莉"],
  ["苏打", "苏打"],
  ["白桦", "白桦"],
  ["Mia", "Mia"],
  ["Chloe", "Chloe"],
  ["Milo", "Milo"],
  ["Dean", "Dean"],
] as const;

export function resolveAsrProvider(
  config: Pick<VoiceConfigView, "asr"> | null | undefined,
): AsrProvider {
  return config?.asr.provider === "gemini_live" ? "gemini_live" : "mimo";
}

export function isAsrReady(config: VoiceConfigView | null | undefined): boolean {
  if (!config?.enabled || !config.asr.enabled) return false;
  return resolveAsrProvider(config) === "gemini_live"
    ? Boolean(config.hasGeminiKey)
    : Boolean(config.hasKey);
}

export function isTtsReady(config: VoiceConfigView | null | undefined): boolean {
  return Boolean(config?.enabled && config.tts.enabled && config.hasKey);
}

export function normalizeVoiceDraft(value: VoiceConfigView): VoiceConfigInput {
  const provider = resolveAsrProvider(value);
  const asrEnabled = value.enabled && value.asr.enabled;
  const ttsEnabled = value.enabled && value.tts.enabled;
  return {
    enabled: asrEnabled || ttsEnabled,
    asr: { ...value.asr, provider, enabled: asrEnabled },
    tts: { ...value.tts, enabled: ttsEnabled },
  };
}

export function toggleProviderAsr(
  draft: VoiceConfigInput,
  provider: AsrProvider,
  enabled: boolean,
): VoiceConfigInput {
  const nextAsr = {
    ...draft.asr,
    provider: enabled ? provider : resolveAsrProvider(draft),
    enabled,
  };
  return {
    ...draft,
    enabled: nextAsr.enabled || draft.tts.enabled,
    asr: nextAsr,
  };
}

export function isProviderAsrEnabled(
  draft: Pick<VoiceConfigInput, "asr">,
  provider: AsrProvider,
): boolean {
  return draft.asr.enabled && resolveAsrProvider(draft) === provider;
}
