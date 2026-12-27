import { describe, expect, it } from 'vitest';

function jpegBytes(seed: number): Uint8Array {
    return new Uint8Array([0xff, 0xd8, seed, 0xff, 0xd9]);
}

function avccEnvelope(tag: number, payload: readonly number[]): Uint8Array {
    const length = payload.length + 1;
    const bytes = new Uint8Array(4 + length);
    new DataView(bytes.buffer).setUint32(0, length, false);
    bytes[4] = tag;
    bytes.set(payload, 5);
    return bytes;
}

describe('machine live-stream AVCC carrier envelopes', () => {
    it('demuxes length-prefixed AVCC chunks including description, seed, keyframe, and delta payloads', async () => {
        const mod = await import('./codecsV1').catch((error: unknown) => ({ importError: error }));

        expect(mod).toHaveProperty('demuxMachineLiveStreamAvccPayload');
        if (!('demuxMachineLiveStreamAvccPayload' in mod)) return;
        const description = avccEnvelope(0x01, [1, 0x64, 0, 0x28]);
        const seed = avccEnvelope(0x04, [...jpegBytes(9)]);
        const keyframe = avccEnvelope(0x02, [0x65, 1, 2]);
        const delta = avccEnvelope(0x03, [0x41, 3, 4]);
        const result = mod.demuxMachineLiveStreamAvccPayload(new Uint8Array([...description, ...seed, ...keyframe, ...delta]));
        expect(result.chunks.map((chunk: { type: string; payload: Uint8Array }) => ({
            type: chunk.type,
            payload: [...chunk.payload],
        }))).toEqual([
            { type: 'description', payload: [1, 0x64, 0, 0x28] },
            { type: 'seed', payload: [0xff, 0xd8, 9, 0xff, 0xd9] },
            { type: 'keyframe', payload: [0x65, 1, 2] },
            { type: 'delta', payload: [0x41, 3, 4] },
        ]);
        expect(result.bufferedBytes).toBe(0);
    });

    it('keeps mid-stream AVCC description changes in sequence for decoder reconfiguration', async () => {
        const mod = await import('./codecsV1').catch((error: unknown) => ({ importError: error }));

        expect(mod).toHaveProperty('demuxMachineLiveStreamAvccPayload');
        if (!('demuxMachineLiveStreamAvccPayload' in mod)) return;

        const result = mod.demuxMachineLiveStreamAvccPayload(new Uint8Array([
            ...avccEnvelope(0x01, [1, 0x64, 0, 0x28]),
            ...avccEnvelope(0x02, [0x65, 1]),
            ...avccEnvelope(0x01, [1, 0x64, 0, 0x2a]),
            ...avccEnvelope(0x02, [0x65, 2]),
        ]));

        expect(result.chunks.map((chunk: { type: string; payload: Uint8Array }) => ({
            type: chunk.type,
            payload: [...chunk.payload],
        }))).toEqual([
            { type: 'description', payload: [1, 0x64, 0, 0x28] },
            { type: 'keyframe', payload: [0x65, 1] },
            { type: 'description', payload: [1, 0x64, 0, 0x2a] },
            { type: 'keyframe', payload: [0x65, 2] },
        ]);
    });

    it('accepts a complete carrier-admitted envelope beyond the former 4 MiB viewer cap', async () => {
        const mod = await import('./codecsV1').catch((error: unknown) => ({ importError: error }));

        expect(mod).toHaveProperty('demuxMachineLiveStreamAvccPayload');
        if (!('demuxMachineLiveStreamAvccPayload' in mod)) return;

        const payload = new Uint8Array(4 * 1024 * 1024 + 1).fill(0x65);
        const carrier = new Uint8Array(5 + payload.length);
        new DataView(carrier.buffer).setUint32(0, payload.length + 1, false);
        carrier[4] = 0x02;
        carrier.set(payload, 5);
        const result = mod.demuxMachineLiveStreamAvccPayload(carrier);

        expect(result).toMatchObject({
            chunks: [{ type: 'keyframe' }],
            bufferedBytes: 0,
        });
        expect(result.droppedBytes).toBe(0);
        expect(result.chunks[0]?.payload.byteLength).toBe(payload.byteLength);
        expect(result.chunks[0]?.payload[0]).toBe(0x65);
        expect(result.chunks[0]?.payload[payload.length - 1]).toBe(0x65);
        expect(result.reasonCode).toBeUndefined();
    });

    it('does not carry an incomplete envelope into the next delimited carrier payload', async () => {
        const { demuxMachineLiveStreamAvccPayload } = await import('./codecsV1');
        const incomplete = demuxMachineLiveStreamAvccPayload(new Uint8Array([0, 0, 0, 20, 0x02, 0x65]));
        expect(incomplete).toMatchObject({ chunks: [], bufferedBytes: 0, droppedBytes: 6, reasonCode: 'avcc_incomplete_payload' });
        const next = demuxMachineLiveStreamAvccPayload(avccEnvelope(0x02, [0x65, 1]));
        expect(next.chunks).toEqual([{ type: 'keyframe', payload: new Uint8Array([0x65, 1]) }]);
        expect(next.droppedBytes).toBe(0);
    });

    it('rejects invalid tags and zero-length headers without hiding subsequent valid envelopes', async () => {
        const { demuxMachineLiveStreamAvccPayload } = await import('./codecsV1');
        const result = demuxMachineLiveStreamAvccPayload(new Uint8Array([
            0, 0, 0, 0, ...avccEnvelope(0xff, [1]), ...avccEnvelope(0x02, [0x65]),
        ]));
        expect(result).toMatchObject({
            chunks: [{ type: 'keyframe', payload: new Uint8Array([0x65]) }], bufferedBytes: 0,
            droppedBytes: 10, reasonCode: 'avcc_invalid_payload',
        });
    });
});


