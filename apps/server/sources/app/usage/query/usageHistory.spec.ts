import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { joinedUsageContributions } from '@happier-dev/protocol/usage/usageJoinedContributions';
import { readUsageCoverageTotalBound, UsageAnalyticsQueryRequestSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { describe, expect, it } from 'vitest';
import { prepareUsageAnalyticsProjectionSteps, type UsageAnalyticsSnapshot } from '../usageQueryService';
import { bundledUsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceCatalog';
import { prepareUsageAnalyticsSummarySteps } from '@happier-dev/protocol/usage/usageSummary';
import type { UsageAnalyticsPopulation } from './projectUsageAnalyticsPopulation';
import type { ScopedUsageContribution } from './resolveScopedUsageContributions';
import { toScopedUsageEventRow } from './scopedUsageEventRow';
import { projectScopedUsageContribution } from './buildUsageResultProjection';
import { UsageHistory } from './usageHistory';

type Row = UsageAnalyticsSnapshot['rows'][number];
const minute = 60_000;
const noon = Date.UTC(2026, 10, 20, 12);

const reply = (id: string, atMs: number, over: Partial<Row> = {}): Row => ({
    id, sessionId: 'session', observedAt: new Date(atMs), createdAt: new Date(atMs), agentId: 'claude', backendMode: null, modelId: 'claude-opus-4-6',
    projectKey: null, workspaceId: null, machineId: 'machine', source: 'runtime', scope: 'turn_delta', isCumulative: false, turnId: `turn-${id}`, requestCount: 1,
    teamCredentialResourceId: null, teamCredentialActorAccountId: null, teamCredentialExternalApiKeyId: null,
    teamCredentialSourceCredentialId: null, brokerMachineId: null, credentialDeliveryMode: null,
    inputTokens: 1, outputTokens: 4, reasoningTokens: null, cacheReadTokens: null, cacheWriteTokens: null, totalTokens: 5,
    reportedCostUsd: null, estimatedCostUsd: 0.1, invoiceCostUsd: null, billingContext: null, costSource: 'pricing_estimate', currency: 'USD',
    costBreakdown: null, contextUsedTokens: null, contextWindowTokens: null,
    metadata: { usageAccounting: { path: 'runtime', status: 'available', asOfMs: atMs, nativeSessionKey: 'a'.repeat(64), inferenceId: id.padEnd(64, '0') } }, ...over,
});

type Read = { startMs?: number; endMs?: number; offsetMinutes?: number; single?: boolean; modelOrder?: boolean; reports?: UsageAnalyticsSnapshot['legacyReports'] };

function project(rows: readonly Row[], { startMs, endMs = noon + 24 * 60 * minute, offsetMinutes = 0, single = false, modelOrder = false, reports = [] }: Read): UsageAnalyticsPopulation {
    const query = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: startMs ?? noon - 24 * 60 * minute, endMs } });
    const history = new UsageHistory([{ query, timeZoneOffsetsMinutes: [offsetMinutes], single, modelOrder }]);
    history.addReports(reports);
    history.add(rows.map(row => toScopedUsageEventRow(row)));
    const steps = history.project(undefined, () => false);
    let next = steps.next();
    while (!next.done) next = steps.next();
    return next.value[0]!;
}
const read = (rows: readonly Row[], options: Read = {}) => [...project(rows, options).totalContributions];
const sources = (rows: readonly Row[], options: Read) => project(rows, options).coverageEvidence!.sources
    .map(({ source, eventCount }) => [source, eventCount]).sort();
const totals = (rows: readonly Pick<ScopedUsageContribution, 'tokens'>[]) => rows.map(row => row.tokens.total);

