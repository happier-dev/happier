import { describe, expect, it } from 'vitest';
import { readNativeComposeLogsForHost } from './nativeComposeLogs';

describe('nativeComposeLogs performance (Providers #5)', () => {
    it('preserves --tail maxBytes on container 0 and short-circuits remaining containers once the byte budget is filled', async () => {
        const calls: string[][] = [];
        const maxBytes = 8192;

        const result = await readNativeComposeLogsForHost({
            containerIds: ['c1', 'c2', 'c3'],
            async run(args, _signal, capture) {
                calls.push([...args]);
                // First container fills the entire 8 KB budget
                capture?.output?.onChunk('stdout', Buffer.alloc(maxBytes + 128, 'x'));
                return { exitCode: 0 };
            },
        }, { kind: 'read', maxBytes });

        expect(result.kind).toBe('page');
        if (result.kind !== 'page') return;
        expect(result.page.truncated).toBe(true);
        expect(Buffer.byteLength(result.page.text, 'utf8')).toBe(maxBytes);
        // Remaining containers c2 and c3 must be short-circuited!
        expect(calls).toHaveLength(1);
        expect(calls[0]).toEqual(['logs', '--tail', String(maxBytes), 'c1']);
    });

    it('keeps the newest lines of each container when its log is longer than the page', async () => {
        const run = (size: number) => async (args: readonly string[], _signal?: AbortSignal,
            capture?: { output?: { onChunk(stream: 'stdout' | 'stderr', chunk: Uint8Array): void } }) => {
            const id = args.at(-1)!;
            for (let line = 0; line < size; line++) capture?.output?.onChunk('stdout', Buffer.from(`${id} line ${line}\n`));
            return { exitCode: 0 };
        };
        const long = await readNativeComposeLogsForHost({ containerIds: ['web'], run: run(500) }, { kind: 'read', maxBytes: 1024 });
        expect(long).toMatchObject({ kind: 'page', page: { truncated: true, text: expect.stringMatching(/web line 498\nweb line 499\n$/u) } });
        const two = await readNativeComposeLogsForHost({ containerIds: ['a', 'b'], run: run(60) }, { kind: 'read', maxBytes: 1024 });
        if (two.kind !== 'page') throw new Error('Expected a page');
        expect(two.page.text).toContain('a line 0\n');
        expect(two.page.text).toContain('a line 59\n\n');
        expect(two.page.text).toMatch(/b line 59\n$/u);
        expect(Buffer.byteLength(two.page.text)).toBeLessThanOrEqual(1024);
    });

    it('shrinks --tail by the remaining byte budget across subsequent containers', async () => {
        const calls: string[][] = [];
        const maxBytes = 8192;

        const result = await readNativeComposeLogsForHost({
            containerIds: ['c1', 'c2', 'c3'],
            async run(args, _signal, capture) {
                calls.push([...args]);
                const id = args[args.length - 1]!;
                if (id === 'c1') capture?.output?.onChunk('stdout', Buffer.alloc(5000, 'a'));
                if (id === 'c2') capture?.output?.onChunk('stdout', Buffer.alloc(4000, 'b'));
                return { exitCode: 0 };
            },
        }, { kind: 'read', maxBytes });

        expect(result.kind).toBe('page');
        if (result.kind !== 'page') return;
        expect(result.page.truncated).toBe(true);
        // c1 gets full 8192; c2 gets 8192 - 5000 - 1 ('\n') = 3191; c3 is short-circuited
        expect(calls).toEqual([
            ['logs', '--tail', '8192', 'c1'],
            ['logs', '--tail', '3191', 'c2'],
        ]);
    });
});
