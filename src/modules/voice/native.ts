import {
  voiceAsrStart,
  voiceConfigCopyToCodex,
  voiceConfigList,
  voiceConfigReadSecret,
  voiceConfigSave,
  voiceTtsStart,
} from "@/shared/ipc";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  VoiceConfigInput,
  VoiceConfigView,
  VoiceScope,
  VoiceStreamEvent,
} from "./types";

export const VOICE_EVENT = "codev://voice";

export function listVoiceConfig(): Promise<VoiceConfigView> {
  return voiceConfigList<VoiceConfigView>();
}

export function readVoiceSecret(scope: VoiceScope): Promise<string> {
  return voiceConfigReadSecret(scope);
}

export function saveVoiceConfig(
  scope: VoiceScope,
  input: VoiceConfigInput,
): Promise<VoiceConfigView> {
  return voiceConfigSave<VoiceConfigView>(scope, input);
}

export function copyPiVoiceToCodex(): Promise<VoiceConfigView> {
  return voiceConfigCopyToCodex<VoiceConfigView>();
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
  return listen<VoiceStreamEvent>(VOICE_EVENT, (event) =>
    handler(event.payload),
  );
}
