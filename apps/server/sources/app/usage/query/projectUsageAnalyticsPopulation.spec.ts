import { describe, expect, it, vi } from 'vitest';
import { UsageAnalyticsQueryRequestSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import type { UsageAnalyticsSnapshot } from '../usageQueryService';
import * as population from './projectUsageAnalyticsPopulation';
import { toScopedUsageEvidenceRow } from './scopedUsageEventRow';

const usageRows = (length: number): UsageAnalyticsSnapshot['rows'] => Array.from({ length }, (_, index) => ({
    id: `event-${index}`, sessionId: 'session', observedAt: new Date(1_000 + index),
    createdAt: new Date(2_000 + index), agentId: 'codex', backendMode: null, modelId: 'model',
    projectKey: null, workspaceId: null, machineId: null, source: 'codex-app-server-token-usage',
    scope: 'turn_delta', isCumulative: false, turnId: `turn-${index}`, requestCount: 1,
    teamCredentialResourceId: null, teamCredentialActorAccountId: null, teamCredentialExternalApiKeyId: null,
    teamCredentialSourceCredentialId: null, brokerMachineId: null, credentialDeliveryMode: null,
    inputTokens: 1, outputTokens: 0, reasoningTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 1,
    reportedCostUsd: null, estimatedCostUsd: null, invoiceCostUsd: null, billingContext: null,
    costSource: null, currency: 'USD', costBreakdown: null, contextUsedTokens: null, contextWindowTokens: null,
}));

/** Map and Set calls stand for work, because a clock gives another answer on a busy computer. */
function countCollectionCalls() {
    let calls = 0;
    const restores = [Map.prototype, Set.prototype].flatMap(prototype => ['get', 'set', 'add', 'has'].flatMap(name => {
        const original: unknown = Reflect.get(prototype, name);
        if (typeof original !== 'function') return [];
        Reflect.set(prototype, name, function (this: unknown, ...args: unknown[]) {
            calls++;
            return Reflect.apply(original, this, args);
        });
        return [() => Reflect.set(prototype, name, original)];
    }));
    return { calls: () => calls, restore: () => { for (const restore of restores) restore(); } };
}

describe('unfiltered Usage accounting', () => {
    it('hands the Home back while it reads a long history', () => {
        const records = 1_000;
        const rows = usageRows(records).map((row, index) => ({ ...row, sessionId: `session-${index >> 2}` }));
        const steps = population.projectUsageAnalyticsPopulationSteps({ rows, legacyReports: [],
            priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined },
        UsageAnalyticsQueryRequestSchema.parse({}), () => true);
        const work = countCollectionCalls();
        let longestTurn = 0;
        try {
            for (let done = false; !done;) {
                const before = work.calls();
                done = steps.next().done === true;
                longestTurn = Math.max(longestTurn, work.calls() - before);
            }
        } finally { work.restore(); }
        // Between two turns of the Home, the read goes over the records once at most.
        // A pass that no longer hands back joins the one beside it and makes two.
        expect(longestTurn / records).toBeLessThan(1.5);
    });

    it('looks up each replay subject for folding without revisiting membership for coverage', () => {
        const rows = usageRows(64);
        const query = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 1_000, endMs: 3_000 } });
        const captured = population.prepareUsageAnalyticsSnapshot({ rows, legacyReports: [],
            priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined }, query);
        const reads = vi.spyOn(captured.replayContext!.subjects, 'get');
        const result = population.projectUsageAnalyticsPopulation(captured, query);
        expect(result.totalContributions.map(row => row.id)).toEqual(rows.map(row => row.id));
        expect(result.evidenceRows.map(row => row.id)).toEqual(rows.map(row => row.id));
        expect(reads).toHaveBeenCalledTimes(rows.length);
    });
});

describe('Usage legacy report bridge facts', () => {
    it('synthesizes the same retained reports from complete bridges while only changed source rows are hydrated', () => {
        const bridges = [
            { source: 'legacy_usage_report', sessionId: 'session', metadata: JSON.stringify({ legacyKey: 'bridged' }) },
            { source: 'runtime', sessionId: 'session', metadata: { legacyKey: 'retained' } },
            { source: 'legacy_usage_report', sessionId: null, metadata: { legacyKey: 'other' } },
            { source: 'legacy_usage_report', sessionId: 'session', metadata: '{malformed' },
        ];
        const report = (id: string, key: string, total: number, sessionId: string | null = 'session') => ({
            id, sessionId, key, data: { tokens: { total }, cost: { total: total / 100 } },
            createdAt: new Date(100), updatedAt: new Date(200),
        });
        const reports: UsageAnalyticsSnapshot['legacyReports'] = [report('bridged', 'bridged', 10),
            report('retained', 'retained', 20), report('duplicate', 'retained', 30),
            { ...report('invalid', 'invalid', 40), data: null }, report('unlinked', 'unlinked', 50, null)];
        const bridgeFacts = population.toUsageLegacyBridgeFacts(bridges);
        expect(bridgeFacts).toEqual([{ sessionId: 'session', key: 'bridged' },
            { sessionId: null, key: 'other' }, { sessionId: 'session', key: null }]);
        const complete = population.normalizeUsageAnalyticsEvidenceRows(bridges, reports).slice(bridges.length);
        expect(population.resolveUsageLegacyReportRows(reports, bridgeFacts).map(toScopedUsageEvidenceRow))
            .toEqual(complete);
        expect(complete.map(row => 'id' in row ? row.id : undefined)).toEqual(['legacy-report:retained', 'legacy-report:unlinked']);
    });
});