describe('the history of a period', () => {
    it('releases completed quarter joins as it reads ordered detail, preserving the totals and their order', () => {
        const query = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: noon, endMs: noon + 60 * minute } });
        const history = new UsageHistory([{ query, timeZoneOffsetsMinutes: [0, 7], single: true, paged: true, modelOrder: false }]);
        const rows = [13, 14, 8, 7, 17, 15, 25, 29, 24].map((at, index) =>
            reply(`quarter-${index}`, noon + at * minute, { turnId: null }));
        history.add(rows.map(toScopedUsageEventRow));
        let held = 0;
        const steps = history.project(undefined, () => {
            held = Math.max(held, history['folds'][0]!['join']['joined'].size);
            return false;
        });
        let next = steps.next();
        while (!next.done) next = steps.next();
        expect(next.value[0]?.detail?.length).toBe(rows.length);
        expect([...next.value[0]!.totalContributions].map(projectScopedUsageContribution).map(row => [row.observedAtMs, row.eventCount, row.tokens.total]))
            .toEqual([[7, 1, 5], [8, 3, 15], [15, 2, 10], [24, 3, 15]]
                .map(([at, count, tokens]) => [noon + at! * minute, count, tokens]));
        expect(held).toBe(1);
    });

    it('keeps joined replies, tariff gaps, and lower bounds through sliced query projection', () => {
        const dateRange = { startMs: noon, endMs: noon + 60 * minute };
        const query = UsageAnalyticsQueryRequestSchema.parse({ dateRange, includeSeries: true });
        const history = new UsageHistory([{ query, timeZoneOffsetsMinutes: [0], single: true, paged: true, modelOrder: false }]);
        const add = (...rows: Row[]) => history.add(rows.map(toScopedUsageEventRow));
        add(reply('a', noon + minute, { turnId: null }));
        add(reply('b', noon + 2 * minute, { turnId: null }),
            reply('c', noon + 16 * minute, { modelId: 'without-tariff', reasoningTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }));
        const folded = history.project(undefined, () => true);
        let admission = folded.next();
        while (!admission.done) admission = folded.next();
        const population = admission.value[0]!;
        const firstScan = [...population.totalContributions];
        const secondScan = [...population.totalContributions];
        expect(secondScan).toEqual(firstScan);
        expect(secondScan[0]).not.toBe(firstScan[0]);
        expect(firstScan[0]).toMatchObject({ observedAtMs: noon + minute, eventCount: 2 });
        const steps = prepareUsageAnalyticsProjectionSteps({ messageCountsBySession: undefined }, query,
            bundledUsageModelPriceCatalog, population, undefined, true);
        let projected = steps.next();
        while (!projected.done) projected = steps.next();
        const { value, pricingPartitions } = projected.value;
        const summary = prepareUsageAnalyticsSummarySteps(value, query, pricingPartitions, () => true);
        let facts = summary.next();
        while (!facts.done) facts = summary.next();

        expect(value.contributions?.map(row => [row.observedAtMs, row.eventCount, row.tokens.total]))
            .toEqual([[noon + minute, 2, 10], [noon + 16 * minute, 1, 5]]);
        expect(value.totals).toMatchObject({ eventCount: 3, tokens: { total: 15 } });
        expect(value.series?.map(bucket => bucket.tokens.total)).toEqual([15]);
        expect(value.costFacts).toContainEqual(expect.objectContaining({
            kind: 'unpriced', source: 'model_price_unknown', eventCount: 1, complete: false,
        }));
        expect(readUsageCoverageTotalBound(value.coverage, 'tokens')).toBe('at_least');
        expect(facts.value?.pricing?.totals?.groups.reduce((sum, group) => sum + group.contributionCount, 0)).toBe(3);
    });

    it.each([false, true])('preserves connected-account attribution in quarter summaries (paged: %s)', paged => {
        const query = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: noon, endMs: noon + 60 * minute } });
        const history = new UsageHistory([{ query, timeZoneOffsetsMinutes: [0], single: paged, paged, modelOrder: false }]);
        const connectedAccount = { service: { pluginId: 'acme.accounts', localId: 'native' }, accountId: 'account-a' };
        history.add(['a', 'b'].map((id, index) => {
            const row = reply(id, noon + index * minute);
            return toScopedUsageEventRow({ ...row, metadata: { ...row.metadata as Record<string, unknown>,
                usageAttribution: { v: 1, turnId: row.turnId, source: { kind: 'native', connectedAccount } },
            } });
        }));
        const steps = history.project(undefined, () => false);
        let next = steps.next();
        while (!next.done) next = steps.next();
        const { detail, totalContributions } = next.value[0]!;
        if (paged) {
            expect(detail?.length).toBe(2);
            expect([0, 1].map(index => projectScopedUsageContribution(detail!.read(index).row))).toMatchObject([
                { turnId: 'turn-a', connectedAccount }, { turnId: 'turn-b', connectedAccount },
            ]);
        }
        expect([...totalContributions].map(projectScopedUsageContribution)).toMatchObject([
            { connectedAccount, providerSource: 'native', providerAttribution: 'known', turnId: null,
                eventCount: 2, tokens: { total: 10 }, cost: { estimatedUsd: 0.2 } },
        ]);
    });

    it('releases captured rows after replaying every conversation, before publishing any population', () => {
        const query = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: noon, endMs: noon + minute } });
        const history = new UsageHistory([{ query, timeZoneOffsetsMinutes: [0], single: true, paged: true, modelOrder: false }]);
        history.add(Array.from({ length: 64 }, (_, index) => toScopedUsageEventRow(reply(`reply-${String(index).padStart(2, '0')}`, noon + index))));
        const steps = history.project(undefined, () => false);
        let next = steps.next();
        expect(next.done).toBe(false);
        expect(history['rows'].length).toBe(0);
        while (!next.done) next = steps.next();
        expect(next.value[0]?.detail?.length).toBe(64);
        expect([...next.value[0]!.totalContributions][0]?.eventCount).toBe(64);
    });

    it.each(['replies', 'reports'])('holds a long history of %s in a fraction of the memory of its rows', kind => {
        setFlagsFromString('--expose_gc');
        const collect = runInNewContext('gc') as () => void;
        const used = () => { collect(); const { heapUsed, external } = process.memoryUsage(); return heapUsed + external; };
        const count = 20_000;
        const query = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: noon, endMs: noon + 24 * 60 * minute } });
        const history = new UsageHistory([{ query, timeZoneOffsetsMinutes: [0], single: false, modelOrder: false }]);
        const before = used();
        for (let from = 0; from < count; from += 1_000) {
            const ids = Array.from({ length: 1_000 }, (_, index) => `${kind}-${String(from + index).padStart(20, '0')}`);
            if (kind === 'replies') history.add(ids.map((id, index) => toScopedUsageEventRow(reply(id, noon + from + index))));
            else history.addReports(ids.map((id, index) => ({ id, key: `key-${id}`, sessionId: 'session', createdAt: new Date(noon + from + index),
                updatedAt: new Date(noon + from + index), data: { tokens: { total: 5, input: from + index }, cost: { total: 0 } } })) as never);
        }
        const bytesPerRow = (used() - before) / count;
        expect(history.releasedSessionIds()).toBeDefined();
        // An unpacked row takes more than two thousand.
        expect(bytesPerRow).toBeLessThan(600);
    });

    it('preserves model identities and row order when model names outnumber a packed index', () => {
        const models = Array.from({ length: 4097 }, (_, index) => `fixture-model-${index}`);
        const rows = models.map((modelId, index) => reply(`r${String(index).padStart(5, '0')}`, noon + index, { modelId }));
        expect(Array.from(project(rows, { modelOrder: true }).modelOrder!, ({ modelId }) => modelId)).toEqual(models);
    });

    it('adds up the replies of a quarter of an hour and still knows how many, when and in which turns', () => {
        const [row, ...others] = read([reply('b', noon + 2 * minute), reply('a', noon + minute), reply('c', noon + 3 * minute, { turnId: null })]);
        expect(others).toEqual([]);
        expect(row).toMatchObject({ tokens: { total: 15 }, eventCount: 3, observedAt: new Date(noon + minute),
            [joinedUsageContributions]: { count: 3, lastAtMs: noon + 3 * minute, withoutTurn: true } });
        expect(row && joinedUsageContributions in row && row[joinedUsageContributions]!.turns.map(turn => turn.turnId).sort()).toEqual(['turn-a', 'turn-b']);
        expect(row!.cost.estimatedUsd).toBe(0.3);
    });

    it('leaves out what lies before a period that begins inside a quarter', () => {
        const rows = [reply('a', noon + 4 * minute), reply('b', noon + 6 * minute), reply('c', noon + 7 * minute)];
        expect(totals(read(rows, { startMs: noon + 5 * minute }))).toEqual([10]);
        expect(totals(read(rows, { endMs: noon + 5 * minute }))).toEqual([5]);
    });

    it('keeps the hours of a time zone apart that begin inside a quarter of UTC', () => {
        // At +0:37 the hour changes at 12:23.
        const rows = [reply('a', noon + 22 * minute), reply('b', noon + 24 * minute)];
        expect(totals(read(rows))).toEqual([10]);
        expect(totals(read(rows, { offsetMinutes: 37 }))).toEqual([5, 5]);
    });

    it('keeps an unknown amount, nothing and an amount apart', () => {
        const amounts = [null, 0, 5].map((totalTokens, index) => reply(`r${index}`, noon + index, { totalTokens, inputTokens: totalTokens, outputTokens: null }));
        expect(totals(read(amounts)).sort()).toEqual([0, 5, null]);
        const prices = [null, 0, 0.1].map((estimatedCostUsd, index) => reply(`r${index}`, noon + index, { estimatedCostUsd }));
        expect(read(prices).map(row => row.cost.estimatedUsd).sort()).toEqual([0, 0.1, null]);
    });

    it.each([
        { told: 5, reported: 9, counted: 9 },
        // The report came from an older version that had not seen everything.
        { told: 12, reported: 9, counted: 12 },
    ])('counts $counted for a record of $told and a released report of $reported in every order', ({ told, reported, counted }) => {
        const amount = (tokens: number) => ({ inputTokens: 0, outputTokens: tokens, totalTokens: tokens, turnId: null });
        const plain = (id: string) => reply(id, noon, { ...amount(told), metadata: {} });
        const report = (id: string) => reply(id, noon, { ...amount(reported), source: 'legacy_usage_report',
            metadata: { legacyKey: 'key', usageAccounting: { path: 'legacy', status: 'partial', asOfMs: noon, historyComplete: false } } });
        // The database gives rows of one instant in any order, and their numbers do not decide either.
        for (const rows of [[plain('a'), report('b')], [report('b'), plain('a')], [plain('b'), report('a')], [report('a'), plain('b')]]) {
            expect(read(rows).reduce((sum, row) => sum + (row.tokens.total ?? 0), 0)).toBe(counted);
        }
    });

    it('does not name records of a conversation that a reported Session joined after the period', () => {
        const thread = (id: string, atMs: number, sessionId: string) => reply(id, atMs, { sessionId,
            metadata: { usageAccounting: { path: 'runtime', status: 'available', asOfMs: atMs, nativeSessionKey: 'b'.repeat(64), inferenceId: id.padEnd(64, '0') } } });
        const rows = [thread('other', noon - 60 * minute, 'other'), thread('later', noon + 60 * minute, 'session')];
        const reports = [{ id: 'report', key: 'key', sessionId: 'session', data: { tokens: { total: 9 }, cost: { total: 0 } },
            createdAt: new Date(noon), updatedAt: new Date(noon) }];
        expect(sources(rows, { startMs: noon - minute, endMs: noon + minute, reports })).toEqual([['legacy_usage_report', 1]]);
        // Once the Session has joined it within the period, the whole conversation counts.
        expect(sources(rows, { startMs: noon - minute, endMs: noon + 61 * minute, reports })).toEqual([['legacy_usage_report', 1], ['runtime', 2]]);
    });
});
