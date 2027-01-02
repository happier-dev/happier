import type { z } from 'zod/mini';
import { isAnalyticsViewVisitMeasureV1 } from '@happier-dev/database-protocol/v1';
import type { BrokerAnalyticsViewDefinitionV1Schema } from '@happier-dev/protocol/dataViews/brokerDataViewDeliveryV1';
import { areComparableMetricPeriods, planMetricAlertSeries } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';
import { createClickHouseAnalyticsStore } from '@happier-dev/plugins-telemetry/analytics';
import { nativeAnalyticsConversionPeriodMs, projectNativeAnalyticsConversionSeries, projectNativeAnalyticsTrendSeries,
    projectNativeAnalyticsVisitSeries } from '@happier-dev/plugins-analytics-views/view-series';
import { resolveHostedAnalyticsRetentionDays } from '@/app/deployments/hostedAnalyticsConfiguration';
import { createHostedAnalyticsPartitionReads } from '@/app/deployments/hostedAnalyticsPartitionReads';
import { hostedAnalyticsDigestRange } from './hostedAnalyticsViewDefinition';
import { hostedDataViewProjectionBytes, refuseHostedDataViewEffect as refuse, resolveHostedDataViewDeadline, validHostedDataViewEffectLimits,
    type HostedDataViewDeadlines, type HostedDataViewEffectLimits, type HostedDataViewEffectRefusal, type HostedDataViewEffectResult,
    type HostedViewAlertSeriesRequest } from './hostedDataViewEffect';

type HostedAnalyticsViewSource = z.output<typeof BrokerAnalyticsViewDefinitionV1Schema>;
type HostedAnalyticsViewEffectInput = HostedDataViewDeadlines & Readonly<{
    view: HostedDataViewEffectLimits & Readonly<{ id: string; revision: number }>;
    source: HostedAnalyticsViewSource;
    partition: string;
    env: NodeJS.ProcessEnv;
    signal: AbortSignal;
    alertSeries?: HostedViewAlertSeriesRequest;
    digestScheduledFor?: number;
}>;

type Reads = ReturnType<typeof createHostedAnalyticsPartitionReads>;

let clickHouse: { url: string; retentionDays: number; store: ReturnType<typeof createClickHouseAnalyticsStore> } | undefined;
type ReadResult<Operation extends HostedAnalyticsViewSource['operation'], Projection> =
    Readonly<{ operation: Operation; projection: Projection; rowCount: number }>;
type PartitionResult<Operation extends keyof Reads> = Awaited<ReturnType<Reads[Operation]>>;
type AnalyticsReadResult = ReadResult<'trend', PartitionResult<'trend'>>
    | ReadResult<'breakdown', PartitionResult<'breakdown'>>
    | ReadResult<'retention', PartitionResult<'retention'>>
    | ReadResult<'overview', PartitionResult<'visits'>>
    | ReadResult<'funnel', PartitionResult<'funnel'> & { definition: null }>;
type AnalyticsProjection = AnalyticsReadResult['projection'];

async function readProjection(
    reads: Reads,
    source: HostedAnalyticsViewSource,
    partition: string,
    range?: { from: number; to: number },
): Promise<HostedDataViewEffectRefusal | AnalyticsReadResult> {
    const window = range ? { since: range.from, until: range.to } : {};
    switch (source.operation) {
        case 'overview': {
            // The standing View admits only the current visit buckets from the Product overview.
            const projection = await reads.visits({ ...source.input, ...window, partition });
            return { operation: source.operation, projection, rowCount: projection.buckets.length };
        }
        case 'trend': {
            const projection = await reads.trend({ ...source.input, ...window, partition });
            return { operation: source.operation, projection, rowCount: projection.buckets.length };
        }
        case 'breakdown': {
            const projection = await reads.breakdown({ ...source.input, ...window, partition });
            return { operation: source.operation, projection, rowCount: projection.rows.length };
        }
        case 'retention': {
            const projection = await reads.retention({ ...source.input, ...window, partition });
            return { operation: source.operation, projection, rowCount: projection.cohorts.length };
        }
        case 'funnel': {
            const { steps } = source.input;
            if (!steps) return refuse(409, 'data_view_rearm_required');
            const result = await reads.funnel({ ...source.input, ...window, partition, steps });
            return { operation: source.operation, projection: { definition: null, ...result },
                rowCount: result.conversionBuckets?.length ?? result.steps.length };
        }
    }
}

/** Keep only the periods an alert compares with its latest one; an hourly six-week history is mostly other hours. */
function selectComparablePeriods(read: AnalyticsReadResult, comparable: (from: number) => boolean): AnalyticsReadResult {
    if (read.operation === 'trend') {
        const buckets = read.projection.buckets.filter(({ at }) => comparable(at));
        return { ...read, projection: { ...read.projection, buckets }, rowCount: buckets.length };
    }
    if (read.operation === 'overview') {
        const buckets = read.projection.buckets.filter(({ at }) => comparable(at));
        return { ...read, projection: { ...read.projection, buckets }, rowCount: buckets.length };
    }
    if (read.operation === 'funnel' && read.projection.conversionBuckets) {
        const conversionBuckets = read.projection.conversionBuckets.filter(({ at }) => comparable(at));
        return { ...read, projection: { ...read.projection, conversionBuckets }, rowCount: conversionBuckets.length };
    }
    return read;
}

