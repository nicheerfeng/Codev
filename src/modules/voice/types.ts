export type VoiceScope = "pi" | "codex";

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

export type VoiceScopeView = {
  enabled: boolean;
  asr: AsrConfig;
  tts: TtsConfig;
  hasKey: boolean;
  hasGeminiKey?: boolean;
};

export type VoiceConfigView = {
  pi: VoiceScopeView;
  codex: VoiceScopeView;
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
  ["mimo_default", "默认"],
  ["冰糖", "冰糖"],
  ["茉莉", "茉莉"],
  ["苏打", "苏打"],
  ["白桦", "白桦"],
  ["Mia", "Mia"],
  ["Chloe", "Chloe"],
  ["Milo", "Milo"],
  ["Dean", "Dean"],
] as const;

export function resolveAsrProvider(config: Pick<VoiceScopeView, "asr"> | null | undefined): AsrProvider {
  return config?.asr.provider === "gemini_live" ? "gemini_live" : "mimo";
}

export function isAsrReady(config: VoiceScopeView | null | undefined): boolean {
  if (!config?.enabled || !config.asr.enabled) return false;
  return resolveAsrProvider(config) === "gemini_live"
    ? Boolean(config.hasGeminiKey)
    : Boolean(config.hasKey);
}
