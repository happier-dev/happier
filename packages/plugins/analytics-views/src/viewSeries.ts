import type { AnalyticsViewVisitMeasureV1, ProductAnalyticsSelectionV1, SavedDatabaseQueryRefV1 } from '@happier-dev/database-protocol/v1';
import { metricPeriodAlignment, readTelemetryVisitBounceRateV1, type DatabaseCellV1, type DatabaseStatementResultV1, type TELEMETRY_ANALYTICS_SCHEMAS_V1, type TelemetryAnalyticsVisitMetricsV1Schema } from '@happier-dev/plugin-sdk/database';

import type { ProtocolSchemaOutput, WorkflowMetricSeriesResultV1ProtocolSchema } from '@happier-dev/plugin-sdk/protocol';

import type { AnalyticsViewSeriesInputV1, AnalyticsViewSeriesMappingV1 } from './viewContract.js';

type MetricSeriesResult = ProtocolSchemaOutput<typeof WorkflowMetricSeriesResultV1ProtocolSchema>;

// The projection only writes `unavailable` on the unavailable arm. The schema also admits open JSON fields.
export type AnalyticsViewSeriesResult = Extract<MetricSeriesResult, { unavailable: unknown }>
    | (Extract<MetricSeriesResult, { periods: unknown }> & { unavailable?: never });

type Period = Readonly<{ from: number; to: number }>;
type ProjectSeriesInput = Readonly<{
    queryRef: SavedDatabaseQueryRefV1;
    mapping: AnalyticsViewSeriesMappingV1;
    range: Period;
    observedAtMs?: number;
    result: DatabaseStatementResultV1;
}>;

const hour = 60 * 60 * 1_000;
export { metricPeriodAlignment as mappedPeriodAlignment };

