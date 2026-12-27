import { useEffect, useRef, useState } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import Mic01Icon from "@hugeicons/core-free-icons/Mic01Icon";
import { Button } from "@/components/ui/button";
import { createGeminiLiveSession, type GeminiLiveSession } from "./geminiLive";
import { createMimoVadChunker, type MimoVadChunker } from "./mimoVad";
import { listVoiceConfig, readVoiceGeminiSecret, startVoiceAsr } from "./native";
import { onVoiceEvents, useVoiceConfig } from "./output";
import { isAsrReady, resolveAsrProvider } from "./types";

type Phase = "idle" | "connecting" | "recording" | "transcribing";

function toWav(samples: Float32Array, sampleRate: number): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const write = (offset: number, text: string) => {
    for (let index = 0; index < text.length; index += 1)
      view.setUint8(offset + index, text.charCodeAt(index));
  };
  write(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  write(8, "WAVE");
  write(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, "data");
  view.setUint32(40, samples.length * 2, true);
  for (let index = 0; index < samples.length; index += 1) {
    const sample = Math.max(-1, Math.min(1, samples[index] ?? 0));
    view.setInt16(44 + index * 2, sample * 0x7fff, true);
  }
  return bytes;
}

type CaptureHandle = {
  context: AudioContext;
  stream: MediaStream;
  processor: ScriptProcessorNode;
  vad?: MimoVadChunker;
  mode: "mimo" | "gemini_live";
};

type SegmentBuffer = {
  text: string;
  done: boolean;
};

function releaseCapture(handle: CaptureHandle | null) {
  if (!handle) return;
  try {
    handle.processor.onaudioprocess = null;
    handle.processor.disconnect();
  } catch {
    /* already disconnected */
  }
  handle.stream.getTracks().forEach((track) => {
    track.stop();
  });
  void handle.context.close().catch(() => undefined);
}

