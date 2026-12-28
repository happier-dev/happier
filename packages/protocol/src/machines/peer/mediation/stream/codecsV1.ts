import { lazyZodSchema } from '../../../../lazyZodSchema.js';
import { z } from '../../../../zodRuntimePolicy.js';

import { getValidatedPaddedBase64DecodedLength, readCanonicalPaddedBase64DecodedLength } from '../../../../crypto/base64.js';

const PositiveIntSchema = lazyZodSchema(() => z.number().check(z.int(), z.positive()));
const NonNegativeIntSchema = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative()));
export const MachineLiveStreamBase64PayloadSchema = lazyZodSchema(() => z.string().check(z.superRefine((value, context) => {
  if (readCanonicalPaddedBase64DecodedLength(value) !== null) return;
  context.addIssue({
    code: "custom",
    message: 'Invalid base64 payload',
  });
})));

export function getMachineLiveStreamPayloadSizeAfterBase64Check(
  encoded: string,
  issues: z.core.$RefinementCtx['issues'],
  field: 'payloadBase64' | 'payload',
): number {
  // The field check has already validated the alphabet and padding. Preserve
  // the size issue reported alongside an invalid Base64 field.
  if (issues.some((issue) => issue.code === 'custom' && issue.path?.[0] === field)) return 0;
  return getValidatedPaddedBase64DecodedLength(encoded);
}

export function getMachineLiveStreamPayloadDecodedByteLength(payloadBase64: string): number {
  return readCanonicalPaddedBase64DecodedLength(payloadBase64) ?? 0;
}

export const MachineLiveStreamCodecIdV1Schema = lazyZodSchema(() => z.enum([
  'image.frame.v1',
  'image.mjpeg',
  'h264.avcc',
]));

export const MACHINE_LIVE_STREAM_BASELINE_CODEC_V1 = 'image.mjpeg' as const;

export const MACHINE_LIVE_STREAM_AVCC_ENVELOPE_TAGS_V1 = {
  description: 0x01,
  keyframe: 0x02,
  delta: 0x03,
  seed: 0x04,
} as const;

export type MachineLiveStreamAvccChunkTypeV1 = keyof typeof MACHINE_LIVE_STREAM_AVCC_ENVELOPE_TAGS_V1;

export const MachineLiveStreamCodecNegotiationRequestV1Schema = lazyZodSchema(() => z.looseObject({
    v: z.literal(1),
    streamId: z.string().check(z.minLength(1)),
    sourceCodecs: z.array(MachineLiveStreamCodecIdV1Schema).check(z.minLength(1)),
    viewerCodecs: z.array(MachineLiveStreamCodecIdV1Schema).check(z.minLength(1)),
    preferredCodec: z.optional(MachineLiveStreamCodecIdV1Schema),
    maxWidth: z.optional(PositiveIntSchema),
    maxHeight: z.optional(PositiveIntSchema),
    maxFramesPerSecond: z.optional(PositiveIntSchema),
  }));

export const MachineLiveStreamCodecNegotiationResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('ok', [
  z.looseObject({
      ok: z.literal(true),
      codecId: MachineLiveStreamCodecIdV1Schema,
      fallbackReason: z.optional(z.enum(['preferred_codec_unavailable', 'baseline_selected'])),
    }),
  z.looseObject({
      ok: z.literal(false),
      reasonCode: z.enum(['no_common_codec', 'invalid_codec_request']),
    }),
]));

