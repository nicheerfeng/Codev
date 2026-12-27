import { describe, expect, it, vi } from "vitest";
import {
  GEMINI_LIVE_MODEL,
  buildGeminiAudioChunkMessage,
  buildGeminiAudioEndMessage,
  buildGeminiLiveSetupMessage,
  buildGeminiLiveUrl,
  createGeminiLiveSession,
  encodePcm16Base64,
  extractGeminiTranscript,
  mapGeminiCloseReason,
  resampleToPcm16,
} from "./geminiLive";
import { createMimoVadChunker } from "./mimoVad";
import {
  isAsrReady,
  isProviderAsrEnabled,
  isTtsReady,
  normalizeVoiceDraft,
  resolveAsrProvider,
  toggleProviderAsr,
  type VoiceConfigView,
} from "./types";

function makeConfig(overrides: Partial<VoiceConfigView> = {}): VoiceConfigView {
  return {
    enabled: true,
    asr: { language: "zh", enabled: true, provider: "mimo" },
    tts: { voice: "mimo_default", mode: "manual", enabled: false },
    hasKey: false,
    hasGeminiKey: false,
    path: "",
    ...overrides,
  };
}

class MockWebSocket {
  static instances: MockWebSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  closedWith: Array<[number | undefined, string | undefined]> = [];
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;

  constructor(public readonly url: string) {
    MockWebSocket.instances.push(this);
  }

  send(data: string) {
    this.sent.push(data);
  }

  close(code?: number, reason?: string) {
    this.closedWith.push([code, reason]);
    this.readyState = 3;
    this.onclose?.({ code: code ?? 1000, reason: reason ?? "" } as CloseEvent);
  }

  emitOpen() {
    this.readyState = 1;
    this.onopen?.({} as Event);
  }

  emitMessage(data: string | ArrayBuffer) {
    this.onmessage?.({ data } as MessageEvent);
  }
}

describe("voice provider helpers", () => {
  it("resolves provider with mimo as safe default", () => {
    expect(resolveAsrProvider(null)).toBe("mimo");
    expect(resolveAsrProvider(undefined)).toBe("mimo");
    expect(
      resolveAsrProvider({ asr: { language: "zh", enabled: true } }),
    ).toBe("mimo");
    expect(
      resolveAsrProvider({
        asr: { language: "zh", enabled: true, provider: "mimo" },
      }),
    ).toBe("mimo");
    expect(
      resolveAsrProvider({
        asr: { language: "zh", enabled: true, provider: "gemini_live" },
      }),
    ).toBe("gemini_live");
  });

  it("gates readiness strictly by active mutually exclusive provider", () => {
    expect(isAsrReady(null)).toBe(false);
    expect(isAsrReady(makeConfig({ enabled: false, hasKey: true }))).toBe(false);
    expect(
      isAsrReady(
        makeConfig({
          asr: { language: "zh", enabled: false, provider: "mimo" },
          hasKey: true,
        }),
      ),
    ).toBe(false);

    expect(
      isAsrReady(makeConfig({ hasKey: true, hasGeminiKey: false })),
    ).toBe(true);
    expect(
      isAsrReady(makeConfig({ hasKey: false, hasGeminiKey: true })),
    ).toBe(false);

    expect(
      isAsrReady(
        makeConfig({
          asr: { language: "zh", enabled: true, provider: "gemini_live" },
          hasKey: true,
          hasGeminiKey: false,
        }),
      ),
    ).toBe(false);
    expect(
      isAsrReady(
        makeConfig({
          asr: { language: "zh", enabled: true, provider: "gemini_live" },
          hasKey: false,
          hasGeminiKey: true,
        }),
      ),
    ).toBe(true);
  });

  it("requires MiMo API key for TTS readiness", () => {
    expect(isTtsReady(null)).toBe(false);
    expect(
      isTtsReady(
        makeConfig({
          enabled: true,
          tts: { voice: "mimo_default", mode: "manual", enabled: true },
          hasKey: false,
          hasGeminiKey: true,
        }),
      ),
    ).toBe(false);
    expect(
      isTtsReady(
        makeConfig({
          enabled: false,
          tts: { voice: "mimo_default", mode: "manual", enabled: true },
          hasKey: true,
        }),
      ),
    ).toBe(false);
    expect(
      isTtsReady(
        makeConfig({
          enabled: true,
          tts: { voice: "mimo_default", mode: "manual", enabled: false },
          hasKey: true,
        }),
      ),
    ).toBe(false);
    expect(
      isTtsReady(
        makeConfig({
          enabled: true,
          tts: { voice: "mimo_default", mode: "manual", enabled: true },
          hasKey: true,
        }),
      ),
    ).toBe(true);
  });

  it("normalizes legacy global enabled flag and switches provider ASR mutually exclusively", () => {
    const legacyOff = normalizeVoiceDraft(
      makeConfig({
        enabled: false,
        asr: { language: "zh", enabled: true, provider: "mimo" },
        tts: { voice: "mimo_default", mode: "manual", enabled: true },
      }),
    );
    expect(legacyOff.enabled).toBe(false);
    expect(legacyOff.asr.enabled).toBe(false);
    expect(legacyOff.tts.enabled).toBe(false);

    const mimoOn = toggleProviderAsr(legacyOff, "mimo", true);
    expect(mimoOn.enabled).toBe(true);
    expect(isProviderAsrEnabled(mimoOn, "mimo")).toBe(true);
    expect(isProviderAsrEnabled(mimoOn, "gemini_live")).toBe(false);

    const geminiOn = toggleProviderAsr(mimoOn, "gemini_live", true);
    expect(geminiOn.enabled).toBe(true);
    expect(isProviderAsrEnabled(geminiOn, "mimo")).toBe(false);
    expect(isProviderAsrEnabled(geminiOn, "gemini_live")).toBe(true);

    const geminiOff = toggleProviderAsr(geminiOn, "gemini_live", false);
    expect(geminiOff.enabled).toBe(false);
    expect(isProviderAsrEnabled(geminiOff, "mimo")).toBe(false);
    expect(isProviderAsrEnabled(geminiOff, "gemini_live")).toBe(false);

    const withTts = {
      ...geminiOn,
      tts: { ...geminiOn.tts, enabled: true },
    };
    const asrOffKeepTts = toggleProviderAsr(withTts, "gemini_live", false);
    expect(asrOffKeepTts.enabled).toBe(true);
    expect(asrOffKeepTts.tts.enabled).toBe(true);
  });
});