const LIVE_STREAM_LARGE_BASE64_LENGTH = 16 * 1024 * 1024;
const LIVE_STREAM_LARGE_DECODED_LENGTH = (LIVE_STREAM_LARGE_BASE64_LENGTH / 4) * 3;

describe('Machine live-stream codec negotiation V1', () => {
  it('chooses the mandatory image baseline when H.264 is unavailable', async () => {
    const mod = await import('./codecsV1').catch((error: unknown) => ({ importError: error }));

    expect(mod).toHaveProperty('negotiateMachineLiveStreamCodecV1');
    if (!('negotiateMachineLiveStreamCodecV1' in mod)) return;

    const result = mod.negotiateMachineLiveStreamCodecV1({
      sourceCodecs: ['image.mjpeg'],
      viewerCodecs: ['image.mjpeg', 'h264.avcc'],
      preferredCodec: 'h264.avcc',
    });

    expect(result).toEqual({
      ok: true,
      codecId: 'image.mjpeg',
      fallbackReason: 'preferred_codec_unavailable',
    });
  });

  it('rejects H.264 AVCC payloads unless H.264 was negotiated', async () => {
    const mod = await import('./codecsV1').catch((error: unknown) => ({ importError: error }));

    expect(mod).toHaveProperty('validateMachineLiveStreamPayloadCodecV1');
    if (!('validateMachineLiveStreamPayloadCodecV1' in mod)) return;

    expect(mod.validateMachineLiveStreamPayloadCodecV1({
      negotiatedCodecId: 'image.mjpeg',
      payload: {
        v: 1,
        streamId: 'stream_1',
        sequence: 1,
        timestampMs: 1_000,
        codecId: 'h264.avcc',
        payloadKind: 'h264_avcc',
        payloadEncoding: 'binary_base64',
        payloadBase64: 'AQID',
        payloadSizeBytes: 3,
        keyframe: true,
      },
    })).toEqual({
      ok: false,
      reasonCode: 'codec_not_negotiated',
    });
  });

  it('validates canonical codec payloads at 16 MiB without overflowing the regex stack', async () => {
    const mod = await import('./codecsV1').catch((error: unknown) => ({ importError: error }));

    expect(mod).toHaveProperty('MachineLiveStreamPayloadV2Schema');
    if (!('MachineLiveStreamPayloadV2Schema' in mod)) return;

    const payloadBase64 = 'A'.repeat(LIVE_STREAM_LARGE_BASE64_LENGTH);

    let parsed: ReturnType<typeof mod.MachineLiveStreamPayloadV2Schema.safeParse> | undefined;
    expect(() => {
      parsed = mod.MachineLiveStreamPayloadV2Schema.safeParse({
        v: 1,
        streamId: 'stream_1',
        sequence: 1,
        timestampMs: 1_000,
        codecId: 'image.mjpeg',
        payloadKind: 'mjpeg_frame',
        payloadEncoding: 'binary_base64',
        payloadBase64,
        payloadSizeBytes: LIVE_STREAM_LARGE_DECODED_LENGTH,
      });
    }).not.toThrow();
    expect(parsed?.success).toBe(true);
  });

  it('requires canonical padded base64 for codec payloads', async () => {
    const mod = await import('./codecsV1').catch((error: unknown) => ({ importError: error }));

    expect(mod).toHaveProperty('MachineLiveStreamPayloadV2Schema');
    if (!('MachineLiveStreamPayloadV2Schema' in mod)) return;

    const payload = {
      v: 1,
      streamId: 'stream_1',
      sequence: 1,
      timestampMs: 1_000,
      codecId: 'image.mjpeg',
      payloadKind: 'mjpeg_frame',
      payloadEncoding: 'binary_base64',
      payloadBase64: 'AQI=',
      payloadSizeBytes: 2,
    } as const;

    expect(mod.MachineLiveStreamPayloadV2Schema.safeParse(payload).success).toBe(true);
    expect(mod.MachineLiveStreamPayloadV2Schema.safeParse({
      ...payload,
      payloadBase64: 'AQI',
    }).success).toBe(false);
  });

  it('documents the length-prefixed AVCC envelope tags used by viewers', async () => {
    const mod = await import('./codecsV1').catch((error: unknown) => ({ importError: error }));

    expect(mod).toHaveProperty('MACHINE_LIVE_STREAM_AVCC_ENVELOPE_TAGS_V1');
    expect(mod).toHaveProperty('resolveMachineLiveStreamAvccChunkTypeV1');
    expect(mod).toHaveProperty('buildMachineLiveStreamAvcCodecStringV1');
    if (
      !('MACHINE_LIVE_STREAM_AVCC_ENVELOPE_TAGS_V1' in mod)
      || !('resolveMachineLiveStreamAvccChunkTypeV1' in mod)
      || !('buildMachineLiveStreamAvcCodecStringV1' in mod)
    ) return;

    expect(mod.MACHINE_LIVE_STREAM_AVCC_ENVELOPE_TAGS_V1).toEqual({
      description: 0x01,
      keyframe: 0x02,
      delta: 0x03,
      seed: 0x04,
    });
    expect(mod.resolveMachineLiveStreamAvccChunkTypeV1(0x02)).toBe('keyframe');
    expect(mod.resolveMachineLiveStreamAvccChunkTypeV1(0xff)).toBeNull();
    expect(mod.buildMachineLiveStreamAvcCodecStringV1(new Uint8Array([1, 0x64, 0, 0x28]))).toBe('avc1.640028');
    expect(mod.buildMachineLiveStreamAvcCodecStringV1(new Uint8Array([1]))).toBe('avc1.42E01E');
  });
});
