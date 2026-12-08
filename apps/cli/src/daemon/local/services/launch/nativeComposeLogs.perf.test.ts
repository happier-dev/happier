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
