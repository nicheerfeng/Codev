import { invokeIpc } from "./core";

export function voiceConfigList<T>(): Promise<T> {
  return invokeIpc<T>("voice_config_list");
}

export function voiceConfigReadSecret(): Promise<string> {
  return invokeIpc<string>("voice_config_read_secret");
}

export function voiceConfigReadGeminiSecret(): Promise<string> {
  return invokeIpc<string>("voice_config_read_gemini_secret");
}

export function voiceConfigSave<T>(input: unknown): Promise<T> {
  return invokeIpc<T>("voice_config_save", { input });
}

export function voiceAsrStart(audio: number[]): Promise<number> {
  return invokeIpc<number>("voice_asr_start", { audio });
}

export function voiceTtsStart(text: string): Promise<number> {
  return invokeIpc<number>("voice_tts_start", { text });
}
