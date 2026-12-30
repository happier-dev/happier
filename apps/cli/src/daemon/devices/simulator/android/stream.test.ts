import { describe, expect, it } from 'vitest';

function bytes(...values: number[]): Uint8Array {
    return new Uint8Array(values);
}

function startCode3(): readonly number[] {
    return [0x00, 0x00, 0x01];
}

function startCode4(): readonly number[] {
    return [0x00, 0x00, 0x00, 0x01];
}

function avccEnvelope(tag: number, payload: Uint8Array): Uint8Array {
    const envelope = new Uint8Array(5 + payload.length);
    new DataView(envelope.buffer).setUint32(0, payload.length + 1, false);
    envelope[4] = tag;
    envelope.set(payload, 5);
    return envelope;
}

function lengthPrefixedNal(...payload: number[]): readonly number[] {
    return [0x00, 0x00, 0x00, payload.length, ...payload];
}

describe('Android scrcpy raw H.264 stream parsing', () => {
    it('parses Annex-B NAL units across partial start-code chunk boundaries', async () => {
        const mod = await import('./stream').catch((error: unknown) => ({ importError: error }));

        expect(mod).toHaveProperty('createAndroidScrcpyAnnexBParser');
        if (!('createAndroidScrcpyAnnexBParser' in mod)) return;

        const parser = mod.createAndroidScrcpyAnnexBParser({ maxBufferedBytes: 64 });

        expect(parser.push(bytes(0x00, 0x00))).toMatchObject({
            nalUnits: [],
            bufferedBytes: 2,
        });

        expect(parser.push(bytes(0x01, 0x67, 0x64, 0x00, 0x1f, 0x00))).toMatchObject({
            nalUnits: [],
        });

        const result = parser.push(bytes(0x00, 0x01, 0x68, 0xeb, 0xec, 0x00, 0x00, 0x01, 0x65, 0x88));

        expect(result.nalUnits.map((nal) => ({
            nalType: nal.nalType,
            payload: [...nal.payload],
        }))).toEqual([
            { nalType: 7, payload: [0x67, 0x64, 0x00, 0x1f] },
            { nalType: 8, payload: [0x68, 0xeb, 0xec] },
        ]);
        expect(result.bufferedBytes).toBe(5);
    });

    it('parses multiple NAL units from one chunk while retaining the trailing in-progress NAL', async () => {
        const mod = await import('./stream').catch((error: unknown) => ({ importError: error }));

        expect(mod).toHaveProperty('createAndroidScrcpyAnnexBParser');
        if (!('createAndroidScrcpyAnnexBParser' in mod)) return;

        const parser = mod.createAndroidScrcpyAnnexBParser({ maxBufferedBytes: 128 });
        const result = parser.push(bytes(
            ...startCode4(), 0x67, 0x64, 0x00, 0x1f,
            ...startCode3(), 0x68, 0xeb, 0xec,
            ...startCode3(), 0x65, 0x88, 0x84,
            ...startCode4(), 0x41, 0x9a,
        ));

        expect(result.nalUnits.map((nal) => nal.nalType)).toEqual([7, 8, 5]);
        expect(result.nalUnits[2]?.keyframe).toBe(true);
        expect(result.bufferedBytes).toBe(6);
    });

    it('fails closed with bounded buffering when no complete NAL boundary arrives', async () => {
        const mod = await import('./stream').catch((error: unknown) => ({ importError: error }));

        expect(mod).toHaveProperty('createAndroidScrcpyAnnexBParser');
        if (!('createAndroidScrcpyAnnexBParser' in mod)) return;

        const parser = mod.createAndroidScrcpyAnnexBParser({ maxBufferedBytes: 12 });
        const result = parser.push(bytes(...startCode3(), ...new Array(32).fill(0x55)));

        expect(result).toMatchObject({
            nalUnits: [],
            reasonCode: 'android_scrcpy_raw_stream_buffer_limit_exceeded',
        });
        expect(result.bufferedBytes).toBeLessThanOrEqual(12);
    });

    it('converts SPS/PPS plus IDR access-unit data into AVCC description and keyframe envelopes', async () => {
        const mod = await import('./stream').catch((error: unknown) => ({ importError: error }));

        expect(mod).toHaveProperty('createAndroidScrcpyAvccConverter');
        if (!('createAndroidScrcpyAvccConverter' in mod)) return;

        const converter = mod.createAndroidScrcpyAvccConverter({ maxBufferedBytes: 256 });
        const result = converter.push(bytes(
            ...startCode4(), 0x67, 0x64, 0x00, 0x1f,
            ...startCode3(), 0x68, 0xeb, 0xec,
            ...startCode3(), 0x65, 0x80, 0x84,
            ...startCode3(), 0x41, 0x80, 0x9a,
            ...startCode3(), 0x41, 0x80, 0x9b,
        ));

        expect(result).toMatchObject({
            metadata: {
                hasSps: true,
                hasPps: true,
                sawKeyframe: true,
            },
        });
        expect(result.chunks.map((chunk) => ({
            type: chunk.type,
            keyframe: chunk.keyframe,
        }))).toEqual([
            { type: 'keyframe', keyframe: true },
        ]);
        expect([...result.chunks[0]!.payload]).toEqual([
            ...avccEnvelope(0x01, bytes(
                0x01, 0x64, 0x00, 0x1f,
                0xff,
                0xe1, 0x00, 0x04, 0x67, 0x64, 0x00, 0x1f,
                0x01, 0x00, 0x03, 0x68, 0xeb, 0xec,
            )),
            ...avccEnvelope(0x02, bytes(...lengthPrefixedNal(0x65, 0x80, 0x84))),
        ]);
    });

    it('makes the latest buffered IDR decodable after earlier payloads are discarded', async () => {
        const { createAndroidScrcpyAvccConverter } = await import('./stream');
        const result = createAndroidScrcpyAvccConverter({ maxBufferedBytes: 256 }).push(bytes(
            ...startCode4(), 0x67, 0x64, 0x00, 0x1f,
            ...startCode3(), 0x68, 0xeb, 0xec,
            ...startCode3(), 0x65, 0x80, 0x84,
            ...startCode3(), 0x65, 0x80, 0x85,
            ...startCode3(), 0x41, 0x80, 0x9a,
            ...startCode3(), 0x41, 0x80, 0x9b,
        ));
        const retained = result.chunks.findLast(chunk => chunk.keyframe);

        expect(retained?.type).toBe('keyframe');
        expect([...retained!.payload]).toEqual([
            ...avccEnvelope(0x01, bytes(
                0x01, 0x64, 0x00, 0x1f, 0xff,
                0xe1, 0x00, 0x04, 0x67, 0x64, 0x00, 0x1f,
                0x01, 0x00, 0x03, 0x68, 0xeb, 0xec,
            )),
            ...avccEnvelope(0x02, bytes(...lengthPrefixedNal(0x65, 0x80, 0x85))),
        ]);
    });

    it('retains a key access unit until the next completed slice proves the boundary', async () => {
        const mod = await import('./stream').catch((error: unknown) => ({ importError: error }));

        expect(mod).toHaveProperty('createAndroidScrcpyAvccConverter');
        if (!('createAndroidScrcpyAvccConverter' in mod)) return;

        const converter = mod.createAndroidScrcpyAvccConverter({ maxBufferedBytes: 256 });
        const pending = converter.push(bytes(
            ...startCode4(), 0x67, 0x64, 0x00, 0x1f,
            ...startCode3(), 0x68, 0xeb, 0xec,
            ...startCode3(), 0x65, 0x80, 0x84,
            ...startCode3(), 0x41, 0x80, 0x9a,
        ));

        expect(pending.chunks).toEqual([]);
        expect(pending).toMatchObject({
            metadata: {
                hasSps: true,
                hasPps: true,
                sawKeyframe: true,
            },
        });

        const flushed = converter.push(bytes(...startCode3(), 0x41, 0x80, 0x9b));

        expect(flushed.chunks.map((chunk) => ({
            type: chunk.type,
            keyframe: chunk.keyframe,
        }))).toEqual([
            { type: 'keyframe', keyframe: true },
        ]);
        expect([...flushed.chunks[0]!.payload.slice(23)]).toEqual([
            ...avccEnvelope(0x02, bytes(...lengthPrefixedNal(0x65, 0x80, 0x84))),
        ]);
    });

    it('groups multiple IDR slices into one key access unit', async () => {
        const mod = await import('./stream').catch((error: unknown) => ({ importError: error }));

        expect(mod).toHaveProperty('createAndroidScrcpyAvccConverter');
        if (!('createAndroidScrcpyAvccConverter' in mod)) return;

        const converter = mod.createAndroidScrcpyAvccConverter({ maxBufferedBytes: 256 });
        const result = converter.push(bytes(
            ...startCode4(), 0x67, 0x64, 0x00, 0x1f,
            ...startCode3(), 0x68, 0xeb, 0xec,
            ...startCode3(), 0x65, 0x80, 0x84,
            ...startCode3(), 0x65, 0x40, 0x44,
            ...startCode3(), 0x41, 0x80, 0x9a,
            ...startCode3(), 0x41, 0x80, 0x9b,
        ));

        expect(result.chunks.map((chunk) => ({
            type: chunk.type,
            keyframe: chunk.keyframe,
        }))).toEqual([
            { type: 'keyframe', keyframe: true },
        ]);
        expect([...result.chunks[0]!.payload.slice(23)]).toEqual([
            ...avccEnvelope(0x02, bytes(
                ...lengthPrefixedNal(0x65, 0x80, 0x84),
                ...lengthPrefixedNal(0x65, 0x40, 0x44),
            )),
        ]);
    });

    it('groups multiple non-IDR slices into one delta access unit', async () => {
        const mod = await import('./stream').catch((error: unknown) => ({ importError: error }));

        expect(mod).toHaveProperty('createAndroidScrcpyAvccConverter');
        if (!('createAndroidScrcpyAvccConverter' in mod)) return;

        const converter = mod.createAndroidScrcpyAvccConverter({ maxBufferedBytes: 256 });
        const result = converter.push(bytes(
            ...startCode4(), 0x67, 0x64, 0x00, 0x1f,
            ...startCode3(), 0x68, 0xeb, 0xec,
            ...startCode3(), 0x65, 0x80, 0x84,
            ...startCode3(), 0x41, 0x80, 0x9a,
            ...startCode3(), 0x41, 0x40, 0x4a,
            ...startCode3(), 0x65, 0x80, 0x85,
            ...startCode3(), 0x65, 0x80, 0x86,
        ));

        expect(result.chunks.map((chunk) => ({
            type: chunk.type,
            keyframe: chunk.keyframe,
        }))).toEqual([
            { type: 'keyframe', keyframe: true },
            { type: 'delta', keyframe: false },
        ]);
        expect([...result.chunks[1]!.payload]).toEqual([
            ...avccEnvelope(0x03, bytes(
                ...lengthPrefixedNal(0x41, 0x80, 0x9a),
                ...lengthPrefixedNal(0x41, 0x40, 0x4a),
            )),
        ]);
    });

    it('emits an updated AVCC description before frames after repeated SPS/PPS', async () => {
        const mod = await import('./stream').catch((error: unknown) => ({ importError: error }));

        expect(mod).toHaveProperty('createAndroidScrcpyAvccConverter');
        if (!('createAndroidScrcpyAvccConverter' in mod)) return;

        const converter = mod.createAndroidScrcpyAvccConverter({ maxBufferedBytes: 512 });
        const result = converter.push(bytes(
            ...startCode4(), 0x67, 0x64, 0x00, 0x1f,
            ...startCode3(), 0x68, 0xeb, 0xec,
            ...startCode3(), 0x65, 0x80, 0x84,
            ...startCode3(), 0x67, 0x42, 0x80, 0x20,
            ...startCode3(), 0x68, 0xce, 0x06,
            ...startCode3(), 0x65, 0x80, 0x85,
            ...startCode3(), 0x41, 0x80, 0x9a,
            ...startCode3(), 0x41, 0x80, 0x9b,
        ));

        expect(result.chunks.map((chunk) => chunk.type)).toEqual([
            'keyframe',
            'keyframe',
        ]);
        expect([...result.chunks[1]!.payload.slice(0, 23)]).toEqual([
            ...avccEnvelope(0x01, bytes(
                0x01, 0x42, 0x80, 0x20,
                0xff,
                0xe1, 0x00, 0x04, 0x67, 0x42, 0x80, 0x20,
                0x01, 0x00, 0x03, 0x68, 0xce, 0x06,
            )),
        ]);
    });

    it('fails closed when a pending access unit exceeds the configured buffer limit', async () => {
        const mod = await import('./stream').catch((error: unknown) => ({ importError: error }));

        expect(mod).toHaveProperty('createAndroidScrcpyAvccConverter');
        if (!('createAndroidScrcpyAvccConverter' in mod)) return;

        const converter = mod.createAndroidScrcpyAvccConverter({ maxBufferedBytes: 18 });
        const result = converter.push(bytes(
            ...startCode4(), 0x67, 0x64, 0x00, 0x1f,
            ...startCode3(), 0x68, 0xeb, 0xec,
            ...startCode3(), 0x65, 0x80, 0x84, 0x84, 0x84,
            ...startCode3(), 0x65, 0x40, 0x44, 0x44, 0x44,
            ...startCode3(), 0x65, 0x40, 0x45, 0x45, 0x45,
            ...startCode3(), 0x41, 0x80, 0x9a,
            ...startCode3(), 0x41, 0x80, 0x9b,
        ));

        expect(result).toMatchObject({
            chunks: [],
            reasonCode: 'android_scrcpy_raw_stream_buffer_limit_exceeded',
        });
        expect(result.bufferedBytes).toBeLessThanOrEqual(18);
    });

    it('reports missing codec metadata instead of labeling raw IDR bytes as AVCC', async () => {
        const mod = await import('./stream').catch((error: unknown) => ({ importError: error }));

        expect(mod).toHaveProperty('createAndroidScrcpyAvccConverter');
        if (!('createAndroidScrcpyAvccConverter' in mod)) return;

        const converter = mod.createAndroidScrcpyAvccConverter({ maxBufferedBytes: 128 });
        const result = converter.push(bytes(
            ...startCode3(), 0x65, 0x88, 0x84,
            ...startCode3(), 0x41, 0x9a,
        ));

        expect(result).toMatchObject({
            chunks: [],
            reasonCode: 'android_scrcpy_avcc_description_unavailable',
            metadata: {
                hasSps: false,
                hasPps: false,
                sawKeyframe: true,
            },
        });
    });

    it('avoids quadratic buffer copying across chunked Annex-B streams and O(sliceBytes) RBSP copies on large slices', async () => {
        const { createAndroidScrcpyAnnexBParser, createAndroidScrcpyAvccConverter } = await import('./stream');

        // 1. Chunked 64 KiB NAL unit across 64 x 1 KiB chunks must copy O(N), never O(K^2).
        const nalSize = 64 * 1024;
        const streamBytes = new Uint8Array(4 + nalSize + 4 + 4);
        streamBytes.set([0x00, 0x00, 0x00, 0x01, 0x65, 0x80], 0);
        streamBytes.fill(0x2a, 6, 4 + nalSize);
        streamBytes.set([0x00, 0x00, 0x00, 0x01, 0x41, 0x80, 0x01, 0x02], 4 + nalSize);

        const typedArrayProto = Object.getPrototypeOf(Uint8Array.prototype) as Uint8Array;
        const sliceDescriptor = Object.getOwnPropertyDescriptor(typedArrayProto, 'slice')!;
        const origSlice = typedArrayProto.slice;
        let slicedBytes = 0;
        const parser = createAndroidScrcpyAnnexBParser({ maxBufferedBytes: 256 * 1024 });
        const emittedNals: number[] = [];
        Object.defineProperty(typedArrayProto, 'slice', {
            ...sliceDescriptor,
            value(this: Uint8Array, start?: number, end?: number) {
                const out = origSlice.call(this, start, end);
                slicedBytes += out.byteLength;
                return out;
            },
        });
        try {
            for (let offset = 0; offset < streamBytes.length; offset += 1024) {
                const chunk = streamBytes.subarray(offset, Math.min(streamBytes.length, offset + 1024));
                const res = parser.push(chunk);
                for (const nal of res.nalUnits) emittedNals.push(nal.payload.length);
            }
        } finally {
            Object.defineProperty(typedArrayProto, 'slice', sliceDescriptor);
        }
        expect(emittedNals).toEqual([nalSize]);
        // O(N) copy budget (old O(K^2) code copied > 2 MiB for a 64 KiB NAL).
        expect(slicedBytes).toBeLessThanOrEqual(streamBytes.length * 2);

        // 2. Large slices (64 KiB) with multi-slice continuation and emulation-prevention bytes must not
        //    scan/copy the entire slice into a JS array just to read first_mb_in_slice.
        const converter = createAndroidScrcpyAvccConverter({ maxBufferedBytes: 512 * 1024 });
        const bigIdr1 = new Uint8Array(nalSize);
        bigIdr1[0] = 0x65;
        bigIdr1[1] = 0x80; // first_mb_in_slice = 0
        bigIdr1.fill(0x11, 2);
        const bigIdr2 = new Uint8Array(nalSize);
        bigIdr2[0] = 0x65;
        // first_mb_in_slice > 0 with an EPB (0x00 0x00 0x03) inside the Exp-Golomb header:
        // raw bytes [0x00, 0x00, 0x03, 0x01, 0x80] -> RBSP [0x00, 0x00, 0x01, 0x80] (non-zero mb).
        bigIdr2[1] = 0x00;
        bigIdr2[2] = 0x00;
        bigIdr2[3] = 0x03;
        bigIdr2[4] = 0x01;
        bigIdr2[5] = 0x80;
        bigIdr2.fill(0x22, 6);
        const nextDelta = new Uint8Array([0x41, 0x80, 0x9a]);
        const trailer = new Uint8Array([0x41, 0x80, 0x9b]);

        const total = 4 + 4 + 3 + 3 + 3 + bigIdr1.length + 3 + bigIdr2.length + 3 + nextDelta.length + 3 + trailer.length;
        const payload = new Uint8Array(total);
        let pos = 0;
        const writePart = (sc: readonly number[], data: readonly number[] | Uint8Array) => {
            payload.set(sc, pos); pos += sc.length;
            payload.set(data, pos); pos += data.length;
        };
        writePart(startCode4(), [0x67, 0x64, 0x00, 0x1f]);
        writePart(startCode3(), [0x68, 0xeb, 0xec]);
        writePart(startCode3(), bigIdr1);
        writePart(startCode3(), bigIdr2);
        writePart(startCode3(), nextDelta);
        writePart(startCode3(), trailer);

        const pushDescriptor = Object.getOwnPropertyDescriptor(Array.prototype, 'push')!;
        const origPush = Array.prototype.push;
        let arrayPushCount = 0;
        Object.defineProperty(Array.prototype, 'push', {
            ...pushDescriptor,
            value(this: unknown[], ...items: unknown[]) {
                arrayPushCount += items.length;
                return origPush.apply(this, items);
            },
        });
        let converted;
        try {
            converted = converter.push(payload);
        } finally {
            Object.defineProperty(Array.prototype, 'push', pushDescriptor);
        }
        // Both IDR slices grouped into one keyframe access unit (bigIdr2 had first_mb_in_slice > 0).
        expect(converted.chunks.map((c) => c.type)).toEqual(['keyframe']);
        expect(converted.chunks[0]!.payload.byteLength).toBe(23 + 5 + (4 + bigIdr1.length) + (4 + bigIdr2.length));
        // Old code pushed every byte of both 64 KiB slices (> 130,000 pushes); fixed code does O(1) pushes.
        expect(arrayPushCount).toBeLessThan(64);
    });
});
