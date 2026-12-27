import { MACHINE_LIVE_STREAM_AVCC_ENVELOPE_TAGS_V1 } from '@happier-dev/protocol/machines/peer/mediation/stream/codecsV1';
import type { MachineLiveStreamAvccChunkTypeV1 } from '@happier-dev/protocol';

export type AndroidScrcpyRawStreamReasonCode =
    | 'android_scrcpy_raw_stream_buffer_limit_exceeded'
    | 'android_scrcpy_raw_stream_ended'
    | 'android_scrcpy_avcc_description_unavailable';

/**
 * Canonical error for the Android scrcpy raw-stream capture path. Owned here (the stream-leaf
 * module) so both the raw-stream producer (`capture.ts`) and the server-restart producer
 * (`restartProducer.ts`) can throw/identify it without a module cycle.
 */
export class AndroidScrcpyStreamError extends Error {
    readonly reasonCode: AndroidScrcpyRawStreamReasonCode
        | 'android_scrcpy_raw_stream_codec_unsupported'
        | 'android_scrcpy_raw_stream_unavailable'
        | 'android_scrcpy_raw_stream_failed'
        | string;

    constructor(reasonCode: AndroidScrcpyStreamError['reasonCode']) {
        super(reasonCode);
        this.name = 'AndroidScrcpyStreamError';
        this.reasonCode = reasonCode;
    }
}

export type AndroidScrcpyAnnexBNalUnit = Readonly<{
    payload: Uint8Array;
    nalType: number;
    keyframe: boolean;
}>;

export type AndroidScrcpyAnnexBParserResult = Readonly<{
    nalUnits: readonly AndroidScrcpyAnnexBNalUnit[];
    bufferedBytes: number;
    droppedBytes: number;
    reasonCode?: Extract<AndroidScrcpyRawStreamReasonCode, 'android_scrcpy_raw_stream_buffer_limit_exceeded'>;
}>;

export type AndroidScrcpyAvccChunk = Readonly<{
    type: MachineLiveStreamAvccChunkTypeV1;
    payload: Uint8Array;
    keyframe: boolean;
}>;

export type AndroidScrcpyAvccConverterResult = Readonly<{
    chunks: readonly AndroidScrcpyAvccChunk[];
    bufferedBytes: number;
    droppedBytes: number;
    metadata: Readonly<{
        hasSps: boolean;
        hasPps: boolean;
        sawKeyframe: boolean;
    }>;
    reasonCode?: AndroidScrcpyRawStreamReasonCode;
}>;

type StartCode = Readonly<{
    index: number;
    length: 3 | 4;
}>;

const ANNEX_B_START_CODE_3 = Buffer.from([0x00, 0x00, 0x01]);

function findStartCodeRange(bytes: Uint8Array, fromIndex: number, endIndex: number): StartCode | null {
    const start = Math.max(0, fromIndex);
    if (endIndex - start < 3) return null;
    // Zero-copy Buffer view over [0, endIndex) so Node's SIMD memmem scans for 00 00 01 in native code.
    const view = Buffer.from(bytes.buffer, bytes.byteOffset, endIndex);
    const pos = view.indexOf(ANNEX_B_START_CODE_3, start);
    if (pos === -1) return null;
    if (pos > start && bytes[pos - 1] === 0x00) {
        return { index: pos - 1, length: 4 };
    }
    return { index: pos, length: 3 };
}

function trailingPotentialStartCodeBytesRange(bytes: Uint8Array, startIndex: number, endIndex: number): number {
    let count = 0;
    for (let index = endIndex - 1; index >= startIndex && bytes[index] === 0x00 && count < 3; index -= 1) {
        count += 1;
    }
    return count;
}

function nalUnitFromPayload(payload: Uint8Array): AndroidScrcpyAnnexBNalUnit | null {
    const header = payload[0];
    if (header === undefined) return null;
    const nalType = header & 0x1f;
    return {
        payload,
        nalType,
        keyframe: nalType === 5,
    };
}

