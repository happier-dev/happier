import { afterEach, describe, expect, it, vi } from 'vitest';
import { DaemonVoiceInferenceSttStreamChunkResponseSchema } from '@happier-dev/protocol/daemon/voiceInference';

import { createDaemonSpeechStreamTunnelTransport } from '@/voice/runtime/daemonInference/DaemonSpeechStreamTunnelTransport';
import { createDaemonSpeechStreamCarrierAdapter } from '@/voice/runtime/daemonInference/DaemonSpeechStreamCarrier';
import { createWebPcmCapture } from '@/voice/runtime/input/WebPcmCapture.web';
import { downloadBulkPayloadViaMachineRpcToDestination } from '@/sync/domains/transfers/runtime/transferRuntime/carriers/downloadBulkPayloadViaMachineRpcToDestination';
import { createBufferedTransferDestination } from '@/sync/domains/transfers/runtime/transferRuntime/carriers/createBufferedTransferDestination';
import { transferPdfToWebView } from '@/components/ui/media/pdf/pdfNativeTransfer';
import { createPdfSliceAssembler } from '@/components/ui/media/pdf/pdfNativeBridge';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';
import type { AttachmentDraft } from '@/components/sessions/attachments/attachmentDraftModel';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@/sync/domains/state/browserRecordStorage', async () =>
  (await import('@/dev/testkit/mocks/browserRecordStorage')).createBrowserRecordStorageModuleMock());

afterEach(async () => {
  vi.restoreAllMocks();
  await (await import('@/sync/domains/state/browserRecordStorage')).clearBrowserRecords();
  vi.unstubAllGlobals();
});

