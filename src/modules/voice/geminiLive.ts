export const GEMINI_LIVE_MODEL = "gemini-4-live";
const GEMINI_LIVE_ENDPOINT =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
const TARGET_SAMPLE_RATE = 16_000;
const MAX_PENDING_CHUNKS = 100;
const FINISH_WAIT_MS = 450;

export function buildGeminiLiveUrl(apiKey: string): string {
  const trimmed = apiKey.trim();
  return `${GEMINI_LIVE_ENDPOINT}?key=${encodeURIComponent(trimmed)}`;
}

export function buildGeminiLiveSetupMessage() {
  return {
    setup: {
      model: `models/${GEMINI_LIVE_MODEL}`,
      generationConfig: {
        responseModalities: ["AUDIO"],
      },
      inputAudioTranscription: {},
      systemInstruction: {
        parts: [
          {
            text: "You are a silent speech-to-text transcriber. Listen carefully to the user audio and do not speak back.",
          },
        ],
      },
    },
  };
}

export function resampleToPcm16(
  samples: Float32Array,
  inputRate: number,
  targetRate = TARGET_SAMPLE_RATE,
): Int16Array {
  if (samples.length === 0 || inputRate <= 0 || targetRate <= 0) {
    return new Int16Array(0);
  }
  const outputLength =
    inputRate === targetRate
      ? samples.length
      : Math.max(1, Math.round((samples.length * targetRate) / inputRate));
  const pcm = new Int16Array(outputLength);
  const ratio = inputRate / targetRate;
  for (let index = 0; index < outputLength; index += 1) {
    let value: number;
    if (inputRate === targetRate) {
      value = samples[index] ?? 0;
    } else {
      const position = index * ratio;
      const left = Math.min(samples.length - 1, Math.floor(position));
      const right = Math.min(samples.length - 1, left + 1);
      const frac = position - left;
      value = (samples[left] ?? 0) * (1 - frac) + (samples[right] ?? 0) * frac;
    }
    const clamped = Math.max(-1, Math.min(1, value));
    pcm[index] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
  }
  return pcm;
}

export function encodePcm16Base64(pcm: Int16Array): string {
  if (pcm.length === 0) return "";
  const bytes = new Uint8Array(pcm.length * 2);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < pcm.length; index += 1) {
    view.setInt16(index * 2, pcm[index] ?? 0, true);
  }
  let binary = "";
  const step = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += step) {
    const slice = bytes.subarray(offset, offset + step);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function buildGeminiAudioChunkMessage(base64Pcm: string) {
  return {
    realtimeInput: {
      audio: {
        data: base64Pcm,
        mimeType: `audio/pcm;rate=${TARGET_SAMPLE_RATE}`,
      },
    },
  };
}

export function buildGeminiAudioEndMessage() {
  return {
    realtimeInput: {
      audioStreamEnd: true,
    },
  };
}

export function extractGeminiTranscript(payload: unknown): string {
  if (!payload || typeof payload !== "object") return "";
  const record = payload as Record<string, unknown>;
  const serverContent =
    record.serverContent && typeof record.serverContent === "object"
      ? (record.serverContent as Record<string, unknown>)
      : record.server_content && typeof record.server_content === "object"
        ? (record.server_content as Record<string, unknown>)
        : null;
  if (!serverContent) return "";
  const transcription =
    serverContent.inputTranscription &&
    typeof serverContent.inputTranscription === "object"
      ? (serverContent.inputTranscription as Record<string, unknown>)
      : serverContent.input_transcription &&
          typeof serverContent.input_transcription === "object"
        ? (serverContent.input_transcription as Record<string, unknown>)
        : null;
  const text = transcription?.text;
  return typeof text === "string" ? text : "";
}

function isSetupComplete(payload: unknown): boolean {
  if (!payload || typeof payload !== "object") return false;
  const record = payload as Record<string, unknown>;
  return "setupComplete" in record || "setup_complete" in record;
}

function extractGeminiError(payload: unknown): string {
  if (!payload || typeof payload !== "object") return "";
  const error = (payload as Record<string, unknown>).error;
  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    const message = (error as Record<string, unknown>).message;
    if (typeof message === "string") return message;
  }
  return "";
}

export function mapGeminiCloseReason(code: number, reason: string): string {
  if (code === 1000) return "";
  const lower = reason.toLowerCase();
  if (
    lower.includes("api key") ||
    lower.includes("invalid_argument") ||
    lower.includes("permission") ||
    lower.includes("unauthorized") ||
    code === 403
  ) {
    return "Gemini API Key 无效或无权访问 gemini-4-live";
  }
  if (lower.includes("quota") || lower.includes("rate") || lower.includes("429")) {
    return "Gemini Live 配额已用尽或请求过于频繁，请稍后重试";
  }
  if (code === 1008 && (lower.includes("inactive") || lower.includes("timeout"))) {
    return "Gemini Live 连接空闲超时，已自动断开";
  }
  if (code === 1006) {
    return "无法连接 Gemini Live，请检查网络或代理设置";
  }
  return reason
    ? `Gemini Live 连接已关闭（${code}）：${reason}`
    : `Gemini Live 连接已关闭（${code}）`;
}

