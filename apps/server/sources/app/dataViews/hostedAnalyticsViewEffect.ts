import type { z } from 'zod/mini';
import type { PrivateBrokerAnalyticsViewDefinitionV1Schema } from '@happier-dev/protocol/dataViews/privateBrokerDataViewV1';
import { deriveLiveMetricSeriesRange } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';
import { createClickHouseAnalyticsStore } from '@happier-dev/plugins-telemetry/analytics';
import { projectNativeAnalyticsConversionSeries, projectNativeAnalyticsTrendSeries } from '@happier-dev/plugins-analytics-views/view-series';
import { createHostedAnalyticsPartitionReads } from '@/app/deployments/hostedAnalyticsPartitionReads';
import { hostedAnalyticsDigestRange } from './hostedAnalyticsViewDefinition';
import { hostedDataViewProjectionBytes, refuseHostedDataViewEffect as refuse, validHostedDataViewEffectLimits,
    type HostedDataViewEffectLimits, type HostedDataViewEffectRefusal, type HostedDataViewEffectResult, type HostedViewAlertSeriesRequest } from './hostedDataViewEffect';

type HostedAnalyticsViewSource = z.output<typeof PrivateBrokerAnalyticsViewDefinitionV1Schema>;
type HostedAnalyticsViewEffectInput = Readonly<{
    view: HostedDataViewEffectLimits & Readonly<{ id: string; revision: number }>;
    source: HostedAnalyticsViewSource;
    partition: string;
    env: NodeJS.ProcessEnv;
    signal: AbortSignal;
    leaseExpiresAt: Date;
    alertSeries?: HostedViewAlertSeriesRequest;
    digestScheduledFor?: number;
}>;

type Reads = ReturnType<typeof createHostedAnalyticsPartitionReads>;
type ReadResult<Operation extends HostedAnalyticsViewSource['operation'], Projection = Awaited<ReturnType<Reads[Operation]>>> =
    Readonly<{ operation: Operation; projection: Projection; rowCount: number }>;
type AnalyticsReadResult = ReadResult<'trend'> | ReadResult<'breakdown'> | ReadResult<'retention'>
    | ReadResult<'funnel', Awaited<ReturnType<Reads['funnel']>> & { definition: null }>;
type AnalyticsProjection = AnalyticsReadResult['projection'];

async function readProjection(
    reads: Reads,
    source: HostedAnalyticsViewSource,
    partition: string,
    range?: { from: number; to: number },
): Promise<HostedDataViewEffectRefusal | AnalyticsReadResult> {
    const window = range ? { since: range.from, until: range.to } : {};
    switch (source.operation) {
        case 'trend': {
            const projection = await reads.trend({ ...source.input, ...window, partition });
            return { operation: source.operation, projection, rowCount: projection.buckets.length };
        }
        case 'breakdown': {
            const projection = await reads.breakdown({ ...source.input, partition });
            return { operation: source.operation, projection, rowCount: projection.rows.length };
        }
        case 'retention': {
            const projection = await reads.retention({ ...source.input, partition });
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

/** Execute an authenticated analytics request against its independently authorized storage partition. */
export async function runHostedAnalyticsViewEffect(input: HostedAnalyticsViewEffectInput): Promise<HostedDataViewEffectResult<AnalyticsProjection>> {
    const { view, source, signal, leaseExpiresAt, partition } = input;
    if (!validHostedDataViewEffectLimits(view)) return refuse(409, 'data_view_invalid_limits');

    let projectionInput: { viewRef: { dataViewId: string; revision: number }; bucketMs: number; range: { from: number; to: number } }
        | undefined;
    const measure = 'measure' in source ? source.measure : undefined;
    if (input.alertSeries && !measure) return refuse(409, 'period_measure_mapping_required');
    const scheduledFor = input.alertSeries?.scheduledFor ?? input.digestScheduledFor;
    if (scheduledFor !== undefined && (source.operation === 'trend' || source.operation === 'funnel') && source.measure) {
        const { bucketMs } = source.input;
        if (bucketMs === undefined) return refuse(409, 'data_view_source_unavailable');
        const range = input.alertSeries ? deriveLiveMetricSeriesRange(scheduledFor, bucketMs, input.alertSeries.seasonality)
            : hostedAnalyticsDigestRange(scheduledFor, source.input);
        if (range.from >= range.to) return refuse(409, 'data_view_source_unavailable');
        projectionInput = { viewRef: { dataViewId: view.id, revision: view.revision },
            bucketMs, range };
    }

    const url = input.env.HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL?.trim();
    if (!url) return refuse(503, 'hosted_analytics_not_configured');
    const remaining = Math.min(20_000, leaseExpiresAt.getTime() - Date.now());
    if (signal.aborted) return refuse(409, 'data_view_cancelled');
    if (!Number.isFinite(remaining) || remaining <= 0) return refuse(504, 'data_view_query_timeout');
    const deadline = AbortSignal.timeout(remaining);
    const querySignal = AbortSignal.any([signal, deadline]);
    const store = createClickHouseAnalyticsStore({ url });
    const reads = createHostedAnalyticsPartitionReads(store, querySignal);
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<HostedDataViewEffectRefusal>(resolve => {
        onAbort = () => resolve(signal.aborted ? refuse(409, 'data_view_cancelled') : refuse(504, 'data_view_query_timeout'));
        querySignal.addEventListener('abort', onAbort, { once: true });
    });
    const read = await Promise.race([
        readProjection(reads, source, partition, projectionInput?.range).catch(() => refuse(503, 'analytics_store_unavailable')),
        aborted,
    ]).finally(() => { if (onAbort) querySignal.removeEventListener('abort', onAbort); });
    if ('body' in read) return read;

    const { projection, rowCount } = read;
    const completeEventPeriods = projectionInput && measure === 'events'
        ? Math.floor(projectionInput.range.to / projectionInput.bucketMs)
            - Math.ceil(projectionInput.range.from / projectionInput.bucketMs)
        : 0;
    if (Math.max(rowCount, completeEventPeriods) > view.rowLimit) return refuse(413, 'data_view_row_limit_exceeded');
    if (hostedDataViewProjectionBytes({ sourceKind: 'analytics_view', projection }) > view.outputBytesLimit) {
        return refuse(413, 'data_view_output_limit_exceeded');
    }
    const metricSeries = input.alertSeries && projectionInput && read.operation === 'funnel'
        ? projectNativeAnalyticsConversionSeries({ ...projectionInput, result: read.projection })
        : input.alertSeries && projectionInput && read.operation === 'trend' && (measure === 'events' || measure === 'uniqueActors')
            ? projectNativeAnalyticsTrendSeries({ ...projectionInput, measure, result: read.projection })
            : undefined;
    return { status: 200, body: { ok: true, projection, rowCount, ...(metricSeries ? { metricSeries } : {}) } };
}
