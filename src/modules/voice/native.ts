import {
  voiceAsrStart,
  voiceConfigList,
  voiceConfigReadGeminiSecret,
  voiceConfigReadSecret,
  voiceConfigSave,
  voiceTtsStart,
  listenTauriEvent,
  type UnlistenFn,
  TAURI_EVENTS,
} from "@/shared/ipc";
import type {
  VoiceConfigInput,
  VoiceConfigView,
  VoiceStreamEvent,
} from "./types";

const VOICE_EVENT = TAURI_EVENTS.voice;

export function listVoiceConfig(): Promise<VoiceConfigView> {
  return voiceConfigList<VoiceConfigView>();
}

export function readVoiceSecret(): Promise<string> {
  return voiceConfigReadSecret();
}

export function readVoiceGeminiSecret(): Promise<string> {
  return voiceConfigReadGeminiSecret();
}

export function saveVoiceConfig(
  input: VoiceConfigInput,
): Promise<VoiceConfigView> {
  return voiceConfigSave<VoiceConfigView>(input);
}

export function startVoiceAsr(audio: Uint8Array): Promise<number> {
  return voiceAsrStart(Array.from(audio));
}

export function startVoiceTts(text: string): Promise<number> {
  return voiceTtsStart(text);
}

export function onVoiceStream(
  handler: (event: VoiceStreamEvent) => void,
): Promise<UnlistenFn> {
  return listenTauriEvent<VoiceStreamEvent>(VOICE_EVENT, (event) =>
    handler(event.payload),
  );
}
