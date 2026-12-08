import { isAgentReminderEnabled } from "./preferences";

export type AgentCueKind = "finished" | "attention";

const CUE_COOLDOWN_MS = 450;
let lastCueAt = 0;

function getAudioContextConstructor(): typeof AudioContext | null {
  if (typeof window === "undefined") return null;
  const candidate =
    window.AudioContext ??
    (window as Window & { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  return typeof candidate === "function" ? candidate : null;
}

function scheduleTone(
  ctx: AudioContext,
  frequency: number,
  startOffsetSec: number,
  durationSec: number,
  peakGain: number,
  type: OscillatorType,
) {
  const now = ctx.currentTime + startOffsetSec;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(frequency, now);

  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.linearRampToValueAtTime(peakGain, now + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

  osc.connect(gain);
  gain.connect(ctx.destination);

  osc.start(now);
  osc.stop(now + durationSec + 0.02);
}

/**
 * 播放轻柔克制的 Web Audio 提示音，无需外部音频文件或 TTS 配置：
 * - `finished`: 上扬双音钟声（E5 -> A5），适合耳机感知任务完成
 * - `attention`: 平稳双音提醒（G4 -> E4），区分“失败 / 等待授权确认”
 */
export function playAgentCue(kind: AgentCueKind = "finished"): void {
  const AudioCtx = getAudioContextConstructor();
  if (!AudioCtx) return;

  let ctx: AudioContext | null = null;
  try {
    ctx = new AudioCtx();
    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => undefined);
    }
    if (kind === "attention") {
      scheduleTone(ctx, 392.0, 0, 0.14, 0.11, "triangle");
      scheduleTone(ctx, 329.63, 0.11, 0.19, 0.1, "sine");
    } else {
      scheduleTone(ctx, 659.25, 0, 0.14, 0.09, "sine");
      scheduleTone(ctx, 880.0, 0.095, 0.22, 0.085, "sine");
    }
    const closing = ctx;
    setTimeout(() => {
      void closing.close().catch(() => undefined);
    }, 650);
  } catch {
    if (ctx) {
      void ctx.close().catch(() => undefined);
    }
  }
}

export function playAgentSoundIfEnabled(
  kind: AgentCueKind = "finished",
  options: { force?: boolean } = {},
): boolean {
  if (!options.force && !isAgentReminderEnabled("sound")) return false;
  const now = Date.now();
  if (!options.force && now - lastCueAt < CUE_COOLDOWN_MS) return false;
  lastCueAt = now;
  playAgentCue(kind);
  return true;
}

export function previewAgentSound(): void {
  lastCueAt = Date.now();
  playAgentCue("finished");
}
