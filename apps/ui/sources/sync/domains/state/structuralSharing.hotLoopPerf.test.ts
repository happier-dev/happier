import { afterEach, describe, expect, it, vi } from 'vitest';
import { retainDeep } from './structuralSharing';

afterEach(() => {
    vi.restoreAllMocks();
});

function buildSessionLikePayload(tick: number) {
    return {
        id: 'sess-1',
        seq: 42,
        active: true,
        thinking: false,
        presence: 'online',
        metadata: {
            name: 'Refactor sync store',
            path: '/workspace/project',
            host: 'devbox-1',
            flavor: 'claude',
            tools: ['Bash', 'Read', 'Edit', 'Grep', 'Glob'],
            summary: { text: 'Working on sync hot loops', updatedAt: 1000 },
        },
        agentState: {
            controlledByUser: false,
            requests: {},
            completedRequests: {
                r1: { tool: 'Bash', status: 'approved', createdAt: 100, completedAt: 120 },
                r2: { tool: 'Edit', status: 'approved', createdAt: 130, completedAt: 150 },
            },
        },
        sessionTurns: [
            { id: 't1', status: 'completed', startedAt: 100, completedAt: 200 },
            { id: 't2', status: 'completed', startedAt: 210, completedAt: 310 },
        ],
        counter: tick,
    };
}

describe('structuralSharing retainDeep hot-loop cost contracts', () => {
    it('does not invoke Object.getOwnPropertyDescriptor on plain objects without sidecars', () => {
        const previous = buildSessionLikePayload(1);
        const descriptorSpy = vi.spyOn(Object, 'getOwnPropertyDescriptor');

        for (let i = 0; i < 200; i += 1) {
            const equalCopy = buildSessionLikePayload(1);
            expect(retainDeep(previous, equalCopy)).toBe(previous);
        }

        for (let i = 2; i <= 101; i += 1) {
            const partialCopy = buildSessionLikePayload(i);
            const retained = retainDeep(previous, partialCopy);
            expect(retained).not.toBe(previous);
            expect(retained.metadata).toBe(previous.metadata);
            expect(retained.agentState).toBe(previous.agentState);
            expect(retained.sessionTurns).toBe(previous.sessionTurns);
        }

        // Plain objects with no symbols and no non-enumerable keys must never allocate PropertyDescriptor objects.
        expect(descriptorSpy).toHaveBeenCalledTimes(0);
    });
});
