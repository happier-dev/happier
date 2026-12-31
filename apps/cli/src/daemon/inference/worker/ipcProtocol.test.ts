import { describe, expect, it, vi } from 'vitest';

import {
  createVoiceInferenceWorkerFrameDecoder,
  encodeVoiceInferenceWorkerFrame,
  parseVoiceInferenceWorkerRequestFrame,
  parseVoiceInferenceWorkerResponseFrame,
  type VoiceInferenceWorkerFrame,
} from './ipcProtocol';

describe('voice inference worker ipc protocol', () => {
  const manifest = {
    packId: 'pack-1',
    kind: 'tts_sherpa' as const,
    model: 'kokoro',
    version: '2026-04-17',
    files: [],
  };
  const publicRuntimeDescriptor = {
    family: 'sherpa_zipformer_streaming' as const,
    artifacts: {
      encoder: { type: 'file' as const, path: 'encoder.onnx' },
      decoder: { type: 'file' as const, path: 'decoder.onnx' },
      joiner: { type: 'file' as const, path: 'joiner.onnx' },
      tokens: { type: 'file' as const, path: 'tokens.txt' },
    },
    abiVersion: 1,
    minHostVersion: '0.2.10',
    platforms: ['darwin' as const],
    architectures: ['arm64' as const],
  };

  it('carries 1 MiB of synthesis audio in the binary tail with bounded overhead', () => {
    const bytes = Buffer.alloc(1024 * 1024, 173);
    const frame = { kind: 'result', id: 'tts', result: { kind: 'synthesize',
      output: { codec: 'wav', mimeType: 'audio/wav' }, bytes, name: null } } as const;
    const encoded = encodeVoiceInferenceWorkerFrame(frame);
    expect(encoded[4]).toBe(0x00);
    expect(encoded.byteLength).toBeLessThan(bytes.byteLength + 512);
    expect(parseVoiceInferenceWorkerResponseFrame(createVoiceInferenceWorkerFrameDecoder().push(encoded)[0])).toEqual(frame);
    const payloadBytes = encoded.byteLength - 4;
    expect(() => encodeVoiceInferenceWorkerFrame(frame, payloadBytes - 1)).toThrow(/too_large/);
    expect(encodeVoiceInferenceWorkerFrame(frame, payloadBytes)).toEqual(encoded);
  });

  it('coalesces a 1 MiB frame only when complete across 64 chunks', () => {
    const frame = { kind: 'stt_stream_append', id: 'pcm', sessionId: 's', seq: 0,
      pcm16Bytes: Buffer.alloc(1024 * 1024 - 128, 21) } as const;
    const encoded = encodeVoiceInferenceWorkerFrame(frame);
    const decoder = createVoiceInferenceWorkerFrameDecoder();
    const concat = vi.spyOn(Buffer, 'concat');
    try {
      const decoded = [];
      for (let offset = 0; offset < encoded.length; offset += 16 * 1024) {
        decoded.push(...decoder.push(encoded.subarray(offset, offset + 16 * 1024)));
      }
      expect(concat.mock.calls.length).toBeLessThanOrEqual(2);
      expect(decoded).toEqual([frame]);
    } finally { concat.mockRestore(); }
  });

  it('round-trips a request frame through encode/decode', () => {
    const frame: VoiceInferenceWorkerFrame = {
      kind: 'synthesize',
      id: 'req-1',
      requestId: 'tts-1',
      text: 'hello',
      packId: 'pack-1',
      packDir: '/tmp/pack-1',
      manifest,
      voiceId: 'af_bella',
      speed: 1,
      output: { codec: 'wav', mimeType: 'audio/wav' },
    };

    const decoder = createVoiceInferenceWorkerFrameDecoder();
    const decoded = decoder.push(encodeVoiceInferenceWorkerFrame(frame));
    expect(decoded).toEqual([frame]);
  });

  it('carries append PCM as raw bytes after the header, not base64 in JSON', () => {
    const pcm16Bytes = Buffer.from(Array.from({ length: 640 }, (_, index) => index % 256));
    const frame: VoiceInferenceWorkerFrame = {
      kind: 'stt_stream_append', id: 'append-1', sessionId: 'worker-stream-1', seq: 7, pcm16Bytes,
    };

    const encoded = encodeVoiceInferenceWorkerFrame(frame);
    expect(encoded.byteLength).toBeLessThan(640 + 4 + 120);
    expect(encoded.includes(Buffer.from(pcm16Bytes))).toBe(true);

    // Reassembly across arbitrary chunk boundaries preserves the raw bytes.
    const decoder = createVoiceInferenceWorkerFrameDecoder();
    expect(decoder.push(encoded.subarray(0, 9))).toEqual([]);
    const [decoded] = decoder.push(encoded.subarray(9));
    expect(decoded).toMatchObject({ kind: 'stt_stream_append', id: 'append-1', seq: 7 });
    expect(Buffer.from((decoded as { pcm16Bytes: Uint8Array }).pcm16Bytes).equals(pcm16Bytes)).toBe(true);
    expect(parseVoiceInferenceWorkerRequestFrame(decoded)).toMatchObject({ kind: 'stt_stream_append' });
  });

  it('applies the frame ceiling to an append frame including its raw PCM', () => {
    const frame: VoiceInferenceWorkerFrame = {
      kind: 'stt_stream_append', id: 'a', sessionId: 's', seq: 0, pcm16Bytes: Buffer.alloc(512),
    };
    expect(() => encodeVoiceInferenceWorkerFrame(frame, 256)).toThrow(/too_large/);
    expect(createVoiceInferenceWorkerFrameDecoder(1_024).push(encodeVoiceInferenceWorkerFrame(frame, 1_024))).toHaveLength(1);
  });

  it('reassembles a frame split across multiple byte chunks', () => {
    const frame: VoiceInferenceWorkerFrame = { kind: 'abort', id: 'abort-1', targetId: 'request-1' };
    const encoded = encodeVoiceInferenceWorkerFrame(frame);
    const decoder = createVoiceInferenceWorkerFrameDecoder();

    // Split mid-prefix and mid-payload to exercise partial reads.
    expect(decoder.push(encoded.subarray(0, 2))).toEqual([]);
    expect(decoder.push(encoded.subarray(2, 6))).toEqual([]);
    expect(decoder.push(encoded.subarray(6))).toEqual([frame]);
  });

  it('decodes multiple frames delivered in a single chunk', () => {
    const a: VoiceInferenceWorkerFrame = { kind: 'snapshot', packId: 'pack-1', runtimeState: 'ready' };
    const b: VoiceInferenceWorkerFrame = {
      kind: 'result',
      id: 'b',
      result: { kind: 'warm' },
    };
    const c: VoiceInferenceWorkerFrame = {
      kind: 'result',
      id: 'b',
      result: { kind: 'transcribe', text: 'final', language: 'en' },
    };

    const decoder = createVoiceInferenceWorkerFrameDecoder();
    const combined = Buffer.concat([
      encodeVoiceInferenceWorkerFrame(a),
      encodeVoiceInferenceWorkerFrame(b),
      encodeVoiceInferenceWorkerFrame(c),
    ]);
    expect(decoder.push(combined)).toEqual([a, b, c]);
  });

  it('rejects retired partial frames because no worker producer emits them', () => {
    expect(() =>
      parseVoiceInferenceWorkerResponseFrame({
        kind: 'partial',
        id: 'tts',
        partialKind: 'tts',
        index: 0,
        chunkBase64: 'AAA=',
      }),
    ).toThrow();
  });

  it('rejects an oversized declared frame length', () => {
    const decoder = createVoiceInferenceWorkerFrameDecoder();
    const prefix = Buffer.alloc(4);
    prefix.writeUInt32BE(0xffffffff, 0);
    expect(() => decoder.push(prefix)).toThrow(/too_large/);
  });

  it('honors a custom per-frame byte ceiling on decode (M2)', () => {
    const maxFrameBytes = 1_024;
    const decoder = createVoiceInferenceWorkerFrameDecoder(maxFrameBytes);
    const prefix = Buffer.alloc(4);
    prefix.writeUInt32BE(maxFrameBytes + 1, 0);
    expect(() => decoder.push(prefix)).toThrow(/too_large/);
  });

  it('accepts a frame exactly at the custom ceiling but rejects one byte over on encode (M2)', () => {
    const frame: VoiceInferenceWorkerFrame = { kind: 'abort', id: 'abort-é', targetId: 'request-1' };
    const payloadBytes = Buffer.byteLength(JSON.stringify(frame), 'utf8');
    const encoded = encodeVoiceInferenceWorkerFrame(frame, payloadBytes);
    expect(createVoiceInferenceWorkerFrameDecoder(payloadBytes).push(encoded)).toEqual([frame]);
    expect(() => encodeVoiceInferenceWorkerFrame(frame, payloadBytes - 1)).toThrow(/too_large/);
    expect(() => createVoiceInferenceWorkerFrameDecoder(payloadBytes - 1).push(encoded)).toThrow(/too_large/);
  });

  describe('response frame schema validation (L4)', () => {
    it('accepts well-formed result / error / snapshot frames', () => {
      expect(
        parseVoiceInferenceWorkerResponseFrame({ kind: 'error', id: 'p', code: 'runtime_unavailable', message: 'x' }),
      ).toMatchObject({ kind: 'error', code: 'runtime_unavailable' });
      expect(
        parseVoiceInferenceWorkerResponseFrame({ kind: 'snapshot', packId: 'p', runtimeState: 'ready' }),
      ).toEqual({ kind: 'snapshot', packId: 'p', runtimeState: 'ready' });
      expect(
        parseVoiceInferenceWorkerResponseFrame({ kind: 'result', id: 'p', result: { kind: 'transcribe', text: 'hi', language: null } }),
      ).toMatchObject({ kind: 'result' });
      expect(
        parseVoiceInferenceWorkerResponseFrame({ kind: 'result', id: 'p', result: { kind: 'stt_stream_start', sessionId: 'worker-stream-1' } }),
      ).toMatchObject({ kind: 'result', result: { kind: 'stt_stream_start' } });
      expect(
        parseVoiceInferenceWorkerResponseFrame({
          kind: 'result',
          id: 'p',
          result: {
            kind: 'stt_stream_append',
            events: [{ type: 'partial', seq: 0, text: 'hel', isEndpoint: false, confidence: null }],
          },
        }),
      ).toMatchObject({ kind: 'result', result: { kind: 'stt_stream_append' } });
      expect(
        parseVoiceInferenceWorkerResponseFrame({
          kind: 'result',
          id: 'p',
          result: {
            kind: 'stt_stream_finish',
            text: 'hello',
            language: 'en',
            events: [{ type: 'final', seq: 0, text: 'hello', language: 'en', modelPackId: 'pack-1' }],
          },
        }),
      ).toMatchObject({ kind: 'result', result: { kind: 'stt_stream_finish' } });
      expect(
        parseVoiceInferenceWorkerResponseFrame({ kind: 'result', id: 'p', result: { kind: 'stt_stream_cancel' } }),
      ).toMatchObject({ kind: 'result', result: { kind: 'stt_stream_cancel' } });
    });

    it('rejects an unknown frame kind or a request-kind frame leaking onto the response path', () => {
      expect(() => parseVoiceInferenceWorkerResponseFrame({ kind: 'bogus', id: 'p' })).toThrow();
      expect(() =>
        parseVoiceInferenceWorkerResponseFrame({ kind: 'warm', id: 'p', packId: 'p', packDir: '/d', manifest: {} }),
      ).toThrow();
    });

    it('rejects a synthesize result with a malformed audio output descriptor', () => {
      expect(() =>
        parseVoiceInferenceWorkerResponseFrame({
          kind: 'result',
          id: 'p',
          result: { kind: 'synthesize', output: { codec: 'wav', mimeType: 'audio/mpeg' }, bytes: new Uint8Array(), name: null },
        }),
      ).toThrow();
    });
  });

  describe('request frame schema validation (LB-M2)', () => {
    it('accepts well-formed control / synthesize / transcribe / streaming-STT request frames', () => {
      expect(parseVoiceInferenceWorkerRequestFrame({ kind: 'abort', id: 'p', targetId: 't' })).toMatchObject({
        kind: 'abort',
        targetId: 't',
      });
      expect(
        parseVoiceInferenceWorkerRequestFrame({ kind: 'warm', id: 'p', packId: 'pack-1', packDir: '/d', manifest }),
      ).toMatchObject({ kind: 'warm' });
      expect(
        parseVoiceInferenceWorkerRequestFrame({
          kind: 'synthesize',
          id: 'p',
          requestId: 'r',
          text: 'hello',
          packId: 'pack-1',
          packDir: '/d',
          manifest,
          voiceId: null,
          speed: null,
          output: { codec: 'wav', mimeType: 'audio/wav' },
        }),
      ).toMatchObject({ kind: 'synthesize' });
      expect(
        parseVoiceInferenceWorkerRequestFrame({
          kind: 'transcribe',
          id: 'p',
          requestId: 'r',
          filePath: '/tmp/a.wav',
          inputMimeType: 'audio/wav',
          packId: 'pack-1',
          packDir: '/d',
          manifest,
          language: null,
          normalization: { inputTransport: 'upload_transfer', strategy: 'daemon_decode', systemFfmpegAllowed: false },
        }),
      ).toMatchObject({ kind: 'transcribe' });
      expect(
        parseVoiceInferenceWorkerRequestFrame({
          kind: 'stt_stream_start',
          id: 'p',
          requestId: 'r',
          packId: 'pack-1',
          packDir: '/d',
          manifest,
          runtimeDescriptor: publicRuntimeDescriptor,
          supportArtifacts: [{ type: 'file', kind: 'notice', path: 'NOTICE.txt' }],
          language: 'en',
          format: {
            sampleRateHz: 16_000,
            channelCount: 1,
            bitsPerSample: 16,
            ffmpegCodec: 'pcm_s16le',
          },
        }),
      ).toMatchObject({
        kind: 'stt_stream_start',
        runtimeDescriptor: publicRuntimeDescriptor,
        supportArtifacts: [{ type: 'file', kind: 'notice', path: 'NOTICE.txt' }],
      });
      expect(
        parseVoiceInferenceWorkerRequestFrame({
          kind: 'stt_stream_append',
          id: 'p',
          sessionId: 'worker-stream-1',
          seq: 0,
          pcm16Bytes: Buffer.from([0, 0]),
        }),
      ).toMatchObject({ kind: 'stt_stream_append' });
      expect(
        parseVoiceInferenceWorkerRequestFrame({
          kind: 'stt_stream_finish',
          id: 'p',
          sessionId: 'worker-stream-1',
          finalSeq: 0,
        }),
      ).toMatchObject({ kind: 'stt_stream_finish' });
      expect(
        parseVoiceInferenceWorkerRequestFrame({
          kind: 'stt_stream_cancel',
          id: 'p',
          sessionId: 'worker-stream-1',
        }),
      ).toMatchObject({ kind: 'stt_stream_cancel' });
    });

    it('rejects a transcribe request missing its manifest (would be cast straight into the engine)', () => {
      expect(() =>
        parseVoiceInferenceWorkerRequestFrame({
          kind: 'transcribe',
          id: 'p',
          requestId: 'r',
          filePath: '/tmp/a.wav',
          inputMimeType: 'audio/wav',
          packId: 'pack-1',
          packDir: '/d',
          language: null,
          normalization: { inputTransport: 'upload_transfer', strategy: 'daemon_decode', systemFfmpegAllowed: false },
        }),
      ).toThrow();
    });

    it('rejects a synthesize request whose text is not a string', () => {
      expect(() =>
        parseVoiceInferenceWorkerRequestFrame({
          kind: 'synthesize',
          id: 'p',
          requestId: 'r',
          text: 123,
          packId: 'pack-1',
          packDir: '/d',
          manifest,
          voiceId: null,
          speed: null,
          output: { codec: 'wav', mimeType: 'audio/wav' },
        }),
      ).toThrow();
    });

    it('rejects an unknown request kind or a response-kind frame leaking onto the request path', () => {
      expect(() => parseVoiceInferenceWorkerRequestFrame({ kind: 'bogus', id: 'p' })).toThrow();
      expect(() => parseVoiceInferenceWorkerRequestFrame({ kind: 'snapshot', packId: 'p', runtimeState: 'ready' })).toThrow();
    });

    it('encodes binary and JSON frames into one buffer without Buffer.concat and validates stt_stream_append hot paths strictly', () => {
      const concatSpy = vi.spyOn(Buffer, 'concat');
      try {
        const backing = new Uint8Array(660);
        for (let i = 0; i < backing.length; i += 1) backing[i] = i % 251;
        const pcm = backing.subarray(13, 653);
        const appendReq: VoiceInferenceWorkerFrame = {
          kind: 'stt_stream_append', id: 'req-é-1', sessionId: 'sess-é-1', seq: 3, pcm16Bytes: pcm,
        };
        const appendRes: VoiceInferenceWorkerFrame = {
          kind: 'result', id: 'req-é-1', result: { kind: 'stt_stream_append', events: [] },
        };
        const encReq = encodeVoiceInferenceWorkerFrame(appendReq);
        const encRes = encodeVoiceInferenceWorkerFrame(appendRes);
        expect(concatSpy).toHaveBeenCalledTimes(0);

        const decoder = createVoiceInferenceWorkerFrameDecoder();
        const decodedReq = decoder.push(encReq)[0];
        const decodedRes = decoder.push(encRes)[0];
        const parsedReq = parseVoiceInferenceWorkerRequestFrame({ ...(decodedReq as Record<string, unknown>), extra: 'stripped' });
        expect(parsedReq).toEqual({
          kind: 'stt_stream_append', id: 'req-é-1', sessionId: 'sess-é-1', seq: 3, pcm16Bytes: expect.any(Uint8Array),
        });
        expect(Buffer.from((parsedReq as Extract<typeof parsedReq, { kind: 'stt_stream_append' }>).pcm16Bytes).equals(pcm)).toBe(true);

        const inputEvents: unknown[] = [];
        const parsedRes = parseVoiceInferenceWorkerResponseFrame({
          ...(decodedRes as Record<string, unknown>),
          extra: 'stripped',
          result: { kind: 'stt_stream_append', events: inputEvents, extraInner: 'stripped' },
        });
        expect(parsedRes).toEqual({
          kind: 'result', id: 'req-é-1', result: { kind: 'stt_stream_append', events: [] },
        });
        if (parsedRes.kind !== 'result' || parsedRes.result.kind !== 'stt_stream_append') {
          throw new Error('expected stt_stream_append result');
        }
        expect(parsedRes.result.events).not.toBe(inputEvents);

        // Negative controls: malformed and array-expando stt_stream_append frames MUST still throw.
        expect(() => parseVoiceInferenceWorkerRequestFrame(Object.assign([], { kind: 'stt_stream_append', id: 'r', sessionId: 's', seq: 0, pcm16Bytes: pcm }))).toThrow();
        expect(() => parseVoiceInferenceWorkerResponseFrame(Object.assign([], { kind: 'result', id: 'r', result: { kind: 'stt_stream_append', events: [] } }))).toThrow();
        expect(() => parseVoiceInferenceWorkerResponseFrame({ kind: 'result', id: 'r', result: Object.assign([], { kind: 'stt_stream_append', events: [] }) })).toThrow();
        expect(() => parseVoiceInferenceWorkerRequestFrame({ kind: 'stt_stream_append', id: 'r', sessionId: '', seq: 0, pcm16Bytes: pcm })).toThrow();
        expect(() => parseVoiceInferenceWorkerRequestFrame({ kind: 'stt_stream_append', id: 'r', sessionId: 's', seq: -1, pcm16Bytes: pcm })).toThrow();
        expect(() => parseVoiceInferenceWorkerRequestFrame({ kind: 'stt_stream_append', id: 'r', sessionId: 's', seq: 1.5, pcm16Bytes: pcm })).toThrow();
        expect(() => parseVoiceInferenceWorkerRequestFrame({ kind: 'stt_stream_append', id: 'r', sessionId: 's', seq: 0, pcm16Bytes: new Uint8Array(0) })).toThrow();
        expect(() => parseVoiceInferenceWorkerResponseFrame({ kind: 'result', id: 'r', result: { kind: 'stt_stream_append', events: [{ bogus: true }] } })).toThrow();
      } finally {
        concatSpy.mockRestore();
      }
    });
  });
});
