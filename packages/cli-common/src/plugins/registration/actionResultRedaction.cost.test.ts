import { describe, expect, it, vi } from 'vitest';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { redactPluginInvocationResultData } from './actionResultRedaction.js';

describe('redactPluginInvocationResultData cost contract', () => {
    it('tracks details confidentiality paths without per-node path array slicing or joining', () => {
        const items: JsonValue[] = [];
        for (let i = 0; i < 400; i += 1) {
            items.push({ id: i, label: `row-${i}`, nested: { ok: true, count: i } });
        }
        const payload: JsonValue = {
            ok: true,
            items,
            details: {
                nested: {
                    secret: 'top-secret-token',
                    safe: 'visible',
                    typedLeaf: { type: 'json', value: '{"token":"top-secret-token","pii":"private"}' },
                },
            },
        };
        const redact = (value: string) => value.replaceAll('top-secret-token', '[REDACTED]');
        const confidentiality = {
            paths: ['nested.secret', 'nested.typedLeaf.value'],
            nonStringPaths: [],
        };

        const joinSpy = vi.spyOn(Array.prototype, 'join');
        const sliceSpy = vi.spyOn(Array.prototype, 'slice');
        let result: JsonValue;
        let joinCalls = 0;
        let sliceCalls = 0;
        try {
            result = redactPluginInvocationResultData(payload, redact, confidentiality);
            joinCalls = joinSpy.mock.calls.length;
            sliceCalls = sliceSpy.mock.calls.length;
        } finally {
            joinSpy.mockRestore();
            sliceSpy.mockRestore();
        }

        // Behavioral verification: confidential paths redacted, clean sibling tree identity preserved!
        expect(result).toEqual({
            ok: true,
            items,
            details: {
                nested: {
                    secret: '[REDACTED]',
                    safe: 'visible',
                    typedLeaf: { type: 'json', value: '[REDACTED]' },
                },
            },
        });
        expect((result as Record<string, unknown>).items).toBe(items);

        // Cost contract: 0 Array.prototype.join calls (down from >2,000) and minimal slice calls (only copy-on-write on modified containers).
        expect(joinCalls).toBe(0);
        expect(sliceCalls).toBeLessThanOrEqual(10);
    });
});
