import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DaemonVoiceInferenceSttStreamStartRequest } from '@happier-dev/protocol/daemon/voiceInference';
import type { PeerTcpTunnelFrame } from '@happier-dev/peer-transport/duplexFrames';

import { createDaemonSpeechStreamCarrierAdapter } from './daemonInference/DaemonSpeechStreamCarrier';
import { createDaemonSpeechStreamTunnelTransport } from './daemonInference/DaemonSpeechStreamTunnelTransport';
import { createWebPcmCapture } from './input/WebPcmCapture.web';

const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
await loadSyncSingletonForTests();
const { installVoiceWebRtcBrowserBoundary } = await import('@/dev/testkit/harness/voiceWebRtcHarness');

const browsers: Array<ReturnType<typeof installVoiceWebRtcBrowserBoundary>> = [];

afterEach(async () => {
  for (const browser of browsers.splice(0).reverse()) {
    await browser.micSession.teardown();
    browser.restore();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('W29-D Pass 3 UI voice audio & transport cost contracts', () => {
  it('reuses one tunnel substream/frame subscription and zero per-chunk TextDecoders across 20 streaming STT chunks', async () => {
    const substreamHandlers = new Set<(event: Readonly<{ substreamId: string; frame: PeerTcpTunnelFrame }>) => void>();
    const tunnelHandlers = new Set<(frame: PeerTcpTunnelFrame) => void>();

    const onSubstreamFrame = vi.fn((handler: (event: Readonly<{ substreamId: string; frame: PeerTcpTunnelFrame }>) => void) => {
      substreamHandlers.add(handler);
      return () => { substreamHandlers.delete(handler); };
    });
    const onFrame = vi.fn((handler: (frame: PeerTcpTunnelFrame) => void) => {
      tunnelHandlers.add(handler);
      return () => { tunnelHandlers.delete(handler); };
    });

    const OriginalTextDecoder = globalThis.TextDecoder;
    let textDecoderConstructions = 0;
    const TrackedTextDecoder = class extends OriginalTextDecoder {
      constructor(...args: ConstructorParameters<typeof TextDecoder>) {
        super(...args);
        textDecoderConstructions += 1;
      }
    };
    vi.stubGlobal('TextDecoder', TrackedTextDecoder);

    const sendSubstreamDataFrame = vi.fn(async (substreamId: string, outbound: Readonly<{ sequence: number }>) => {
      const payload = new TextEncoder().encode(JSON.stringify({
        ok: true,
        streamId: 'stream-cost',
        generation: 1,
        ackSeq: outbound.sequence,
        events: [],
      }));
      queueMicrotask(() => {
        const event = {
          substreamId,
          frame: {
            v: 1 as const,
            kind: 'data' as const,
            tunnelId: 'tun-cost',
            direction: 'daemon_to_client' as const,
            sequence: outbound.sequence,
            payload,
          },
        };
        for (const handler of [...substreamHandlers]) handler(event);
      });
    });

    const transport = createDaemonSpeechStreamTunnelTransport({
      tunnelId: 'tun-cost',
      stream: {
        sendFrame: vi.fn(),
        sendSubstreamDataFrame,
        onSubstreamFrame,
        onFrame,
      },
      controlTransport: {
        startWithContentMode: async (payload: DaemonVoiceInferenceSttStreamStartRequest) => ({
          contentMode: 'plain' as const,
          response: {
            ok: true as const,
            requestId: payload.requestId,
            streamId: 'stream-cost',
            generation: 1,
            ackSeq: -1,
            format: payload.format,
          },
        }),
        finish: async (payload) => ({
          ok: true as const,
          streamId: payload.streamId,
          generation: payload.generation,
          ackSeq: payload.finalSeq,
          finalText: 'ok',
          language: 'en',
          modelPackId: null,
          events: [],
        }),
        cancel: async (payload) => ({
          ok: true as const,
          streamId: payload.streamId,
          generation: payload.generation,
        }),
      },
    });

    await transport.start({
      requestId: 'req-cost',
      packId: null,
      language: 'en',
      streamingMode: 'runtime',
      format: { sampleRateHz: 16_000, channelCount: 1, bitsPerSample: 16, ffmpegCodec: 'pcm_s16le' },
    });

    const adapter = createDaemonSpeechStreamCarrierAdapter({ routeKind: 'loopback_direct', binaryCapable: true });
    // 10 sequential chunks + 10 pipelined chunks
    for (let seq = 0; seq < 10; seq += 1) {
      const carrierFrame = adapter.encodeInputAppendFrame({
        streamId: 'stream-cost', generation: 1, seq, pcm16Bytes: new Uint8Array([0, 1, 2, 3]),
      });
      const res = await transport.chunk({
        streamId: 'stream-cost', generation: 1, seq, carrierFrame, compatibilityTransport: null,
      });
      expect(res).toMatchObject({ ok: true, ackSeq: seq });
    }
    const pipelined = Array.from({ length: 10 }, (_, index) => {
      const seq = 10 + index;
      const carrierFrame = adapter.encodeInputAppendFrame({
        streamId: 'stream-cost', generation: 1, seq, pcm16Bytes: new Uint8Array([0, 1, 2, 3]),
      });
      return transport.chunk({
        streamId: 'stream-cost', generation: 1, seq, carrierFrame, compatibilityTransport: null,
      });
    });
    const pipelinedResults = await Promise.all(pipelined);
    expect(pipelinedResults.every((res, index) => res.ok && res.ackSeq === 10 + index)).toBe(true);

    // Cost contract: 20 chunks -> 1 substream registration, 1 tunnel registration, 0 per-chunk TextDecoders.
    expect(onSubstreamFrame).toHaveBeenCalledTimes(1);
    expect(onFrame).toHaveBeenCalledTimes(1);
    expect(textDecoderConstructions).toBe(0);

    // Clean retirement detaches listeners (idle = 0 listeners).
    await transport.finish({ streamId: 'stream-cost', generation: 1, finalSeq: 19 });
    expect(substreamHandlers.size).toBe(0);
    expect(tunnelHandlers.size).toBe(0);
  });

  it('reuses the stereo mix scratch buffer and avoids per-chunk DataView allocations in WebPcmCapture', async () => {
    let processor: {
      connect: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
      onaudioprocess: ((event: any) => void) | null;
    } | null = null;
    const context = {
      sampleRate: 16_000,
      state: 'running',
      destination: {},
      resume: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
      createMediaStreamSource: vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() })),
      createScriptProcessor: vi.fn(() => {
        processor = { connect: vi.fn(), disconnect: vi.fn(), onaudioprocess: null };
        return processor;
      }),
    };
    const browser = installVoiceWebRtcBrowserBoundary({ createAudioContext: () => context as unknown as AudioContext });
    browsers.push(browser);

    const received: Uint8Array[] = [];
    const capture = createWebPcmCapture({
      mic: browser.micSession,
      format: { sampleRate: 16_000, channels: 1, encoding: 'pcm16le' },
      chunkMs: 20,
      maxQueuedChunks: 64,
      fallback: 'allow_script_processor',
      onChunk: ({ bytes }) => { received.push(bytes); },
    });
    await capture.start();

    const left = new Float32Array(320).fill(0.5);
    const right = new Float32Array(320).fill(0.5);
    const out = new Float32Array(320);

    const OriginalFloat32Array = globalThis.Float32Array;
    const OriginalDataView = globalThis.DataView;
    let float32Allocs = 0;
    let dataViewAllocs = 0;
    const TrackedFloat32Array = new Proxy(OriginalFloat32Array, {
      construct(target, args, newTarget) {
        float32Allocs += 1;
        return Reflect.construct(target, args, newTarget);
      },
    });
    const TrackedDataView = new Proxy(OriginalDataView, {
      construct(target, args, newTarget) {
        dataViewAllocs += 1;
        return Reflect.construct(target, args, newTarget);
      },
    });
    vi.stubGlobal('Float32Array', TrackedFloat32Array);
    vi.stubGlobal('DataView', TrackedDataView);

    const isLittleEndian = new Uint8Array(new Uint16Array([0x0102]).buffer)[0] === 0x02;

    for (let i = 0; i < 30; i += 1) {
      processor!.onaudioprocess?.({
        inputBuffer: {
          sampleRate: 16_000,
          numberOfChannels: 2,
          getChannelData: (ch: number) => (ch === 0 ? left : right),
        },
        outputBuffer: {
          numberOfChannels: 1,
          getChannelData: () => out,
        },
      });
    }
    await capture.waitForDrain();

    // Cost contract: 30 stereo callbacks -> at most 1 reused scratch Float32Array (not 30) and 0 DataViews on LE hosts.
    expect(received).toHaveLength(30);
    expect(float32Allocs).toBeLessThanOrEqual(1);
    if (isLittleEndian) {
      expect(dataViewAllocs).toBe(0);
    }

    // Correctness control: verify exact PCM16LE output bytes (0.5 * 32767 = 16384).
    const firstView = new OriginalDataView(received[0]!.buffer, received[0]!.byteOffset, received[0]!.byteLength);
    expect(firstView.getInt16(0, true)).toBe(16384);
    expect(firstView.getInt16(638, true)).toBe(16384);

    await capture.stop();
  });

  it('uploads 384,044 bytes of mono 16 kHz PCM16 for a 12-second 48 kHz stereo recording', async () => {
    const { Platform } = await import('react-native');
    const originalOs = Platform.OS;
    (Platform as { OS: string }).OS = 'web';
    const left = new Float32Array(12 * 48_000).fill(0.5);
    const right = new Float32Array(left.length);
    vi.stubGlobal('OfflineAudioContext', undefined);
    vi.stubGlobal('AudioContext', class MockAudioContext {
      decodeAudioData = async () => ({
        numberOfChannels: 2,
        sampleRate: 48_000,
        duration: 12,
        getChannelData: (channel: number) => channel === 0 ? left : right,
      });
    });
    try {
      const { prepareDaemonVoiceInferenceSttSource } = await import('../input/prepareDaemonVoiceInferenceSttSource');
      const prepared = await prepareDaemonVoiceInferenceSttSource({
        uri: 'blob:https://example.test/recording',
        webBlob: new Blob(['fixture'], { type: 'audio/webm' }),
      });
      if (prepared.source.kind !== 'web') throw new Error('Expected web recording');
      const wav = new DataView(await prepared.source.file.arrayBuffer());
      expect(wav.byteLength).toBe(384_044);
      expect(wav.getUint32(24, true)).toBe(16_000);
      expect(wav.getUint16(22, true)).toBe(1);
      expect(wav.getInt16(44, true)).toBe(8192);
    } finally {
      (Platform as { OS: string }).OS = originalOs;
    }
  });

  it.each([
    { sampleRate: 48_000, expectedPcm: [16384] },
    { sampleRate: 8_000, expectedPcm: [16384, 16384, 0, 0, 0, 0] },
  ])('preserves finite PCM samples next to NaN during fallback resampling from $sampleRate Hz', async ({ sampleRate, expectedPcm }) => {
    const { Platform } = await import('react-native');
    const originalOs = Platform.OS;
    (Platform as { OS: string }).OS = 'web';
    const samples = new Float32Array([0.5, NaN, 0]);
    vi.stubGlobal('OfflineAudioContext', undefined);
    vi.stubGlobal('AudioContext', class MockAudioContext {
      decodeAudioData = async () => ({
        numberOfChannels: 1,
        sampleRate,
        duration: samples.length / sampleRate,
        getChannelData: () => samples,
      });
    });
    try {
      const { prepareDaemonVoiceInferenceSttSource } = await import('../input/prepareDaemonVoiceInferenceSttSource');
      const prepared = await prepareDaemonVoiceInferenceSttSource({
        uri: 'blob:https://example.test/recording',
        webBlob: new Blob(['fixture'], { type: 'audio/webm' }),
      });
      if (prepared.source.kind !== 'web') throw new Error('Expected web recording');
      const wav = new DataView(await prepared.source.file.arrayBuffer());
      const pcm = Array.from({ length: (wav.byteLength - 44) / 2 }, (_, index) => wav.getInt16(44 + 2 * index, true));
      expect(pcm).toEqual(expectedPcm);
    } finally {
      (Platform as { OS: string }).OS = originalOs;
    }
  });

  it('avoids copying mono Float32Array samples during web STT WAV pretranscoding', async () => {
    const { Platform } = await import('react-native');
    const originalOs = Platform.OS;
    (Platform as { OS: string }).OS = 'web';

    const monoSamples = new Float32Array(1600).fill(0.25);
    const decodeAudioData = vi.fn(async () => ({
      numberOfChannels: 1,
      sampleRate: 16_000,
      getChannelData: () => monoSamples,
    }));
    vi.stubGlobal('AudioContext', class MockAudioContext {
      decodeAudioData = decodeAudioData;
      close = vi.fn(async () => {});
    });

    const OriginalFloat32Array = globalThis.Float32Array;
    let float32Allocs = 0;
    vi.stubGlobal('Float32Array', new Proxy(OriginalFloat32Array, {
      construct(target, args, newTarget) {
        float32Allocs += 1;
        return Reflect.construct(target, args, newTarget);
      },
    }));

    try {
      const { prepareDaemonVoiceInferenceSttSource } = await import('../input/prepareDaemonVoiceInferenceSttSource');
      const webBlob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/webm' });
      const prepared = await prepareDaemonVoiceInferenceSttSource({
        uri: 'blob:https://example.test/recording',
        webBlob,
      });
      expect(prepared.inputMimeType).toBe('audio/wav');
      expect(prepared.normalization.strategy).toBe('ui_pretranscoded_pcm16_fallback');
      // Cost contract: mono audio needs 0 Float32Array copies.
      expect(float32Allocs).toBe(0);
    } finally {
      (Platform as { OS: string }).OS = originalOs;
    }
  });
});
