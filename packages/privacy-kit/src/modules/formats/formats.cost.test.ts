import { describe, expect, it, vi } from 'vitest';
import { decodeUTF8, encodeUTF8 } from './text';
import { decodeBase64, encodeBase64 } from './base64';

describe('privacy-kit formats cost contracts', () => {
    it('encodeUTF8 and decodeUTF8 reuse cached codecs without per-call TextEncoder/TextDecoder construction', () => {
        // Warm once in case lazy initialization is used.
        expect(decodeUTF8(encodeUTF8('warm'))).toBe('warm');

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
            for (let i = 0; i < 500; i += 1) {
                const encoded = encodeUTF8(`hello-${i}-世界`);
                const decoded = decodeUTF8(encoded);
                expect(decoded).toBe(`hello-${i}-世界`);
            }
        } finally {
            globalThis.TextEncoder = OrigTextEncoder;
            globalThis.TextDecoder = OrigTextDecoder;
        }

        // Cost contract: 0 per-call constructions (down from 500 + 500 = 1,000).
        expect(encoderConstructions).toBe(0);
        expect(decoderConstructions).toBe(0);
    });

    it('decodeBase64 avoids redundant Uint8Array.from copy while preserving ArrayBuffer-backed Bytes and strict decoding', () => {
        const payload = new Uint8Array(256);
        for (let i = 0; i < payload.length; i += 1) payload[i] = i;
        const std = encodeBase64(payload);
        const url = encodeBase64(payload, 'base64url');

        const fromSpy = vi.spyOn(Uint8Array, 'from');
        let fromCalls = 0;
        try {
            for (let i = 0; i < 250; i += 1) {
                const a = decodeBase64(std);
                const b = decodeBase64(url, 'base64url');
                expect(a.buffer).toBeInstanceOf(ArrayBuffer);
                expect(b.buffer).toBeInstanceOf(ArrayBuffer);
                if (i === 0) {
                    expect(a).toEqual(payload);
                    expect(b).toEqual(payload);
                }
            }
            fromCalls = fromSpy.mock.calls.length;
        } finally {
            fromSpy.mockRestore();
        }

        // Cost contract: 0 redundant Uint8Array.from copies (down from 500).
        expect(fromCalls).toBe(0);
        expect(() => decodeBase64('SGVsbG8!')).toThrow();
    });
});
