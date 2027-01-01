import { MAX_PLUGIN_DECLARATIVE_DOCUMENT_PLAIN_VALUES_V1 } from '@happier-dev/plugin-sdk/ui';
import { describe, expect, it, vi } from 'vitest';

import { encodeAnalyticsViewArtifact, openAnalyticsViewArtifact } from './viewArtifact.js';
import { isDatabaseQueryAnalyticsViewV1, resolveAnalyticsViewDefinitionV1 } from './viewContract.js';
import { readProductAnalyticsChart } from './viewProductAnalytics.js';
import { MAX_FILLED_CHART_PERIODS } from './viewSeries.js';

const savedAt = Date.UTC(2026, 11, 31, 1, 26);
const openedAt = Date.UTC(2026, 11, 31, 10);
const period = { since: Date.UTC(2026, 11, 30, 1, 26), until: savedAt };
const rolled = { since: Date.UTC(2026, 11, 30, 10), until: openedAt };
const range = { from: Date.UTC(2026, 11, 11), to: Date.UTC(2026, 11, 13) };
const bucketMs = 3_600_000;
const input = { serverId: 'home', environmentId: 'prod', ...period };
const trend = { totalEvents: 0, uniqueActors: 0, buckets: [] };
const breakdown = { rows: [], hasMore: false };
const visits = { visits: 0, bounces: 0, buckets: [] };
const overview = {
    trend, previous: trend, pageviews: trend, visitMetrics: { current: visits, previous: visits },
    breakdowns: { device: breakdown, service: breakdown, path: null, referrer: null, event: null, browser: null },
};
const steps = [{ event: 'start' }, { event: 'finish' }];
const cases = [
    { query: { operation: 'trend', input: { ...input, event: '$pageview', bucketMs } }, measure: 'events', result: trend },
    { query: { operation: 'overview', input: { ...input, bucketMs, limit: 1, includeVisitMetrics: true } }, measure: 'visits', result: overview },
    { query: { operation: 'breakdown', input: { ...input, dimension: { kind: 'path' }, limit: 10 } }, measure: 'events', result: breakdown },
    { query: { operation: 'funnel', input: { ...input, steps, bucketMs } }, measure: 'conversionFromStart',
        result: { definition: null, steps: [], conversionBuckets: [] } },
] as const;

describe.each([false, true])('Product Analytics chart (collector=%s)', collector => {
    it.each(cases)('rolls a saved $query.operation window at each open and honors an explicit period', async test => {
        const { measure, result } = test;
        const { operation } = test.query;
        const query = operation === 'funnel' && collector
            ? { operation, input: { ...input, funnelId: 'checkout', comparisonBucketMs: bucketMs } } as const
            : test.query;
        const definition = resolveAnalyticsViewDefinitionV1({
            title: 'Recent activity',
            source: { kind: 'product-analytics', query, ...(collector ? { collectorMachineId: 'collector' } : {}) },
            presentation: { kind: 'chart', measure },
        });
        const saved = openAnalyticsViewArtifact({
            artifactId: '11111111-1111-4111-8111-111111111111',
            ownerAccountId: 'view-owner', revision: { headerVersion: 1, bodyVersion: 1 },
            access: 'view', publicAudience: 'none', ...encodeAnalyticsViewArtifact(definition),
        });
        if (isDatabaseQueryAnalyticsViewV1(saved) || isDatabaseQueryAnalyticsViewV1(definition)) {
            throw new Error('Expected Product Analytics');
        }
        const execute = vi.fn().mockResolvedValue(collector ? result : { ok: true, result });
        const context = { signal: new AbortController().signal, invokedAtMs: openedAt, chosenMachine: undefined, services: { actions: { execute } } };
        const expectPeriod = (expected: typeof period) => {
            const operand = { ...query.input, ...expected };
            expect(execute.mock.lastCall?.[1]).toEqual(collector ? operand : { operation, input: operand });
        };

        // A preview reads the caller's supplied dates.
        await readProductAnalyticsChart(definition, context);
        expectPeriod(period);

        const tomorrow = { ...context, invokedAtMs: openedAt + 86_400_000 };
        for (const invocation of [context, tomorrow]) {
            const fixed = await readProductAnalyticsChart(saved, invocation, range);
            const expected = { since: range.from, until: range.to };
            expectPeriod(expected);
            expect(fixed).toMatchObject({ source: { query: { input: expected } } });
        }

        const opened = await readProductAnalyticsChart(saved, context);
        expectPeriod(rolled);
        expect(opened).toMatchObject({ observedAtMs: openedAt, source: { query: { input: rolled } } });
        const reopened = await readProductAnalyticsChart(saved, tomorrow);
        const next = { since: openedAt, until: tomorrow.invokedAtMs };
        expectPeriod(next);
        expect(reopened).toMatchObject({ source: { query: { input: next } } });
        expect(saved.source.query.input).toMatchObject(period);
    });
});

it('draws the hours without events as zero, as a number check counts them', async () => {
    const hour = (at: number) => Date.UTC(2026, 11, 31, at);
    const at = (day: number) => new Date(hour(day)).toISOString();
    const read = async (measure: 'events' | 'uniqueActors', buckets: readonly object[], size = bucketMs) => {
        const view = resolveAnalyticsViewDefinitionV1({
            title: 'Visits', presentation: { kind: 'chart', measure },
            source: { kind: 'product-analytics', query: { operation: 'trend', input: { ...input, since: hour(6) + 60_000, until: openedAt + 60_000, event: '$pageview', bucketMs: size } } },
        });
        if (isDatabaseQueryAnalyticsViewV1(view)) throw new Error('Expected Product Analytics');
        const execute = vi.fn().mockResolvedValue({ ok: true, result: { totalEvents: 5, uniqueActors: 2, buckets } });
        const result = await readProductAnalyticsChart(view,
            { signal: new AbortController().signal, invokedAtMs: openedAt + 60_000, chosenMachine: undefined, services: { actions: { execute } } });
        return 'chart' in result ? result.chart.rows : [];
    };
    const buckets = [{ at: hour(7), events: 3, uniqueActors: 2 }, { at: hour(10), events: 2, uniqueActors: null }];

    expect(await read('events', buckets)).toEqual([
        { key: at(6), value: 0, partial: false }, { key: at(7), value: 3, partial: false }, { key: at(8), value: 0, partial: false },
        { key: at(9), value: 0, partial: false }, { key: at(10), value: 2, partial: true },
    ]);
    // A hidden number of people is unknown, not zero, and a View without any event keeps its empty state.
    expect(await read('uniqueActors', buckets)).toEqual([{ key: at(7), value: 2, partial: false }]);
    expect(await read('events', [])).toEqual([]);
    // Seconds over four hours would fill the widget and cut its newest numbers, so that chart keeps only what was counted.
    expect(await read('events', buckets, 1_000)).toHaveLength(2);
    const valuesPerRow = 1 + Object.keys({ key: '', value: 0, partial: false }).length;
    expect(MAX_FILLED_CHART_PERIODS * valuesPerRow).toBeLessThanOrEqual(MAX_PLUGIN_DECLARATIVE_DOCUMENT_PLAIN_VALUES_V1 / 2);
});
