import { describe, expect, it, vi } from 'vitest';
import {
    isAgentStateRequestCoveredByCompletedRequests,
    resolveAgentStateRequestCoverageOptions,
} from './agentStateRequestCoverage.js';

const bridgeCoverageOptions = resolveAgentStateRequestCoverageOptions({ agentId: 'claude' });
const SOURCE = bridgeCoverageOptions?.equivalentSources?.[0] ?? 'claude_local_permission_bridge';
const REASON = bridgeCoverageOptions?.equivalentCompletedReasons?.[0] ?? 'Local permission bridge stopped';

describe('agentStateRequestCoverage cost & structural equivalence contracts', () => {
    it('evaluates timestamp window before deep payload comparison and performs zero JSON.stringify or Object.entries allocations', () => {
        const completedRequests: Record<string, unknown> = {};
        for (let i = 0; i < 300; i += 1) {
            completedRequests[`old-${i}`] = {
                tool: 'AskUserQuestion',
                kind: 'user_action',
                source: SOURCE,
                status: 'canceled',
                reason: REASON,
                completedAt: 10_000 + i,
                owner: { kind: 'plugin', pluginId: 'p', runtimeId: 'r' },
                arguments: { questions: [{ question: `Old question ${i}`, options: [{ label: 'Yes' }, { label: 'No' }] }] },
            };
        }
        completedRequests['match'] = {
            tool: 'AskUserQuestion',
            kind: 'user_action',
            source: SOURCE,
            status: 'canceled',
            reason: REASON,
            completedAt: 500_000,
            owner: { runtimeId: 'r', kind: 'plugin', pluginId: 'p' },
            arguments: {
                extra: undefined,
                questions: [{ options: [{ label: 'No' }, { label: 'Yes' }], question: 'Deploy now?' }],
            },
        };

        const request = {
            tool: 'AskUserQuestion',
            kind: 'user_action',
            source: SOURCE,
            createdAt: 500_500,
            owner: { kind: 'plugin', pluginId: 'p', runtimeId: 'r' },
            arguments: {
                questions: [{ question: 'Deploy now?', options: [{ label: 'No' }, { label: 'Yes' }] }],
            },
        };

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const entriesSpy = vi.spyOn(Object, 'entries');
        let covered: boolean;
        let stringifyCalls = 0;
        let entriesCalls = 0;
        try {
            covered = isAgentStateRequestCoveredByCompletedRequests({
                requestId: 'fresh-id',
                request,
                completedRequests,
                options: bridgeCoverageOptions,
            });
            stringifyCalls = stringifySpy.mock.calls.length;
            entriesCalls = entriesSpy.mock.calls.length;
        } finally {
            stringifySpy.mockRestore();
            entriesSpy.mockRestore();
        }

        expect(covered).toBe(true);
        // Cost contract: 0 JSON.stringify calls (down from ~600+) and 0 Object.entries allocations.
        expect(stringifyCalls).toBe(0);
        expect(entriesCalls).toBe(0);
    });

    it('preserves exact JSON-equivalence semantics for key order, undefined omission, non-finite numbers, and circular values', () => {
        const circularA: Record<string, unknown> = { a: 1 };
        circularA.self = circularA;
        const circularB: Record<string, unknown> = { a: 1 };
        circularB.self = circularB;

        expect(isAgentStateRequestCoveredByCompletedRequests({
            requestId: 'r-circ',
            request: { tool: 'Write', arguments: circularA, createdAt: 10 },
            completedRequests: {
                'r-circ': { tool: 'Write', arguments: circularB, completedAt: 20, status: 'approved' },
            },
        })).toBe(false);

        expect(isAgentStateRequestCoveredByCompletedRequests({
            requestId: 'r-nan',
            request: { tool: 'Write', arguments: { a: Number.NaN, b: [undefined, Number.POSITIVE_INFINITY] }, createdAt: 10 },
            completedRequests: {
                'r-nan': { tool: 'Write', arguments: { b: [null, null], a: null, ignored: undefined }, completedAt: 20, status: 'approved' },
            },
        })).toBe(true);

        expect(isAgentStateRequestCoveredByCompletedRequests({
            requestId: 'r-mismatch',
            request: { tool: 'Write', arguments: { a: 1, b: 2 }, createdAt: 10 },
            completedRequests: {
                'r-mismatch': { tool: 'Write', arguments: { a: 1, b: 2, c: 3 }, completedAt: 20, status: 'approved' },
            },
        })).toBe(false);
    });
});
