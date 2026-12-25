import {
  voiceAsrStart,
  voiceConfigList,
  voiceConfigReadGeminiSecret,
  voiceConfigReadSecret,
  voiceConfigSave,
  voiceTtsStart, listenTauriEvent, type UnlistenFn, TAURI_EVENTS } from "@/shared/ipc";
import type {
  VoiceConfigInput,
  VoiceConfigView,
  VoiceScope,
  VoiceStreamEvent,
} from "./types";

const VOICE_EVENT = TAURI_EVENTS.voice;

export function listVoiceConfig(): Promise<VoiceConfigView> {
  return voiceConfigList<VoiceConfigView>();
}

export function readVoiceSecret(scope: VoiceScope): Promise<string> {
  return voiceConfigReadSecret(scope);
}

export function readVoiceGeminiSecret(scope: VoiceScope): Promise<string> {
  return voiceConfigReadGeminiSecret(scope);
}

export function saveVoiceConfig(
  scope: VoiceScope,
  input: VoiceConfigInput,
): Promise<VoiceConfigView> {
  return voiceConfigSave<VoiceConfigView>(scope, input);
}

export function startVoiceAsr(
  scope: VoiceScope,
  audio: Uint8Array,
): Promise<number> {
  return voiceAsrStart(scope, Array.from(audio));
}

export function startVoiceTts(
  scope: VoiceScope,
  text: string,
): Promise<number> {
  return voiceTtsStart(scope, text);
}

export function onVoiceStream(
  handler: (event: VoiceStreamEvent) => void,
): Promise<UnlistenFn> {
  return listenTauriEvent<VoiceStreamEvent>(VOICE_EVENT, (event) =>
    handler(event.payload),
  );
}