describe("geminiLive protocol helpers", () => {
  it("builds URL and setup payload for gemini-4-live", () => {
    expect(buildGeminiLiveUrl(" abc+123 ")).toContain("key=abc%2B123");
    expect(buildGeminiLiveUrl("abc")).toContain("BidiGenerateContent");

    const setup = buildGeminiLiveSetupMessage();
    expect(setup.setup.model).toBe(`models/${GEMINI_LIVE_MODEL}`);
    expect(setup.setup.generationConfig.responseModalities).toEqual(["AUDIO"]);
    expect(setup.setup.inputAudioTranscription).toEqual({});
    expect(setup.setup.systemInstruction.parts[0]?.text).toMatch(/transcriber/i);
  });

  it("resamples audio to 16kHz PCM16 with clamping and encodes base64", () => {
    expect(resampleToPcm16(new Float32Array(0), 48_000).length).toBe(0);

    const passthrough = resampleToPcm16(
      new Float32Array([0, 2, -2, 0.5]),
      16_000,
    );
    expect(Array.from(passthrough)).toEqual([0, 32767, -32768, 16384]);

    const downsampled = resampleToPcm16(new Float32Array(480), 48_000, 16_000);
    expect(downsampled.length).toBe(160);

    const encoded = encodePcm16Base64(new Int16Array([0x0102, -1]));
    const decoded = atob(encoded);
    expect(decoded.charCodeAt(0)).toBe(0x02);
    expect(decoded.charCodeAt(1)).toBe(0x01);
    expect(decoded.charCodeAt(2)).toBe(0xff);
    expect(decoded.charCodeAt(3)).toBe(0xff);
  });

  it("builds audio chunk and end messages", () => {
    expect(buildGeminiAudioChunkMessage("AAAA")).toEqual({
      realtimeInput: {
        audio: {
          data: "AAAA",
          mimeType: "audio/pcm;rate=16000",
        },
      },
    });
    expect(buildGeminiAudioEndMessage()).toEqual({
      realtimeInput: { audioStreamEnd: true },
    });
  });

  it("extracts only inputTranscription text and ignores model output", () => {
    expect(extractGeminiTranscript(null)).toBe("");
    expect(
      extractGeminiTranscript({
        serverContent: { inputTranscription: { text: "你好" } },
      }),
    ).toBe("你好");
    expect(
      extractGeminiTranscript({
        server_content: { input_transcription: { text: " world" } },
      }),
    ).toBe(" world");
    expect(
      extractGeminiTranscript({
        serverContent: {
          modelTurn: { parts: [{ text: "should ignore" }] },
          outputTranscription: { text: "should also ignore" },
        },
      }),
    ).toBe("");
  });

  it("maps WebSocket close codes into actionable Chinese messages", () => {
    expect(mapGeminiCloseReason(1000, "")).toBe("");
    expect(mapGeminiCloseReason(1006, "")).toContain("网络或代理");
    expect(mapGeminiCloseReason(1008, "API key not valid")).toContain("API Key");
    expect(mapGeminiCloseReason(1008, "session inactive timeout")).toContain(
      "超时",
    );
    expect(mapGeminiCloseReason(1008, "quota exceeded")).toContain("配额");
  });
});