export function createAndroidScrcpyAnnexBParser(input: Readonly<{
    maxBufferedBytes: number;
}>): Readonly<{
    push: (chunk: Uint8Array) => AndroidScrcpyAnnexBParserResult;
    reset: () => void;
}> {
    const maxBufferedBytes = Math.max(8, Math.floor(input.maxBufferedBytes));
    const maxRetainedCapacity = Math.max(maxBufferedBytes * 4, 65_536);
    let buffer: Uint8Array<ArrayBufferLike> = new Uint8Array(0);
    let head = 0;
    let tail = 0;
    let scanPos = 0;
    let currentStartLength: 0 | 3 | 4 = 0;

    const appendChunk = (chunk: Uint8Array): void => {
        if (chunk.length === 0) return;
        const liveBytes = tail - head;
        if (tail + chunk.length > buffer.length) {
            if (head > 0 && liveBytes + chunk.length <= buffer.length) {
                buffer.copyWithin(0, head, tail);
                tail = liveBytes;
                scanPos -= head;
                head = 0;
            } else {
                const needed = liveBytes + chunk.length;
                const nextCapacity = Math.max(needed, buffer.length * 2, 1024);
                const nextBuffer = new Uint8Array(nextCapacity);
                if (liveBytes > 0) nextBuffer.set(buffer.subarray(head, tail), 0);
                buffer = nextBuffer;
                tail = liveBytes;
                scanPos -= head;
                head = 0;
            }
        }
        buffer.set(chunk, tail);
        tail += chunk.length;
    };

    return {
        push: (chunk) => {
            appendChunk(chunk);
            let droppedBytes = 0;
            let reasonCode: AndroidScrcpyAnnexBParserResult['reasonCode'];
            const nalUnits: AndroidScrcpyAnnexBNalUnit[] = [];

            if (currentStartLength === 0) {
                const searchFrom = Math.max(head, scanPos - 3);
                const start = findStartCodeRange(buffer, searchFrom, tail);
                if (start) {
                    droppedBytes += start.index - head;
                    head = start.index;
                    currentStartLength = start.length;
                    scanPos = head + currentStartLength;
                } else {
                    const keep = trailingPotentialStartCodeBytesRange(buffer, head, tail);
                    droppedBytes += (tail - head) - keep;
                    if (keep > 0) {
                        buffer.fill(0, 0, keep);
                    }
                    head = 0;
                    tail = keep;
                    scanPos = keep;
                }
            }

            while (currentStartLength > 0) {
                const payloadStart = head + currentStartLength;
                const searchFrom = Math.max(payloadStart, scanPos - 3);
                const nextStart = findStartCodeRange(buffer, searchFrom, tail);
                if (!nextStart) {
                    scanPos = tail;
                    break;
                }

                const payload = buffer.slice(payloadStart, nextStart.index);
                const nalUnit = nalUnitFromPayload(payload);
                if (nalUnit) nalUnits.push(nalUnit);
                head = nextStart.index;
                currentStartLength = nextStart.length;
                scanPos = head + currentStartLength;
            }

            let bufferedBytes = tail - head;
            if (bufferedBytes > maxBufferedBytes) {
                droppedBytes += bufferedBytes - maxBufferedBytes;
                head = tail - maxBufferedBytes;
                currentStartLength = 0;
                scanPos = head;
                bufferedBytes = maxBufferedBytes;
                reasonCode = 'android_scrcpy_raw_stream_buffer_limit_exceeded';
            }

            if (bufferedBytes === 0) {
                head = 0;
                tail = 0;
                scanPos = 0;
                currentStartLength = 0;
            } else if (buffer.length > maxRetainedCapacity && bufferedBytes <= maxBufferedBytes) {
                const shrunk = new Uint8Array(Math.max(bufferedBytes, 1024));
                shrunk.set(buffer.subarray(head, tail), 0);
                buffer = shrunk;
                scanPos -= head;
                tail = bufferedBytes;
                head = 0;
            }

            return {
                nalUnits,
                bufferedBytes,
                droppedBytes,
                ...(reasonCode ? { reasonCode } : {}),
            };
        },
        reset: () => {
            buffer = new Uint8Array(0);
            head = 0;
            tail = 0;
            scanPos = 0;
            currentStartLength = 0;
        },
    };
}

function writeUint16(bytes: Uint8Array, offset: number, value: number): void {
    bytes[offset] = (value >>> 8) & 0xff;
    bytes[offset + 1] = value & 0xff;
}

function writeUint32(bytes: Uint8Array, offset: number, value: number): void {
    bytes[offset] = (value >>> 24) & 0xff;
    bytes[offset + 1] = (value >>> 16) & 0xff;
    bytes[offset + 2] = (value >>> 8) & 0xff;
    bytes[offset + 3] = value & 0xff;
}

function buildAvccDescription(sps: Uint8Array, pps: Uint8Array): Uint8Array {
    const description = new Uint8Array(11 + sps.length + pps.length);
    description[0] = 0x01;
    description[1] = sps[1] ?? 0x42;
    description[2] = sps[2] ?? 0x00;
    description[3] = sps[3] ?? 0x1e;
    description[4] = 0xff;
    description[5] = 0xe1;
    writeUint16(description, 6, sps.length);
    description.set(sps, 8);
    const ppsCountOffset = 8 + sps.length;
    description[ppsCountOffset] = 0x01;
    writeUint16(description, ppsCountOffset + 1, pps.length);
    description.set(pps, ppsCountOffset + 3);
    return description;
}

