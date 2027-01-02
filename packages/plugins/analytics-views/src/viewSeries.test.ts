import { describe, expect, it } from 'vitest';
import type { DatabaseStatementResultV1 } from '@happier-dev/plugin-sdk/database';
import { projectAnalyticsViewSeries, projectDatabaseViewChartRows, projectNativeAnalyticsBucketChart, projectNativeAnalyticsConversionSeries, projectNativeAnalyticsTrendSeries } from './viewSeries.js';

const day = 86_400_000;
const week = 7 * day;
const start = Date.UTC(2026, 9, 5);
const queryRef = { ownerAccountId: 'data-owner', rowId: 'weekly-orders-v3', revision: 3 };
const mapping = { periodColumn: 'week_start', measureColumn: 'orders', granularity: 'week' } as const;

function rows(
    values: ReadonlyArray<readonly [number, number]>,
    completeness: DatabaseStatementResultV1['completeness'] = { complete: true },
): DatabaseStatementResultV1 {
    return {
        columns: [
            { name: 'week_start', nativeType: 'timestamp', semanticType: 'temporal' },
            { name: 'orders', nativeType: 'bigint', semanticType: 'integer' },
        ],
        rows: values.map(([from, value]) => ({ cells: [
            { type: 'temporal', nativeType: 'timestamp', value: new Date(from).toISOString().replace('T', ' ').slice(0, -1) },
            { type: 'integer', value: String(value) },
        ] })),
        completeness,
    };
}

describe('analytics view series projection', () => {
    it('projects complete empty event periods as zero while keeping a partial period separate', () => {
        const bucketMs = 3_600_000;
        const viewRef = { dataViewId: 'native-view', revision: 3 };
        const result = projectNativeAnalyticsTrendSeries({
            viewRef, measure: 'events', bucketMs, range: { from: start, to: start + 3.5 * bucketMs },
            result: {
                totalEvents: 19, uniqueActors: null, buckets: [
                    { at: start, events: 3, uniqueActors: null },
                    { at: start + bucketMs, events: 7, uniqueActors: null },
                    { at: start + 3 * bucketMs, events: 9, uniqueActors: null },
                ],
            },
        });
        expect(result).toEqual({
            periods: [
                { period: { from: start, to: start + bucketMs }, value: 3 },
                { period: { from: start + bucketMs, to: start + 2 * bucketMs }, value: 7 },
                { period: { from: start + 2 * bucketMs, to: start + 3 * bucketMs }, value: 0 },
            ],
            incompleteCurrentPeriod: { from: start + 3 * bucketMs, to: start + 4 * bucketMs },
            provenance: { queryRef: viewRef, completeness: { complete: true } },
        });
    });

    it('leaves expired and partly retained days out of a comparison and preserves the retained zero', () => {
        const range = { from: start, to: start + 4 * day };
        const result = projectNativeAnalyticsTrendSeries({
            viewRef: { dataViewId: 'native-view', revision: 3 }, measure: 'events', bucketMs: day, range,
            result: {
                retainedSince: start + day + 1,
                totalEvents: 4, uniqueActors: null,
                buckets: [{ at: start + 3 * day, events: 4, uniqueActors: null }],
            },
        });
        expect(result).toMatchObject({
            periods: [
                { period: { from: start + 2 * day, to: start + 3 * day }, value: 0 },
                { period: { from: start + 3 * day, to: start + 4 * day }, value: 4 },
            ],
            missingPeriods: [{ from: start, to: start + 2 * day }],
        });
    });

    it('leaves out expired chart buckets even when the warehouse still returns them before cleanup', () => {
        const observedAtMs = start + 4 * day;
        const result = projectNativeAnalyticsBucketChart([
            { at: start, events: 3 }, { at: start + 3 * day, events: 4 },
        ], bucket => bucket.events, {
            since: start, until: observedAtMs, observedAtMs, bucketMs: day, retainedSince: start + day + 1,
        }, true);
        expect(result.rows).toEqual([
            { key: new Date(start + 2 * day).toISOString(), value: 0, partial: false },
            { key: new Date(start + 3 * day).toISOString(), value: 4, partial: false },
        ]);
    });

    it('keeps suppressed native actor counts unknown', () => {
        const viewRef = { dataViewId: 'native-view', revision: 3 };
        const range = { from: start, to: start + day };
        const result = projectNativeAnalyticsTrendSeries({
            viewRef, measure: 'uniqueActors', bucketMs: day, range,
            result: { totalEvents: 1, uniqueActors: null, buckets: [{ at: start, events: 1, uniqueActors: null }] },
        });
        expect(result).toMatchObject({ periods: [], missingPeriods: [range] });
    });

    it('returns seven complete UTC week samples beyond 30 days, orders them, and flags the trailing partial week', () => {
        const expected = Array.from({ length: 7 }, (_, index) => {
            const from = start + week * index;
            return { period: { from, to: from + week }, value: index };
        });
        const source = rows([...expected].reverse().map(({ period, value }) => [period.from, value]));
        source.rows.push(...rows([[start + 7 * week, 100]]).rows);
        const series = projectAnalyticsViewSeries({
            queryRef, mapping, range: { from: start, to: start + 7 * week + day }, result: source,
        });
        expect(series).toEqual({
            periods: expected,
            incompleteCurrentPeriod: { from: start + 7 * week, to: start + 8 * week },
            provenance: { queryRef, completeness: { complete: true } },
        });
    });

    it('reports an interior week without a row and keeps the response-envelope truncation explicit', () => {
        const completeness = { complete: false, reason: 'response_envelope' } as const;
        const series = projectAnalyticsViewSeries({
            queryRef, mapping, range: { from: start, to: start + 7 * week },
            result: rows([[start, 12], [start + 2 * week, 0]], completeness),
        });
        expect(series).toEqual({
            periods: [
                { period: { from: start, to: start + week }, value: 12 },
                { period: { from: start + 2 * week, to: start + 3 * week }, value: 0 },
            ],
            missingPeriods: [{ from: start + week, to: start + 2 * week }],
            truncatedTail: { from: start + 3 * week, to: start + 7 * week },
            provenance: { queryRef, completeness },
        });
    });

    it.each([
        { values: [[start + day, 3]], unavailable: 'period_start_unaligned' },
        { values: [[start, 2], [start, 3]], unavailable: 'period_start_unaligned' },
    ] as const)('reports $unavailable when periods cannot be compared', ({ values, unavailable }) => {
        const series = projectAnalyticsViewSeries({
            queryRef, mapping, range: { from: start, to: start + week }, result: rows(values),
        });
        expect(series).toEqual({ unavailable, provenance: { queryRef, completeness: { complete: true } } });
    });

    it('marks only the period that is still running, not one the chosen range cuts', () => {
        const partials = (range: { from: number; to: number }, observedAtMs: number) => {
            const chart = projectDatabaseViewChartRows({
                mapping: { ...mapping, granularity: 'day' }, range, observedAtMs,
                result: rows([[start, 1], [start + day, 2], [start + 2 * day, 3]]),
            });
            if ('unavailable' in chart) throw new Error(chart.unavailable);
            return chart.rows.map(row => row.partial);
        };
        // Midnight in Amsterdam: the range starts and ends inside a UTC day.
        const range = { from: start - day / 12 + day, to: start - day / 12 + 3 * day };
        expect(partials(range, start + 2.5 * day)).toEqual([false, false, true]);
        expect(partials(range, start + 9 * day)).toEqual([false, false, false]);
    });

    it('reads a day written as text as that UTC day', () => {
        const result = rows([[start, 12], [start + day, 7]]);
        for (const [index, row] of result.rows.entries()) {
            row.cells[0] = { type: 'text', value: new Date(start + index * day).toISOString().slice(0, 10) };
        }
        const dayMapping = { ...mapping, granularity: 'day' } as const;
        const range = { from: start, to: start + 2 * day };
        expect(projectAnalyticsViewSeries({ queryRef, mapping: dayMapping, range, result })).toMatchObject({ periods: [
            { period: { from: start, to: start + day }, value: 12 },
            { period: { from: start + day, to: start + 2 * day }, value: 7 },
        ] });
        result.rows[1]!.cells[0] = { type: 'text', value: '06/10/2026' };
        expect(projectAnalyticsViewSeries({ queryRef, mapping: dayMapping, range, result }))
            .toMatchObject({ unavailable: 'period_start_unaligned' });
    });

    it('returns typed unavailable for an ambiguous named column or a nonnumeric measure', () => {
        const result = rows([[start, 12]]);
        const range = { from: start, to: start + week };
        expect(projectAnalyticsViewSeries({
            queryRef, mapping, range,
            result: { ...result, columns: [result.columns[0]!, result.columns[0]!] },
        })).toMatchObject({ unavailable: 'mapped_columns_missing' });
        result.rows[0]!.cells[1] = { type: 'text', value: '12' };
        expect(projectAnalyticsViewSeries({ queryRef, mapping, range, result }))
            .toMatchObject({ unavailable: 'measure_not_numeric' });
    });
});

