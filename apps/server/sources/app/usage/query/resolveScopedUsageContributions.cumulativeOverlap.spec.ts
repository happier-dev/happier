import { describe, expect, it } from 'vitest';

import { resolveUsageMeasuredTokens } from '@happier-dev/protocol/usage/usageAggregation';

import { createEmptyUsageCost, createEmptyUsageTokens } from '../usageMetrics';
import { resolveScopedUsageContributions, type ScopedUsageEventRow } from './resolveScopedUsageContributions';

function checkpoint(id: string, time: number, input: number, cacheRead: number | null,
    counterEpoch: string, inputIncludesCache?: boolean): ScopedUsageEventRow {
    return {
        id, sessionId: 'session', agentId: 'claude', source: 'native', scope: 'session_cumulative',
        observedAt: new Date(time), createdAt: new Date(time), isCumulative: true,
        backendMode: null, modelId: null, projectKey: null, workspaceId: null, machineId: null, turnId: null,
        contextUsedTokens: null, contextWindowTokens: null,
        tokens: { ...createEmptyUsageTokens(), input, cacheRead }, cost: createEmptyUsageCost(),
        metadata: { usageAccounting: { historyComplete: true, counterEpoch,
            ...(inputIncludesCache === undefined ? {} : { inputIncludesCache }) } },
    };
}

describe('cumulative overlap accounting', () => {
    it('reconciles daily native totals after a refused checkpoint arrives late', () => {
        const day = 86_400_000;
        const first = { ...checkpoint('first', day, 100, null, 'same'), agentId: 'codex', modelId: 'gpt-5.3-codex' };
        const middle = { ...checkpoint('middle', 2 * day, 250, null, 'same'), agentId: 'codex', modelId: 'gpt-5.3-codex' };
        const last = { ...checkpoint('last', 3 * day, 400, null, 'same'), agentId: 'codex', modelId: 'gpt-5.4' };
        const dailyModelInputs = (rows: readonly ScopedUsageEventRow[]) => {
            const result = resolveScopedUsageContributions(rows);
            return result.totalContributions.map(({ observedAt, modelId, tokens }) => [observedAt.getTime(), modelId, tokens.input]);
        };
        expect(dailyModelInputs([first, last])).toEqual([[day, 'gpt-5.3-codex', 100], [3 * day, 'gpt-5.4', 300]]);
        const inOrder = dailyModelInputs([first, middle, last]);
        expect(inOrder).toEqual([[day, 'gpt-5.3-codex', 100], [2 * day, 'gpt-5.3-codex', 150], [3 * day, 'gpt-5.4', 150]]);
        expect(dailyModelInputs([first, last, { ...middle, createdAt: new Date(4 * day) }])).toEqual(inOrder);
    });

    it.each([
        ['declared overlap', true, [100, 100, 130, 170]],
        ['declared disjoint', false, [100, 120, 160, 208]],
        ['undeclared', undefined, [100, 120, 160, 208]],
    ] as const)('conserves measured levels and retains newly witnessed raw cache for %s',
        (_name, inputIncludesCache, expectedTotals) => {
            const rows = [
                checkpoint('initial', 1, 100, null, 'first', inputIncludesCache),
                checkpoint('cache-witness', 2, 100, 20, 'first', inputIncludesCache),
                checkpoint('increase', 3, 130, 30, 'first', inputIncludesCache),
                checkpoint('restart', 4, 40, 8, 'next', inputIncludesCache),
            ];
            const result = resolveScopedUsageContributions(rows);
            expect(result.coverageReasons).toEqual([]);
            expect(result.totalContributions.map(({ id, tokens }) => [id, tokens.cacheRead, tokens.total])).toEqual([
                ['initial', null, null], ['cache-witness', 20, null], ['increase', 10, null], ['restart', 8, null],
            ]);
            let cumulativeTotal = 0;
            expect(result.totalContributions.map(({ tokens }) => {
                cumulativeTotal += resolveUsageMeasuredTokens(tokens).total ?? 0;
                return cumulativeTotal;
            })).toEqual(expectedTotals);
        });

    // OpenRouter documents null cache fields; the Claude Agent passes them through and reports zeros in its running total.
    it.each([
        ['every turn reports a total', [true, true, true]],
        ['no turn reports a total', [false, false, false]],
        ['only the first turn lacks a total', [false, true, true]],
        ['only the last turn lacks a total', [true, true, false]],
    ] as const)('counts each turn once beside a running total when %s', (_name, reportsTotal) => {
        const runtime = (id: string, time: number, scope: string, tokens: Partial<ScopedUsageEventRow['tokens']>): ScopedUsageEventRow => ({
            ...checkpoint(id, time, 0, null, 'same'), source: scope === 'turn_delta' ? 'claude-assistant-usage' : 'claude-sdk-result',
            scope, isCumulative: scope !== 'turn_delta', metadata: null, turnId: scope === 'turn_delta' ? id : null,
            tokens: { ...createEmptyUsageTokens(), ...tokens },
        });
        const rows = reportsTotal.flatMap((complete, index) => {
            const turn = index + 1;
            return [
                runtime(`turn-${turn}`, turn * 10, 'turn_delta', { input: 1_000, output: 100,
                    ...(complete ? { cacheRead: 0, cacheWrite: 0, total: 1_100 } : {}) }),
                runtime(`running-${turn}`, turn * 10 + 1, 'session_final',
                    { input: turn * 1_000, output: turn * 100, cacheRead: 0, cacheWrite: 0, total: turn * 1_100 }),
            ];
        });
        const { totalContributions } = resolveScopedUsageContributions(rows);
        const sum = (read: (tokens: ScopedUsageEventRow['tokens']) => number | null) =>
            totalContributions.reduce((total, { tokens }) => total + (read(tokens) ?? 0), 0);
        expect({ reported: sum(tokens => tokens.total), measured: sum(tokens => resolveUsageMeasuredTokens(tokens).total) })
            .toEqual({ reported: 3_300, measured: 3_300 });
    });
});
