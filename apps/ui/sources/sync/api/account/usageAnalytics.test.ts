import { describe, expect, it, vi } from 'vitest';
import {
    buildUsageAgentTrends,
    buildUsageAnalyticsSummaryViewModel,
    buildUsageAnalyticsViewModel,
    buildUsageComposition,
    buildUsageCostPerMtok,
    buildUsageEfficiency,
    buildUsageHourRhythm,
    buildUsageLeaderTrend,
    buildUsageModelMix,
    buildUsagePivotView,
    buildUsagePunchCard,
    buildUsageTrendDelta,
    buildUsageWeeksBreakdown,
    resolveSessionsUsed,
    resolveDisplayCost,
    selectUsageBreakdownRows,
    USAGE_MODEL_MIX_OTHER_KEY,
    type UsageAnalyticsTimelineBucket,
    type UsageBreakdownRow,
    type UsageBreakdownSections,
    type UsageFilterState,
    type UsageLeaderTrends,
    type UsageTrendPoint,
} from './usageAnalytics';
import type { UsageDataPoint } from './apiUsage';
import { UsageAnalyticsQueryResponseSchema, type UsageAnalyticsQueryResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { addUsageMeasuredTokens } from '@happier-dev/protocol/usage/usageAggregation';
import { projectUsagePageCost } from '@happier-dev/protocol/usage/usageCostFacts';

const baseState: UsageFilterState = {
    period: '7days',
    metric: 'tokens',
    focus: null,
    costMode: 'auto',
};

it('uses the selected API price population when the vendor observation has the same amount', () => {
    const tokens = { input: 100, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 100 };
    const fact = { kind: 'api_equivalent', currency: 'USD', amountUsd: 1, eventCount: 1, asOfMs: 1, complete: true, tokens };
    const response = UsageAnalyticsQueryResponseSchema.parse({ v: 1,
        totals: { tokens, eventCount: 1, cost: { reportedUsd: 1, estimatedUsd: null, currency: 'USD',
            costSource: 'provider_reported_api_equivalent', apiEquivalentUsd: 1, pricingSource: 'catalog' } },
        costFacts: [{ ...fact, source: 'provider_reported_api_equivalent' },
            { ...fact, source: 'catalog', tokens: { ...tokens, input: 200, total: 200 } }],
    });
    expect(buildUsageCostPerMtok(projectUsagePageCost(response, 'api_equivalent'))).toBe(5_000);
    expect(buildUsageCostPerMtok(projectUsagePageCost(response, 'auto'))).toBe(10_000);
});

describe('exact model-mix amounts', () => {
    it('retains original per-series bucket amounts rather than reconstructing them from shares', () => {
        const mix = buildUsageModelMix([0, 1].map((index) => ({ bucketStartMs: index, bucketEndMs: index + 1,
            leaders: [
                { key: 'a', label: 'A', totalTokens: 15, totalCost: 0, eventCount: 1 },
                { key: 'b', label: 'B', totalTokens: 7, totalCost: 0, eventCount: 1 },
            ],
        })));
        expect(mix.buckets[0]!.tokens).toEqual([15, 7]);
        expect(mix.buckets[0]!.shares[0]! * mix.buckets[0]!.total!).not.toBe(15);
    });
});

describe('buildUsageAnalyticsViewModel', () => {
    it('retains mixed reported totals and measured floors through summary, trends and breakdowns', () => {
        // Option B keeps the reported total raw while carrying the mixed population's measured amount.
        const tokens = addUsageMeasuredTokens(
            { input: 10, output: 4, reasoning: null, cacheRead: null, cacheWrite: null, total: 2000 },
            { input: 1710, output: 3, reasoning: null, cacheRead: null, cacheWrite: null, total: null },
        );
        const cost = { reportedUsd: null, estimatedUsd: null, currency: 'USD' };
        const nowMs = Date.now();
        const response = UsageAnalyticsQueryResponseSchema.parse({ v: 1, totals: { eventCount: 2, tokens, cost },
            series: [
                { bucketStartMs: nowMs - 172_800_000, bucketEndMs: nowMs - 86_400_000, eventCount: 1,
                    tokens: { ...tokens, measured: undefined }, cost },
                { bucketStartMs: nowMs - 86_400_000, bucketEndMs: nowMs, eventCount: 2, tokens, cost },
            ],
            breakdowns: { model: [{ key: 'mixed-model', eventCount: 2, tokens, cost }] },
            engineTimeline: [{ bucketStartMs: 0, bucketEndMs: nowMs,
                leaders: [{ key: 'opencode', eventCount: 2, tokens, cost }] }],
        });
        const summary = buildUsageAnalyticsSummaryViewModel(response);
        expect.soft(summary.totalTokens).toBe(3713);
        expect.soft(summary.weekTokens).toBe(5713);
        expect.soft(summary.topModel?.totalTokens).toBe(3713);
        const view = buildUsageAnalyticsViewModel(response, baseState);
        expect.soft(view.hero).toMatchObject({ totalTokens: 3713, totalTokensFromParts: true });
        expect.soft(view.overview.totalTokens).toBe(3713);
        expect.soft(view.overview.tokenBreakdown.total).toBe(3713);
        expect.soft(view.trend.map(point => [point.tokens, point.tokensFromParts])).toEqual([[2000, false], [3713, true]]);
        expect.soft(view.heroTrend.delta).toEqual({ deltaPct: null, direction: 'flat' });
        expect.soft(view.breakdowns.models[0]?.totalTokens).toBe(3713);
        expect.soft(view.breakdowns.buckets.find(row => row.key === 'total')?.totalTokens).toBe(3713);
        expect.soft(view.agentMix.keys.map(key => key.totalTokens)).toEqual([3713]);
        expect(response.totals.tokens.total).toBe(2000);
    });

    it('uses measured parts throughout the summary without comparing them against prior reported totals', () => {
        const nowMs = Date.now();
        const parts = { input: 1710, output: 3, reasoning: null, cacheRead: null, cacheWrite: null, total: null };
        const cost = { reportedUsd: null, estimatedUsd: null, currency: 'USD' };
        const response = UsageAnalyticsQueryResponseSchema.parse({ v: 1,
            totals: { eventCount: 2, tokens: parts, cost },
            series: [
                { bucketStartMs: nowMs - 172_800_000, bucketEndMs: nowMs - 86_400_000, eventCount: 1, tokens: { ...parts, total: 2000 }, cost },
                { bucketStartMs: nowMs - 86_400_000, bucketEndMs: nowMs, eventCount: 1, tokens: parts, cost },
            ],
            leaders: { engines: [{ key: 'opencode', eventCount: 2 }] },
            breakdowns: { backendMode: [{ key: 'opencode', eventCount: 2, tokens: parts, cost }] },
        });
        const summary = buildUsageAnalyticsSummaryViewModel(response);
        expect.soft(summary.totalTokens).toBe(1713);
        expect.soft(summary.weekTokens).toBe(3713);
        expect.soft(summary.recentActivity.map(point => point.tokens)).toEqual([2000, 1713]);
        expect.soft(summary.topEngine?.totalTokens).toBe(1713);
        const view = buildUsageAnalyticsViewModel(response, baseState);
        expect(view.heroTrend.sparkline).toEqual([2000, 1713]);
        expect(view.heroTrend.delta).toEqual({ deltaPct: null, direction: 'flat' });
        const reported = buildUsageAnalyticsViewModel({ ...response,
            series: response.series!.map(bucket => ({ ...bucket, tokens: { ...bucket.tokens, total: 2000 } })),
        }, baseState);
        expect(reported.heroTrend.delta.deltaPct).toBe(0);
    });

    it('preserves unknown measurements and does not invent cache ratios or category totals', () => {
        const response: UsageAnalyticsQueryResponse = { v: 1,
            totals: { eventCount: 1,
                tokens: { input: null, output: null, reasoning: null, cacheRead: null, cacheWrite: null, total: null },
                cost: { reportedUsd: null, estimatedUsd: null, currency: 'USD' } },
        };
        const view = buildUsageAnalyticsViewModel(response, baseState);
        expect(view.hero.totalTokens).toBeNull();
        expect(view.overview.tokenBreakdown.input).toBeNull();
        expect(view.composition.total).toBeNull();
        expect(view.composition.segments.every(segment => segment.tokens === null)).toBe(true);
        expect(view.efficiency).toMatchObject({ inputTokens: null, cachedReadTokens: null, cacheHitRatePct: null, costPerMtokUsd: null });
        expect(view.costPresentation.effectiveUsd).toBeNull();
    });

    it('measures tokens from the reported parts when no agent reported a total, in the hero, the series and the agent mix (USAGE-ACCEPT #13)', () => {
        const parts = { input: 6900, output: 16, reasoning: null, cacheRead: 0, cacheWrite: 0, total: null };
        const cost = { reportedUsd: null, estimatedUsd: null, currency: 'USD' };
        const response: UsageAnalyticsQueryResponse = UsageAnalyticsQueryResponseSchema.parse({ v: 1,
            totals: { eventCount: 2, tokens: parts, cost },
            series: [{ bucketStartMs: 0, bucketEndMs: 86_400_000, eventCount: 2, tokens: parts, cost }],
            breakdowns: { model: [{ key: 'parts-model', eventCount: 2, tokens: parts, cost }] },
            engineTimeline: [{ bucketStartMs: 0, bucketEndMs: 86_400_000, leaders: [{ key: 'opencode', eventCount: 2, tokens: parts, cost }] }],
        });
        const view = buildUsageAnalyticsViewModel(response, baseState);
        expect(view.hero).toMatchObject({ totalTokens: 6916, totalTokensFromParts: true });
        expect(view.breakdowns.models[0]?.totalTokens).toBe(6916);
        expect(view.breakdowns.buckets.find(row => row.key === 'total')?.totalTokens).toBe(6916);
        expect(view.trend.map(point => point.tokens)).toEqual([6916]);
        expect(view.agentMix.keys.map(key => key.totalTokens)).toEqual([6916]);
        expect(view.agentMix.buckets.map(bucket => bucket.tokens)).toEqual([[6916]]);
        // A reported total stays the figure, and nothing unknown becomes measured.
        const reported = buildUsageAnalyticsViewModel({ ...response, totals: { ...response.totals, tokens: { ...parts, total: 9000 } } }, baseState);
        expect(reported.hero).toMatchObject({ totalTokens: 9000, totalTokensFromParts: false });
    });
    it('retains known weekly amounts beside unknown observations and keeps unknown-only weeks unknown', () => {
        const start = Date.parse('2026-11-02T00:00:00Z') / 1000;
        const rows = buildUsageWeeksBreakdown([
            { timestamp: start, tokens: null, cost: null, reportCount: 1 },
            { timestamp: start + 86400, tokens: 25, cost: 0, reportCount: 1 },
            { timestamp: start + 7 * 86400, tokens: null, cost: null, reportCount: 1 },
            { timestamp: start + 8 * 86400, tokens: null, cost: null, reportCount: 1 },
        ]);
        expect(rows.map(row => ({ tokens: row.totalTokens, cost: row.totalCost, count: row.reportCount })))
            .toEqual([{ tokens: null, cost: null, count: 2 }, { tokens: 25, cost: 0, count: 2 }]);
    });

    it('retains the measured part of legacy money beside an unpriced observation', () => {
        const view = buildUsageAnalyticsViewModel([
            { timestamp: 1_700_000_000, tokens: { total: 10 }, cost: { total: 1 }, reportCount: 1 },
            { timestamp: 1_700_000_001, tokens: {}, cost: {}, reportCount: 1 },
        ], baseState);
        expect(view.hero.totalTokens).toBe(10);
        expect(view.hero.effectiveUsd).toBe(1);
    });

    it('derives only requested sections from an admitted response and reuses them on later reads', () => {
        const tokens = { input: 10, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 10 };
        const cost = { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' };
        const admitted = UsageAnalyticsQueryResponseSchema.parse({ v: 1,
            totals: { eventCount: 1, tokens, cost },
            series: [{ bucketStartMs: 1_700_000_000_000, bucketEndMs: 1_700_086_400_000, eventCount: 1, tokens, cost }],
            modelTimeline: [{ bucketStartMs: 1_700_000_000_000, bucketEndMs: 1_700_086_400_000,
                leaders: [{ key: 'model-a', label: 'Model A', eventCount: 1, tokens, cost }] }],
        });
        let timelineReads = 0;
        const source: UsageAnalyticsQueryResponse = {
            ...admitted,
            get modelTimeline() {
                timelineReads += 1;
                return admitted.modelTimeline;
            },
        };
        const view = buildUsageAnalyticsViewModel(source, baseState);
        expect(timelineReads).toBe(0);
        // A daily/breakdown body needs the series, not any model timeline projection.
        void view.trend;
        void view.breakdowns;
        expect(timelineReads).toBe(0);
        expect(view.modelMix.buckets).toHaveLength(1);
        expect(timelineReads).toBe(1);
        expect(view.modelMix).toBe(view.modelMix);
        expect(view.modelTimeline).toBe(view.modelTimeline);
        expect(timelineReads).toBe(1);
    });

    it.each([
        { bucketStarts: ['2026-07-06T01:00:00Z', '2026-07-06T02:00:00Z'], dates: ['2026-07-06'], expected: 1 },
        { bucketStarts: ['2026-06-01T00:00:00Z', '2026-07-01T00:00:00Z'], dates: ['2026-07-04', '2026-07-05', '2026-07-06'], expected: 3 },
    ])('uses calendar days rather than series buckets for current streak and active days ($expected days)', ({ bucketStarts, dates, expected }) => {
        const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-07-06T12:00:00Z'));
        try {
            const tokens = { input: 10, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 10 };
            const cost = { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' };
            const response = UsageAnalyticsQueryResponseSchema.parse({ v: 1, totals: { eventCount: 2, tokens, cost },
                series: bucketStarts.map(start => ({ bucketStartMs: Date.parse(start),
                    bucketEndMs: Date.parse(start) + 3_600_000, eventCount: 1, tokens, cost })),
                activity: { calendarDays: dates.map(date => ({ date, eventCount: 1 })) } });
            expect(buildUsageAnalyticsViewModel(response, baseState, 120).insights)
                .toMatchObject({ activeDays: expected, currentStreakDays: expected, longestStreakDays: expected });
            expect(buildUsageAnalyticsSummaryViewModel(response, 120))
                .toMatchObject({ activeDays: expected, currentStreakDays: expected });
            expect(buildUsageAnalyticsViewModel(response, baseState, 120).overview.activeDays).toBe(expected);
        } finally {
            clock.mockRestore();
        }
    });

    it('keeps day summaries unavailable when modern accounting supplies no daily evidence', () => {
        const tokens = { input: 10, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 10 };
        const response = UsageAnalyticsQueryResponseSchema.parse({ v: 1,
            totals: { eventCount: 1, tokens, cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' } },
            series: [{ bucketStartMs: 1_700_000_000_000, bucketEndMs: 1_702_000_000_000,
                eventCount: 1, tokens, cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' } }] });
        const view = buildUsageAnalyticsViewModel(response, baseState);
        expect(view.insights).toMatchObject({ activeDays: null, currentStreakDays: null, longestStreakDays: null });
        expect(view.overview.activeDays).toBeNull();
        expect(buildUsageAnalyticsSummaryViewModel(response)).toMatchObject({ activeDays: null, currentStreakDays: null });
    });

    it('groups legacy hourly reports on the captured fixed-offset calendar rather than UTC report rows', () => {
        const usage: UsageDataPoint[] = [
            { timestamp: Date.parse('2026-07-01T22:00:00Z') / 1000, tokens: { total: 10 }, cost: { total: 1 }, reportCount: 2 },
            { timestamp: Date.parse('2026-07-02T00:00:00Z') / 1000, tokens: { total: 20 }, cost: { total: 2 }, reportCount: 3 },
        ];
        const result = buildUsageAnalyticsViewModel(usage, { ...baseState, period: 'today' }, 120);
        expect(result.activity.calendarDays).toEqual([{ date: '2026-07-02', eventCount: 5 }]);
        expect(result.activity.weekdayHourBuckets).toEqual([]);
        expect(result.overview.activeDays).toBe(1);
        expect(result.insights.activeDays).toBe(1);
    });

    it('derives legacy streaks from distinct observed calendar days and preserves gaps in the summary', () => {
        const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-07-06T12:00:00Z'));
        try {
            const usage: UsageDataPoint[] = ['2026-07-02T23:00:00Z', '2026-07-04T22:15:00Z', '2026-07-05T22:15:00Z', '2026-07-06T08:00:00Z']
                .map(instant => ({ timestamp: Date.parse(instant) / 1000, tokens: { total: 10 }, cost: { total: 1 }, reportCount: 1 }));
            const result = buildUsageAnalyticsViewModel(usage, baseState, 120);
            expect(result.insights).toMatchObject({ activeDays: 3, longestStreakDays: 2, currentStreakDays: 2 });
            const summary = buildUsageAnalyticsSummaryViewModel(usage, 120);
            expect(summary).toMatchObject({ activeDays: 3, currentStreakDays: 2, totalTokens: 40 });
            expect(summary.recentActivity).toHaveLength(3);
        } finally {
            clock.mockRestore();
        }
    });
    it('leaves legacy additive categories unknown without erasing known raw cache counts', () => {
        const result = buildUsageAnalyticsViewModel([{ timestamp: 1_700_000_000,
            tokens: { input: 100, output: 20, cache_read: 30, reasoning: 5, total: 120 },
            cost: { total: 1 }, reportCount: 1 }], baseState);
        expect(result.overview.totalTokens).toBe(120);
        expect(result.cacheSavings?.cachedReadTokens).toBe(30);
        expect(result.composition.total).toBeNull();
    });
    it('does not synthesize a price from a population without one cost basis', () => {
        expect(resolveDisplayCost({ reportedUsd: 2, estimatedUsd: 3, costSource: 'none', currency: 'USD' })).toBeNull();
    });
    it('distinguishes missing legacy prices from explicitly observed zero prices', () => {
        const point: UsageDataPoint = { timestamp: 1_700_000_000, tokens: { total: 120 }, cost: {}, reportCount: 1 };
        expect(buildUsageAnalyticsViewModel([point], baseState).costPresentation?.source).toBe('none');
        expect(buildUsageAnalyticsViewModel([{ ...point, cost: { total: 0 } }], baseState).costPresentation?.source).toBe('legacy_total_synthesized');
    });
    it('keeps an unknown aggregate unknown when disjoint category measurements are available', () => {
        const source = UsageAnalyticsQueryResponseSchema.parse({ v: 1, totals: { eventCount: 1,
            tokens: { input: null, output: null, reasoning: null, cacheRead: null, cacheWrite: null, total: null },
            cost: { reportedUsd: 1, estimatedUsd: null, currency: 'USD' } },
            tokenCategories: { input: 70, output: 15, cacheRead: 30, cacheWrite: 0, reasoning: 5, total: 120 } });
        const view = buildUsageAnalyticsViewModel(source, baseState);
        expect(view.hero.totalTokens).toBeNull();
        expect(view.overview.totalTokens).toBeNull();
        expect(view.efficiency.costPerMtokUsd).toBeNull();
        expect(view.composition.total).toBe(120);
    });
    it('uses server disjoint categories without re-adding cached input or reasoning', () => {
        const source: UsageAnalyticsQueryResponse = { v: 1, totals: { eventCount: 1,
            tokens: { input: 100, output: 20, cacheRead: 30, cacheWrite: 0, reasoning: 5, total: 120 },
            cost: { reportedUsd: 0, estimatedUsd: 0, costSource: 'none', currency: 'USD' } },
            tokenCategories: { input: 70, output: 15, cacheRead: 30, cacheWrite: 0, reasoning: 5, total: 120 } };
        const result = buildUsageAnalyticsViewModel(source, baseState);
        expect(result.overview.totalTokens).toBe(120);
        expect(result.composition.total).toBe(120);
        expect(result.composition.segments.find((segment) => segment.key === 'input')?.tokens).toBe(70);
        const { tokenCategories: _known, ...unknown } = source;
        expect(buildUsageAnalyticsViewModel(unknown, baseState).composition.total).toBeNull();
        expect(buildUsageAnalyticsViewModel(unknown, baseState).overview.totalTokens).toBe(120);
    });
    it('aggregates explicit totals and groups drilldowns by provider, model, session, project, and workspace', () => {
        const usage: UsageDataPoint[] = [
            {
                timestamp: 1_700_000_000,
                tokens: { total: 100, input: 80, output: 20 },
                cost: { total: 1.5, input: 1.0, output: 0.5 },
                reportCount: 1,
                providerId: 'anthropic',
                modelId: 'claude-3.7-sonnet',
                sessionId: 'session-a',
                projectKey: 'project-a',
                workspaceKey: 'workspace-a',
            },
            {
                timestamp: 1_700_086_400,
                tokens: { total: 50, input: 30, output: 20 },
                cost: { total: 0.4, input: 0.25, output: 0.15 },
                reportCount: 2,
                providerId: 'anthropic',
                modelId: 'claude-3.7-sonnet',
                sessionId: 'session-b',
                projectKey: 'project-b',
                workspaceKey: 'workspace-a',
            },
            {
                timestamp: 1_700_172_800,
                tokens: { input: 10, output: 5 },
                cost: { input: 0.05, output: 0.10 },
                reportCount: 1,
                providerId: 'openai',
                modelId: 'gpt-5',
                sessionId: 'session-c',
                projectKey: 'project-a',
                workspaceKey: 'workspace-a',
            },
        ];

        const viewModel = buildUsageAnalyticsViewModel(usage, baseState);

        expect(viewModel.overview.totalTokens).toBe(150);
        expect(viewModel.overview.totalCost).toBeCloseTo(2.05);
        expect(viewModel.overview.reportCount).toBe(4);
        expect(viewModel.overview.activeDays).toBe(3);
        expect(viewModel.breakdowns.models.map((row) => row.key)).toEqual(['claude-3.7-sonnet', 'gpt-5']);
        expect(viewModel.breakdowns.models[0]).toMatchObject({
            totalTokens: 150,
            totalCost: 1.9,
            reportCount: 3,
        });
        expect(viewModel.breakdowns.agents.map((row) => row.key)).toEqual(['anthropic', 'openai']);
        expect(viewModel.breakdowns.sessions.map((row) => row.key)).toEqual(['session-a', 'session-b', 'session-c']);
        expect(viewModel.breakdowns.projects.map((row) => row.key)).toEqual(['project-a', 'project-b']);
        expect(viewModel.breakdowns.workspaces.map((row) => row.key)).toEqual(['workspace-a']);
        expect(viewModel.breakdowns.buckets.some((row) => row.key === 'input')).toBe(true);
        expect(viewModel.breakdowns.buckets.some((row) => row.key === 'output')).toBe(true);
    });

    it('filters all derived analytics to the selected drilldown focus', () => {
        const usage: UsageDataPoint[] = [
            {
                timestamp: 1_700_000_000,
                tokens: { total: 100, input: 80, output: 20 },
                cost: { total: 1.5, input: 1.0, output: 0.5 },
                reportCount: 1,
                providerId: 'anthropic',
                modelId: 'claude-3.7-sonnet',
                sessionId: 'session-a',
                projectKey: 'project-a',
                workspaceKey: 'workspace-a',
            },
            {
                timestamp: 1_700_086_400,
                tokens: { total: 50, input: 30, output: 20 },
                cost: { total: 0.4, input: 0.25, output: 0.15 },
                reportCount: 2,
                providerId: 'anthropic',
                modelId: 'claude-3.7-sonnet',
                sessionId: 'session-b',
                projectKey: 'project-b',
                workspaceKey: 'workspace-a',
            },
        ];

        const viewModel = buildUsageAnalyticsViewModel(usage, {
            ...baseState,
            focus: {
                dimension: 'project',
                key: 'project-b',
                label: 'Project B',
            },
        });

        expect(viewModel.overview.totalTokens).toBe(50);
        expect(viewModel.overview.totalCost).toBeCloseTo(0.4);
        expect(viewModel.overview.reportCount).toBe(2);
        expect(viewModel.breakdowns.projects.map((row) => row.key)).toEqual(['project-b']);
        expect(viewModel.breakdowns.models.map((row) => row.key)).toEqual(['claude-3.7-sonnet']);
        expect(viewModel.trend).toHaveLength(1);
    });

    it('maps v2 analytics responses into summary, insights, activity, and leaders sections', () => {
        const response: UsageAnalyticsQueryResponse = {
            v: 1,
            totals: {
                eventCount: 3,
                tokens: { input: 90, output: 30, reasoning: 10, cacheRead: 5, cacheWrite: 0, total: 135 },
                cost: { reportedUsd: 12, estimatedUsd: 8, currency: 'USD', costSource: 'provider_reported', billingContext: 'api_usage' },
            },
            series: [
                {
                    bucketStartMs: 1_700_000_000_000,
                    bucketEndMs: 1_700_086_400_000,
                    eventCount: 1,
                    tokens: { input: 50, output: 10, reasoning: 5, cacheRead: 0, cacheWrite: 0, total: 65 },
                    cost: { reportedUsd: 6, estimatedUsd: 4, currency: 'USD', costSource: 'provider_reported', billingContext: 'api_usage' },
                },
                {
                    bucketStartMs: 1_700_086_400_000,
                    bucketEndMs: 1_700_172_800_000,
                    eventCount: 2,
                    tokens: { input: 40, output: 20, reasoning: 5, cacheRead: 5, cacheWrite: 0, total: 70 },
                    cost: { reportedUsd: 6, estimatedUsd: 4, currency: 'USD', costSource: 'provider_reported', billingContext: 'api_usage' },
                },
            ],
            breakdowns: {
                agent: [{ key: 'anthropic', label: 'Anthropic', eventCount: 3, tokens: { input: 90, output: 30, reasoning: 10, cacheRead: 5, cacheWrite: 0, total: 135 }, cost: { reportedUsd: 12, estimatedUsd: 8, currency: 'USD' } }],
                model: [{ key: 'claude-3.7-sonnet', label: 'Claude 3.7 Sonnet', eventCount: 2, tokens: { input: 80, output: 30, reasoning: 10, cacheRead: 5, cacheWrite: 0, total: 125 }, cost: { reportedUsd: 11, estimatedUsd: 7, currency: 'USD' } }],
                session: [{ key: 'session-a', label: 'Session A', eventCount: 2, tokens: { input: 40, output: 20, reasoning: 5, cacheRead: 0, cacheWrite: 0, total: 65 }, cost: { reportedUsd: 6, estimatedUsd: 4, currency: 'USD' } }],
                project: [{ key: 'project-a', label: 'Project A', eventCount: 2, tokens: { input: 40, output: 20, reasoning: 5, cacheRead: 0, cacheWrite: 0, total: 65 }, cost: { reportedUsd: 6, estimatedUsd: 4, currency: 'USD' } }],
                workspace: [{ key: 'workspace-a', label: 'Workspace A', eventCount: 3, tokens: { input: 90, output: 30, reasoning: 10, cacheRead: 5, cacheWrite: 0, total: 135 }, cost: { reportedUsd: 12, estimatedUsd: 8, currency: 'USD' } }],
                backendMode: [{ key: 'google:gemini/remote', label: 'google:gemini/remote', eventCount: 3, tokens: { input: 90, output: 30, reasoning: 10, cacheRead: 5, cacheWrite: 0, total: 135 }, cost: { reportedUsd: 12, estimatedUsd: 8, currency: 'USD' } }],
                source: [{ key: 'claude_sdk', label: 'claude_sdk', eventCount: 3, tokens: { input: 90, output: 30, reasoning: 10, cacheRead: 5, cacheWrite: 0, total: 135 }, cost: { reportedUsd: 12, estimatedUsd: 8, currency: 'USD' } }],
            },
            insights: {
                activeDays: 2,
                longestStreakDays: 2,
                sessionsUsed: 2,
                messagesUsed: 12,
                modelsTried: 2,
                cacheSavingsUsd: 1.25,
                favoriteModel: { key: 'claude-3.7-sonnet', label: 'Claude 3.7 Sonnet' },
                favoriteModelChangeCount: 3,
                busiestMonth: { key: '2024-04', label: 'Apr 2024' },
                busiestDay: { key: '2024-04-25', label: 'Thu' },
                busiestHour: { key: '13', label: '1 PM' },
            },
            activity: {
                calendarDays: [
                    { date: '2024-04-24', eventCount: 1 },
                    { date: '2024-04-25', eventCount: 2 },
                ],
                weekdayHourBuckets: [
                    { weekday: 4, hour: 13, eventCount: 2 },
                    { weekday: 5, hour: 14, eventCount: 1 },
                ],
            },
            leaders: {
                agents: [{ key: 'anthropic', label: 'Anthropic', eventCount: 3 }],
                models: [{ key: 'claude-3.7-sonnet', label: 'Claude 3.7 Sonnet', eventCount: 2 }],
                sessions: [{ key: 'session-a', label: 'Session A', eventCount: 2 }],
                projects: [{ key: 'project-a', label: 'Project A', eventCount: 2 }],
                workspaces: [{ key: 'workspace-a', label: 'Workspace A', eventCount: 3 }],
                engines: [{ key: 'google:gemini/remote', label: 'google:gemini/remote', eventCount: 3 }],
            },
            modelTimeline: [
                {
                    bucketStartMs: 1_700_000_000_000,
                    bucketEndMs: 1_700_086_400_000,
                    leaders: [
                        {
                            key: 'claude-3.7-sonnet',
                            label: 'Claude 3.7 Sonnet',
                            eventCount: 2,
                            tokens: { input: 80, output: 30, reasoning: 10, cacheRead: 5, cacheWrite: 0, total: 125 },
                            cost: { reportedUsd: 11, estimatedUsd: 7, currency: 'USD' },
                        },
                    ],
                },
            ],
            engineTimeline: [
                {
                    bucketStartMs: 1_700_000_000_000,
                    bucketEndMs: 1_700_086_400_000,
                    leaders: [
                        {
                            key: 'google:gemini/remote',
                            label: 'google:gemini/remote',
                            eventCount: 3,
                            tokens: { input: 90, output: 30, reasoning: 10, cacheRead: 5, cacheWrite: 0, total: 135 },
                            cost: { reportedUsd: 12, estimatedUsd: 8, currency: 'USD' },
                        },
                    ],
                },
            ],
            messageStats: {
                sessionCount: 2,
                messageCount: 12,
            },
            costPresentation: {
                mode: 'reported',
                effectiveUsd: 12,
                currency: 'USD',
                source: 'provider_reported',
            },
        };

        const viewModel = buildUsageAnalyticsViewModel(response, {
            period: '30days',
            metric: 'cost',
            focus: null,
            costMode: 'reported',
        });

        expect(viewModel.costPresentation.mode).toBe('reported');
        expect(viewModel.insights.activeDays).toBe(2);
        expect(viewModel.cacheSavings).toEqual({ cachedReadTokens: 5, cacheSavingsUsd: 1.25 });
        expect(viewModel.insights.favoriteModel?.label).toBe('Claude 3.7 Sonnet');
        expect(viewModel.activity.calendarDays).toHaveLength(2);
        expect(viewModel.leaders.engines[0].label).toBe('Google Gemini Remote');
        expect(viewModel.breakdowns.backendModes[0]?.label).toBe('Google Gemini Remote');
        expect(viewModel.breakdowns.sources[0]?.label).toBe('Claude SDK');
        expect(viewModel.leaders.models[0].eventCount).toBe(2);
        expect(viewModel.modelTimeline[0].leaders[0].totalCost).toBe(11);
        expect(viewModel.engineTimeline[0].leaders[0].label).toBe('Google Gemini Remote');
        expect(viewModel.engineTimeline[0].leaders[0].totalCost).toBe(12);

        const estimatedViewModel = buildUsageAnalyticsViewModel(response, {
            period: '30days',
            metric: 'cost',
            focus: null,
            costMode: 'estimated',
        });
        expect(estimatedViewModel.modelTimeline[0].leaders[0].totalCost).toBe(7);
        expect(estimatedViewModel.engineTimeline[0].leaders[0].totalCost).toBe(8);

        // Locale and timezone are environment boundaries, not analytics rules.
        const DateTimeFormat = Intl.DateTimeFormat;
        const formatter = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (_locales, options) {
            return new DateTimeFormat('en-US', { ...options, timeZone: 'UTC' });
        });
        try {
            const summary = buildUsageAnalyticsSummaryViewModel(response);
            expect(summary.topEngine?.label).toBe('Google Gemini Remote');
            expect(summary.busiestWindowLabel).toBe('Thu · 1 PM');
        } finally {
            formatter.mockRestore();
        }
    });

    it('does not use an invented blended effective cost for mixed-provenance auto responses', () => {
        const mixedCost = {
            reportedUsd: 0.12,
            estimatedUsd: 0.29,
            costSource: 'none',
            currency: 'USD',
        } as const;
        const response: UsageAnalyticsQueryResponse = {
            v: 1,
            totals: {
                eventCount: 2,
                tokens: { input: 20, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 30 },
                cost: mixedCost,
            },
            series: [{
                bucketStartMs: 1_700_000_000_000,
                bucketEndMs: 1_700_086_400_000,
                eventCount: 2,
                tokens: { input: 20, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 30 },
                cost: mixedCost,
            }],
            breakdowns: {
                agent: [{
                    key: 'mixed-provider',
                    eventCount: 2,
                    tokens: { input: 20, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 30 },
                    cost: mixedCost,
                }],
            },
            modelTimeline: [{
                bucketStartMs: 1_700_000_000_000,
                bucketEndMs: 1_700_086_400_000,
                leaders: [{
                    key: 'mixed-model',
                    eventCount: 2,
                    tokens: { input: 20, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 30 },
                    cost: mixedCost,
                }],
            }],
        };

        const viewModel = buildUsageAnalyticsViewModel(response, baseState);

        expect(viewModel.overview.totalCost).toBeNull();
        expect(viewModel.trend[0]?.cost).toBeNull();
        expect(viewModel.breakdowns.agents[0]?.totalCost).toBeNull();
        expect(viewModel.modelTimeline[0]?.leaders[0]?.totalCost).toBeNull();
    });

    it('does not treat sparse older 30-day buckets as current-week summary usage', () => {
        const nowMs = 1_800_000_000_000;
        const dayMs = 86_400_000;
        const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(nowMs);
        const response: UsageAnalyticsQueryResponse = {
            v: 1,
            totals: {
                eventCount: 2,
                tokens: { input: 200, output: 100, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 300 },
                cost: { reportedUsd: 3, estimatedUsd: 2, currency: 'USD' },
            },
            series: [
                {
                    bucketStartMs: nowMs - (14 * dayMs),
                    bucketEndMs: nowMs - (13 * dayMs),
                    eventCount: 1,
                    tokens: { input: 120, output: 30, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 150 },
                    cost: { reportedUsd: 1.5, estimatedUsd: 1, currency: 'USD' },
                },
                {
                    bucketStartMs: nowMs - (13 * dayMs),
                    bucketEndMs: nowMs - (12 * dayMs),
                    eventCount: 1,
                    tokens: { input: 80, output: 70, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 150 },
                    cost: { reportedUsd: 1.5, estimatedUsd: 1, currency: 'USD' },
                },
            ],
        };

        try {
            const summary = buildUsageAnalyticsSummaryViewModel(response);

            expect(summary.totalTokens).toBe(300);
            expect(summary.currentStreakDays).toBeNull();
            expect(summary.weekTokens).toBe(0);
            expect(summary.weekCost).toBe(0);

            const viewModel = buildUsageAnalyticsViewModel(response, baseState);
            expect(viewModel.insights.currentStreakDays).toBeNull();
        } finally {
            dateNowSpy.mockRestore();
        }
    });

    it('does not treat sparse older legacy usage points as current-week summary usage', () => {
        const nowMs = 1_800_000_000_000;
        const daySeconds = 86_400;
        const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(nowMs);
        const nowSeconds = Math.floor(nowMs / 1000);
        const usage: UsageDataPoint[] = [
            {
                timestamp: nowSeconds - (14 * daySeconds),
                tokens: { total: 150, input: 120, output: 30 },
                cost: { total: 1.5, input: 1, output: 0.5 },
                reportCount: 1,
            },
            {
                timestamp: nowSeconds - (13 * daySeconds),
                tokens: { total: 150, input: 80, output: 70 },
                cost: { total: 1.5, input: 1, output: 0.5 },
                reportCount: 1,
            },
        ];

        try {
            const summary = buildUsageAnalyticsSummaryViewModel(usage);

            expect(summary.totalTokens).toBe(300);
            expect(summary.currentStreakDays).toBe(0);
            expect(summary.weekTokens).toBe(0);
            expect(summary.weekCost).toBe(0);

            const viewModel = buildUsageAnalyticsViewModel(usage, baseState);
            expect(viewModel.insights.currentStreakDays).toBe(0);
        } finally {
            dateNowSpy.mockRestore();
        }
    });

    it('deduplicates repeated engine label tokens when backend and provider names overlap', () => {
        const response: UsageAnalyticsQueryResponse = {
            v: 1,
            totals: {
                eventCount: 1,
                tokens: { input: 20, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 30 },
                cost: { reportedUsd: 4, estimatedUsd: 3, currency: 'USD', costSource: 'provider_reported', billingContext: 'api_usage' },
            },
            series: [],
            breakdowns: {
                agent: [],
                model: [],
                session: [],
                project: [],
                workspace: [],
                backendMode: [
                    {
                        key: 'codex:codex-app-server',
                        label: 'codex:codex-app-server',
                        eventCount: 1,
                        tokens: { input: 20, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 30 },
                        cost: { reportedUsd: 4, estimatedUsd: 3, currency: 'USD' },
                    },
                ],
                source: [],
            },
            insights: {
                activeDays: 1,
                longestStreakDays: 1,
                sessionsUsed: 1,
                messagesUsed: 1,
                modelsTried: 1,
                favoriteModel: undefined,
                favoriteModelChangeCount: 0,
                busiestMonth: undefined,
                busiestDay: undefined,
                busiestHour: undefined,
            },
            activity: {
                calendarDays: [],
                weekdayHourBuckets: [],
            },
            leaders: {
                agents: [],
                models: [],
                sessions: [],
                projects: [],
                workspaces: [],
                engines: [
                    {
                        key: 'codex:codex-app-server',
                        label: 'codex:codex-app-server',
                        eventCount: 1,
                    },
                ],
            },
            modelTimeline: [],
            engineTimeline: [
                {
                    bucketStartMs: 1_700_000_000_000,
                    bucketEndMs: 1_700_086_400_000,
                    leaders: [
                        {
                            key: 'codex:codex-app-server',
                            label: 'codex:codex-app-server',
                            eventCount: 1,
                            tokens: { input: 20, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 30 },
                            cost: { reportedUsd: 4, estimatedUsd: 3, currency: 'USD' },
                        },
                    ],
                },
            ],
            messageStats: {
                sessionCount: 1,
                messageCount: 1,
            },
            costPresentation: {
                mode: 'reported',
                effectiveUsd: 4,
                currency: 'USD',
                source: 'provider_reported',
            },
        };

        const viewModel = buildUsageAnalyticsViewModel(response, {
            period: '30days',
            metric: 'tokens',
            focus: null,
            costMode: 'auto',
        });

        expect(viewModel.breakdowns.backendModes[0]?.label).toBe('Codex App Server');
        expect(viewModel.leaders.engines[0]?.label).toBe('Codex App Server');
        expect(viewModel.engineTimeline[0]?.leaders[0]?.label).toBe('Codex App Server');
    });

    it('falls back to derived cost presentation fields when an older server returns a partial costPresentation object', () => {
        const response: UsageAnalyticsQueryResponse = {
            v: 1,
            totals: {
                eventCount: 1,
                tokens: { input: 100, output: 20, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 120 },
                cost: { reportedUsd: 0, estimatedUsd: 0.19, currency: 'USD', costSource: 'none', billingContext: 'unknown' },
            },
            series: [
                {
                    bucketStartMs: 1_700_000_000_000,
                    bucketEndMs: 1_700_086_400_000,
                    eventCount: 1,
                    tokens: { input: 100, output: 20, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 120 },
                    cost: { reportedUsd: 0, estimatedUsd: 0.19, currency: 'USD', costSource: 'none', billingContext: 'unknown' },
                },
            ],
            breakdowns: {
                agent: [],
                model: [],
                session: [],
                project: [],
                workspace: [],
                backendMode: [],
                source: [],
            },
            insights: {
                activeDays: 1,
                longestStreakDays: 1,
                sessionsUsed: 1,
                messagesUsed: 1,
                modelsTried: 1,
                favoriteModel: undefined,
                favoriteModelChangeCount: 0,
                busiestMonth: undefined,
                busiestDay: undefined,
                busiestHour: undefined,
            },
            activity: {
                calendarDays: [{ date: '2026-04-11', eventCount: 1 }],
                weekdayHourBuckets: [],
            },
            leaders: {
                agents: [],
                models: [],
                sessions: [],
                projects: [],
                workspaces: [],
                engines: [],
            },
            modelTimeline: [],
            engineTimeline: [],
            messageStats: {
                sessionCount: 1,
                messageCount: 1,
            },
            costPresentation: {
                mode: 'auto',
                effectiveUsd: 0.19,
                source: 'none',
            } as UsageAnalyticsQueryResponse['costPresentation'],
        };

        const viewModel = buildUsageAnalyticsViewModel(response, {
            period: '30days',
            metric: 'tokens',
            focus: null,
            costMode: 'auto',
        });

        expect(viewModel.costPresentation.mode).toBe('auto');
        expect(viewModel.costPresentation.currency).toBe('USD');
        expect(viewModel.costPresentation.effectiveUsd).toBeCloseTo(0.19);
    });

    it('uses the selected cost mode consistently for overview and breakdown totals', () => {
        const response: UsageAnalyticsQueryResponse = {
            v: 1,
            totals: {
                eventCount: 2,
                tokens: { input: 20, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 30 },
                cost: { reportedUsd: null, estimatedUsd: 9, currency: 'USD' },
            },
            breakdowns: {
                agent: [
                    {
                        key: 'openai',
                        label: 'OpenAI',
                        eventCount: 2,
                        tokens: { input: 20, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 30 },
                        cost: { reportedUsd: null, estimatedUsd: 9, currency: 'USD' },
                    },
                ],
            },
        };

        const reported = buildUsageAnalyticsViewModel(response, {
            period: '7days',
            metric: 'cost',
            focus: null,
            costMode: 'reported',
        });
        expect(reported.overview.totalCost).toBeNull();
        expect(reported.breakdowns.agents[0]?.totalCost).toBeNull();

        const estimated = buildUsageAnalyticsViewModel(response, {
            period: '7days',
            metric: 'cost',
            focus: null,
            costMode: 'estimated',
        });
        expect(estimated.overview.totalCost).toBe(9);
        expect(estimated.breakdowns.agents[0]?.totalCost).toBe(9);
    });

    it('keeps legacy fallback cost modes honest by exposing only auto when reported and estimated are synthesized from the same total', () => {
        const usage: UsageDataPoint[] = [
            {
                timestamp: 1_700_000_000,
                tokens: { total: 100, input: 80, output: 20 },
                cost: { total: 1.5, input: 1.0, output: 0.5 },
                reportCount: 1,
            },
        ];

        const viewModel = buildUsageAnalyticsViewModel(usage, baseState);

        expect(viewModel.availableCostModes).toEqual(['auto']);
        expect(viewModel.costPresentation.mode).toBe('auto');
        expect(viewModel.costPresentation.source).toBe('legacy_total_synthesized');
    });

    it('maps model and engine timelines into the premium dashboard view model', () => {
        const response: UsageAnalyticsQueryResponse = {
            v: 1,
            totals: {
                eventCount: 2,
                tokens: { input: 20, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 30 },
                cost: { reportedUsd: 4, estimatedUsd: 3, currency: 'USD', costSource: 'provider_reported', billingContext: 'api_usage' },
            },
            modelTimeline: [
                {
                    bucketStartMs: 1_700_000_000_000,
                    bucketEndMs: 1_700_086_400_000,
                    leaders: [
                        { key: 'gpt-5', label: 'GPT-5', eventCount: 2, tokens: { input: 20, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 30 }, cost: { reportedUsd: 4, estimatedUsd: 3, currency: 'USD' } },
                    ],
                },
            ],
            engineTimeline: [
                {
                    bucketStartMs: 1_700_000_000_000,
                    bucketEndMs: 1_700_086_400_000,
                    leaders: [
                        { key: 'codex:app-server', label: 'Codex App Server', eventCount: 2, tokens: { input: 20, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 30 }, cost: { reportedUsd: 4, estimatedUsd: 3, currency: 'USD' } },
                    ],
                },
            ],
        };

        const viewModel = buildUsageAnalyticsViewModel(response, baseState);

        expect(viewModel.modelTimeline).toHaveLength(1);
        expect(viewModel.modelTimeline[0]?.leaders[0]?.label).toBe('GPT-5');
        expect(viewModel.engineTimeline).toHaveLength(1);
        expect(viewModel.engineTimeline[0]?.leaders[0]?.label).toBe('Codex App Server');
    });

    it('does not treat sparse older legacy buckets as a current summary streak', () => {
        const nowMs = 1_800_000_000_000;
        const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(nowMs);
        const legacyUsage: UsageDataPoint[] = [
            {
                timestamp: 1_700_000_000,
                tokens: { total: 40 },
                cost: { total: 2 },
                reportCount: 1,
            },
            {
                timestamp: 1_700_086_400,
                tokens: { total: 0 },
                cost: { total: 0 },
                reportCount: 0,
            },
            {
                timestamp: 1_700_172_800,
                tokens: { total: 30 },
                cost: { total: 1.5 },
                reportCount: 1,
            },
            {
                timestamp: 1_700_259_200,
                tokens: { total: 20 },
                cost: { total: 1 },
                reportCount: 1,
            },
        ];

        try {
            const summary = buildUsageAnalyticsSummaryViewModel(legacyUsage);

            expect(summary.currentStreakDays).toBe(0);
        } finally {
            dateNowSpy.mockRestore();
        }
    });

    it('sorts legacy usage before computing the current streak', () => {
        const nowMs = 1_700_345_600_000;
        const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(nowMs);
        const legacyUsage: UsageDataPoint[] = [
            {
                timestamp: 1_700_172_800,
                tokens: { total: 30 },
                cost: { total: 1.5 },
                reportCount: 1,
            },
            {
                timestamp: 1_700_000_000,
                tokens: { total: 40 },
                cost: { total: 2 },
                reportCount: 1,
            },
            {
                timestamp: 1_700_259_200,
                tokens: { total: 20 },
                cost: { total: 1 },
                reportCount: 1,
            },
            {
                timestamp: 1_700_086_400,
                tokens: { total: 0 },
                cost: { total: 0 },
                reportCount: 0,
            },
        ];

        try {
            const viewModel = buildUsageAnalyticsViewModel(legacyUsage, baseState);

            expect(viewModel.insights.currentStreakDays).toBe(2);
        } finally {
            dateNowSpy.mockRestore();
        }
    });

    it('retains a server invoice presentation while best available selects reported money', () => {
        const response: UsageAnalyticsQueryResponse = {
            v: 1,
            totals: {
                eventCount: 1,
                tokens: { input: 10, output: 5, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 15 },
                cost: {
                    reportedUsd: 4,
                    estimatedUsd: 3,
                    invoiceUsd: 2,
                    currency: 'USD',
                    costSource: 'provider_reported',
                    billingContext: 'api_usage',
                },
            },
            costPresentation: {
                mode: 'auto',
                effectiveUsd: 2,
                currency: 'USD',
                source: 'invoice',
            },
        };

        // Page selection needs the witnessed contribution detail, not a copied
        // aggregate whose already-selected invoice cannot be reconstructed.
        const admitted = UsageAnalyticsQueryResponseSchema.parse({ ...response, contributions: [{
            id: 'reported-request', observedAtMs: 100, sessionId: null, turnId: null, agentId: null,
            modelId: null, machineId: null, projectKey: null, workspaceId: null, source: null,
            tokens: response.totals.tokens, cost: response.totals.cost,
        }] });
        const viewModel = buildUsageAnalyticsViewModel(admitted, baseState);

        expect(viewModel.costPresentation).toEqual({
            mode: 'auto',
            effectiveUsd: 2,
            currency: 'USD',
            source: 'invoice',
        });
        expect(viewModel.overview.totalCost).toBe(4);
        expect(viewModel.pageCost).toMatchObject({ amountUsd: 4, selection: { kind: 'reported', currency: 'USD' } });
    });
});

describe('usage view-model L6 extensions (T2)', () => {
    function buildExtensionResponse(overrides?: {
        cacheRead?: number;
        cacheWrite?: number;
        cacheSavingsUsd?: number;
        context?: { usedTokens?: number | null; windowTokens?: number | null };
    }): UsageAnalyticsQueryResponse {
        return {
            v: 1,
            tokenCategories: { input: 90, output: 30, reasoning: 10, cacheRead: overrides?.cacheRead ?? 25,
                cacheWrite: overrides?.cacheWrite ?? 4, total: 159 },
            totals: {
                eventCount: 3,
                tokens: {
                    input: 90,
                    output: 30,
                    reasoning: 10,
                    cacheRead: overrides?.cacheRead ?? 25,
                    cacheWrite: overrides?.cacheWrite ?? 4,
                    total: 159,
                },
                cost: { reportedUsd: 12, estimatedUsd: 8, currency: 'USD', costSource: 'provider_reported', billingContext: 'api_usage' },
                ...(overrides?.context ? { context: overrides.context } : {}),
            },
            series: [
                {
                    bucketStartMs: 1_700_000_000_000,
                    bucketEndMs: 1_700_086_400_000,
                    eventCount: 3,
                    tokens: { input: 90, output: 30, reasoning: 10, cacheRead: overrides?.cacheRead ?? 25, cacheWrite: overrides?.cacheWrite ?? 4, total: 159 },
                    cost: { reportedUsd: 12, estimatedUsd: 8, currency: 'USD', costSource: 'provider_reported', billingContext: 'api_usage' },
                },
            ],
            insights: {
                activeDays: 2,
                longestStreakDays: 5,
                sessionsUsed: 7,
                messagesUsed: 20,
                modelsTried: 2,
                favoriteModel: { key: 'claude-3.7-sonnet', label: 'Claude 3.7 Sonnet' },
                favoriteModelChangeCount: 1,
                busiestMonth: { key: '2024-04', label: 'Apr 2024' },
                busiestDay: { key: '2024-04-25', label: 'Thu' },
                busiestHour: { key: '13', label: '1 PM' },
                ...(overrides?.cacheSavingsUsd !== undefined ? { cacheSavingsUsd: overrides.cacheSavingsUsd } : {}),
            },
            activity: { weekdayHourBuckets: [] },
            leaders: { agents: [], models: [], sessions: [], projects: [], workspaces: [], engines: [] },
            messageStats: { sessionCount: 7, messageCount: 20 },
            costPresentation: { mode: 'auto', effectiveUsd: 11.5, currency: 'USD', source: 'provider_reported' },
        };
    }

    it('surfaces the server cache-savings USD on the view model when the server provides it', () => {
        // Proves the UI path end-to-end (F-CAP-1): when the server insights carry
        // cacheSavingsUsd (populated once events carry cost.breakdown savings), the
        // view model exposes the dollar figure — the InsightsSection then renders
        // USD instead of the token count. A missing figure is a server/producer
        // data gap, not a UI wiring bug.
        const viewModel = buildUsageAnalyticsViewModel(buildExtensionResponse({ cacheRead: 25, cacheSavingsUsd: 3.42 }), baseState);
        expect(viewModel.cacheSavings).toEqual({ cachedReadTokens: 25, cacheSavingsUsd: 3.42 });
    });

    it('composes the hero stat row from existing totals/insights without a second source of truth', () => {
        const viewModel = buildUsageAnalyticsViewModel(buildExtensionResponse(), baseState);

        expect(viewModel.hero).toEqual({
            totalTokens: 159,
            totalTokensFromParts: false,
            effectiveUsd: 11.5,
            currency: 'USD',
            sessions: 7,
            events: 3,
            messages: 20,
            longestStreakDays: 5,
        });
    });

    it('reports truthful cache-read tokens when caching occurred and null when it did not', () => {
        const withCache = buildUsageAnalyticsViewModel(buildExtensionResponse({ cacheRead: 25 }), baseState);
        expect(withCache.cacheSavings).toEqual({ cachedReadTokens: 25, cacheSavingsUsd: null });

        const withoutCache = buildUsageAnalyticsViewModel(buildExtensionResponse({ cacheRead: 0 }), baseState);
        expect(withoutCache.cacheSavings).toBeNull();
    });

    it('builds the context view model from the server latest-context snapshot and the token mix', () => {
        const viewModel = buildUsageAnalyticsViewModel(
            buildExtensionResponse({ context: { usedTokens: 40_000, windowTokens: 200_000 } }),
            baseState,
        );

        expect(viewModel.context).not.toBeNull();
        expect(viewModel.context?.usedTokens).toBe(40_000);
        expect(viewModel.context?.windowTokens).toBe(200_000);
        expect(viewModel.context?.usedPct).toBe(20);
        expect(viewModel.context?.tokenMix).toEqual({
            input: 90,
            output: 30,
            reasoning: 10,
            cacheRead: 25,
            cacheWrite: 4,
        });
    });

    it('leaves context usedPct null when the window is unknown but still exposes the token mix', () => {
        const viewModel = buildUsageAnalyticsViewModel(
            buildExtensionResponse({ context: { usedTokens: 40_000, windowTokens: null } }),
            baseState,
        );

        expect(viewModel.context?.usedTokens).toBe(40_000);
        expect(viewModel.context?.windowTokens).toBeNull();
        expect(viewModel.context?.usedPct).toBeNull();
        expect(viewModel.context?.tokenMix.input).toBe(90);
    });

    it('returns a null context and null cache savings for an empty legacy account', () => {
        const viewModel = buildUsageAnalyticsViewModel([], baseState);

        expect(viewModel.context).toBeNull();
        expect(viewModel.cacheSavings).toBeNull();
        expect(viewModel.hero.totalTokens).toBe(0);
        expect(viewModel.hero.sessions).toBe(0);
    });
});

describe('usage dashboard derivations', () => {
    const point = (tokens: number): UsageTrendPoint => ({ timestamp: 0, tokens, cost: 0, reportCount: 1 });

    describe('buildUsageTrendDelta', () => {
        it('compares the second half against the first equal-length half', () => {
            // first half = [10, 10] = 20; second half = [15, 15] = 30 → +50%
            const delta = buildUsageTrendDelta([point(10), point(10), point(15), point(15)]);
            expect(delta.deltaPct).toBeCloseTo(50);
            expect(delta.direction).toBe('up');
        });

        it('reports a downward direction when the recent half falls', () => {
            const delta = buildUsageTrendDelta([point(40), point(40), point(10), point(10)]);
            expect(delta.deltaPct).toBeCloseTo(-75);
            expect(delta.direction).toBe('down');
        });

        it('drops the middle bucket when the series length is odd so halves stay equal', () => {
            // halves are [10,10] and [30,30]; the middle 999 is excluded
            const delta = buildUsageTrendDelta([point(10), point(10), point(999), point(30), point(30)]);
            expect(delta.deltaPct).toBeCloseTo(200);
        });

        it('returns a null delta when the prior half has no volume', () => {
            const delta = buildUsageTrendDelta([point(0), point(0), point(5), point(5)]);
            expect(delta.deltaPct).toBeNull();
            expect(delta.direction).toBe('up');
        });

        it('returns a flat null delta for a series too short to split', () => {
            expect(buildUsageTrendDelta([point(5)])).toEqual({ deltaPct: null, direction: 'flat' });
            expect(buildUsageTrendDelta([])).toEqual({ deltaPct: null, direction: 'flat' });
        });
    });

    describe('buildUsageHourRhythm', () => {
        it('sums event counts across weekdays into 24 hour-of-day buckets', () => {
            const rhythm = buildUsageHourRhythm({
                calendarDays: [],
                weekdayHourBuckets: [
                    { weekday: 1, hour: 14, eventCount: 3 },
                    { weekday: 3, hour: 14, eventCount: 5 },
                    { weekday: 2, hour: 9, eventCount: 2 },
                ],
            });
            expect(rhythm.hours).toHaveLength(24);
            expect(rhythm.hours[14]).toEqual({ hour: 14, eventCount: 8 });
            expect(rhythm.hours[9]).toEqual({ hour: 9, eventCount: 2 });
            expect(rhythm.hours[0]).toEqual({ hour: 0, eventCount: 0 });
            expect(rhythm.busiestHour).toBe(14);
            expect(rhythm.peakCount).toBe(8);
            expect(rhythm.total).toBe(10);
        });

        it('has no busiest hour when there is no activity', () => {
            const rhythm = buildUsageHourRhythm({ calendarDays: [], weekdayHourBuckets: [] });
            expect(rhythm.busiestHour).toBeNull();
            expect(rhythm.total).toBe(0);
            expect(rhythm.hours).toHaveLength(24);
        });
    });

    describe('buildUsageComposition', () => {
        it('orders segments input→output→cacheRead→cacheWrite→reasoning with shares of the total', () => {
            const viewModel = buildUsageAnalyticsViewModel([{
                timestamp: 1_700_000_000,
                tokens: { total: 200, input: 100, output: 50, reasoning: 10, cacheRead: 30, cacheWrite: 10 },
                cost: { total: 1 },
                reportCount: 1,
                providerId: 'anthropic',
                modelId: 'claude',
            }], baseState);
            const composition = buildUsageComposition(viewModel.overview);
            expect(composition.segments.map((s) => s.key)).toEqual(['input', 'output', 'cacheRead', 'cacheWrite', 'reasoning']);
            expect(composition.total).toBe(200);
            expect(composition.segments[0]).toMatchObject({ key: 'input', tokens: 100, pct: 50 });
            expect(composition.segments[2]).toMatchObject({ key: 'cacheRead', tokens: 30, pct: 15 });
        });

        it('returns zero shares without dividing by zero when there is no volume', () => {
            const composition = buildUsageComposition({
                totalTokens: 0,
                totalCost: 0,
                tokenBreakdown: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
                costBreakdown: { total: 0 },
                reportCount: 0,
                eventCount: 0,
                activeDays: 0,
                tokensByModel: {},
                costByModel: {},
                costSource: 'legacy',
            });
            expect(composition.total).toBe(0);
            expect(composition.segments.every((s) => s.pct === 0)).toBe(true);
        });
    });

    describe('buildUsageLeaderTrend', () => {
        it('preserves missing leaders as unknown and measured zero as zero', () => {
            const timeline = [
                { bucketStartMs: 0, bucketEndMs: 1, leaders: [{ key: 'a', label: 'A', eventCount: 1, totalTokens: 100, totalCost: 1 }] },
                { bucketStartMs: 1, bucketEndMs: 2, leaders: [{ key: 'b', label: 'B', eventCount: 1, totalTokens: 5, totalCost: 1 }] },
                { bucketStartMs: 2, bucketEndMs: 3, leaders: [{ key: 'a', label: 'A', eventCount: 1, totalTokens: 0, totalCost: 1 }] },
            ];
            expect(buildUsageLeaderTrend(timeline, 'a')).toEqual([100, null, 0]);
            expect(buildUsageLeaderTrend(timeline, 'b')).toEqual([null, 5, null]);
            expect(buildUsageLeaderTrend(timeline, 'missing')).toEqual([null, null, null]);
        });
    });

    describe('buildUsageModelMix (B-1 stacked share over time)', () => {
        const bucket = (startMs: number, leaders: Array<{ key: string; totalTokens: number }>): UsageAnalyticsTimelineBucket => ({
            bucketStartMs: startMs,
            bucketEndMs: startMs + 1,
            leaders: leaders.map((l) => ({ key: l.key, label: l.key.toUpperCase(), eventCount: 1, totalTokens: l.totalTokens, totalCost: 0 })),
        });

        it('preserves missing leaders in model shares and measured zero as zero', () => {
            const mix = buildUsageModelMix([
                bucket(0, [{ key: 'a', totalTokens: 100 }]),
                bucket(1, [{ key: 'b', totalTokens: 5 }]),
                bucket(2, [{ key: 'a', totalTokens: 0 }]),
            ]);
            expect(mix.buckets.map((entry) => entry.tokens[0])).toEqual([100, null, 0]);
            expect(mix.buckets.map((entry) => entry.shares[0])).toEqual([1, null, 0]);
        });

        it('ranks series by total tokens (largest first) and normalizes per-bucket shares to 1', () => {
            const mix = buildUsageModelMix([
                bucket(0, [{ key: 'a', totalTokens: 60 }, { key: 'b', totalTokens: 40 }]),
                bucket(1, [{ key: 'a', totalTokens: 20 }, { key: 'b', totalTokens: 20 }]),
            ]);
            expect(mix.keys.map((k) => k.key)).toEqual(['a', 'b']);
            expect(mix.hasData).toBe(true);
            expect(mix.total).toBe(140);
            expect(mix.buckets[0]!.shares).toEqual([0.6, 0.4]);
            expect(mix.buckets[1]!.shares).toEqual([0.5, 0.5]);
            // Shares in a non-empty bucket sum to 1.
            expect(mix.buckets[0]!.shares.reduce<number>((s, v) => s + v!, 0)).toBeCloseTo(1);
        });

        it('folds the tail beyond maxSeries into a single "other" series', () => {
            const mix = buildUsageModelMix([
                bucket(0, [
                    { key: 'a', totalTokens: 50 },
                    { key: 'b', totalTokens: 30 },
                    { key: 'c', totalTokens: 20 },
                ]),
            ], 2);
            expect(mix.keys.map((k) => k.key)).toEqual(['a', 'b', USAGE_MODEL_MIX_OTHER_KEY]);
            // "other" = c's 20 of 100.
            expect(mix.buckets[0]!.shares).toEqual([0.5, 0.3, 0.2]);
            // Fewer than 2 buckets → not enough to draw an area.
            expect(mix.hasData).toBe(false);
        });

        it('preserves missing leaders in an empty bucket until coverage proves a quiet zero', () => {
            const mix = buildUsageModelMix([
                bucket(0, [{ key: 'a', totalTokens: 10 }]),
                bucket(1, []),
            ]);
            expect(mix.buckets[1]!.total).toBeNull();
            expect(mix.buckets[1]!.shares).toEqual([null]);
        });
    });

    describe('buildUsageWeeksBreakdown (B-3 weeks lens)', () => {
        const DAY = 24 * 60 * 60;
        const point = (isoDate: string, tokens: number, cost: number, events: number): UsageTrendPoint => ({
            timestamp: Math.floor(new Date(`${isoDate}T00:00:00.000Z`).getTime() / 1000),
            tokens,
            cost,
            reportCount: events,
        });

        it('groups trend points into canonical Monday weeks, sums metrics, newest first', () => {
            const rows = buildUsageWeeksBreakdown([
                point('2026-07-05', 100, 1, 5),
                point('2026-07-13', 40, 0.4, 2),
                point('2026-07-14', 60, 0.6, 3),
            ]);
            expect(rows).toHaveLength(2);
            expect(rows[0]!.key).toBe('2026-07-13');
            expect(rows[0]!.totalTokens).toBe(100);
            expect(rows[0]!.totalCost).toBeCloseTo(1);
            expect(rows[0]!.reportCount).toBe(5);
            expect(rows[1]!.key).toBe('2026-06-29');
            expect(rows[1]!.totalTokens).toBe(100);
            expect(rows.every((r) => r.dimension === 'week')).toBe(true);
            void DAY;
        });

        it('uses the query fixed offset when a Sunday UTC event is already Monday locally', () => {
            const sunday = { ...point('2026-07-05', 20, 2, 1), timestamp: Date.parse('2026-07-05T23:30:00Z') / 1000 };
            const rows = buildUsageWeeksBreakdown([sunday], 120);
            expect(rows[0]!.key).toBe('2026-07-06');
            expect(rows[0]!.firstSeenAt).toBe(Date.parse('2026-07-05T22:00:00Z') / 1000);
            expect(rows[0]!.lastSeenAt).toBe(Date.parse('2026-07-12T22:00:00Z') / 1000);
        });

        it('drives the week pivot in chronological (not token-ranked) order, accenting the busiest week', () => {
            const weeks = buildUsageWeeksBreakdown([
                point('2026-07-05', 100, 1, 5),
                point('2026-07-13', 300, 3, 9),
            ]);
            const breakdowns: UsageBreakdownSections = {
                agents: [], models: [], sessions: [], projects: [], workspaces: [], backendModes: [], sources: [], buckets: [], weeks,
            };
            const view = buildUsagePivotView(breakdowns, { models: {}, engines: {}, agents: {} }, 'week');
            // Order preserved (newest first), NOT re-sorted by tokens.
            expect(view.rows.map((r) => r.row.key)).toEqual(['2026-07-13', '2026-06-29']);
            // The busiest week (300 tokens) carries the accent even though it is first anyway here.
            expect(view.rows.find((r) => r.row.key === '2026-07-13')!.isLeader).toBe(true);
            expect(view.rows.find((r) => r.row.key === '2026-06-29')!.isLeader).toBe(false);
        });
    });

    describe('buildUsagePivotView (E-1 dimension pivot)', () => {
        const row = (dimension: string, key: string, totalTokens: number): UsageBreakdownRow => ({
            dimension: dimension as UsageBreakdownRow['dimension'],
            key,
            label: key,
            totalTokens,
            totalCost: 0,
            reportCount: 1,
            firstSeenAt: 0,
            lastSeenAt: 0,
            contextWindowTokens: null,
            contextUsedTokens: null,
        });
        const emptyBreakdowns: UsageBreakdownSections = {
            agents: [], models: [], sessions: [], projects: [], workspaces: [], backendModes: [], sources: [], buckets: [], weeks: [],
        };
        const trends: UsageLeaderTrends = { models: { m1: [1, 2, 3] }, engines: {}, agents: {} };

        it('ranks rows by total tokens, shares against the full dimension total, and marks the single leader', () => {
            const breakdowns: UsageBreakdownSections = {
                ...emptyBreakdowns,
                models: [row('model', 'm2', 20), row('model', 'm1', 80)],
            };
            const view = buildUsagePivotView(breakdowns, trends, 'model');
            expect(view.rows.map((r) => r.row.key)).toEqual(['m1', 'm2']);
            expect(view.total).toBe(100);
            expect(view.rows[0]!.sharePct).toBeCloseTo(80);
            expect(view.rows[0]!.isLeader).toBe(true);
            expect(view.rows[1]!.isLeader).toBe(false);
            expect(view.rows[0]!.trend).toEqual([1, 2, 3]);
            expect(view.hasTrend).toBe(true);
        });

        it('omits the trend column cleanly for dimensions without a timeline', () => {
            const breakdowns: UsageBreakdownSections = {
                ...emptyBreakdowns,
                sessions: [row('session', 's1', 10)],
            };
            const view = buildUsagePivotView(breakdowns, trends, 'session');
            expect(view.hasTrend).toBe(false);
            expect(view.rows[0]!.trend).toEqual([]);
        });

        it('selects the right breakdown list per dimension', () => {
            const breakdowns: UsageBreakdownSections = {
                ...emptyBreakdowns,
                projects: [row('project', 'p1', 5)],
                sources: [row('source', 'src1', 7)],
            };
            expect(selectUsageBreakdownRows(breakdowns, 'project').map((r) => r.key)).toEqual(['p1']);
            expect(selectUsageBreakdownRows(breakdowns, 'source').map((r) => r.key)).toEqual(['src1']);
        });
    });

    describe('buildUsagePunchCard (E-2 punch card)', () => {
        it('fills a 7×24 grid, sums duplicate cells, and annotates the busiest cell', () => {
            const card = buildUsagePunchCard({
                calendarDays: [],
                weekdayHourBuckets: [
                    { weekday: 4, hour: 14, eventCount: 3 },
                    { weekday: 4, hour: 14, eventCount: 2 },
                    { weekday: 1, hour: 9, eventCount: 4 },
                ],
            });
            expect(card.cells).toHaveLength(7);
            expect(card.cells[4]).toHaveLength(24);
            expect(card.cells[4]![14]).toBe(5);
            expect(card.cells[1]![9]).toBe(4);
            expect(card.peak).toBe(5);
            expect(card.busiest).toEqual({ weekday: 4, hour: 14, eventCount: 5 });
            expect(card.total).toBe(9);
        });

        it('has no busiest cell without activity', () => {
            const card = buildUsagePunchCard({ calendarDays: [], weekdayHourBuckets: [] });
            expect(card.busiest).toBeNull();
            expect(card.total).toBe(0);
            expect(card.peak).toBe(0);
        });
    });

    it('uses priced tokens for the selected cost and shows the measured token mix separately', () => {
        const response = buildResponseWithSeries();
        const priced = { input: 300, output: 100, cacheRead: 100, cacheWrite: 0, reasoning: 0, total: 500 };
        const categoryTokens = { ...priced, output: 200, total: 600 };
        const noBreakdown = { input: null, output: null, cacheRead: null, cacheWrite: null, reasoning: null, total: 400 };
        const view = buildUsageAnalyticsViewModel({ ...response,
            totals: { ...response.totals, tokens: { ...categoryTokens, total: 1000 },
                cost: { reportedUsd: 5, estimatedUsd: null, currency: 'USD', costSource: 'provider_reported' } },
            costPresentation: { mode: 'auto', effectiveUsd: 5, currency: 'USD', source: 'provider_reported' },
            tokenCategories: categoryTokens,
            costFacts: [
                { kind: 'reported', currency: 'USD', amountUsd: 5, tokens: priced, eventCount: 1, asOfMs: 1, complete: false, source: 'native' },
                { kind: 'unpriced', currency: 'USD', amountUsd: null, tokens: { ...noBreakdown, output: 100, total: 500 },
                    eventCount: 2, asOfMs: 1, complete: false, source: 'native' },
            ],
        }, baseState);
        expect(view.efficiency.costPerMtokUsd).toBe(10_000);
        expect(view.efficiency.cacheHitRatePct).toBe(25);
        expect(view.composition.total).toBe(600);
    });

    describe('buildUsageEfficiency (E-3 headlines)', () => {
        const overview = (input: number, cacheRead: number, total: number, cacheWrite = 0) => ({
            totalTokens: total,
            totalCost: 0,
            tokenBreakdown: { input, output: 0, reasoning: 0, cacheRead, cacheWrite, total },
            costBreakdown: { total: 0 },
            reportCount: 0,
            eventCount: 0,
            activeDays: 0,
            tokensByModel: {},
            costByModel: {},
            costSource: 'legacy' as const,
        });

        it('computes cache-hit rate as cacheRead / all input sent and $/Mtok as effectiveUsd / total × 1e6', () => {
            const efficiency = buildUsageEfficiency(overview(300, 100, 500), {
                mode: 'auto', effectiveUsd: 5, currency: 'USD', source: 'provider_reported',
            });
            expect(efficiency.cacheHitRatePct).toBeCloseTo(25);
            // 5 / 500 × 1e6 = 10,000
            expect(efficiency.costPerMtokUsd).toBeCloseTo(10_000);
            expect(efficiency.currency).toBe('USD');
            // Input written to the cache missed it, as Coach counts it.
            expect(buildUsageEfficiency(overview(100, 900, 2000, 1000), {
                mode: 'auto', effectiveUsd: 5, currency: 'USD', source: 'provider_reported',
            }).cacheHitRatePct).toBeCloseTo(45);
        });

        it('returns null (never 0 or NaN) when the basis is missing', () => {
            const efficiency = buildUsageEfficiency(overview(0, 0, 0), {
                mode: 'auto', effectiveUsd: 0, currency: 'USD', source: 'estimated',
            });
            expect(efficiency.cacheHitRatePct).toBeNull();
            expect(efficiency.costPerMtokUsd).toBeNull();
        });
    });

    it('exposes derivations on the response view model', () => {
        const viewModel = buildUsageAnalyticsViewModel(buildResponseWithSeries(), baseState);
        expect(viewModel.heroTrend.sparkline).toEqual([10, 10, 30, 30]);
        expect(viewModel.heroTrend.delta.direction).toBe('up');
        expect(viewModel.hourRhythm.busiestHour).toBe(14);
        expect(viewModel.composition.segments).toHaveLength(5);
        expect(Object.keys(viewModel.leaderTrends.models)).toContain('claude');
        expect(viewModel.efficiency.costPerMtokUsd).toBe(50_000);
    });

    function buildResponseWithSeries(): UsageAnalyticsQueryResponse {
        const cost = { reportedUsd: 1, estimatedUsd: 1, currency: 'USD', costSource: 'provider_reported', billingContext: 'api_usage' } as const;
        const tokensOf = (tokens: number) => ({ input: tokens, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: tokens });
        const response: UsageAnalyticsQueryResponse = {
            v: 1,
            totals: {
                eventCount: 4,
                tokens: tokensOf(80),
                cost: { reportedUsd: 4, estimatedUsd: 4, currency: 'USD', costSource: 'provider_reported', billingContext: 'api_usage' },
            },
            costFacts: [{ kind: 'reported', currency: 'USD', amountUsd: 4, source: 'provider_reported',
                tokens: tokensOf(80), eventCount: 4, asOfMs: 4, complete: true }],
            series: [
                { bucketStartMs: 0, bucketEndMs: 1, eventCount: 1, tokens: tokensOf(10), cost },
                { bucketStartMs: 1, bucketEndMs: 2, eventCount: 1, tokens: tokensOf(10), cost },
                { bucketStartMs: 2, bucketEndMs: 3, eventCount: 1, tokens: tokensOf(30), cost },
                { bucketStartMs: 3, bucketEndMs: 4, eventCount: 1, tokens: tokensOf(30), cost },
            ],
            insights: {
                activeDays: 2,
                longestStreakDays: 2,
                sessionsUsed: 3,
                messagesUsed: 4,
                modelsTried: 1,
                favoriteModel: { key: 'claude', label: 'Claude' },
                favoriteModelChangeCount: 0,
                busiestMonth: undefined,
                busiestDay: undefined,
                busiestHour: { key: '14', label: '2 PM' },
            },
            activity: { calendarDays: [], weekdayHourBuckets: [{ weekday: 1, hour: 14, eventCount: 4 }] },
            leaders: { agents: [], models: [], sessions: [], projects: [], workspaces: [], engines: [] },
            modelTimeline: [
                { bucketStartMs: 0, bucketEndMs: 1, leaders: [{ key: 'claude', eventCount: 2, tokens: tokensOf(40), cost }] },
                { bucketStartMs: 2, bucketEndMs: 3, leaders: [{ key: 'claude', eventCount: 2, tokens: tokensOf(40), cost }] },
            ],
            messageStats: { sessionCount: 3, messageCount: 4 },
            costPresentation: { mode: 'auto', effectiveUsd: 4, currency: 'USD', source: 'provider_reported' },
        };
        return response;
    }
});

describe('resolveSessionsUsed (D-R2-6 — canonical session count)', () => {
    it('prefers the larger of message-session and usage-session counts (no undercount, no cap regression)', () => {
        // Usage-only sessions (breakdown) exceed message sessions → use the usage count.
        expect(resolveSessionsUsed({
            messageStats: { sessionCount: 1, messageCount: 14 },
            breakdowns: { session: [{ key: 'a' }, { key: 'b' }, { key: 'c' }] },
        } as never)).toBe(3);
        // True distinct count (message stats) exceeds a top-limit-capped breakdown → use it.
        expect(resolveSessionsUsed({
            messageStats: { sessionCount: 42, messageCount: 100 },
            breakdowns: { session: [{ key: 'a' }, { key: 'b' }] },
        } as never)).toBe(42);
        expect(resolveSessionsUsed({} as never)).toBe(0);
    });

    it('keeps the hero and the settings-home banner reading one session count', () => {
        const response = makeSessionCountResponse();
        const hero = buildUsageAnalyticsViewModel(response, baseState).hero;
        // Both surfaces derive sessions from insights.sessionsUsed → resolveSessionsUsed.
        expect(hero.sessions).toBe(resolveSessionsUsed(response));
        expect(hero.sessions).toBe(3);
    });
});

describe('buildUsageAgentTrends (D-R2-8 — agent leader sparklines)', () => {
    const bucket = (leaders: Array<{ key: string; totalTokens: number }>): UsageAnalyticsTimelineBucket => ({
        bucketStartMs: 0,
        bucketEndMs: 1,
        leaders: leaders.map((l) => ({ key: l.key, label: l.key, eventCount: 1, totalTokens: l.totalTokens, totalCost: 0 })),
    });

    it('re-keys the engine timeline to the agent grain so agent rows match their trend', () => {
        const engineTimeline: UsageAnalyticsTimelineBucket[] = [
            bucket([{ key: 'claude:local', totalTokens: 10 }, { key: 'codex', totalTokens: 5 }]),
            bucket([{ key: 'claude:remote', totalTokens: 20 }, { key: 'codex', totalTokens: 7 }]),
        ];
        const trends = buildUsageAgentTrends(engineTimeline);
        // 'claude' aggregates local+remote per bucket; keyed by bare agentId (matches breakdowns.agents).
        expect(trends.claude).toEqual([10, 20]);
        expect(trends.codex).toEqual([5, 7]);
    });

    it('returns an empty map for an empty timeline', () => {
        expect(buildUsageAgentTrends([])).toEqual({});
    });
});

function makeSessionCountResponse(): UsageAnalyticsQueryResponse {
    return {
        v: 1,
        totals: {
            tokens: { input: 100, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 100 },
            cost: { reportedUsd: 1, estimatedUsd: 1, currency: 'USD' },
            eventCount: 14,
        },
        series: [],
        breakdowns: {
            session: ['a', 'b', 'c'].map((key) => ({
                key,
                label: key,
                eventCount: 4,
                tokens: { input: 10, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 10 },
                cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' },
            })),
        },
        messageStats: { sessionCount: 1, messageCount: 14 },
    } as never;
}
