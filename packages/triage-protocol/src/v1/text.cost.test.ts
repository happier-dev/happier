import { describe, expect, it, vi } from 'vitest';

import { projectTriageDisplayTextV1, truncateTriageUtf8V1 } from './text.js';

describe('W16-C triage-protocol text UTF-8 truncation cost contract', () => {
    it('truncates ASCII, multibyte UTF-8, surrogate pairs, and lone surrogates with zero TextEncoder allocations', () => {
        const cases: ReadonlyArray<readonly [string, number]> = [
            ['', 10],
            ['hello world', 0],
            ['hello world', 5],
            ['hello world', 100],
            ['café résumé naïve', 6],
            ['café résumé naïve', 7],
            ['日本語テスト文字列', 9],
            ['日本語テスト文字列', 10],
            ['🚀🔥🎉✨🌟', 4],
            ['🚀🔥🎉✨🌟', 7],
            ['🚀🔥🎉✨🌟', 8],
            ['a🚀bé中', 5],
            ['a🚀bé中', 6],
            ['a🚀bé中', 8],
            // Lone high/low surrogates encode to U+FFFD (3 UTF-8 bytes) under TextEncoder.
            ['a\uD800b', 4],
            ['a\uD800b', 3],
            ['a\uDC00b', 4],
            ['a\uDC00b', 5],
        ];
        const encoder = new TextEncoder();
        const referenceTruncate = (value: string, maxBytes: number) => {
            if (maxBytes <= 0) return { value: '', truncated: value.length > 0 };
            if (encoder.encode(value).byteLength <= maxBytes) return { value, truncated: false };
            let used = 0;
            let kept = '';
            for (const point of value) {
                const size = encoder.encode(point).byteLength;
                if (used + size > maxBytes) break;
                used += size;
                kept += point;
            }
            return { value: kept, truncated: true };
        };

        const expected = cases.map(([value, maxBytes]) => referenceTruncate(value, maxBytes));

        const encodeSpy = vi.spyOn(TextEncoder.prototype, 'encode');
        try {
            for (let i = 0; i < cases.length; i += 1) {
                const [value, maxBytes] = cases[i]!;
                expect(truncateTriageUtf8V1(value, maxBytes)).toEqual(expected[i]);
            }

            // Large truncated provider payload (e.g. 20 KiB Sentry message truncated to 3,223 bytes):
            // Previously called TextEncoder.prototype.encode() ~3,224 times per field.
            const longPayload = `${'Error: database timeout in worker-pool — 🚀 '.repeat(500)}`;
            const projected = projectTriageDisplayTextV1(longPayload, 3223);
            expect(projected.truncated).toBe(true);
            expect(new TextEncoder().encode(projected.value).byteLength).toBeLessThanOrEqual(3223);

            // Only the 1 explicit verification call above should have touched TextEncoder.encode.
            expect(encodeSpy).toHaveBeenCalledTimes(1);
        } finally {
            encodeSpy.mockRestore();
        }
    });
});