export type GeminiLiveSession = {
  pushAudio: (samples: Float32Array, sampleRate: number) => void;
  finish: () => void;
  cancel: () => void;
};

type WebSocketLike = {
  readonly readyState: number;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  send: (data: string) => void;
  close: (code?: number, reason?: string) => void;
};

const WS_OPEN = 1;

export function createGeminiLiveSession({
  apiKey,
  onText,
  onError,
  onClose,
  onReady,
  webSocketFactory = (url) => new WebSocket(url),
}: {
  apiKey: string;
  onText: (text: string) => void;
  onError: (message: string) => void;
  onClose: () => void;
  onReady?: () => void;
  webSocketFactory?: (url: string) => WebSocketLike;
}): GeminiLiveSession {
  const socket = webSocketFactory(buildGeminiLiveUrl(apiKey));
  const pendingChunks: string[] = [];
  let ready = false;
  let closed = false;
  let cancelled = false;
  let finishing = false;
  let reportedError = false;
  let finishTimer: ReturnType<typeof setTimeout> | null = null;
  let messageChain: Promise<void> = Promise.resolve();

  const clearFinishTimer = () => {
    if (finishTimer !== null) {
      clearTimeout(finishTimer);
      finishTimer = null;
    }
  };

  const emitClose = () => {
    if (closed) return;
    closed = true;
    clearFinishTimer();
    onClose();
  };

  const emitError = (message: string) => {
    if (cancelled || reportedError || !message) return;
    reportedError = true;
    onError(message);
  };

  const safeSend = (payload: object) => {
    if (closed || cancelled || socket.readyState !== WS_OPEN) return;
    try {
      socket.send(JSON.stringify(payload));
    } catch (error) {
      emitError(`Gemini Live 发送失败：${String(error)}`);
    }
  };

  const flushPending = () => {
    while (pendingChunks.length > 0 && ready && !closed && !cancelled) {
      const chunk = pendingChunks.shift();
      if (chunk) safeSend(buildGeminiAudioChunkMessage(chunk));
    }
  };

  const sendEndAndScheduleClose = () => {
    safeSend(buildGeminiAudioEndMessage());
    clearFinishTimer();
    finishTimer = setTimeout(() => {
      try {
        socket.close(1000);
      } catch {
        emitClose();
      }
    }, FINISH_WAIT_MS);
  };

  const handleMessageText = (raw: string) => {
    if (cancelled || !raw) return;
    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch {
      return;
    }
    const err = extractGeminiError(payload);
    if (err) {
      emitError(`Gemini Live 错误：${err}`);
      return;
    }
    if (!ready && isSetupComplete(payload)) {
      ready = true;
      onReady?.();
      flushPending();
      if (finishing) sendEndAndScheduleClose();
      return;
    }
    const transcript = extractGeminiTranscript(payload);
    if (transcript) onText(transcript);
  };

  socket.onopen = () => {
    if (cancelled) {
      try {
        socket.close(1000);
      } catch {
        emitClose();
      }
      return;
    }
    safeSend(buildGeminiLiveSetupMessage());
  };

  socket.onmessage = (event) => {
    if (cancelled) return;
    const data = event.data;
    if (typeof data === "string") {
      messageChain = messageChain.then(() => {
        handleMessageText(data);
      });
    } else if (typeof Blob !== "undefined" && data instanceof Blob) {
      messageChain = messageChain.then(async () => {
        try {
          handleMessageText(await data.text());
        } catch {
          /* ignore unreadable frame */
        }
      });
    } else if (data instanceof ArrayBuffer) {
      messageChain = messageChain.then(() => {
        handleMessageText(new TextDecoder().decode(data));
      });
    }
  };

  socket.onerror = () => {
    emitError("Gemini Live 连接失败，请检查 API Key、网络或代理设置");
  };

  socket.onclose = (event) => {
    const code = typeof event.code === "number" ? event.code : 1006;
    const reason = typeof event.reason === "string" ? event.reason : "";
    const message = mapGeminiCloseReason(code, reason);
    void messageChain.finally(() => {
      if (message && !cancelled) emitError(message);
      emitClose();
    });
  };

  return {
    pushAudio(samples, sampleRate) {
      if (closed || cancelled || finishing) return;
      const pcm = resampleToPcm16(samples, sampleRate, TARGET_SAMPLE_RATE);
      if (pcm.length === 0) return;
      const base64 = encodePcm16Base64(pcm);
      if (!base64) return;
      if (ready && socket.readyState === WS_OPEN) {
        safeSend(buildGeminiAudioChunkMessage(base64));
        return;
      }
      if (pendingChunks.length >= MAX_PENDING_CHUNKS) pendingChunks.shift();
      pendingChunks.push(base64);
    },
    finish() {
      if (closed || cancelled || finishing) return;
      finishing = true;
      if (ready && socket.readyState === WS_OPEN) {
        flushPending();
        sendEndAndScheduleClose();
      } else {
        try {
          socket.close(1000);
        } catch {
          emitClose();
        }
      }
    },
    cancel() {
      if (cancelled) return;
      cancelled = true;
      finishing = true;
      pendingChunks.length = 0;
      clearFinishTimer();
      try {
        socket.close(1000);
      } catch {
        /* ignore close error */
      }
      emitClose();
    },
  };
}
