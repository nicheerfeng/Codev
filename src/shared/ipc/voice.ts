import { invokeIpc } from "./core";

export function voiceConfigList<T>(): Promise<T> {
  return invokeIpc<T>("voice_config_list");
}

export function voiceConfigReadSecret(scope: string): Promise<string> {
  return invokeIpc<string>("voice_config_read_secret", { scope });
}

export function voiceConfigReadGeminiSecret(scope: string): Promise<string> {
  return invokeIpc<string>("voice_config_read_gemini_secret", { scope });
}

export function voiceConfigSave<T>(scope: string, input: unknown): Promise<T> {
  return invokeIpc<T>("voice_config_save", { scope, input });
}

export function voiceConfigCopyToCodex<T>(): Promise<T> {
  return invokeIpc<T>("voice_config_copy_to_codex");
}

export function voiceAsrStart(
  scope: string,
  audio: number[],
): Promise<number> {
  return invokeIpc<number>("voice_asr_start", { scope, audio });
}

export function voiceTtsStart(scope: string, text: string): Promise<number> {
  return invokeIpc<number>("voice_tts_start", { scope, text });
}