function buildAccessUnitEnvelope(
    type: MachineLiveStreamAvccChunkTypeV1,
    nalUnits: readonly AndroidScrcpyAnnexBNalUnit[],
    description?: Uint8Array,
): Uint8Array {
    let payloadBytes = 0;
    for (const nalUnit of nalUnits) {
        payloadBytes += 4 + nalUnit.payload.length;
    }
    const descriptionBytes = description ? 5 + description.length : 0;
    const envelope = new Uint8Array(descriptionBytes + 5 + payloadBytes);
    if (description) {
        writeUint32(envelope, 0, description.length + 1);
        envelope[4] = MACHINE_LIVE_STREAM_AVCC_ENVELOPE_TAGS_V1.description;
        envelope.set(description, 5);
    }
    writeUint32(envelope, descriptionBytes, payloadBytes + 1);
    envelope[descriptionBytes + 4] = MACHINE_LIVE_STREAM_AVCC_ENVELOPE_TAGS_V1[type];
    let offset = descriptionBytes + 5;
    for (const nalUnit of nalUnits) {
        writeUint32(envelope, offset, nalUnit.payload.length);
        envelope.set(nalUnit.payload, offset + 4);
        offset += 4 + nalUnit.payload.length;
    }
    return envelope;
}

function buildEnvelope(type: MachineLiveStreamAvccChunkTypeV1, payload: Uint8Array): Uint8Array {
    const envelope = new Uint8Array(5 + payload.length);
    writeUint32(envelope, 0, payload.length + 1);
    envelope[4] = MACHINE_LIVE_STREAM_AVCC_ENVELOPE_TAGS_V1[type];
    envelope.set(payload, 5);
    return envelope;
}

function isVideoSlice(nalType: number): boolean {
    return nalType >= 1 && nalType <= 5;
}

// Exp-Golomb with leadingZeroBits <= 30 consumes at most 30 + 1 + 30 = 61 bits (< 8 RBSP bytes).
const MAX_FIRST_MB_RBSP_BYTES = 8;

function readBit(bytes: Uint8Array, bitIndex: number): 0 | 1 | null {
    const byte = bytes[bitIndex >>> 3];
    if (byte === undefined) return null;
    return ((byte >> (7 - (bitIndex & 7))) & 0x01) as 0 | 1;
}

function readUnsignedExpGolomb(bytes: Uint8Array): number | null {
    let bitIndex = 0;
    let leadingZeroBits = 0;
    while (true) {
        const bit = readBit(bytes, bitIndex);
        if (bit === null) return null;
        bitIndex += 1;
        if (bit === 1) break;
        leadingZeroBits += 1;
        if (leadingZeroBits > 30) return null;
    }

    let suffix = 0;
    for (let index = 0; index < leadingZeroBits; index += 1) {
        const bit = readBit(bytes, bitIndex);
        if (bit === null) return null;
        bitIndex += 1;
        suffix = (suffix << 1) | bit;
    }
    return (2 ** leadingZeroBits) - 1 + suffix;
}

function readFirstMacroblockInSlice(nalUnit: AndroidScrcpyAnnexBNalUnit): number | null {
    if (!isVideoSlice(nalUnit.nalType)) return null;
    const bytes = nalUnit.payload;
    // Fast path: single-slice frames start with first_mb_in_slice = 0 (first RBSP bit = 1).
    if (bytes.length > 1 && (bytes[1]! & 0x80) !== 0) return 0;
    const rbsp = new Uint8Array(MAX_FIRST_MB_RBSP_BYTES);
    let rbspLength = 0;
    let zeroRun = 0;
    for (let index = 1; index < bytes.length && rbspLength < MAX_FIRST_MB_RBSP_BYTES; index += 1) {
        const byte = bytes[index]!;
        if (zeroRun >= 2 && byte === 0x03) {
            zeroRun = 0;
            continue;
        }
        rbsp[rbspLength] = byte;
        rbspLength += 1;
        zeroRun = byte === 0x00 ? zeroRun + 1 : 0;
    }
    return readUnsignedExpGolomb(rbsp.subarray(0, rbspLength));
}

