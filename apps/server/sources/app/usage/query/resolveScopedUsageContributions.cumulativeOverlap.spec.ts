import { describe, expect, it } from 'vitest';

import { resolveUsageMeasuredTokens } from '@happier-dev/protocol/usage/usageAggregation';

import { createEmptyUsageCost, createEmptyUsageTokens } from '../usageMetrics';
import { buildUsageActivity } from './buildUsagePremiumSections';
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

    it('goes on from an earlier running total when a conversation is reopened there', () => {
        const reading = (id: string, time: number, total: number, last?: number): ScopedUsageEventRow => {
            const row = checkpoint(id, time, 0, null, 'same');
            return { ...row, agentId: 'codex', tokens: { ...createEmptyUsageTokens(), input: total, total },
                cost: { ...createEmptyUsageCost(), estimatedUsd: total / 100, costSource: 'pricing_estimate' },
                metadata: { usageAccounting: { historyComplete: true, ...(last === undefined ? {} : { lastRequest: { ...createEmptyUsageTokens(), input: last, total: last } }) } } };
        };
        const read = (rows: readonly ScopedUsageEventRow[]) => {
            const result = resolveScopedUsageContributions(rows);
            return [result.totalContributions.map(({ tokens, cost }) => [tokens.total, Number(cost.estimatedUsd?.toFixed(6))]), result.coverageReasons];
        };
        // The third reading repeats the first one, from which the conversation goes on; the sixth reopens it without saying so.
        expect(read([reading('a', 1, 100, 100), reading('b', 2, 500, 400), reading('c', 3, 100, 100), reading('d', 4, 120, 20),
            reading('e', 5, 150, 30), reading('f', 6, 110, 10)])).toEqual([[[100, 1], [400, 4], [20, 0.2], [30, 0.3], [10, 0.1]], []]);
        // A fork goes on with the total of the conversation it came from, so its first reading counts only the newest request.
        const forked = (row: ScopedUsageEventRow): ScopedUsageEventRow => ({ ...row, metadata: { usageAccounting: {
            ...(row.metadata as { usageAccounting: object }).usageAccounting, forked: true } } });
        expect(read([forked(reading('a', 1, 9_100, 100)), forked(reading('b', 2, 9_300, 200))])).toEqual([[[100, 1], [200, 2]], []]);
        // An earlier daemon doesn't send the newest request: its fall stays a new counter, also after a newer daemon's readings.
        expect(read([reading('a', 1, 500), reading('b', 2, 120)])).toEqual([[[500, 5], [120, 1.2]], ['counter_discontinuity']]);
        expect(read([reading('a', 1, 500, 500), reading('b', 2, 120, 20), reading('c', 3, 100), reading('d', 4, 130, 30)]))
            .toEqual([[[500, 5], [20, 0.2], [100, 1], [30, 0.3]], ['counter_discontinuity']]);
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
    ].flatMap(([name, reportsTotal]) => [undefined, false, true].map(outputIncludesReasoning =>
        [name, outputIncludesReasoning, reportsTotal])) as [string, boolean | undefined, boolean[]][],
    )('counts each turn once beside a running total when %s (output includes thinking: %s)', (_name, outputIncludesReasoning, reportsTotal) => {
        const runtime = (id: string, time: number, scope: string, tokens: Partial<ScopedUsageEventRow['tokens']>): ScopedUsageEventRow => ({
            ...checkpoint(id, time, 0, null, 'same'), source: scope === 'turn_delta' ? 'claude-assistant-usage' : 'claude-sdk-result',
            scope, isCumulative: scope !== 'turn_delta', turnId: scope === 'turn_delta' ? id : null,
            metadata: outputIncludesReasoning === undefined ? null
                : { usageAccounting: { inputIncludesCache: false, outputIncludesReasoning } },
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

    describe('recorded activity', () => {
        type Record = Readonly<{ tokens?: number | null; cost?: number; path?: 'native' | 'runtime' }>;
        const row = (id: string, time: number, scope: string, { tokens, cost, path }: Record): ScopedUsageEventRow => ({
            ...checkpoint(id, time, 0, null, 'same'), source: `claude-${scope}`, scope, isCumulative: scope !== 'turn_delta',
            turnId: scope === 'turn_delta' ? id : null,
            tokens: { ...createEmptyUsageTokens(), ...(tokens == null ? {} : { input: tokens, output: 0, cacheRead: 0, cacheWrite: 0, total: tokens }) },
            cost: { ...createEmptyUsageCost(), ...(cost === undefined ? {} : { reportedUsd: cost, costSource: 'provider_reported_api_equivalent' }) },
            metadata: path ? { usageAccounting: { path, status: 'available', historyComplete: true, nativeSessionKey: 'b'.repeat(64) } } : null,
        });
        const message = (record: Record) => ['turn_delta', record] as const;
        const total = (record: Record) => ['session_final', record] as const;

        it.each([
            ['turns whose result repeats them and adds their cost', [message({ tokens: 10 }), total({ tokens: 10, cost: 1 }), message({ tokens: 5 }), total({ tokens: 15, cost: 2 })], 2],
            ['several messages in one turn', [message({ tokens: 10 }), message({ tokens: 5 }), total({ tokens: 15, cost: 1 })], 2],
            ['a total with tokens that no message reported', [message({ tokens: 10 }), total({ tokens: 25, cost: 1 })], 2],
            ['a total without any message', [total({ tokens: 10 })], 1],
            ['turns that send only their result', [total({ tokens: 10, cost: 1 }), total({ tokens: 25, cost: 2 }), total({ tokens: 30, cost: 3 })], 3],
            ['a repeated total with later cost', [total({ tokens: 10, cost: 1 }), total({ tokens: 10, cost: 2 })], 1],
            ['known zeros, repeated', [message({ tokens: 0 }), total({ tokens: 0 })], 1],
            ['a source that measures nothing', [message({ tokens: null }), message({ tokens: null })], 2],
            ['a total after unmeasured messages', [message({ tokens: null }), total({ tokens: 10 })], 2],
            ['cost without tokens for counted messages', [message({ tokens: 10 }), total({ cost: 1 })], 1],
            ['cost without tokens or messages', [total({ cost: 1 })], 1],
            ['captured messages beside a live total', [message({ tokens: 10, path: 'native' }), total({ tokens: 10, cost: 1, path: 'runtime' })], 1],
        ] as const)('counts %s', (_name, records, expected) => {
            const rows = records.map(([scope, record], index) => row(`record-${index}`, index + 1, scope, record));
            const { totalContributions } = resolveScopedUsageContributions(rows);
            const days = buildUsageActivity(totalContributions, undefined)?.calendarDays ?? [];
            expect(days.reduce((sum, day) => sum + day.eventCount, 0)).toBe(expected);
        });
    });
});