export function VoiceInputButton({
  disabled,
  onText,
}: {
  disabled?: boolean;
  onText: (text: string, isStart?: boolean) => void;
}) {
  const sharedConfig = useVoiceConfig();
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState("");
  const captureRef = useRef<CaptureHandle | null>(null);
  const geminiRef = useRef<GeminiLiveSession | null>(null);
  const segmentsRef = useRef<Map<number, SegmentBuffer>>(new Map());
  const streamToSegRef = useRef<Map<number, number>>(new Map());
  const nextSegIndexRef = useRef(0);
  const nextEmitSegRef = useRef(0);
  const recordingStoppedRef = useRef(false);
  const sessionSeqRef = useRef(0);
  const streamStartedRef = useRef(false);
  const mountedRef = useRef(true);
  const onTextRef = useRef(onText);
  onTextRef.current = onText;

  const resetMimoPipeline = () => {
    segmentsRef.current.clear();
    streamToSegRef.current.clear();
    nextSegIndexRef.current = 0;
    nextEmitSegRef.current = 0;
    recordingStoppedRef.current = false;
  };

  const emitChunk = (text: string) => {
    if (!text) return;
    if (!streamStartedRef.current) {
      const first = text.replace(/^\s+/, "");
      if (!first) return;
      streamStartedRef.current = true;
      onTextRef.current(first, true);
      return;
    }
    onTextRef.current(text, false);
  };

  const drainCompletedSegments = () => {
    const segments = segmentsRef.current;
    while (true) {
      const head = segments.get(nextEmitSegRef.current);
      if (!head) break;
      if (head.text) {
        emitChunk(head.text);
        head.text = "";
      }
      if (!head.done) break;
      segments.delete(nextEmitSegRef.current);
      nextEmitSegRef.current += 1;
    }
    if (recordingStoppedRef.current && segments.size === 0) {
      streamStartedRef.current = false;
      setPhase("idle");
    }
  };

  const submitMimoSegment = (
    samples: Float32Array,
    sampleRate: number,
    seq: number,
  ) => {
    if (!mountedRef.current || seq !== sessionSeqRef.current) return;
    const segIndex = nextSegIndexRef.current++;
    segmentsRef.current.set(segIndex, { text: "", done: false });
    void startVoiceAsr(toWav(samples, sampleRate))
      .then((streamId) => {
        if (!mountedRef.current || seq !== sessionSeqRef.current) {
          return;
        }
        streamToSegRef.current.set(streamId, segIndex);
      })
      .catch((failure: unknown) => {
        if (!mountedRef.current || seq !== sessionSeqRef.current) return;
        const slot = segmentsRef.current.get(segIndex);
        if (slot) slot.done = true;
        setError(String(failure));
        drainCompletedSegments();
      });
  };

  useEffect(() => {
    mountedRef.current = true;
    const stopListening = onVoiceEvents((event) => {
      if (event.kind !== "asr") return;
      const segIndex = streamToSegRef.current.get(event.streamId);
      if (segIndex === undefined) return;
      const slot = segmentsRef.current.get(segIndex);
      if (!slot) return;
      if (event.text) {
        if (segIndex === nextEmitSegRef.current) {
          emitChunk(event.text);
        } else {
          slot.text += event.text;
        }
      }
      if (event.error) setError(event.error);
      if (event.done) {
        slot.done = true;
        streamToSegRef.current.delete(event.streamId);
        drainCompletedSegments();
      }
    });
    return () => {
      mountedRef.current = false;
      sessionSeqRef.current += 1;
      captureRef.current?.vad?.reset();
      resetMimoPipeline();
      releaseCapture(captureRef.current);
      captureRef.current = null;
      geminiRef.current?.cancel();
      geminiRef.current = null;
      stopListening();
    };
  }, []);

  if (!isAsrReady(sharedConfig)) return null;

  const provider = resolveAsrProvider(sharedConfig);

  const cancelActive = () => {
    sessionSeqRef.current += 1;
    captureRef.current?.vad?.reset();
    resetMimoPipeline();
    streamStartedRef.current = false;
    releaseCapture(captureRef.current);
    captureRef.current = null;
    if (geminiRef.current) {
      const session = geminiRef.current;
      geminiRef.current = null;
      session.cancel();
    }
    setPhase("idle");
  };

  const stop = () => {
    const current = captureRef.current;
    captureRef.current = null;

    if (current?.mode === "gemini_live") {
      releaseCapture(current);
      const session = geminiRef.current;
      if (!session) {
        streamStartedRef.current = false;
        setPhase("idle");
        return;
      }
      setPhase("transcribing");
      session.finish();
      return;
    }

    if (!current) {
      if (geminiRef.current) {
        setPhase("transcribing");
        geminiRef.current.finish();
        return;
      }
      setPhase("idle");
      return;
    }

    recordingStoppedRef.current = true;
    current.vad?.flushFinal();
    releaseCapture(current);
    if (segmentsRef.current.size === 0) {
      streamStartedRef.current = false;
      setPhase("idle");
    } else {
      setPhase("transcribing");
    }
  };

  const start = async () => {
    setError("");
    const seq = ++sessionSeqRef.current;
    streamStartedRef.current = false;
    const latest = await listVoiceConfig().catch(() => sharedConfig);
    if (!mountedRef.current || seq !== sessionSeqRef.current) return;
    if (!isAsrReady(latest)) {
      setError(
        resolveAsrProvider(latest) === "gemini_live"
          ? "请先在“语音设置”中启用并填写 Gemini API Key"
          : "请先在“语音设置”中启用并填写小米 API Key",
      );
      return;
    }

    const mode = resolveAsrProvider(latest);
    let stream: MediaStream | null = null;
    let context: AudioContext | null = null;
    let processor: ScriptProcessorNode | null = null;

    try {
      if (mode === "gemini_live") {
        setPhase("connecting");
        const apiKey = (await readVoiceGeminiSecret()).trim();
        if (!mountedRef.current || seq !== sessionSeqRef.current) return;
        if (!apiKey) {
          setPhase("idle");
          setError("请先在“语音设置”中填写 Gemini API Key");
          return;
        }
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
        if (!mountedRef.current || seq !== sessionSeqRef.current) {
          stream.getTracks().forEach((track) => {
            track.stop();
          });
          return;
        }
        try {
          context = new AudioContext({ sampleRate: 16_000 });
        } catch {
          context = new AudioContext();
        }
        const source = context.createMediaStreamSource(stream);
        const sink = context.createMediaStreamDestination();
        const bufferSize = context.sampleRate <= 24_000 ? 2048 : 4096;
        processor = context.createScriptProcessor(bufferSize, 1, 1);

        const session = createGeminiLiveSession({
          apiKey,
          onReady: () => {
            if (!mountedRef.current || seq !== sessionSeqRef.current) return;
            if (captureRef.current) setPhase("recording");
          },
          onText: (text) => {
            if (!mountedRef.current || seq !== sessionSeqRef.current) return;
            emitChunk(text);
          },
          onError: (message) => {
            if (!mountedRef.current || seq !== sessionSeqRef.current) return;
            setError(message);
          },
          onClose: () => {
            if (!mountedRef.current || seq !== sessionSeqRef.current) return;
            geminiRef.current = null;
            releaseCapture(captureRef.current);
            captureRef.current = null;
            streamStartedRef.current = false;
            setPhase("idle");
          },
        });

        geminiRef.current = session;
        processor.onaudioprocess = (event) => {
          if (!captureRef.current || seq !== sessionSeqRef.current) return;
          const input = event.inputBuffer.getChannelData(0);
          session.pushAudio(input, context?.sampleRate ?? 16_000);
        };
        source.connect(processor);
        processor.connect(sink);
        captureRef.current = {
          context,
          stream,
          processor,
          mode: "gemini_live",
        };
        return;
      }

      resetMimoPipeline();
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      if (!mountedRef.current || seq !== sessionSeqRef.current) {
        stream.getTracks().forEach((track) => {
          track.stop();
        });
        return;
      }
      context = new AudioContext();
      const sampleRate = context.sampleRate;
      const source = context.createMediaStreamSource(stream);
      const sink = context.createMediaStreamDestination();
      processor = context.createScriptProcessor(4096, 1, 1);
      const vad = createMimoVadChunker({
        sampleRate,
        onSegment: (segment) => {
          submitMimoSegment(segment, sampleRate, seq);
        },
      });
      processor.onaudioprocess = (event) => {
        if (captureRef.current && seq === sessionSeqRef.current) {
          vad.push(event.inputBuffer.getChannelData(0));
        }
      };
      source.connect(processor);
      processor.connect(sink);
      captureRef.current = {
        context,
        stream,
        processor,
        vad,
        mode: "mimo",
      };
      setPhase("recording");
    } catch (failure) {
      if (processor) {
        try {
          processor.onaudioprocess = null;
          processor.disconnect();
        } catch {
          /* ignore */
        }
      }
      stream?.getTracks().forEach((track) => {
        track.stop();
      });
      void context?.close().catch(() => undefined);
      if (mountedRef.current && seq === sessionSeqRef.current) {
        setPhase("idle");
        setError(String(failure));
      }
    }
  };

  const active = phase !== "idle";
  const label =
    phase === "recording"
      ? "停止语音输入"
      : phase === "connecting"
        ? "正在连接 Gemini Live（点击取消）"
        : phase === "transcribing"
          ? "正在完成转写（点击取消）"
          : provider === "gemini_live"
            ? "语音输入（Gemini Live 实时流式）"
            : "语音输入（小米 MiMo 边说边转）";

  const handleClick = () => {
    if (phase === "recording") {
      stop();
    } else if (phase === "connecting" || phase === "transcribing") {
      cancelActive();
    } else {
      void start();
    }
  };

  return (
    <span className="relative inline-flex">
      <Button
        variant={active ? "secondary" : "ghost"}
        size="icon-xs"
        disabled={disabled}
        title={label}
        aria-label={label}
        onClick={handleClick}
      >
        {active ? (
          <span
            className={`voice-wave ${phase === "recording" ? "" : "opacity-60"}`}
            aria-hidden="true"
          >
            <i />
            <i />
            <i />
            <i />
          </span>
        ) : (
          <HugeiconsIcon icon={Mic01Icon} size={14} />
        )}
      </Button>
      {error && (
        <button
          type="button"
          onClick={() => setError("")}
          title="点击关闭提示"
          role="status"
          className="absolute bottom-full left-0 z-30 mb-2 w-60 rounded-lg border border-border bg-popover px-2 py-1.5 text-left text-[10px] text-destructive shadow-md"
        >
          {error}
        </button>
      )}
    </span>
  );
}
