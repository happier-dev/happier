import { describe, expect, it } from 'vitest';
import {
    decodeBinaryUploadMetadataV1,
    encodeBinaryUploadMetadataV1,
    readBinaryUploadFrameV1,
} from './binaryUploadFrame.js';

describe('binaryUploadFrameV1 cost contracts', () => {
    it('reuses cached UTF-8 encoder/decoder across repeated metadata frames', () => {
        // Warm once
        expect(decodeBinaryUploadMetadataV1(encodeBinaryUploadMetadataV1({ ok: true }).subarray(0, -1))).toEqual({ ok: true });

        let encoderConstructions = 0;
        let decoderConstructions = 0;
        const OrigTextEncoder = globalThis.TextEncoder;
        const OrigTextDecoder = globalThis.TextDecoder;
        class CountingEncoder extends OrigTextEncoder {
            constructor() {
                super();
                encoderConstructions += 1;
            }
        }
        class CountingDecoder extends OrigTextDecoder {
            constructor(...args: ConstructorParameters<typeof OrigTextDecoder>) {
                super(...args);
                decoderConstructions += 1;
            }
        }

        globalThis.TextEncoder = CountingEncoder;
        globalThis.TextDecoder = CountingDecoder as typeof globalThis.TextDecoder;
        try {
            for (let i = 0; i < 200; i += 1) {
                const encoded = encodeBinaryUploadMetadataV1({ seq: i });
                const decoded = decodeBinaryUploadMetadataV1(encoded.subarray(0, encoded.byteLength - 1));
                expect(decoded).toEqual({ seq: i });
            }
        } finally {
            globalThis.TextEncoder = OrigTextEncoder;
            globalThis.TextDecoder = OrigTextDecoder;
        }

        // Cost contract: 0 per-call constructions (down from 200 + 200 = 400).
        expect(encoderConstructions).toBe(0);
        expect(decoderConstructions).toBe(0);
    });

    it('avoids copying metadata bytes when the metadata line arrives in a single chunk', async () => {
        let zeroCopyMetadataReads = 0;

        for (let i = 0; i < 100; i += 1) {
            const payload = encodeBinaryUploadMetadataV1({ operation: 'upload', index: i });
            const frame = new Uint8Array(payload.byteLength + 2);
            frame.set(payload, 0);
            frame[payload.byteLength] = 7;
            frame[payload.byteLength + 1] = 8;

            async function* stream() {
                yield frame;
            }

            const decoded = await readBinaryUploadFrameV1(stream(), {
                metadataMaxBytes: 1024,
                decodeMetadata: (bytes) => {
                    if (bytes.buffer === frame.buffer) zeroCopyMetadataReads += 1;
                    return decodeBinaryUploadMetadataV1(bytes) as { operation: string; index: number };
                },
                onMetadata: async () => [{ storedSizeBytes: 2 }],
                onSegment: async (_index, bytes) => {
                    const out: number[] = [];
                    for await (const chunk of bytes) out.push(...chunk);
                    expect(out).toEqual([7, 8]);
                },
            });
            expect(decoded).toEqual({ operation: 'upload', index: i });
        }

        // Cost contract: 100/100 zero-copy metadata reads (up from 0/100).
        expect(zeroCopyMetadataReads).toBe(100);
    });
});
