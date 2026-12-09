import { afterEach, describe, expect, it, vi } from 'vitest';

import { parseCursorCliModelsOutput } from './cli/models.js';
import { decodeCursorNativeRecord } from './externalSessions/transcript.js';

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('W65-PLUGINS-P6 Cursor performance cost contracts', () => {
    it('parseCursorCliModelsOutput compiles zero RegExp instances per model row', () => {
        const output = Array.from(
            { length: 40 },
            (_, i) => `model-${i} - Model ${i}${i === 0 ? ' (current, default)' : i === 1 ? ' (current)' : i === 2 ? ' (default)' : ''}`,
        ).join('\n');

        const OrigRegExp = globalThis.RegExp;
        let compiled = 0;
        const RegExpSpy = vi.fn(function (this: unknown, pattern: string | RegExp, flags?: string) {
            compiled += 1;
            return new OrigRegExp(pattern, flags);
        }) as unknown as RegExpConstructor;
        vi.stubGlobal('RegExp', RegExpSpy);

        const parsed = parseCursorCliModelsOutput(output);
        expect(parsed).toHaveLength(40);
        expect(parsed[0]).toEqual({ id: 'model-0', name: 'Model 0', current: true, default: true });
        expect(parsed[1]).toEqual({ id: 'model-1', name: 'Model 1', current: true, default: false });
        expect(parsed[2]).toEqual({ id: 'model-2', name: 'Model 2', current: false, default: true });
        // On HEAD: compiles 120 RegExp instances (3 per row); after: 0.
        expect(compiled).toBe(0);
    });

    it('decodeCursorNativeRecord validates record keys with zero Object.keys allocations', () => {
        const keysSpy = vi.spyOn(Object, 'keys');
        for (let i = 0; i < 100; i += 1) {
            const decoded = decodeCursorNativeRecord(
                { role: i % 2 === 0 ? 'user' : 'assistant', message: { content: `Hello ${i}` }, timestamp: 1_700_000_000_000 + i },
                i * 100,
                1_700_000_000_000,
            );
            expect(decoded.partial).toBe(false);
        }
        // On HEAD: calls Object.keys 200 times (2 per row); after: 0.
        expect(keysSpy).toHaveBeenCalledTimes(0);
    });
});