/** Execute an authenticated analytics request against its independently authorized storage partition. */
export async function runHostedAnalyticsViewEffect(input: HostedAnalyticsViewEffectInput): Promise<HostedDataViewEffectResult<AnalyticsProjection>> {
    const { view, source, signal, partition } = input;
    if (!validHostedDataViewEffectLimits(view)) return refuse(409, 'data_view_invalid_limits');

    let projectionInput: { viewRef: { dataViewId: string; revision: number }; bucketMs: number; range: { from: number; to: number };
        periodStarts?: readonly number[] } | undefined;
    let alertPlan: ReturnType<typeof planMetricAlertSeries> | undefined;
    const measure = 'measure' in source ? source.measure : undefined;
    if (input.alertSeries && !measure) return refuse(409, 'period_measure_mapping_required');
    let range = input.digestScheduledFor === undefined ? undefined : hostedAnalyticsDigestRange(input.digestScheduledFor, source.input);
    if (input.alertSeries && (source.operation === 'trend' || source.operation === 'funnel' || source.operation === 'overview') && source.measure) {
        const { bucketMs } = source.input;
        if (bucketMs === undefined) return refuse(409, 'data_view_source_unavailable');
        alertPlan = planMetricAlertSeries(input.alertSeries.scheduledFor, bucketMs, input.alertSeries.seasonality,
            measure === 'events' || measure === 'visits');
        range = alertPlan.range;
        projectionInput = { viewRef: { dataViewId: view.id, revision: view.revision }, bucketMs, range,
            periodStarts: alertPlan.periodStarts };
    }
    if (range && range.from >= (alertPlan?.completeTo ?? range.to)) return refuse(409, 'data_view_source_unavailable');

    const url = input.env.HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL?.trim();
    if (!url) return refuse(503, 'hosted_analytics_not_configured');
    if (signal.aborted) return refuse(409, 'data_view_cancelled');
    const { remainingMs, refusal: deadlineRefusal } = resolveHostedDataViewDeadline(input);
    if (!Number.isFinite(remainingMs) || remainingMs <= 0) return deadlineRefusal;
    const deadline = AbortSignal.timeout(remainingMs);
    const querySignal = AbortSignal.any([signal, deadline]);
    const retentionDays = resolveHostedAnalyticsRetentionDays(input.env);
    if (clickHouse?.url !== url || clickHouse.retentionDays !== retentionDays) {
        clickHouse = { url, retentionDays, store: createClickHouseAnalyticsStore({ url, readRetentionDays: retentionDays }) };
    }
    const reads = createHostedAnalyticsPartitionReads(clickHouse.store, querySignal);
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<HostedDataViewEffectRefusal>(resolve => {
        onAbort = () => resolve(deadline.aborted && querySignal.reason === deadline.reason
            ? deadlineRefusal : refuse(409, 'data_view_cancelled'));
        querySignal.addEventListener('abort', onAbort, { once: true });
    });
    const read = await Promise.race([
        readProjection(reads, source, partition, range).catch(() => refuse(503, 'analytics_store_unavailable')),
        aborted,
    ]).finally(() => { if (onAbort) querySignal.removeEventListener('abort', onAbort); });
    if ('body' in read) return read;

    const { alertSeries } = input;
    let selected = read;
    let series;
    if (alertSeries && alertPlan && projectionInput) {
        const { range: { from }, bucketMs } = projectionInput;
        const { completeTo } = alertPlan;
        const rollingWindowDays = source.operation === 'funnel' ? source.input.rollingWindowDays : undefined;
        const latestFrom = completeTo - (rollingWindowDays === undefined
            ? bucketMs : nativeAnalyticsConversionPeriodMs(bucketMs, rollingWindowDays));
        selected = selectComparablePeriods(read, at =>
            at >= from && at < completeTo && areComparableMetricPeriods(at, latestFrom, alertSeries.seasonality));
        if (selected.operation === 'funnel') {
            series = projectNativeAnalyticsConversionSeries({ ...projectionInput, rollingWindowDays, result: selected.projection });
        } else if (selected.operation === 'overview' && isAnalyticsViewVisitMeasureV1(measure)) {
            series = projectNativeAnalyticsVisitSeries({ ...projectionInput, measure, result: selected.projection });
        } else if (selected.operation === 'trend' && (measure === 'events' || measure === 'uniqueActors')) {
            series = projectNativeAnalyticsTrendSeries({ ...projectionInput, measure, result: selected.projection });
        }
        if (!alertPlan.periodStarts && series && !('unavailable' in series)) {
            // Suppressed or missing values do not take a place in the anomaly baseline.
            series.periods = series.periods.slice(-alertPlan.maxPeriods);
            const retained = new Set(series.periods.map(({ period }) => period.from));
            const first = series.periods[0]?.period.from;
            if (first !== undefined && series.missingPeriods) series.missingPeriods = series.missingPeriods.filter(({ to }) => to > first);
            selected = selectComparablePeriods(selected, at => retained.has(at));
        }
    }
    const { projection, rowCount } = selected;
    // Count buckets synthesized as zero also use the existing row budget.
    if (Math.max(rowCount, alertPlan?.periodStarts?.length ?? 0) > view.rowLimit) {
        return refuse(413, 'data_view_row_limit_exceeded');
    }
    if (hostedDataViewProjectionBytes({ sourceKind: 'analytics_view', projection }) > view.outputBytesLimit) {
        return refuse(413, 'data_view_output_limit_exceeded');
    }
    return { status: 200, body: { ok: true, projection, rowCount, ...(series ? { metricSeries: series } : {}) } };
}