it('retains the saved query’s population beside each complete measurement', () => {
    const input = rows([[start, 3], [start + week, 1]]);
    const result = projectAnalyticsViewSeries({
        queryRef, mapping: { ...mapping, countColumn: 'visitors' },
        range: { from: start, to: start + 2 * week },
        result: {
            ...input,
            columns: [...input.columns, { name: 'visitors', nativeType: 'bigint', semanticType: 'integer' }],
            rows: input.rows.map((row, index) => ({ cells: [...row.cells,
                index === 0 ? { type: 'integer', value: '470' } : { type: 'null' },
            ] })),
        },
    });
    expect(result).toMatchObject({ periods: [
        { period: { from: start, to: start + week }, value: 3, sampleCount: 470 },
        { period: { from: start + week, to: start + 2 * week }, value: 1 },
    ] });
    expect(result).not.toHaveProperty('periods.1.sampleCount');
});

it('keeps neighbouring funnel closes and their own seven-day denominators', () => {
    const viewRef = { artifactId: 'conversions', revision: { headerVersion: 1, bodyVersion: 1 } };
    expect(projectNativeAnalyticsConversionSeries({
        range: { from: start, to: start + 9 * day }, bucketMs: day, observedAtMs: start + 8 * day,
        viewRef, rollingWindowDays: 7, result: {
            definition: null, steps: [], medianSecondsToConvert: null, conversionBuckets: [
                { at: start, conversionFromStart: 1 / 2, sampleCount: 2 },
                { at: start + day, conversionFromStart: 1 / 20, sampleCount: 20 },
                { at: start + 2 * day, conversionFromStart: 1 / 4, sampleCount: 4 },
            ],
        },
    })).toMatchObject({ periods: [
        { period: { from: start, to: start + week }, value: 1 / 2, sampleCount: 2 },
        { period: { from: start + day, to: start + week + day }, value: 1 / 20, sampleCount: 20 },
    ] });
});
