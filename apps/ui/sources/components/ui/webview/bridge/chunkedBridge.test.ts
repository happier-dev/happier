import { describe, expect, it, vi } from 'vitest';

import { decodeChunkedEnvelope, encodeChunkedEnvelope, serializeChunkedEnvelope } from './chunkedBridge';

describe('chunkedBridge', () => {
    it('roundtrips small envelopes without chunking', () => {
        const envelope = { v: 1 as const, type: 'init', payload: { doc: 'hello', readOnly: false } };
        const encoded = encodeChunkedEnvelope({ envelope, maxChunkBytes: 64_000, messageId: 'm1' });
        expect(encoded).toHaveLength(1);
        expect(encoded[0]).toEqual(envelope);

        const decoded = decodeChunkedEnvelope({ message: encoded[0]! });
        expect(decoded).toEqual(envelope);
    });

    it('roundtrips multi-megabyte envelopes via chunks', () => {
        const big = 'x'.repeat(2_500_000);
        const envelope = { v: 1 as const, type: 'doc', payload: { doc: big } };

        const encoded = encodeChunkedEnvelope({ envelope, maxChunkBytes: 64_000, messageId: 'm2' });
        expect(encoded.length).toBeGreaterThan(3);
        expect(encoded.every((m) => m.v === 1)).toBe(true);
        expect(encoded[0]!.type).toBe('chunk');

        const decodedPieces = encoded.map((message) => decodeChunkedEnvelope({ message }));
        const final = decodedPieces.find((item) => item !== null);
        expect(final).toEqual(envelope);
    });

    it('returns null until all chunks are received', () => {
        const envelope = { v: 1 as const, type: 'doc', payload: { doc: 'y'.repeat(200_000) } };
        const encoded = encodeChunkedEnvelope({ envelope, maxChunkBytes: 25_000, messageId: 'm3' });
        expect(encoded.length).toBeGreaterThan(2);

        let seen: any = null;
        for (const message of encoded.slice(0, Math.floor(encoded.length / 2))) {
            const decoded = decodeChunkedEnvelope({ message });
            if (decoded) {
                seen = decoded;
                break;
            }
        }
        expect(seen).toBeNull();

        const restDecoded = encoded.slice(Math.floor(encoded.length / 2)).map((message) => decodeChunkedEnvelope({ message }));
        const finals = restDecoded.filter((item) => item !== null);
        expect(finals).toHaveLength(1);
        expect(finals[0]).toEqual(envelope);
    });

    it('evicts stale incomplete chunk assemblies after the ttl expires', () => {
        const staleEnvelope = { v: 1 as const, type: 'doc', payload: { doc: 'stale'.repeat(60_000) } };
        const freshEnvelope = { v: 1 as const, type: 'doc', payload: { doc: 'fresh'.repeat(60_000) } };
        const staleChunks = encodeChunkedEnvelope({ envelope: staleEnvelope, maxChunkBytes: 2_000, messageId: 'm4-stale' });
        const freshChunks = encodeChunkedEnvelope({ envelope: freshEnvelope, maxChunkBytes: 2_000, messageId: 'm4-fresh' });

        expect(decodeChunkedEnvelope({ message: staleChunks[0]!, nowMs: 0, pendingTtlMs: 5_000 })).toBeNull();
        expect(decodeChunkedEnvelope({ message: freshChunks[0]!, nowMs: 6_000, pendingTtlMs: 5_000 })).toBeNull();

        const staleDecoded = staleChunks
            .slice(1)
            .map((message) => decodeChunkedEnvelope({ message, nowMs: 6_000, pendingTtlMs: 5_000 }))
            .find((item) => item !== null) ?? null;
        expect(staleDecoded).toBeNull();

        const freshDecoded = freshChunks
            .slice(1)
            .map((message) => decodeChunkedEnvelope({ message, nowMs: 6_000, pendingTtlMs: 5_000 }))
            .find((item) => item !== null);
        expect(freshDecoded).toEqual(freshEnvelope);
    });

    it('evicts the oldest incomplete assembly when the pending limit is exceeded', () => {
        const firstEnvelope = { v: 1 as const, type: 'doc', payload: { doc: 'first'.repeat(60_000) } };
        const secondEnvelope = { v: 1 as const, type: 'doc', payload: { doc: 'second'.repeat(60_000) } };
        const firstChunks = encodeChunkedEnvelope({ envelope: firstEnvelope, maxChunkBytes: 2_000, messageId: 'm5-first' });
        const secondChunks = encodeChunkedEnvelope({ envelope: secondEnvelope, maxChunkBytes: 2_000, messageId: 'm5-second' });

        expect(decodeChunkedEnvelope({ message: firstChunks[0]!, maxPendingMessages: 1 })).toBeNull();
        expect(decodeChunkedEnvelope({ message: secondChunks[0]!, maxPendingMessages: 1 })).toBeNull();

        const secondDecoded = secondChunks
            .slice(1)
            .map((message) => decodeChunkedEnvelope({ message, maxPendingMessages: 1 }))
            .find((item) => item !== null);
        expect(secondDecoded).toEqual(secondEnvelope);

        const firstDecoded = firstChunks
            .slice(1)
            .map((message) => decodeChunkedEnvelope({ message, maxPendingMessages: 1 }))
            .find((item) => item !== null) ?? null;
        expect(firstDecoded).toBeNull();
    });

    it('rejects malformed non-chunk envelopes instead of returning them as-is', () => {
        expect(
            decodeChunkedEnvelope({
                message: { v: 1, type: 42 as unknown as string, payload: null },
            }),
        ).toBeNull();
        expect(
            decodeChunkedEnvelope({
                message: { v: 2 as 1, type: 'init', payload: {} },
            }),
        ).toBeNull();
    });

    it('rejects non-object parsed messages without throwing', () => {
        const invalidMessages = [null, 1, 'not-an-envelope'];

        for (const message of invalidMessages) {
            expect(() =>
                decodeChunkedEnvelope({
                    message: message as Parameters<typeof decodeChunkedEnvelope>[0]['message'],
                }),
            ).not.toThrow();
            expect(decodeChunkedEnvelope({
                message: message as Parameters<typeof decodeChunkedEnvelope>[0]['message'],
            })).toBeNull();
        }
    });

    it('rejects excessive chunk counts without evicting an admitted assembly', () => {
        const envelope = { v: 1 as const, type: 'doc', payload: { doc: 'keep this assembly' } };
        const chunks = encodeChunkedEnvelope({ envelope, maxChunkBytes: 16, messageId: 'preserved' });
        expect(chunks.length).toBeGreaterThan(1);
        expect(decodeChunkedEnvelope({ message: chunks[0]!, maxPendingMessages: 1, nowMs: 0 })).toBeNull();

        expect(
            decodeChunkedEnvelope({
                message: {
                    v: 1,
                    type: 'chunk',
                    payload: {
                        messageId: 'too-many',
                        index: 0,
                        // One beyond the decoder's existing 4,096-part boundary.
                        total: 4_097,
                        data: 'YQ==',
                    },
                },
                maxPendingMessages: 1,
                nowMs: 0,
            }),
        ).toBeNull();

        const completed = chunks.slice(1).map((message) =>
            decodeChunkedEnvelope({ message, maxPendingMessages: 1, nowMs: 0 }),
        ).filter((message) => message !== null);
        expect(completed).toEqual([envelope]);
    });

    it('skips UTF-8 and base64 encoding for small unchunked envelopes and stringifies once', () => {
        const textEncodeSpy = vi.spyOn(TextEncoder.prototype, 'encode');
        const stringifySpy = vi.spyOn(JSON, 'stringify');
        try {
            for (let i = 0; i < 20; i += 1) {
                const envelope = { v: 1 as const, type: 'docChanged', payload: { doc: `line ${i} — hello`, version: i } };
                const encoded = encodeChunkedEnvelope({ envelope, maxChunkBytes: 64_000, messageId: `small-${i}` });
                expect(encoded).toEqual([envelope]);

                const serialized = serializeChunkedEnvelope({ envelope, maxChunkBytes: 64_000, messageId: `ser-${i}` });
                expect(serialized).toHaveLength(1);
                expect(JSON.parse(serialized[0]!)).toEqual(envelope);
            }
            // All 40 calls fit far below maxChunkBytes/4: 0 UTF-8 encodes (40 -> 0) and 1 JSON.stringify per call.
            expect(textEncodeSpy).not.toHaveBeenCalled();
            expect(stringifySpy).toHaveBeenCalledTimes(40);
        } finally {
            textEncodeSpy.mockRestore();
            stringifySpy.mockRestore();
        }

        // Near-boundary multi-byte UTF-8 still chunks accurately when base64 exceeds maxChunkBytes.
        const multiByte = { v: 1 as const, type: 'doc', payload: { doc: '😀'.repeat(20) } };
        const serializedChunks = serializeChunkedEnvelope({ envelope: multiByte, maxChunkBytes: 64, messageId: 'mb-1' });
        expect(serializedChunks.length).toBeGreaterThan(1);
        const reassembled = serializedChunks
            .map((raw) => decodeChunkedEnvelope({ message: JSON.parse(raw) }))
            .find((item) => item !== null);
        expect(reassembled).toEqual(multiByte);
    });
});