describe('W79 Flow #26 + #27 UI cost contracts', () => {
  it('Flow #26: DaemonSpeechStreamTunnelTransport bypasses full Zod parse on hot empty-event ok ACKs while preserving full validation for events/errors', async () => {
    const encoder = new TextEncoder();
    let onSubstream: ((event: any) => void) | null = null;
    const responseForSeq = (seq: number): unknown => {
      if (seq === 20) {
        return {
          ok: true,
          streamId: 'stream-w79',
          generation: 0,
          ackSeq: seq,
          events: [{ type: 'partial', seq, text: 'hello' }],
        };
      }
      if (seq === 21) {
        return { ok: false, errorCode: 'stream_not_found', error: 'gone', retryable: false };
      }
      return { ok: true, streamId: 'stream-w79', generation: 0, ackSeq: seq, events: [] };
    };

    const transport = createDaemonSpeechStreamTunnelTransport({
      tunnelId: 'tun-w79',
      stream: {
        sendFrame: async () => {},
        onSubstreamFrame: (handler) => {
          onSubstream = handler;
          return () => { onSubstream = null; };
        },
        sendSubstreamDataFrame: async (substreamId, frame) => {
          const payload = encoder.encode(JSON.stringify(responseForSeq(frame.sequence)));
          queueMicrotask(() => {
            onSubstream?.({
              substreamId,
              frame: {
                v: 1,
                kind: 'data',
                tunnelId: frame.tunnelId,
                direction: 'daemon_to_client',
                sequence: frame.sequence,
                payload,
              },
            });
          });
        },
      },
      controlTransport: {
        startWithContentMode: async () => ({
          contentMode: 'plain',
          response: {
            ok: true as const,
            requestId: 'req-1',
            streamId: 'stream-w79',
            generation: 0,
            ackSeq: -1,
            format: { ffmpegCodec: 'pcm_s16le' as const, sampleRateHz: 16_000 as const, channelCount: 1 as const, bitsPerSample: 16 as const },
          },
        }),
        finish: async () => ({
          ok: true as const, streamId: 'stream-w79', generation: 0, ackSeq: 21, finalText: 'hello', language: null, modelPackId: null, events: [],
        }),
        cancel: async () => ({ ok: true as const, streamId: 'stream-w79', generation: 0 }),
      },
    });

    await transport.start({
      requestId: 'req-1',
      packId: null,
      language: null,
      streamingMode: 'runtime',
      format: { ffmpegCodec: 'pcm_s16le', sampleRateHz: 16_000, channelCount: 1, bitsPerSample: 16 },
    });

    const zodParseSpy = vi.spyOn(DaemonVoiceInferenceSttStreamChunkResponseSchema, 'parse');
    const pcm = new Uint8Array(640);
    const carrier = createDaemonSpeechStreamCarrierAdapter({ routeKind: 'loopback_direct', binaryCapable: true });

    // 20 hot empty-event ACKs must NOT invoke Zod parse.
    for (let seq = 0; seq < 20; seq += 1) {
      const res = await transport.chunk({
        streamId: 'stream-w79',
        generation: 0,
        seq,
        carrierFrame: carrier.encodeInputAppendFrame({ streamId: 'stream-w79', generation: 0, seq, pcm16Bytes: pcm }),
        compatibilityTransport: null,
      });
      expect(res).toEqual({ ok: true, streamId: 'stream-w79', generation: 0, ackSeq: seq, events: [] });
    }
    expect(zodParseSpy).toHaveBeenCalledTimes(0);

    // Event-bearing and error responses delegate to Zod and preserve exact defaults/validation.
    const withEvent = await transport.chunk({
      streamId: 'stream-w79',
      generation: 0,
      seq: 20,
      carrierFrame: carrier.encodeInputAppendFrame({ streamId: 'stream-w79', generation: 0, seq: 20, pcm16Bytes: pcm }),
      compatibilityTransport: null,
    });
    expect(withEvent.ok).toBe(true);
    if (withEvent.ok) expect(withEvent.events[0]).toMatchObject({ type: 'partial', text: 'hello', isEndpoint: false });

    const errorRes = await transport.chunk({
      streamId: 'stream-w79',
      generation: 0,
      seq: 21,
      carrierFrame: carrier.encodeInputAppendFrame({ streamId: 'stream-w79', generation: 0, seq: 21, pcm16Bytes: pcm }),
      compatibilityTransport: null,
    });
    expect(errorRes).toMatchObject({ ok: false, errorCode: 'stream_not_found' });
    expect(zodParseSpy).toHaveBeenCalledTimes(2);
  });

  it('Flow #26: WebPcmCapture avoids Float32Array iterator protocol overhead in hot AudioWorklet & ScriptProcessor loops', async () => {
    let processor: any = null;
    const chunks: Uint8Array[] = [];
    const iterSpy = vi.spyOn(Float32Array.prototype, Symbol.iterator);

    const capture = createWebPcmCapture({
      mic: {
        getStream: () => ({ getAudioTracks: () => [] }) as any,
        getAudioContext: () => ({
          sampleRate: 16_000,
          destination: {},
          createMediaStreamSource: () => ({ connect: () => {}, disconnect: () => {} }),
          createScriptProcessor: () => {
            processor = { connect: () => {}, disconnect: () => {}, onaudioprocess: null };
            return processor;
          },
        }) as any,
      },
      format: { sampleRate: 16_000, channels: 1, encoding: 'pcm16le' },
      chunkMs: 20,
      fallback: 'allow_script_processor',
      onChunk: (chunk) => { chunks.push(chunk.bytes); },
    });

    await capture.start();
    const ch0 = new Float32Array(320).fill(0.5);
    const ch1 = new Float32Array(320).fill(-0.25);
    processor.onaudioprocess({
      inputBuffer: {
        sampleRate: 16_000,
        numberOfChannels: 2,
        getChannelData: (c: number) => (c === 0 ? ch0 : ch1),
      },
    });
    await capture.finish();

    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.byteLength).toBe(640);
    // Cost contract: zero Float32Array[Symbol.iterator] allocations during audio processing.
    expect(iterSpy).toHaveBeenCalledTimes(0);
  });

  it('Flow #27: attachmentDraftPersistence batches web writes into 1 IndexedDB tx, batches reads into 1 tx, and avoids redundant image base64 re-encode on restore', async () => {
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke: createDesktopSecureStorageBoundary().invoke });
    const records = await import('@/sync/domains/state/browserRecordStorage');
    const base64 = await import('@/encryption/base64');
    const owner = await import('@/components/sessions/attachments/attachmentDraftPersistence');

    const scope = { serverId: 'w79-home', accountId: 'w79-acct' };
    const drafts: AttachmentDraft[] = ['a', 'b', 'c', 'd'].map((id, i) => ({
      id,
      status: 'pending',
      source: {
        kind: 'memory',
        name: `${id}.png`,
        mimeType: 'image/png',
        bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, i]),
      },
    }));

    const writeSingleSpy = vi.spyOn(records, 'writeBrowserRecord');
    const updateBatchSpy = vi.spyOn(records, 'updateBrowserRecords');

    await owner.writeAttachmentDraftRecord('w79-batch', scope, drafts);

    // Cost contract: 4 new sources + manifest + stale cleanup must commit in 1 single atomic updateBrowserRecords tx (0 writeBrowserRecord calls).
    expect(writeSingleSpy).toHaveBeenCalledTimes(0);
    expect(updateBatchSpy).toHaveBeenCalledTimes(1);

    owner.releaseAttachmentDraftRecordProjection('w79-batch', scope);

    const encodeSpy = vi.spyOn(base64, 'encodeBase64');
    const readBatchSpy = vi.spyOn(records, 'readBrowserRecords');
    const readSingleSpy = vi.spyOn(records, 'readBrowserRecord');

    const restored = await owner.readAttachmentDraftRecord('w79-batch', scope);
    expect(restored).toHaveLength(4);
    for (let i = 0; i < 4; i += 1) {
      const src = restored[i]!.source;
      expect(src.kind).toBe('memory');
      if (src.kind === 'memory') {
        expect(src.previewUri).toMatch(/^data:image\/png;base64,/);
        expect(src.bytes).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47, i]));
      }
    }

    // Cost contract: restoring 4 persisted memory images must perform 0 redundant standard-base64 encodeBase64 calls (ignoring the 1 base64url key lookup) and 1 batched readBrowserRecords call.
    expect(encodeSpy.mock.calls.filter(([, encoding]) => encoding !== 'base64url')).toHaveLength(0);
    expect(readBatchSpy).toHaveBeenCalledTimes(1);
    expect(readSingleSpy).toHaveBeenCalledTimes(1); // Only the manifest record.
  });

  it('Flow #27: downloadBulkPayloadViaMachineRpcToDestination pipelines chunk i+1 while chunk i writes, and buffered destination avoids extra copy on single chunk', async () => {
    let chunk1Requested!: () => void;
    const chunk1Started = new Promise<void>((resolve) => { chunk1Requested = resolve; });
    const requestedIndices: number[] = [];

    const buffered = createBufferedTransferDestination(1024);
    let writeCount = 0;
    const result = await downloadBulkPayloadViaMachineRpcToDestination({
      destination: {
        writeBytes: async (bytes) => {
          writeCount += 1;
          if (writeCount === 1) {
            // Wait for chunk 1 prefetch to start before finishing chunk 0 write!
            await Promise.race([
              chunk1Started,
              new Promise((_, reject) => setTimeout(() => reject(new Error('prefetch_not_pipelined')), 80)),
            ]);
          }
          await buffered.destination.writeBytes(bytes);
        },
        close: buffered.destination.close,
        cleanup: buffered.destination.cleanup,
      },
      init: async () => ({
        success: true,
        downloadId: 'dl-w79',
        chunkSizeBytes: 3,
        sizeBytes: 6,
        name: 'sample.bin',
      }),
      readChunk: async ({ index }) => {
        requestedIndices.push(index);
        if (index === 1) chunk1Requested();
        return {
          success: true,
          contentBase64: index === 0 ? 'QUJD' : 'REVG',
          isLast: index === 1,
        };
      },
      finalize: async () => ({ success: true }),
    });

    expect(result).toEqual({ ok: true, name: 'sample.bin', sizeBytes: 6 });
    expect(requestedIndices).toEqual([0, 1]);
    expect(new TextDecoder().decode(buffered.toBytes())).toBe('ABCDEF');

    // Single-chunk buffered destination returns identical bytes with zero redundant re-allocation.
    const single = createBufferedTransferDestination(1024);
    await single.destination.writeBytes(new Uint8Array([1, 2, 3, 4]));
    const first = single.toBytes();
    const second = single.toBytes();
    expect(first).toEqual(new Uint8Array([1, 2, 3, 4]));
    expect(first).toBe(second);
  });

  it('Flow #27: pdfNativeTransfer skips JSON.stringify scan on already-validated canonical base64 slices', async () => {
    const original = new Uint8Array(64).map((_, i) => (i * 7) & 0xff);
    let assembler: ReturnType<typeof createPdfSliceAssembler>;
    let assembled: Uint8Array | null = null;
    const page = {
      __pdfBegin: (size: number) => { assembler = createPdfSliceAssembler(size); },
      __pdfAppend: (slice: string) => assembler.append(slice),
      __pdfOpen: () => { assembled = assembler.finish(); },
    };

    const stringifySpy = vi.spyOn(JSON, 'stringify');
    await transferPdfToWebView({
      sliceBytes: 16,
      signal: new AbortController().signal,
      source: {
        getSize: async () => original.length,
        readBase64: async (offset, length) =>
          btoa(String.fromCharCode(...original.subarray(offset, offset + length))),
      },
      injectJavaScript: (script) => { Function('window', script)(page); },
    });

    expect(assembled).toEqual(original);
    // Cost contract: canonical base64 needs zero JSON.stringify scanning.
    expect(stringifySpy).toHaveBeenCalledTimes(0);
  });
});