export function createAndroidScrcpyAvccConverter(input: Readonly<{
    maxBufferedBytes: number;
}>): Readonly<{
    push: (chunk: Uint8Array) => AndroidScrcpyAvccConverterResult;
    reset: () => void;
}> {
    const maxBufferedBytes = Math.max(8, Math.floor(input.maxBufferedBytes));
    const parser = createAndroidScrcpyAnnexBParser({
        maxBufferedBytes,
    });
    let sps: Uint8Array | null = null;
    let pps: Uint8Array | null = null;
    let descriptionDirty = false;
    let pendingNalUnits: AndroidScrcpyAnnexBNalUnit[] = [];
    let pendingBytes = 0;
    let pendingHasVideoSlice = false;
    let pendingHasNonVideoSlice = false;
    let pendingKeyframe = false;

    const resetPendingAccessUnit = (): void => {
        pendingNalUnits = [];
        pendingBytes = 0;
        pendingHasVideoSlice = false;
        pendingHasNonVideoSlice = false;
        pendingKeyframe = false;
    };

    const pendingStartsNewAccessUnit = (nalUnit: AndroidScrcpyAnnexBNalUnit): boolean => {
        if (!pendingHasVideoSlice) return false;
        if (nalUnit.nalType === 7 || nalUnit.nalType === 8 || nalUnit.nalType === 9) return true;
        if (!isVideoSlice(nalUnit.nalType)) return false;
        const firstMacroblock = readFirstMacroblockInSlice(nalUnit);
        return firstMacroblock !== null ? firstMacroblock === 0 : true;
    };

    const emitPendingAccessUnit = (chunks: AndroidScrcpyAvccChunk[]): Readonly<{
        reasonCode?: AndroidScrcpyRawStreamReasonCode;
        sawKeyframe: boolean;
    }> => {
        if (!pendingHasVideoSlice) {
            resetPendingAccessUnit();
            return { sawKeyframe: false };
        }

        const videoNalUnits = pendingHasNonVideoSlice
            ? pendingNalUnits.filter((nalUnit) => isVideoSlice(nalUnit.nalType))
            : pendingNalUnits;
        const accessUnitKeyframe = pendingKeyframe;
        resetPendingAccessUnit();

        if (!sps || !pps) {
            return {
                reasonCode: 'android_scrcpy_avcc_description_unavailable',
                sawKeyframe: accessUnitKeyframe,
            };
        }
        if (descriptionDirty && !accessUnitKeyframe) {
            chunks.push({
                type: 'description',
                payload: buildEnvelope('description', buildAvccDescription(sps, pps)),
                keyframe: true,
            });
        }
        descriptionDirty = false;

        const type = accessUnitKeyframe ? 'keyframe' : 'delta';
        chunks.push({
            type,
            payload: buildAccessUnitEnvelope(type, videoNalUnits, accessUnitKeyframe ? buildAvccDescription(sps, pps) : undefined),
            keyframe: accessUnitKeyframe,
        });
        return { sawKeyframe: accessUnitKeyframe };
    };

    const appendPendingNalUnit = (nalUnit: AndroidScrcpyAnnexBNalUnit): boolean => {
        pendingNalUnits.push(nalUnit);
        pendingBytes += nalUnit.payload.length;
        if (isVideoSlice(nalUnit.nalType)) {
            pendingHasVideoSlice = true;
            pendingKeyframe = pendingKeyframe || nalUnit.keyframe;
        } else {
            pendingHasNonVideoSlice = true;
        }
        return pendingBytes <= maxBufferedBytes;
    };

    return {
        push: (chunk) => {
            const parsed = parser.push(chunk);
            const chunks: AndroidScrcpyAvccChunk[] = [];
            let reasonCode: AndroidScrcpyAvccConverterResult['reasonCode'] = parsed.reasonCode;
            let sawKeyframe = false;
            let droppedBytes = parsed.droppedBytes;

            for (const nalUnit of parsed.nalUnits) {
                if (nalUnit.keyframe) sawKeyframe = true;
                if (pendingStartsNewAccessUnit(nalUnit)) {
                    const emitted = emitPendingAccessUnit(chunks);
                    reasonCode = emitted.reasonCode ?? reasonCode;
                    sawKeyframe = sawKeyframe || emitted.sawKeyframe;
                }

                if (nalUnit.nalType === 7) {
                    sps = nalUnit.payload;
                    descriptionDirty = true;
                }
                if (nalUnit.nalType === 8) {
                    pps = nalUnit.payload;
                    descriptionDirty = true;
                }
                if (isVideoSlice(nalUnit.nalType) && (!sps || !pps)) {
                    reasonCode = 'android_scrcpy_avcc_description_unavailable';
                }

                if (!appendPendingNalUnit(nalUnit)) {
                    droppedBytes += pendingBytes;
                    resetPendingAccessUnit();
                    reasonCode = 'android_scrcpy_raw_stream_buffer_limit_exceeded';
                    chunks.length = 0;
                    break;
                }
            }

            return {
                chunks,
                bufferedBytes: parsed.bufferedBytes + pendingBytes,
                droppedBytes,
                metadata: {
                    hasSps: sps !== null,
                    hasPps: pps !== null,
                    sawKeyframe,
                },
                ...(reasonCode ? { reasonCode } : {}),
            };
        },
        reset: () => {
            parser.reset();
            sps = null;
            pps = null;
            descriptionDirty = false;
            resetPendingAccessUnit();
        },
    };
}