export const MachineLiveStreamPayloadV2Schema = lazyZodSchema(() => z.looseObject({
    v: z.literal(1),
    streamId: z.string().check(z.minLength(1)),
    sequence: PositiveIntSchema,
    timestampMs: NonNegativeIntSchema,
    codecId: MachineLiveStreamCodecIdV1Schema,
    payloadKind: z.enum(['image_frame', 'mjpeg_frame', 'h264_avcc']),
    payloadEncoding: z.literal('binary_base64'),
    payloadBase64: MachineLiveStreamBase64PayloadSchema,
    payloadSizeBytes: NonNegativeIntSchema,
    keyframe: z.optional(z.boolean()),
    width: z.optional(PositiveIntSchema),
    height: z.optional(PositiveIntSchema),
    orientation: z.optional(z.enum(['portrait', 'portraitUpsideDown', 'landscapeLeft', 'landscapeRight'])),
    scale: z.optional(z.number().check(z.positive())),
    pixelRatio: z.optional(z.number().check(z.positive())),
    droppedFrames: z.optional(NonNegativeIntSchema),
  }).check(z.superRefine((payload, ctx) => {
    const decodedBytes = getMachineLiveStreamPayloadSizeAfterBase64Check(payload.payloadBase64, ctx.issues, 'payloadBase64');
    if (decodedBytes !== payload.payloadSizeBytes) {
      ctx.addIssue({
        code: "custom",
        path: ['payloadSizeBytes'],
        message: 'Live-stream payload advisory size must match decoded payload bytes',
      });
    }
    if (payload.codecId === 'h264.avcc' && payload.payloadKind !== 'h264_avcc') {
      ctx.addIssue({
        code: "custom",
        path: ['payloadKind'],
        message: 'H.264 AVCC codec requires h264_avcc payloads',
      });
    }
    if (payload.payloadKind === 'h264_avcc' && payload.codecId !== 'h264.avcc') {
      ctx.addIssue({
        code: "custom",
        path: ['codecId'],
        message: 'h264_avcc payloads require h264.avcc codec',
      });
    }
  })));

export type MachineLiveStreamCodecIdV1 = z.infer<typeof MachineLiveStreamCodecIdV1Schema>;
export type MachineLiveStreamCodecNegotiationRequestV1 = z.infer<
  typeof MachineLiveStreamCodecNegotiationRequestV1Schema
>;
export type MachineLiveStreamCodecNegotiationResultV1 = z.infer<
  typeof MachineLiveStreamCodecNegotiationResultV1Schema
>;
export type MachineLiveStreamPayloadV2 = z.infer<typeof MachineLiveStreamPayloadV2Schema>;

const MACHINE_LIVE_STREAM_AVCC_CHUNK_TYPES_BY_TAG_V1 = new Map<number, MachineLiveStreamAvccChunkTypeV1>(
  Object.entries(MACHINE_LIVE_STREAM_AVCC_ENVELOPE_TAGS_V1).map(([type, tag]) => [
    tag,
    type as MachineLiveStreamAvccChunkTypeV1,
  ]),
);

export function resolveMachineLiveStreamAvccChunkTypeV1(tag: number): MachineLiveStreamAvccChunkTypeV1 | null {
  return MACHINE_LIVE_STREAM_AVCC_CHUNK_TYPES_BY_TAG_V1.get(tag) ?? null;
}

export function buildMachineLiveStreamAvcCodecStringV1(description: Uint8Array): string {
  if (description.length < 4) return 'avc1.42E01E';
  const hexByte = (value: number): string => value.toString(16).padStart(2, '0');
  return `avc1.${hexByte(description[1] ?? 0)}${hexByte(description[2] ?? 0)}${hexByte(description[3] ?? 0)}`;
}

function firstCommonCodec(
  left: readonly MachineLiveStreamCodecIdV1[],
  right: readonly MachineLiveStreamCodecIdV1[],
): MachineLiveStreamCodecIdV1 | null {
  const accepted = new Set(right);
  return left.find((codecId) => accepted.has(codecId)) ?? null;
}