function isLeapYear(year: number): boolean {
    return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
    if (month === 2) return isLeapYear(year) ? 29 : 28;
    return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

function parseDigits(text: string, start: number, length: number): number {
    let value = 0;
    for (let i = start; i < start + length; i += 1) {
        const code = text.charCodeAt(i) - 48;
        if (code < 0 || code > 9) return -1;
        value = value * 10 + code;
    }
    return value;
}

export function readAlignedTimestamp(raw: string): number {
    // PostgreSQL returns a space separator and can report an hour-only offset.
    // Offset-less TIMESTAMP and DATE values represent UTC period starts here.
    const len = raw.length;
    if (len < 10 || raw.charCodeAt(4) !== 45 || raw.charCodeAt(7) !== 45) return NaN;
    const year = parseDigits(raw, 0, 4);
    const month = parseDigits(raw, 5, 2);
    const day = parseDigits(raw, 8, 2);
    if (year < 0 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return NaN;
    if (len === 10) return Date.UTC(year, month - 1, day);

    const sep = raw.charCodeAt(10);
    if ((sep !== 32 && sep !== 84 && sep !== 116) || len < 19 || raw.charCodeAt(13) !== 58 || raw.charCodeAt(16) !== 58) {
        return NaN;
    }
    const hours = parseDigits(raw, 11, 2);
    const minutes = parseDigits(raw, 14, 2);
    const seconds = parseDigits(raw, 17, 2);
    if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59 || seconds < 0 || seconds > 59) return NaN;

    let pos = 19;
    if (pos < len && raw.charCodeAt(pos) === 46) {
        pos += 1;
        const fracStart = pos;
        while (pos < len && raw.charCodeAt(pos) === 48) pos += 1;
        if (pos === fracStart) return NaN;
    }

    let offsetMs = 0;
    if (pos < len) {
        const tz = raw.charCodeAt(pos);
        if (tz === 90 || tz === 122) {
            if (pos + 1 !== len) return NaN;
        } else if (tz === 43 || tz === 45) {
            const sign = tz === 43 ? 1 : -1;
            const rem = len - pos;
            if (rem === 3) {
                const offH = parseDigits(raw, pos + 1, 2);
                if (offH < 0 || offH > 23) return NaN;
                offsetMs = sign * offH * hour;
            } else if (rem === 5) {
                const offH = parseDigits(raw, pos + 1, 2);
                const offM = parseDigits(raw, pos + 3, 2);
                if (offH < 0 || offH > 23 || offM < 0 || offM > 59) return NaN;
                offsetMs = sign * (offH * 60 + offM) * 60_000;
            } else if (rem === 6 && raw.charCodeAt(pos + 3) === 58) {
                const offH = parseDigits(raw, pos + 1, 2);
                const offM = parseDigits(raw, pos + 4, 2);
                if (offH < 0 || offH > 23 || offM < 0 || offM > 59) return NaN;
                offsetMs = sign * (offH * 60 + offM) * 60_000;
            } else {
                return NaN;
            }
        } else {
            return NaN;
        }
    }
    return Date.UTC(year, month - 1, day, hours, minutes, seconds) - offsetMs;
}

function readMeasure(cell: DatabaseCellV1 | undefined): number {
    if (cell?.type === 'integer' || cell?.type === 'decimal' || cell?.type === 'float') {
        return Number(cell.value);
    }
    return NaN;
}

function uniqueColumn(columns: DatabaseStatementResultV1['columns'], name: string): number {
    const index = columns.findIndex(column => column.name === name);
    return index >= 0 && columns.findIndex((column, i) => i > index && column.name === name) < 0 ? index : -1;
}

export function projectAnalyticsViewSeries({ queryRef, mapping, range, observedAtMs = range.to, result }: ProjectSeriesInput): AnalyticsViewSeriesResult {
    const provenance = { queryRef, completeness: result.completeness };
    const alignment = metricPeriodAlignment(mapping.granularity);
    const { duration, floor } = alignment;
    const start = range.from === floor(range.from) ? range.from : floor(range.from) + duration;
    const end = Math.min(range.to, observedAtMs);
    const completeEnd = floor(end);
    const projection = readMappedDatabasePeriods(result, mapping, alignment, start, completeEnd);
    if ('unavailable' in projection) return { ...projection, provenance };
    return completeSeries({ periods: projection.periods, provenance, start, end, completeEnd, duration, range });
}

function readMappedDatabasePeriods(
    result: DatabaseStatementResultV1, mapping: AnalyticsViewSeriesMappingV1,
    { duration, floor }: ReturnType<typeof metricPeriodAlignment>, start: number, end: number,
): { periods: MetricPoint[] } | { unavailable: 'mapped_columns_missing' | 'period_start_unaligned' | 'measure_not_numeric' } {
    const periodIndex = uniqueColumn(result.columns, mapping.periodColumn);
    const measureIndex = uniqueColumn(result.columns, mapping.measureColumn);
    const countIndex = mapping.countColumn === undefined ? -1 : uniqueColumn(result.columns, mapping.countColumn);
    if (periodIndex < 0 || measureIndex < 0 || periodIndex === measureIndex) {
        return { unavailable: 'mapped_columns_missing' } as const;
    }

    const periods: MetricPoint[] = [];
    let lastFrom = -Infinity;
    let ordered = true;
    let seen: Set<number> | null = null;
    for (let i = 0; i < result.rows.length; i += 1) {
        const cells = result.rows[i]!.cells;
        const period = cells[periodIndex];
        // SQLite keeps dates in TEXT columns; the timestamp parser refuses other text.
        const from = period?.type === 'temporal' || period?.type === 'text' ? readAlignedTimestamp(period.value) : NaN;
        if (!Number.isFinite(from) || from !== floor(from)) {
            return { unavailable: 'period_start_unaligned' } as const;
        }
        if (from < start || from >= end) continue;
        if (ordered) {
            if (from === lastFrom) return { unavailable: 'period_start_unaligned' } as const;
            if (from < lastFrom) {
                ordered = false;
                seen = new Set<number>();
                for (let j = 0; j < periods.length; j += 1) seen.add(periods[j]!.period.from);
                if (seen.has(from)) return { unavailable: 'period_start_unaligned' } as const;
            }
        } else if (seen!.has(from)) {
            return { unavailable: 'period_start_unaligned' } as const;
        }
        const value = readMeasure(cells[measureIndex]);
        if (!Number.isFinite(value)) return { unavailable: 'measure_not_numeric' } as const;
        if (ordered) lastFrom = from;
        else seen!.add(from);
        const sampleCount = readMeasure(cells[countIndex]);
        periods.push({ period: { from, to: from + duration }, value,
            ...(Number.isSafeInteger(sampleCount) && sampleCount >= 0 ? { sampleCount } : {}) });
    }

    if (!ordered) periods.sort((left, right) => left.period.from - right.period.from);
    return { periods };
}

export function projectDatabaseViewChartRows({ mapping, range, observedAtMs, result }: Readonly<{
    mapping: AnalyticsViewSeriesMappingV1;
    range?: Period | undefined;
    observedAtMs: number;
    result: DatabaseStatementResultV1;
}>) {
    const from = range?.from ?? -Infinity;
    const to = Math.min(range?.to ?? Infinity, observedAtMs);
    const alignment = metricPeriodAlignment(mapping.granularity);
    const projection = readMappedDatabasePeriods(result, mapping, alignment, alignment.floor(from), to);
    if ('unavailable' in projection) return projection;
    const rows = (to <= from ? [] : projection.periods).map(({ period, value }) => {
        // Only a period that is still running is "to date"; one the range cuts is over.
        const partial = period.to > observedAtMs;
        const key = new Date(period.from).toISOString();
        return { key, value, partial };
    });
    return { rows };
}

/** A chart's rows share one size-limited widget document: this many take half of it, so filling never cuts the newest numbers. */
export const MAX_FILLED_CHART_PERIODS = 1_024;

type NativeChartWindow = Readonly<{
    since: number; until: number; observedAtMs: number; bucketMs: number; retainedSince?: number;
}>;

export function projectNativeAnalyticsBucketChart<T extends { at: number }>(
    buckets: readonly T[], readValue: (bucket: T) => number | null, { since, until, observedAtMs, bucketMs, retainedSince }: NativeChartWindow,
    fillEmpty = false,
) {
    const values = new Map<number, number | null>();
    // As in a check's series: a count read omits its empty buckets, so a line without them would hide every quiet period.
    const { floor } = metricPeriodAlignment(bucketMs);
    const start = Math.max(floor(since), retainedSince === undefined ? -Infinity : floor(retainedSince + bucketMs - 1));
    const end = Math.min(until, observedAtMs);
    if (fillEmpty && buckets.length > 0 && (end - start) / bucketMs <= MAX_FILLED_CHART_PERIODS) {
        for (let at = start; at < end; at += bucketMs) values.set(at, 0);
    }
    for (const bucket of buckets) {
        if (bucket.at >= (retainedSince ?? -Infinity)) values.set(bucket.at, readValue(bucket));
    }
    const rows = [...values].sort(([left], [right]) => left - right).flatMap(([at, value]) => value === null ? []
        : [{ key: new Date(at).toISOString(), value, partial: at + bucketMs > observedAtMs }]);
    return { style: 'line' as const, rows, hasMore: false };
}

type VisitResult = ProtocolSchemaOutput<typeof TelemetryAnalyticsVisitMetricsV1Schema>;
type VisitBucket = VisitResult['buckets'][number];

function readVisitBucketValue(bucket: VisitBucket, measure: AnalyticsViewVisitMeasureV1): number | null {
    return measure === 'visits' ? bucket.visits : readTelemetryVisitBounceRateV1(bucket);
}

export function projectNativeAnalyticsVisitChart(result: VisitResult, measure: AnalyticsViewVisitMeasureV1, window: NativeChartWindow) {
    return projectNativeAnalyticsBucketChart(result.buckets, bucket => readVisitBucketValue(bucket, measure),
        { ...window, retainedSince: result.retainedSince }, measure === 'visits');
}

type NativeBreakdownResult = ProtocolSchemaOutput<typeof TELEMETRY_ANALYTICS_SCHEMAS_V1.breakdown.result>;

export function projectNativeAnalyticsBreakdownChart(result: NativeBreakdownResult, measure: 'events' | 'uniqueActors') {
    return {
        style: 'bar' as const,
        rows: result.rows.flatMap(row => {
            const value = row[measure];
            return value === null ? [] : [{ key: row.key, value, partial: false }];
        }),
        hasMore: result.hasMore,
    };
}

type MetricPoint = Readonly<{ period: Period; value: number; sampleCount?: number }>;
type MetricProvenance = Readonly<{
    queryRef: SavedDatabaseQueryRefV1 | AnalyticsViewSeriesInputV1['viewRef'] | ProductAnalyticsSelectionV1 | Readonly<{ dataViewId: string; revision: number }>;
    completeness: DatabaseStatementResultV1['completeness'];
}>;

function completeSeries({ periods, provenance, start, end, completeEnd, duration, range }: Readonly<{
    periods: MetricPoint[];
    provenance: MetricProvenance;
    start: number;
    end: number;
    completeEnd: number;
    duration: number;
    range: Period;
}>) {
    const missingPeriods: Period[] = [];
    let next = start;
    for (const { period } of periods) {
        if (period.from > next) missingPeriods.push({ from: next, to: period.from });
        next = period.to;
    }
    const tail = next < completeEnd ? { from: next, to: completeEnd } : undefined;
    if (tail && provenance.completeness.complete) missingPeriods.push(tail);
    return {
        periods, provenance,
        ...(missingPeriods.length ? { missingPeriods } : {}),
        ...(completeEnd < end && end > range.from && completeEnd >= 0
            ? { incompleteCurrentPeriod: { from: completeEnd, to: completeEnd + duration } } : {}),
        ...(tail && !provenance.completeness.complete ? { truncatedTail: tail } : {}),
    };
}

/** Translate native telemetry buckets into the same period contract as a mapped SQL View. */
export function projectNativeAnalyticsTrendSeries({
    measure, result, ...window
}: NativeSeriesWindow & Readonly<{
    measure: 'events' | 'uniqueActors';
    result: ProtocolSchemaOutput<typeof TELEMETRY_ANALYTICS_SCHEMAS_V1.trend.result>;
}>): AnalyticsViewSeriesResult {
    return projectNativeAnalyticsSeries({ ...window, retainedSince: result.retainedSince }, result.buckets, bucket => bucket[measure], measure === 'events');
}

export function projectNativeAnalyticsVisitSeries({
    measure, result, ...window
}: NativeSeriesWindow & Readonly<{ measure: AnalyticsViewVisitMeasureV1; result: VisitResult | undefined }>): AnalyticsViewSeriesResult {
    if (!result) return { unavailable: 'series_unavailable', provenance: { queryRef: window.viewRef } };
    return projectNativeAnalyticsSeries({ ...window, retainedSince: result.retainedSince }, result.buckets,
        bucket => readVisitBucketValue(bucket, measure), measure === 'visits',
        measure === 'visits' ? undefined : bucket => bucket.visits ?? undefined);
}

export function nativeAnalyticsConversionPeriodMs(bucketMs: number, rollingWindowDays?: 7): number {
    return (rollingWindowDays ?? 1) * bucketMs;
}

export function projectNativeAnalyticsConversionSeries({
    result, rollingWindowDays, ...window
}: NativeSeriesWindow & Readonly<{
    rollingWindowDays?: 7;
    result: ProtocolSchemaOutput<typeof TELEMETRY_ANALYTICS_SCHEMAS_V1.funnelRead.hostedResult>;
}>): AnalyticsViewSeriesResult {
    if (!result.conversionBuckets) return { unavailable: 'series_unavailable', provenance: { queryRef: window.viewRef } };
    return projectNativeAnalyticsSeries(window, result.conversionBuckets, bucket => bucket.conversionFromStart, false,
        bucket => bucket.sampleCount, nativeAnalyticsConversionPeriodMs(window.bucketMs, rollingWindowDays));
}

type NativeSeriesWindow = Readonly<{
    viewRef: Exclude<MetricProvenance['queryRef'], SavedDatabaseQueryRefV1>;
    bucketMs: number;
    range: Period;
    observedAtMs?: number;
    /** Count periods selected for a hosted alert, in ascending order. */
    periodStarts?: readonly number[];
    retainedSince?: number;
}>;

function projectNativeAnalyticsSeries<T extends { at: number }>(
    { viewRef, bucketMs, range, observedAtMs = range.to, periodStarts, retainedSince }: NativeSeriesWindow,
    buckets: readonly T[], readValue: (bucket: T) => number | null, fillEmpty: boolean,
    readSampleCount?: (bucket: T) => number | undefined,
    periodMs = bucketMs,
): AnalyticsViewSeriesResult {
    const provenance = { queryRef: viewRef, completeness: { complete: true } } satisfies MetricProvenance;
    const { floor } = metricPeriodAlignment(bucketMs);
    const start = floor(range.from + bucketMs - 1);
    const end = Math.min(range.to, observedAtMs);
    const completeEnd = floor(end) - (periodMs - bucketMs);
    const periods: MetricPoint[] = [];
    const availableStart = retainedSince === undefined ? start : Math.max(start, floor(retainedSince + bucketMs - 1));
    let next = availableStart;
    let selectedIndex = 0;
    const appendEmptyCountBuckets = (until: number) => {
        if (!fillEmpty) return;
        // Successful count reads omit empty buckets. Suppressed actor counts and rates without a denominator stay unknown.
        if (periodStarts) {
            for (; selectedIndex < periodStarts.length && periodStarts[selectedIndex]! < until; selectedIndex++) {
                const from = periodStarts[selectedIndex]!;
                if (from >= next) periods.push({ period: { from, to: from + bucketMs }, value: 0 });
            }
        } else {
            for (; next < until; next += bucketMs) {
                periods.push({ period: { from: next, to: next + bucketMs }, value: 0 });
            }
        }
    };
    for (const bucket of buckets) {
        const from = bucket.at;
        if (from < availableStart || from >= completeEnd) continue;
        if (from !== floor(from) || from < next) return { unavailable: 'period_start_unaligned', provenance };
        appendEmptyCountBuckets(from);
        const value = readValue(bucket);
        next = from + bucketMs;
        if (value !== null) {
            const sampleCount = readSampleCount?.(bucket);
            periods.push({ period: { from, to: next }, value, ...(sampleCount === undefined ? {} : { sampleCount }) });
        }
    }
    appendEmptyCountBuckets(completeEnd);
    const projected = completeSeries({ periods, provenance, start, end: end - (periodMs - bucketMs),
        completeEnd, duration: bucketMs, range });
    if (periodMs === bucketMs) return projected;
    const expand = (period: Period): Period => ({ from: period.from, to: period.to + periodMs - bucketMs });
    return {
        ...projected,
        periods: projected.periods.map(point => ({ ...point, period: expand(point.period) })),
        ...(projected.missingPeriods ? { missingPeriods: projected.missingPeriods.map(expand) } : {}),
        ...(projected.incompleteCurrentPeriod ? { incompleteCurrentPeriod: expand(projected.incompleteCurrentPeriod) } : {}),
    };
}
