import { afterEach, describe, expect, it, vi } from 'vitest';

import { decodeGrokRecord } from './transcript.js';

afterEach(() => {
    vi.restoreAllMocks();
});

describe('W65-PLUGINS-P6 Grok performance cost contracts', () => {
    it('decodeGrokRecord validates records and content blocks with zero Object.keys allocations', () => {
        const keysSpy = vi.spyOn(Object, 'keys');
        for (let i = 0; i < 100; i += 1) {
            const row = decodeGrokRecord(
                {
                    type: i % 2 === 0 ? 'user' : 'assistant',
                    timestamp: '2026-12-01T00:00:00.000Z',
                    content: [
                        { type: 'text', text: `Message ${i}` },
                        { type: 'tool_use', id: `t-${i}`, name: 'read', input: { path: 'a.ts' } },
                    ],
                },
                i * 100,
                (i + 1) * 100,
            );
            expect(row?.partial).toBeUndefined();
            expect(row?.text).toBe(`Message ${i}`);
        }
        // On HEAD: calls Object.keys 300 times (1 per row + 2 per content blocks); after: 0.
        expect(keysSpy).toHaveBeenCalledTimes(0);
    });
});
