export type MimoVadOptions = {
  sampleRate: number;
  onSegment: (samples: Float32Array) => void;
  speechRmsThreshold?: number;
  silenceFlushMs?: number;
  minSegmentMs?: number;
  maxSegmentMs?: number;
  preRollMs?: number;
  minFinalMs?: number;
};

export type MimoVadChunker = {
  push: (frame: Float32Array) => void;
  flushFinal: () => void;
  reset: () => void;
};

function mergeFrames(frames: Float32Array[]): Float32Array {
  let total = 0;
  for (const frame of frames) total += frame.length;
  const merged = new Float32Array(total);
  let offset = 0;
  for (const frame of frames) {
    merged.set(frame, offset);
    offset += frame.length;
  }
  return merged;
}

function frameRms(frame: Float32Array): number {
  if (!frame.length) return 0;
  let sum = 0;
  for (let i = 0; i < frame.length; i += 1) {
    const sample = frame[i] ?? 0;
    sum += sample * sample;
  }
  return Math.sqrt(sum / frame.length);
}

/**
 * Energy-based VAD segmenter for Xiaomi MiMo HTTP ASR: splits live microphone
 * PCM on natural pauses (or max duration) so sentences upload and stream back
 * while the user is still speaking.
 */
export function createMimoVadChunker({
  sampleRate,
  onSegment,
  speechRmsThreshold = 0.015,
  silenceFlushMs = 650,
  minSegmentMs = 350,
  maxSegmentMs = 7500,
  preRollMs = 250,
  minFinalMs = 150,
}: MimoVadOptions): MimoVadChunker {
  const preRollMaxSamples = Math.max(
    0,
    Math.round((sampleRate * preRollMs) / 1000),
  );
  const preRoll: Float32Array[] = [];
  let preRollSamples = 0;

  let active: Float32Array[] = [];
  let activeSamples = 0;
  let speaking = false;
  let silenceSamples = 0;

  const toMs = (samples: number) =>
    sampleRate > 0 ? (samples / sampleRate) * 1000 : 0;

  const trimPreRoll = () => {
    while (preRoll.length > 0 && preRollSamples > preRollMaxSamples) {
      const removed = preRoll.shift();
      if (removed) preRollSamples -= removed.length;
    }
  };

  const resetActive = () => {
    active = [];
    activeSamples = 0;
    speaking = false;
    silenceSamples = 0;
  };

  const emitActive = () => {
    if (!active.length) {
      resetActive();
      return;
    }
    const merged = mergeFrames(active);
    resetActive();
    onSegment(merged);
  };

  return {
    push(frame) {
      if (!frame.length) return;
      const copy = new Float32Array(frame);
      const isSpeech = frameRms(copy) >= speechRmsThreshold;

      if (!speaking) {
        if (!isSpeech) {
          if (preRollMaxSamples > 0) {
            preRoll.push(copy);
            preRollSamples += copy.length;
            trimPreRoll();
          }
          return;
        }
        speaking = true;
        silenceSamples = 0;
        if (preRoll.length > 0) {
          for (const item of preRoll) {
            active.push(item);
            activeSamples += item.length;
          }
          preRoll.length = 0;
          preRollSamples = 0;
        }
        active.push(copy);
        activeSamples += copy.length;
        if (toMs(activeSamples) >= maxSegmentMs) {
          emitActive();
        }
        return;
      }

      active.push(copy);
      activeSamples += copy.length;

      if (isSpeech) {
        silenceSamples = 0;
      } else {
        silenceSamples += copy.length;
      }

      if (toMs(activeSamples) >= maxSegmentMs) {
        emitActive();
        return;
      }

      if (
        !isSpeech &&
        toMs(silenceSamples) >= silenceFlushMs &&
        toMs(activeSamples) >= minSegmentMs
      ) {
        emitActive();
      }
    },

    flushFinal() {
      if (speaking && toMs(activeSamples) >= minFinalMs) {
        emitActive();
      } else {
        resetActive();
      }
      preRoll.length = 0;
      preRollSamples = 0;
    },

    reset() {
      resetActive();
      preRoll.length = 0;
      preRollSamples = 0;
    },
  };
}
