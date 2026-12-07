import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it } from 'vitest';
import { StackedSeriesChart, type HappierSeries } from '@happier-dev/plugin-ui/presentation';
import { pressTestInstance, renderScreen } from '@/dev/testkit';
import { projectPluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { lightTheme } from '@/theme';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { fillUsageMixCalendar, fillUsageTrendCalendar, usageAxisTicks, usageSeriesValueFormatters, usageSourceTimelineSeries, usageVolumeSeries, useUsageSeriesLens } from './usageSeriesPresentation';
import { aggregateUsageContributionCosts } from '@happier-dev/protocol/usage/usageAggregation';
import { UsageAnalyticsQueryRequestSchema, UsageAnalyticsQueryResponseSchema, type UsageAnalyticsCoverage, type UsageAnalyticsQueryResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { projectUsagePageCost } from '@happier-dev/protocol/usage/usageCostFacts';
import { buildUsageLeaderList } from '@happier-dev/protocol/usage/usageLeaderProjection';
import { projectUsageAnalyticsSummary } from '@happier-dev/protocol/usage/usageSummary';
import { ScrubLens, type ScrubLensContent } from './UsageScrubLens';

const coverage = (startMs: number, endMs: number, complete: boolean): UsageAnalyticsCoverage => ({
    status: complete ? 'complete' : 'partial', reasons: complete ? [] : ['incomplete_history'], sources: [],
    missingDimensions: [], ranked: [], range: { startMs, endMs, complete },
});

const lensSeries = [
    { id: 'claude', label: 'Claude Code', color: '#111', points: [{ id: 'mon', x: 1, label: 'Mon', y: 1200 }, { id: 'tue', x: 2, label: 'Tue', y: 300 }] },
    { id: 'codex', label: 'Codex', color: '#222', points: [{ id: 'mon', x: 1, label: 'Mon', y: 800 }, { id: 'tue', x: 2, label: 'Tue', y: null }] },
];
function LensChart(props: Readonly<{ series?: readonly HappierSeries[] }>) {
    const series = props.series ?? lensSeries;
    const lens = useUsageSeriesLens({ series, gapLabel: t('usage.board.howYouWork.notRecorded'), gapBucketIds: ['tue'], format: (value) => `${value} tok`, accentColor: lightTheme.colors.text.primary,
        footer: 'API-equivalent', testID: 'lens' });
    return <StackedSeriesChart theme={projectPluginUiTheme(lightTheme)} label="Tokens" series={series} variant="bar" size="full"
        width={320} showReadout={false} testID="chart" {...lens} />;
}

describe('the all-series lens', () => {
    it('shows every series exactly, with the bucket total only when every part is known', async () => {
        const screen = await renderScreen(<LensChart />);
        expect(screen.findAllHostsByTestId('lens-lens')).toHaveLength(0);
        // The chart's own selection (keyboard focus, a press) is where the lens reads.
        act(() => pressTestInstance(screen.findByTestId('chart-bucket-mon'), 'bucket'));
        const text = screen.getTextContent();
        expect(text).toContain('Mon');
        expect(text).toContain('Claude Code');
        expect(text).toContain('1200 tok');
        expect(text).toContain('800 tok');
        expect(text).toContain('2000 tok');
        expect(text).toContain('API-equivalent');
        act(() => pressTestInstance(screen.findByTestId('chart-bucket-tue'), 'bucket'));
        // An unknown part is said, and no total is made up around it.
        expect(screen.getTextContent()).toContain('300 tok');
        expect(screen.getTextContent()).not.toContain('2000 tok');
        const lens = screen.findByTestId('lens-lens')!;
        expect(lens).toBeTruthy();
        // Read only the painted lens: a fabricated partial total would add another value here.
        const lensText = lens.findAllByType(Text).map(node => node.props.children);
        expect(lensText).toContain(t('usage.board.howYouWork.notRecorded'));
        expect(lensText.filter(value => typeof value === 'string' && value.endsWith(' tok'))).toEqual(['300 tok']);
    });
});

describe('usage projection into the shared series renderer', () => {
    it.each(['tokens', 'cost'] as const)('keeps the five leading %s series and conserves everything else in Other', (metric) => {
        const leader = (key: string, value: number) => {
            const tokens = { input: value, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: value };
            const cost = { reportedUsd: value, estimatedUsd: null, currency: 'USD', costSource: 'provider_reported' as const };
            return { key, eventCount: 1, tokens, cost, sources: [{ source: 'runtime', path: 'runtime' as const,
                execution: 'happier' as const, eventCount: 1, tokens, cost }] };
        };
        const { series } = usageSourceTimelineSeries({
            timeline: [
                { bucketStartMs: 0, bucketEndMs: 10, leaders: [leader('a', 1), leader('b', 2), leader('c', 3), leader('d', 4), leader('e', 5), leader('f', 6)] },
                { bucketStartMs: 10, bucketEndMs: 20, leaders: [leader('a', 10), leader('g', 11)] },
                { bucketStartMs: 20, bucketEndMs: 30, leaders: [leader('f', 1)] },
            ],
            range: null, metric, costSelection: { kind: 'reported', currency: 'USD' },
            dimensionKey: key => key, label: key => key, color: () => 'ink', bucketLabel: String,
        });
        expect(series.map(entry => entry.id)).toEqual(['a', 'g', 'f', 'e', 'd', '__other__']);
        expect(series.at(-1)?.points.map(point => point.y)).toEqual([5, null, null]);
        expect(series.at(-1)?.sourceDetails?.['0']?.map(part => part.value).sort()).toEqual([2, 3]);
        expect([0, 1, 2].map(index => series.reduce((sum, entry) => sum + (entry.points[index]?.y ?? 0), 0))).toEqual([21, 21, 1]);
    });
    it('shows zero for a recorded bucket without the selected Agent and leaves unread buckets unknown', () => {
        const day = 86_400_000;
        const tokens = { input: 12, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 12 };
        const cost = { reportedUsd: 1, estimatedUsd: null, currency: 'USD' };
        const { series } = usageSourceTimelineSeries({
            timeline: [{ bucketStartMs: 0, bucketEndMs: day, leaders: [
                { key: 'codex', eventCount: 1, tokens, cost, sources: [
                    { source: 'runtime', path: 'runtime', execution: 'happier', eventCount: 1, tokens, cost },
                ] },
            ] }],
            range: { startMs: 0, endMs: 3 * day, granularity: 'day', timeZoneOffsetMinutes: 0 },
            coverage: coverage(0, 3 * day, false), recordedBucketStarts: new Set([0, day]),
            metric: 'tokens', costSelection: null, dimensionKey: key => key, label: key => key,
            color: () => 'ink', bucketLabel: String,
        });
        expect(series[0]?.points.map(point => point.y)).toEqual([12, 0, null]);
    });
    it('retains known source measurements beside unknown source partitions', () => {
        const cost = { reportedUsd: null, estimatedUsd: null, currency: 'USD' };
        const unknown = { input: null, output: null, reasoning: null, cacheRead: null, cacheWrite: null, total: null };
        const known = { ...unknown, total: 12 };
        const { series } = usageSourceTimelineSeries({ timeline: [{ bucketStartMs: 0, bucketEndMs: 10, leaders: [
            { key: 'claude:local', eventCount: 1, tokens: unknown, cost, sources: [
                { source: 'native', path: 'native', execution: 'outside', eventCount: 1, tokens: unknown, cost },
                { source: 'runtime', path: 'runtime', execution: 'happier', eventCount: 1, tokens: known, cost },
            ] },
        ] }], range: null, metric: 'tokens', costSelection: null, dimensionKey: key => key.split(':')[0]!,
            label: key => key, color: () => 'ink', bucketLabel: String });
        expect(series[0]?.points[0]?.y).toBe(12);
        expect(series[0]?.sourceDetails?.['0']?.map(part => part.value)).toEqual([null, 12]);
    });

    it('tells apart captures that share a title by how each was counted (lab fidelity D14)', () => {
        const cost = { reportedUsd: null, estimatedUsd: null, currency: 'USD' };
        const tokens = (total: number) => ({ input: total, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total });
        // A live capture and its log replay are both "usage" for the same Agent and execution.
        const project = (paths: readonly ('runtime' | 'native')[]) => usageSourceTimelineSeries({ timeline: [{ bucketStartMs: 0, bucketEndMs: 10,
            leaders: [{ key: 'codex:local', eventCount: 2, tokens: tokens(63_400), cost, sources: paths.map((path, index) => (
                { source: path, path, execution: 'happier' as const, eventCount: 1, tokens: tokens(index === 0 ? 63_400 : 0), cost })) }] }],
            range: null, metric: 'tokens', costSelection: null, dimensionKey: key => key.split(':')[0]!,
            label: key => key, color: () => 'ink', bucketLabel: String }).series[0]!.sourceDetails!['0']!;
        const both = project(['native', 'runtime']);
        expect(new Set(both.map(part => part.label)).size).toBe(2);
        expect(both.map(part => part.label).join('\n')).toContain(t('usage.board.page.sourceKindFromLogs'));
        // A capture with no look-alike keeps its plain name.
        expect(project(['native'])[0]!.label).not.toContain(t('usage.board.page.sourceKindFromLogs'));
    });

    it.each(['tokens', 'cost'] as const)('combines repeated engine source partitions with unique stable lens keys for %s', async (metric) => {
        const tokens = { input: 5, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 5 };
        const cost = { reportedUsd: 0, estimatedUsd: 9, currency: 'USD' };
        // These distinct raw sources can share a title (native/runtime both say Usage).
        const sources = ['claude-assistant-usage', 'claude-sdk-result', 'native', 'runtime'].map(source => ({
            source, path: 'unknown' as const, execution: 'unknown' as const, eventCount: 1, tokens, cost,
        }));
        const leaders = ['claude:local', 'claude:remote', 'codex:local'].map(key => ({ key, eventCount: 4,
            tokens: { ...tokens, input: 20, total: 20 }, cost: { ...cost, estimatedUsd: 36 }, sources }));
        const project = (entries: typeof leaders) => usageSourceTimelineSeries({
            timeline: [{ bucketStartMs: 0, bucketEndMs: 10, leaders: entries }], range: null, metric,
            costSelection: { kind: 'estimated', currency: 'USD', mode: 'auto' },
            dimensionKey: key => key.split(':')[0]!, label: key => key, color: () => 'ink', bucketLabel: String,
        }).series;
        const series = project(leaders);
        const claude = series.find(entry => entry.id === 'claude')!;
        const screen = await renderScreen(<LensChart series={series} />);
        const rows: ScrubLensContent['rows'] = screen.findByType(ScrubLens).props.resolveContent(0)!.rows;
        expect(new Set(rows.map(row => row.id ?? row.label)).size).toBe(rows.length);
        expect(rows.every(row => row.id !== undefined)).toBe(true);
        expect(claude.sourceDetails?.['0']).toHaveLength(sources.length);
        expect(claude.sourceDetails?.['0']?.map(part => part.value)).toEqual(sources.map(() => metric === 'tokens' ? 10 : 18));
        const before = rows.map(row => ({ id: row.id, label: row.label, value: row.value }));
        await screen.update(<LensChart series={project([...leaders].reverse())} />);
        const nextRows: ScrubLensContent['rows'] = screen.findByType(ScrubLens).props.resolveContent(0)!.rows;
        expect(nextRows.map(row => ({ id: row.id, label: row.label, value: row.value })))
            .toEqual(expect.arrayContaining(before));
    });
    it.each([
        { name: 'unpriced', amount: null, currency: 'USD', label: 'usage.board.page.costRowPartUnpriced' },
        { name: 'other-currency', amount: 4, currency: 'EUR', label: 'usage.board.page.costBasisUnavailable' },
    ] as const)('keeps the $name explanation in either engine order after rich or compact delivery', async ({ amount, currency, label }) => {
        const tokens = { input: 5, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 5 };
        const contribution = (backendMode: string, reportedUsd: number | null, currency: string) => ({
            id: backendMode, eventCount: 1, observedAtMs: 1, agentId: 'codex', backendMode,
            sessionId: null, turnId: null, modelId: null, machineId: null, projectKey: null, workspaceId: null,
            source: 'runtime', sourceContext: { path: 'runtime' as const, execution: 'happier' as const },
            tokens, cost: { reportedUsd, estimatedUsd: null, currency },
        });
        const contributions = [contribution('local', 3, 'USD'), contribution('remote', amount, currency)];
        const rich: UsageAnalyticsQueryResponse = { v: 1, contributions,
            totals: { eventCount: contributions.length, tokens: { ...tokens, input: 10, total: 10 },
                cost: aggregateUsageContributionCosts(contributions, 'reported') },
            engineTimeline: [{ bucketStartMs: 0, bucketEndMs: 10,
                leaders: buildUsageLeaderList(contributions, 'engine', 2, 'reported', new Map(), true)! }],
        };
        const { selection, accounting } = projectUsagePageCost(rich, 'reported');
        expect(selection).toMatchObject({ kind: 'reported', currency: 'USD', mode: 'reported' });
        const request = UsageAnalyticsQueryRequestSchema.parse({ costMode: 'reported' });
        const compact = UsageAnalyticsQueryResponseSchema.parse(JSON.parse(JSON.stringify(projectUsageAnalyticsSummary(accounting, request))));

        for (const [delivery, response] of [['rich', accounting], ['compact', compact]] as const) {
            const bucket = response.engineTimeline![0]!;
            const project = (leaders: typeof bucket.leaders) => usageSourceTimelineSeries({
                timeline: [{ ...bucket, leaders }], range: null, metric: 'cost', costSelection: selection,
                dimensionKey: key => key.split(':')[0]!, label: key => key, color: () => 'ink', bucketLabel: String,
            }).series;
            const screen = await renderScreen(<LensChart series={project(bucket.leaders)} />);
            const readSource = () => {
                const rows: ScrubLensContent['rows'] = screen.findByType(ScrubLens).props.resolveContent(0)!.rows;
                expect(rows).toHaveLength(2);
                return rows[1]!;
            };
            const forward = readSource();
            await screen.update(<LensChart series={project([...bucket.leaders].reverse())} />);
            const reverse = readSource();

            expect(forward).toMatchObject({ value: '3 tok' });
            expect(reverse).toEqual(forward);
            expect.soft(forward.label, delivery).toContain(t(label));
            await screen.unmount();
        }
    });

    it('retains known cost from older unpartitioned buckets beside source-partitioned buckets', () => {
        const tokens = { input: 5, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 5 };
        const cost = { reportedUsd: 0, estimatedUsd: 9, currency: 'USD', costSource: 'pricing_estimate' as const };
        const { series } = usageSourceTimelineSeries({ timeline: [
            { bucketStartMs: 0, bucketEndMs: 10, leaders: [{ key: 'claude', eventCount: 1, tokens, cost }] },
            { bucketStartMs: 10, bucketEndMs: 20, leaders: [{ key: 'claude', eventCount: 1, tokens, cost,
                sources: [{ source: 'native', path: 'native', execution: 'outside', eventCount: 1, tokens, cost }] }] },
        ], range: null, metric: 'cost', costSelection: { kind: 'estimated', currency: 'USD', mode: 'auto' },
        dimensionKey: key => key, label: key => key, color: () => 'ink', bucketLabel: String });
        expect(series[0]?.points.map(point => point.y)).toEqual([9, 9]);
        expect(series[0]?.fillPattern).toBeUndefined();
    });
    it('keeps the token value unavailable for an unpartitioned bucket without token measurements', () => {
        const tokens = { input: 5, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 5 };
        const cost = { reportedUsd: 0, estimatedUsd: 9, currency: 'USD', costSource: 'pricing_estimate' as const };
        const { series, bucketFacts } = usageSourceTimelineSeries({ timeline: [
            { bucketStartMs: 0, bucketEndMs: 10, leaders: [{ key: 'claude', eventCount: 1, cost }] },
            { bucketStartMs: 10, bucketEndMs: 20, leaders: [{ key: 'claude', eventCount: 1, tokens, cost,
                sources: [{ source: 'native', path: 'native', execution: 'outside', eventCount: 1, tokens, cost }] }] },
        ], range: null, metric: 'tokens', costSelection: null, collectBucketFacts: true,
        dimensionKey: key => key, label: key => key, color: () => 'ink', bucketLabel: String });
        expect(series[0]?.points.map(point => point.y)).toEqual([null, 5]);
        expect(bucketFacts?.incompleteBucketStarts.has(0)).toBe(true);
    });
    it.each(['tokens', 'cost'] as const)('fills an absent Agent with zero only in recorded %s buckets', (metric) => {
        const day = 86_400_000;
        const tokens = { input: 5, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 5 };
        const cost = { reportedUsd: 2, estimatedUsd: null, currency: 'USD' as const, costSource: 'provider_reported' as const };
        const source = { source: 'runtime', path: 'runtime' as const, execution: 'happier' as const, eventCount: 1, tokens, cost };
        const bucket = (index: number, key: string, partitioned = true) => ({
            bucketStartMs: index * day, bucketEndMs: (index + 1) * day,
            leaders: [{ key, eventCount: 1, tokens, cost, ...(partitioned ? { sources: [source] } : {}) }],
        });
        const partial = coverage(0, 4 * day, false);
        const project = (evidence: UsageAnalyticsCoverage) => usageSourceTimelineSeries({
            timeline: [bucket(0, 'claude'), bucket(1, 'codex'), bucket(3, 'codex', false)],
            range: { startMs: 0, endMs: 4 * day, granularity: 'day', timeZoneOffsetMinutes: 0 },
            coverage: evidence, metric, costSelection: { kind: 'reported', currency: 'USD' }, collectBucketFacts: true,
            dimensionKey: key => key, label: key => key, color: () => 'ink', bucketLabel: String,
        });
        const actual = project(partial);
        const amount = metric === 'tokens' ? 5 : 2;
        expect(Object.fromEntries(actual.series.map(series => [series.id, series.points.map(point => point.y)]))).toEqual({
            claude: [amount, 0, null, null], codex: [0, amount, null, amount],
        });
        expect([...actual.bucketFacts!.incompleteBucketStarts]).toEqual([]);
        const truncated = project({ ...partial, reasons: [...partial.reasons, 'ranked_truncation'] });
        expect(truncated.series.find(series => series.id === 'claude')?.points[1]?.y).toBeNull();
    });

    it('keeps outside execution in the lens without marking measured spans as partial', () => {
        const tokens = { input: 5, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 5 };
        const cost = { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' };
        const { series, bucketFacts } = usageSourceTimelineSeries({
            timeline: [0, 10].map(bucketStartMs => ({
                bucketStartMs, bucketEndMs: bucketStartMs + 10, leaders: [{
                    key: 'codex', eventCount: 1, tokens, cost,
                    sources: [{ source: 'native', path: 'native', execution: 'outside', eventCount: 1, tokens, cost }],
                }],
            })),
            coverage: coverage(0, 20, false), range: null, metric: 'tokens', collectBucketFacts: true,
            costSelection: null, dimensionKey: key => key, label: key => key, color: () => 'ink', bucketLabel: String,
        });
        expect(series[0]?.points.map(point => point.y)).toEqual([5, 5]);
        expect(series[0]?.fillPattern).toBeUndefined();
        expect(series[0]?.sourceDetails?.['0']?.[0]?.execution).toBe('outside');
        expect([...bucketFacts!.incompleteBucketStarts]).toEqual([]);
    });

    it('keeps source appearance orthogonal to dimension hue and missing calendar evidence', () => {
        const day = 86_400_000;
        const tokens = { input: 5, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 5 };
        const cost = { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' };
        const sources = [
            { source: 'runtime', path: 'runtime' as const, execution: 'happier' as const, eventCount: 1, tokens, cost },
            { source: 'native', path: 'native' as const, execution: 'outside' as const, eventCount: 1, tokens, cost },
        ];
        const { series } = usageSourceTimelineSeries({ timeline: [
            { bucketStartMs: 0, bucketEndMs: day, leaders: [
                { key: 'model:local', eventCount: 1, tokens, cost, sources: [sources[0]!] },
                { key: 'model:remote', eventCount: 1, tokens, cost, sources: [sources[1]!] },
            ] },
            { bucketStartMs: day * 2, bucketEndMs: day * 3, leaders: [{ key: 'model:local', eventCount: 1, tokens, cost, sources: [sources[0]!] }] },
        ], range: { startMs: 0, endMs: day * 3, granularity: 'day', timeZoneOffsetMinutes: 0 }, coverage: coverage(0, day * 3, false),
        metric: 'tokens', costSelection: null, dimensionKey: key => key.split(':')[0]!, label: key => key, color: index => `hue-${index}`, bucketLabel: String });
        expect(series.map(entry => ({ color: entry.color, values: entry.points.map(point => point.y) }))).toEqual([
            { color: 'hue-0', values: [10, null, 5] },
        ]);
        expect(series[0]!.label).toBe('model');
        expect(series[0]!.sourceDetails?.['0']?.map(part => ({ execution: part.execution, value: part.value }))).toEqual([
            { execution: 'happier', value: 5 }, { execution: 'outside', value: 5 },
        ]);
        expect(series[0]!.sourceDetails?.['0']?.every(part => !part.label.includes('runtime'))).toBe(true);
        expect(usageSourceTimelineSeries({ timeline: [{ bucketStartMs: 0, bucketEndMs: day, leaders: [{ key: 'old', eventCount: 1, tokens, cost }] }],
            range: null, metric: 'tokens', costSelection: null, dimensionKey: key => key, label: key => key, color: () => 'ink', bucketLabel: String }).series).toEqual([]);
    });
    it('retains older accounting buckets and the current currency in exact selected values', async () => {
        const points = Array.from({ length: 40 }, (_, index) => ({ timestamp: 1_710_000_000 + index * 86_400, tokens: index, cost: index === 0 ? 0.00004 : index, reportCount: 1 }));
        const screen = await renderScreen(<StackedSeriesChart theme={projectPluginUiTheme(lightTheme)} label="Cost"
            series={usageVolumeSeries(points, 'cost', 'Cost EUR', lightTheme.colors.text.link)} variant="bar" size="full" testID="volume" />);
        expect(screen.findAllHostsByTestId('volume-bar-0-0')).toHaveLength(1);
        expect(screen.findByTestId('volume')?.props.accessibilityLabel).toContain('Cost EUR 0.00004');
        const first = screen.findByTestId(`volume-bucket-${points[0]!.timestamp}`);
        act(() => pressTestInstance(first, 'volume-bucket'));
        expect(screen.getTextContent()).toContain('0.00004');
    });
    it('keeps missing request counts unavailable while a witnessed zero remains zero', () => {
        const series = usageVolumeSeries([
            { timestamp: 1, tokens: 5, cost: 0, reportCount: 1 },
            { timestamp: 2, tokens: 5, cost: 0, reportCount: 1, requests: 0 },
        ], 'requests', 'Requests', lightTheme.colors.text.link);
        expect(series[0]!.points.map((point) => point.y)).toEqual([null, 0]);
    });
    it('keeps every calendar day of the shown range, so a quiet day is a gap in its place', () => {
        const day = 86_400_000;
        const start = Date.UTC(2026, 8, 28);
        const bucket = (index: number, tokens: number) => ({ startMs: start + index * day, endMs: start + (index + 1) * day, total: tokens, tokens: [tokens], shares: [1] });
        const mix = { keys: [{ key: 'claude', label: 'Claude', totalTokens: 30 }], buckets: [bucket(0, 10), bucket(3, 20)], total: 30, hasData: true };
        const filled = fillUsageMixCalendar(mix, { startMs: start - day, endMs: start + 4 * day + 1, granularity: 'day', timeZoneOffsetMinutes: 0 }, coverage(start - day, start + 4 * day + 1, true));
        expect(filled.buckets.map((entry) => entry.total)).toEqual([0, 10, 0, 0, 20, 0]);
        expect(filled.buckets.map((entry) => entry.startMs)).toEqual([-1, 0, 1, 2, 3, 4].map((index) => start + index * day));
        expect(filled.buckets[0]!.tokens).toEqual([0]);
        expect(filled.total).toBe(30);
        // An open-ended range starts at the first recorded bucket; nothing is invented before it.
        expect(fillUsageMixCalendar(mix, { endMs: start + 3 * day, granularity: 'day', timeZoneOffsetMinutes: 0 }).buckets).toHaveLength(4);
    });
    it('never drops a recorded bucket that the calendar walk does not meet', () => {
        const day = 86_400_000;
        const start = Date.UTC(2026, 8, 28) + 3_600_000;
        const mix = { keys: [{ key: 'claude', label: 'Claude', totalTokens: 10 }], buckets: [{ startMs: start, endMs: start + day, total: 10, tokens: [10], shares: [1] }], total: 10, hasData: false };
        expect(fillUsageMixCalendar(mix, { startMs: start - 2 * day, endMs: start + day, granularity: 'day', timeZoneOffsetMinutes: 0 })).toBe(mix);
    });
    it('fills quiet days of a trend with a recorded zero in the same calendar', () => {
        const day = 86_400;
        const start = Date.UTC(2026, 8, 28) / 1000;
        const filled = fillUsageTrendCalendar([{ timestamp: start, tokens: 5, cost: 1, reportCount: 1 }, { timestamp: start + 2 * day, tokens: 7, cost: 2, reportCount: 1 }],
            { startMs: start * 1000, endMs: (start + 2 * day) * 1000, granularity: 'day', timeZoneOffsetMinutes: 0 }, coverage(start * 1000, (start + 2 * day) * 1000, true));
        expect(filled.map((point) => point.tokens)).toEqual([5, 0, 7]);
        expect(filled[1]).toMatchObject({ timestamp: start + day, cost: 0, reportCount: 0 });
    });
    it('keeps missing partial-history days unavailable through the exact-value renderer', async () => {
        const day = 86_400_000;
        const start = Date.UTC(2026, 8, 28);
        const range = { startMs: start, endMs: start + 3 * day, granularity: 'day' as const, timeZoneOffsetMinutes: 0 };
        const points = fillUsageTrendCalendar([{ timestamp: start / 1000, tokens: 5, cost: 1, reportCount: 1 }], range,
            coverage(start, start + 3 * day, false));
        expect(points.map(point => point.tokens)).toEqual([5, null, null]);
        const screen = await renderScreen(<StackedSeriesChart theme={projectPluginUiTheme(lightTheme)} label="Tokens"
            series={usageVolumeSeries(points, 'tokens', 'Tokens', lightTheme.colors.text.link)} variant="bar" size="full"
            unknownLabel="Unavailable" testID="partial" />);
        act(() => pressTestInstance(screen.findByTestId(`partial-bucket-${(start + day) / 1000}`), 'partial bucket'));
        expect(screen.getTextContent()).toContain('Unavailable');
    });
    it('fills zero only inside the producer-proven complete interval and excludes the end boundary', () => {
        const day = 86_400_000;
        const start = Date.UTC(2026, 8, 28);
        const range = { startMs: start - day, endMs: start + 3 * day, granularity: 'day' as const, timeZoneOffsetMinutes: 0 };
        const mix = { keys: [{ key: 'claude', label: 'Claude', totalTokens: 10 }], buckets: [{ startMs: start,
            endMs: start + day, tokens: [10], shares: [1], total: 10 }], total: 10, hasData: true };
        const result = fillUsageMixCalendar(mix, range, coverage(start, start + 2 * day, true));
        expect(result.buckets.map(bucket => bucket.tokens)).toEqual([[null], [10], [0], [null]]);
    });
    it('labels bucket instants in the query offset across UTC midnight', () => {
        const start = Date.UTC(2026, 8, 27, 12);
        const series = usageVolumeSeries([{ timestamp: start / 1000, tokens: 1, cost: 0, reportCount: 1 }],
            'tokens', 'Tokens', lightTheme.colors.text.link, 840);
        expect(series[0]!.points[0]!.label).toBe(new Intl.DateTimeFormat(undefined,
            { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(2026, 8, 28))));
    });
});

describe('usage axis ticks', () => {
    const week = ['Oct 10', 'Oct 11', 'Oct 12', 'Oct 13', 'Oct 14', 'Oct 15', 'Oct 16'];
    it('names each label by the bucket it belongs to, never closer than two buckets', () => {
        expect(usageAxisTicks(week, 'Today')).toEqual([
            { label: 'Oct 10', bucket: 0 }, { label: 'Oct 12', bucket: 2 }, { label: 'Oct 14', bucket: 4 }, { label: 'Today', bucket: 6 },
        ]);
        const month = usageAxisTicks(Array.from({ length: 30 }, (_, day) => `d${day}`));
        expect(month.map((tick) => tick.bucket)).toEqual([0, 7, 15, 22, 29]);
        expect(month.every((tick) => tick.label === `d${tick.bucket}`)).toBe(true);
    });
});

// The cost scale read "$12.00 · $6.00 · $0.00" on Costs (M33): a round scale step is a whole amount, and the lab's money
// says whole amounts without cents ("$200", "$130") while a fractional amount keeps its cents ("$4.80").
describe('usageSeriesValueFormatters', () => {
  it('says a whole amount without cents and keeps the cents of a fractional one', () => {
    const { valueFormatter: format, formattedReadings } = usageSeriesValueFormatters('cost', 'USD');
    expect(format(12)).toBe('$12');
    expect(formattedReadings?.(12)).toBe('$12.00');
    expect(format(0)).toBe('$0');
    expect(format(1200)).toBe('$1,200');
    expect(format(4.8)).toBe('$4.80');
    expect(format(27.16)).toBe('$27.16');
    expect(format(0.0042)).toBe('$0.0042');
  });
});
