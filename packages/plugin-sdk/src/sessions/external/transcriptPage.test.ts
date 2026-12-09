import { describe, expect, it } from 'vitest';
import { fitAgentExternalSessionsTranscriptPage } from './index.public.js';

const items = ['first', 'é middle', 'last'];
const build = (start: number, end: number) => ({
    items: items.slice(start, end),
    cursor: `${start}:${end}`,
});
const bytes = (value: ReturnType<typeof build>) => Buffer.byteLength(JSON.stringify({ ok: true, value }));

describe('External Sessions transcript pages', () => {
    it('trims the unpinned side and preserves the exact cursor and UTF-8 envelope budget', async () => {
        const older = build(1, 3);
        const newer = build(0, 2);
        await expect(fitAgentExternalSessionsTranscriptPage({
            start: 0, end: 3, direction: 'older', maxSerializedBytes: bytes(older), build,
        })).resolves.toEqual(older);
        await expect(fitAgentExternalSessionsTranscriptPage({
            start: 0, end: 3, direction: 'newer', maxSerializedBytes: bytes(newer) - 1, build,
        })).resolves.toEqual(build(0, 1));
    });

    it('materializes a bounded window once and tests the sole anchored item with the real envelope', async () => {
        const expensive = ['visible', ...Array<string>(63).fill('x'.repeat(50))];
        const built: Array<readonly [number, number]> = [];
        const result = await fitAgentExternalSessionsTranscriptPage({
            start: 0, end: expensive.length, direction: 'newer', maxSerializedBytes: bytes(build(0, 1)) + 8,
            sizeHint: { emptyEnvelopeBytes: bytes(build(0, 0)) + 20, itemAt: index => expensive[index] },
            build: async (start, end) => {
                built.push([start, end]);
                return { items: expensive.slice(start, end), cursor: `${start}:${end}` };
            },
        });
        expect(result).toEqual({ items: ['visible'], cursor: '0:1' });
        expect(built).toEqual([[0, 1]]);
    });

    it('refuses an unsendable anchored item without silently advancing past it', async () => {
        await expect(fitAgentExternalSessionsTranscriptPage({
            start: 0, end: 1, direction: 'older', maxSerializedBytes: bytes(build(0, 1)) - 1, build,
        })).resolves.toBeUndefined();
    });
});