export function negotiateMachineLiveStreamCodecV1(input: Readonly<{
  sourceCodecs: readonly MachineLiveStreamCodecIdV1[];
  viewerCodecs: readonly MachineLiveStreamCodecIdV1[];
  preferredCodec?: MachineLiveStreamCodecIdV1;
}>): MachineLiveStreamCodecNegotiationResultV1 {
  const sourceCodecs = [...input.sourceCodecs];
  const viewerCodecs = [...input.viewerCodecs];
  const sourceSet = new Set(sourceCodecs);
  const viewerSet = new Set(viewerCodecs);

  if (input.preferredCodec && sourceSet.has(input.preferredCodec) && viewerSet.has(input.preferredCodec)) {
    return { ok: true, codecId: input.preferredCodec };
  }

  if (sourceSet.has(MACHINE_LIVE_STREAM_BASELINE_CODEC_V1) && viewerSet.has(MACHINE_LIVE_STREAM_BASELINE_CODEC_V1)) {
    return {
      ok: true,
      codecId: MACHINE_LIVE_STREAM_BASELINE_CODEC_V1,
      ...(input.preferredCodec ? { fallbackReason: 'preferred_codec_unavailable' as const } : { fallbackReason: 'baseline_selected' as const }),
    };
  }

  const commonCodec = firstCommonCodec(sourceCodecs, viewerCodecs);
  return commonCodec ? { ok: true, codecId: commonCodec } : { ok: false, reasonCode: 'no_common_codec' };
}

export function validateMachineLiveStreamPayloadCodecV1(input: Readonly<{
  negotiatedCodecId: MachineLiveStreamCodecIdV1;
  payload: unknown;
}>): Readonly<{ ok: true } | { ok: false; reasonCode: 'invalid_payload' | 'codec_not_negotiated' }> {
  const parsed = MachineLiveStreamPayloadV2Schema.safeParse(input.payload);
  if (!parsed.success) return { ok: false, reasonCode: 'invalid_payload' };
  return parsed.data.codecId === input.negotiatedCodecId
    ? { ok: true }
    : { ok: false, reasonCode: 'codec_not_negotiated' };
}

export type MachineLiveStreamAvccChunk = Readonly<{
    type: MachineLiveStreamAvccChunkTypeV1;
    payload: Uint8Array;
}>;

export type MachineLiveStreamAvccDemuxerResult = Readonly<{
    chunks: readonly MachineLiveStreamAvccChunk[];
    bufferedBytes: number;
    droppedBytes: number;
    reasonCode?: 'avcc_incomplete_payload' | 'avcc_invalid_payload';
}>;

/**
 * Each input is one complete, size-admitted carrier payload, not a byte-stream fragment.
 * Android's encoder emits whole envelopes and relay ingestion preserves each frame's bytes.
 * Carrier admission owns the byte budget; retaining an incomplete envelope into another
 * frame would combine unrelated payloads, so incomplete retention is exactly zero.
 */
export function demuxMachineLiveStreamAvccPayload(bytes: Uint8Array): MachineLiveStreamAvccDemuxerResult {
    const chunks: MachineLiveStreamAvccChunk[] = [];
    let offset = 0;
    let droppedBytes = 0;
    let reasonCode: MachineLiveStreamAvccDemuxerResult['reasonCode'];
    while (bytes.length - offset >= 4) {
        const length = new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0, false);
        if (length < 1) {
            offset += 4;
            droppedBytes += 4;
            reasonCode = 'avcc_invalid_payload';
            continue;
        }
        if (bytes.length - offset - 4 < length) break;
        const envelopeLength = 4 + length;
        const type = resolveMachineLiveStreamAvccChunkTypeV1(bytes[offset + 4]!);
        if (type) chunks.push({ type, payload: bytes.subarray(offset + 5, offset + envelopeLength) });
        else {
            droppedBytes += envelopeLength;
            reasonCode = 'avcc_invalid_payload';
        }
        offset += envelopeLength;
    }
    if (offset < bytes.length) {
        droppedBytes += bytes.length - offset;
        reasonCode = 'avcc_incomplete_payload';
    }
    return { chunks, bufferedBytes: 0, droppedBytes, ...(reasonCode ? { reasonCode } : {}) };
}