describe("createGeminiLiveSession", () => {
  it("queues audio until setupComplete, emits transcripts in order, and finishes cleanly", async () => {
    vi.useFakeTimers();
    MockWebSocket.instances = [];
    const received: string[] = [];
    const errors: string[] = [];
    const onReady = vi.fn();
    const onClose = vi.fn();

    const session = createGeminiLiveSession({
      apiKey: "test-key",
      onReady,
      onText: (text) => received.push(text),
      onError: (msg) => errors.push(msg),
      onClose,
      webSocketFactory: (url) => new MockWebSocket(url),
    });

    const ws = MockWebSocket.instances[0];
    expect(ws).toBeDefined();
    expect(ws.url).toContain("key=test-key");

    session.pushAudio(new Float32Array([0.1, -0.1, 0.2]), 16_000);
    ws.emitOpen();
    expect(ws.sent.length).toBe(1);
    expect(JSON.parse(ws.sent[0] ?? "{}")).toHaveProperty("setup");

    ws.emitMessage(JSON.stringify({ setupComplete: {} }));
    await Promise.resolve();
    await Promise.resolve();
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(ws.sent.length).toBe(2);
    expect(JSON.parse(ws.sent[1] ?? "{}")).toHaveProperty("realtimeInput.audio");

    ws.emitMessage(
      JSON.stringify({
        serverContent: { inputTranscription: { text: "测试" } },
      }),
    );
    const bytes = new TextEncoder().encode(
      JSON.stringify({
        server_content: { input_transcription: { text: "成功" } },
      }),
    );
    ws.emitMessage(bytes.buffer);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(received).toEqual(["测试", "成功"]);

    session.finish();
    expect(JSON.parse(ws.sent[2] ?? "{}")).toEqual({
      realtimeInput: { audioStreamEnd: true },
    });
    expect(onClose).not.toHaveBeenCalled();

    vi.advanceTimersByTime(450);
    await Promise.resolve();
    await Promise.resolve();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(errors).toEqual([]);
    vi.useRealTimers();
  });

  it("cancels immediately without emitting errors or trailing text", async () => {
    MockWebSocket.instances = [];
    const received: string[] = [];
    const errors: string[] = [];
    const onClose = vi.fn();

    const session = createGeminiLiveSession({
      apiKey: "test-key",
      onText: (text) => received.push(text),
      onError: (msg) => errors.push(msg),
      onClose,
      webSocketFactory: (url) => new MockWebSocket(url),
    });

    const ws = MockWebSocket.instances[0];
    ws.emitOpen();
    session.cancel();
    ws.emitMessage(
      JSON.stringify({
        serverContent: { inputTranscription: { text: "late" } },
      }),
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(received).toEqual([]);
    expect(errors).toEqual([]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

function makeWaveFrame(length: number, amplitude: number): Float32Array {
  const frame = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    frame[i] = amplitude * (i % 2 === 0 ? 1 : -1);
  }
  return frame;
}

describe("createMimoVadChunker", () => {
  it("ignores pure silence without emitting segments", () => {
    const emitted: Float32Array[] = [];
    const vad = createMimoVadChunker({
      sampleRate: 1000,
      onSegment: (seg) => emitted.push(seg),
    });
    for (let i = 0; i < 20; i += 1) vad.push(makeWaveFrame(100, 0.001));
    vad.flushFinal();
    expect(emitted).toHaveLength(0);
  });

  it("flushes speech with pre-roll after silence threshold", () => {
    const emitted: Float32Array[] = [];
    const vad = createMimoVadChunker({
      sampleRate: 1000,
      onSegment: (seg) => emitted.push(seg),
      speechRmsThreshold: 0.02,
      silenceFlushMs: 500,
      minSegmentMs: 300,
      preRollMs: 200,
    });
    // 300ms silence (pre-roll keeps last 200ms)
    vad.push(makeWaveFrame(100, 0));
    vad.push(makeWaveFrame(100, 0));
    vad.push(makeWaveFrame(100, 0));
    // 300ms speech
    vad.push(makeWaveFrame(150, 0.1));
    vad.push(makeWaveFrame(150, 0.1));
    expect(emitted).toHaveLength(0);
    // 500ms trailing silence triggers flush
    vad.push(makeWaveFrame(250, 0));
    expect(emitted).toHaveLength(0);
    vad.push(makeWaveFrame(250, 0));
    expect(emitted).toHaveLength(1);
    // 200ms pre-roll + 300ms speech + 500ms silence = 1000 samples
    expect(emitted[0]?.length).toBe(1000);
  });

  it("splits continuous speech when maxSegmentMs is reached", () => {
    const emitted: Float32Array[] = [];
    const vad = createMimoVadChunker({
      sampleRate: 1000,
      onSegment: (seg) => emitted.push(seg),
      maxSegmentMs: 600,
      preRollMs: 0,
    });
    vad.push(makeWaveFrame(250, 0.1));
    vad.push(makeWaveFrame(250, 0.1));
    expect(emitted).toHaveLength(0);
    vad.push(makeWaveFrame(200, 0.1));
    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.length).toBe(700);
  });

  it("flushFinal emits trailing speech >= 150ms and drops tiny blips", () => {
    const emitted: Float32Array[] = [];
    const vad = createMimoVadChunker({
      sampleRate: 1000,
      onSegment: (seg) => emitted.push(seg),
      preRollMs: 0,
      minFinalMs: 150,
    });
    vad.push(makeWaveFrame(100, 0.1));
    vad.flushFinal();
    expect(emitted).toHaveLength(0);

    vad.push(makeWaveFrame(200, 0.1));
    vad.flushFinal();
    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.length).toBe(200);
  });
});
