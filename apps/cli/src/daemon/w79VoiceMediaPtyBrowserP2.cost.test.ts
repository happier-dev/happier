import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { encodePeerTcpTunnelBinaryFrameV2 } from '@happier-dev/protocol/machines/peer/mediation/tunnel/v2';
import { PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2 } from '@happier-dev/protocol/machines/peer/mediation/tunnel/encoding';
import { PEER_TCP_TUNNEL_STREAM_PATH } from '@happier-dev/protocol/machines/peer/mediation/tunnel/v1';

import { createVoiceInferenceSpeechStreamManager } from './voiceInference/streaming/voiceInferenceSpeechStreamManager';
import { createNativeMessageFrameDecoder, encodeNativeMessageFrame } from './browser/extensionBridge/nativeHost';
import { installNativeHostManifests, uninstallNativeHostManifests } from './browser/extensionBridge/installNativeHost';
import { createAndroidScrcpyAnnexBParser, createAndroidScrcpyAvccConverter } from './devices/simulator/android/stream';
import { registerPeerTcpTunnelLoopbackRoutes } from './peer/mediation/tunnel/registerRoutes';

const tempDirs: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe('W79 Flow #26 + #32 CLI/Daemon cost contracts', () => {
  it('Flow #26: voiceInferenceSpeechStreamManager avoids per-chunk setTimeout churn while preserving exact idle TTL expiry', async () => {
    vi.useFakeTimers();
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    try {

    const appendPcm16 = vi.fn(async () => ({ events: [] }));
    const finish = vi.fn(async () => ({ text: 'hello', finalText: 'hello', language: 'en', modelPackId: 'pack-1', events: [] }));
    const cancel = vi.fn(async () => {});
    const close = vi.fn(async () => {});

    const manager = createVoiceInferenceSpeechStreamManager({
      sessionTtlMs: 10_000,
      voiceInferenceWorker: {
        transcribeAudio: vi.fn(),
        createStreamingTranscriptionSession: async () => ({
          modelPackId: 'pack-1',
          appendPcm16,
          finish,
          cancel,
          close,
        }),
      },
    });

    const started = await manager.start({
      requestId: 'req-w79-1',
      packId: 'pack-1',
      language: 'en',
      streamingMode: 'runtime',
      format: { ffmpegCodec: 'pcm_s16le', sampleRateHz: 16_000, channelCount: 1, bitsPerSample: 16 },
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;

    const pcmChunk = new Uint8Array(640);
    setTimeoutSpy.mockClear();

    // Send 100 chunks spaced 20ms apart (2 seconds total, well inside 10s TTL).
    for (let seq = 0; seq < 100; seq += 1) {
      await vi.advanceTimersByTimeAsync(20);
      const res = await manager.appendPcm16Bytes({
        streamId: started.streamId,
        generation: started.generation,
        seq,
        pcm16Bytes: pcmChunk,
      });
      expect(res.ok).toBe(true);
    }

    // Cost contract: active streaming must NOT clear+re-arm setTimeout on every 20ms PCM chunk.
    expect(setTimeoutSpy.mock.calls.length).toBeLessThanOrEqual(2);

    // Correctness contract: idle expiry still fires 10_000ms after the LAST chunk, not after start!
    await vi.advanceTimersByTimeAsync(9_000);
    // Still alive at +9s after last chunk (+11s since start).
    const resLate = await manager.appendPcm16Bytes({
      streamId: started.streamId,
      generation: started.generation,
      seq: 100,
      pcm16Bytes: pcmChunk,
    });
    expect(resLate.ok).toBe(true);

    // Advance past full idle TTL (10s) after seq 100 -> must expire and close.
    await vi.advanceTimersByTimeAsync(10_001);
    const expired = await manager.appendPcm16Bytes({
      streamId: started.streamId,
      generation: started.generation,
      seq: 101,
      pcm16Bytes: pcmChunk,
    });
    expect(expired.ok).toBe(false);
    if (!expired.ok) expect(expired.errorCode).toBe('stream_not_found');

    await manager.dispose();
    } finally {
      setTimeoutSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('Flow #32: nativeHost frame decoder avoids O(N^2) Buffer.concat on fragmented large frames', () => {
    const payload = { kind: 'cdp_response', id: 99, data: 'X'.repeat(400_000) };
    const framed = encodeNativeMessageFrame(payload);

    const concatSpy = vi.spyOn(Buffer, 'concat');
    const received: unknown[] = [];
    const decoder = createNativeMessageFrameDecoder((msg) => received.push(msg));

    const chunkSize = 4_096;
    for (let offset = 0; offset < framed.length; offset += chunkSize) {
      decoder.push(framed.subarray(offset, Math.min(offset + chunkSize, framed.length)));
    }

    expect(received).toEqual([payload]);
    // Cost contract: 100 pipe chunks must coalesce at frame completion (<=2 Buffer.concat calls), not 99 O(N^2) copies.
    expect(concatSpy.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it('Flow #32: installNativeHostManifests overlaps async registry writes concurrently while preserving target order', async () => {
    const tempHome = await mkdtemp(join(tmpdir(), 'w79-nm-cost-'));
    tempDirs.push(tempHome);

    let inFlight = 0;
    let peakInFlight = 0;
    const keysStarted: string[] = [];

    const installed = await installNativeHostManifests({
      platform: 'win32',
      homeDir: tempHome,
      localAppDataDir: join(tempHome, 'AppData', 'Local'),
      hostExecutablePath: 'C:\\Program Files\\Happier\\happier.exe',
      extensionIds: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'],
      browsers: ['chrome', 'edge', 'brave'],
      writeWindowsRegistryKey: async (key) => {
        keysStarted.push(key);
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        await Promise.resolve();
        await Promise.resolve();
        inFlight -= 1;
      },
    });

    expect(installed.written).toHaveLength(3);
    expect(keysStarted).toEqual([
      'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\dev.happier.browser',
      'HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\dev.happier.browser',
      'HKCU\\Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts\\dev.happier.browser',
    ]);
    // Cost contract: independent browser registry writes overlap concurrently instead of serializing sequentially.
    expect(peakInFlight).toBeGreaterThanOrEqual(2);

    const uninstalled = await uninstallNativeHostManifests({
      platform: 'win32',
      homeDir: tempHome,
      localAppDataDir: join(tempHome, 'AppData', 'Local'),
      browsers: ['chrome', 'edge', 'brave'],
      deleteWindowsRegistryKey: async () => {},
    });
    expect(uninstalled.removed.length).toBeGreaterThanOrEqual(1);
  });

  it('Flow #32: android/stream Annex-B parser uses SIMD Buffer.indexOf and matches 3/4/5-byte start codes exactly', () => {
    const indexOfSpy = vi.spyOn(Buffer.prototype, 'indexOf');
    const parser = createAndroidScrcpyAnnexBParser({ maxBufferedBytes: 256 * 1024 });

    // Build a realistic 32 KiB H.264 stream with 3-byte, 4-byte, and 5-byte (00 00 00 00 01) start codes.
    const body1 = new Uint8Array(12_000).fill(0x55);
    const body2 = new Uint8Array(12_000).fill(0x66);
    const stream = new Uint8Array([
      0x00, 0x00, 0x00, 0x01, 0x67, ...body1,
      0x00, 0x00, 0x01, 0x68, 0xeb, 0xec,
      0x00, 0x00, 0x00, 0x00, 0x01, 0x65, ...body2,
      0x00, 0x00, 0x01, 0x41, 0x80,
    ]);

    const res = parser.push(stream);
    expect(res.nalUnits.map((n) => n.nalType)).toEqual([7, 8, 5]);
    expect(res.nalUnits[0]!.payload.length).toBe(1 + body1.length);
    // Preceding extra 0x00 before a 4-byte start code remains part of the previous NAL payload (exact original semantics).
    expect([...res.nalUnits[1]!.payload]).toEqual([0x68, 0xeb, 0xec, 0x00]);
    expect(res.nalUnits[2]!.payload.length).toBe(1 + body2.length);
    // Cost contract: must use native C++ SIMD Buffer.prototype.indexOf instead of byte-by-byte JS loop.
    expect(indexOfSpy.mock.calls.length).toBeGreaterThan(0);

    // Also verify AVCC converter parity (append a second slice NAL boundary to close the IDR access unit).
    const converter = createAndroidScrcpyAvccConverter({ maxBufferedBytes: 256 * 1024 });
    const conv = converter.push(new Uint8Array([...stream, 0x00, 0x00, 0x01, 0x41, 0x80]));
    expect(conv.metadata).toEqual({ hasSps: true, hasPps: true, sawKeyframe: true });
    expect(conv.chunks.map((c) => c.type)).toEqual(['description', 'keyframe']);
  });

  it('Flow #32 + #26: tunnel registerRoutes decodes each inbound V2 binary frame header once instead of double/triple parsing JSON', async () => {
    let wsHandler: ((socket: any, request: any) => void) | null = null;
    let openHandler: ((req: any, reply: any) => Promise<unknown>) | null = null;
    const noopEmitter = { once: vi.fn(), off: vi.fn(), removeListener: vi.fn(), writableEnded: false };
    const fakeApp: any = {
      addHook: vi.fn(),
      server: noopEmitter,
      register: vi.fn((plugin: any) => {
        if (typeof plugin === 'function' && plugin.length === 1) {
          plugin({
            get: (path: string, _opts: unknown, handler: any) => {
              if (path === PEER_TCP_TUNNEL_STREAM_PATH) wsHandler = handler;
            },
            post: (_path: string, handler: any) => {
              openHandler = handler;
            },
          });
        }
      }),
      post: (_path: string, handler: any) => {
        openHandler = handler;
      },
    };

    const appendSpy = vi.fn(async () => ({ ok: true as const, streamId: 's1', generation: 0, ackSeq: 0, events: [] }));
    registerPeerTcpTunnelLoopbackRoutes(fakeApp, {
      expected: { machineId: 'm1', accountId: 'a1', endpointFingerprint: 'fp-1' },
      trustRoots: [],
      nowMs: () => 1_000,
      openTunnel: async () => ({
        ok: true,
        tunnelId: 't-cost-1',
        routeKind: 'loopback_direct',
        flowKind: 'voice_media',
        limits: { maxTotalBytes: 10_000_000, maxIdleMs: 60_000, maxDurationMs: 60_000 },
        response: {
          ok: true,
          tunnelId: 't-cost-1',
          encoding: PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2,
          initialWindowBytes: 65_536,
          maxFrameBytes: 65_536,
        },
        voiceMediaApplicationAuthority: {
          applicationKind: 'speech_transcription',
          applicationAttemptId: 'req-1',
          applicationAuthorityDigest: 'digest-1',
        },
      } as any),
      voiceBinaryAppendConsumer: appendSpy,
    });

    expect(wsHandler).not.toBeNull();
    expect(openHandler).not.toBeNull();
    const reply = { code: vi.fn().mockReturnThis(), send: vi.fn((v) => v), raw: noopEmitter };
    await openHandler!({ body: { v: 2, tunnelId: 't-cost-1' }, raw: noopEmitter }, reply);

    const listeners = new Map<string, (arg?: unknown) => void>();
    const sent: unknown[] = [];
    const fakeSocket = {
      on: (event: string, fn: (arg?: unknown) => void) => listeners.set(event, fn),
      send: (payload: unknown) => sent.push(payload),
      close: vi.fn(),
    };
    wsHandler!(fakeSocket, { raw: { url: PEER_TCP_TUNNEL_STREAM_PATH } });
    const onMessage = listeners.get('message')!;

    const frames = Array.from({ length: 10 }, (_, seq) => encodePeerTcpTunnelBinaryFrameV2({
      header: {
        version: 2,
        kind: 'data',
        tunnelId: 't-cost-1',
        substreamId: 'daemon.voiceInference.stt.s1.0',
        direction: 'client_to_daemon',
        sequence: seq,
        payloadLength: 4,
      },
      payload: new Uint8Array([1, 2, 3, 4]),
    }));

    const jsonParseSpy = vi.spyOn(JSON, 'parse');
    for (const frame of frames) {
      onMessage(frame);
    }
    await vi.waitFor(() => {
      expect(appendSpy).toHaveBeenCalledTimes(10);
      expect(sent.length).toBe(20);
    });

    // Unpatched: 3 JSON.parse calls per frame (registerRoutes header + registerRoutes full V2 + applicationSubstreams V2 = 30).
    // Patched: registerRoutes reuses its routingHeader (1 parse in registerRoutes + 1 in applicationSubstreams = 20, <= 20).
    expect(jsonParseSpy.mock.calls.length).toBeLessThanOrEqual(20);
    listeners.get('close')?.();
  });
});
