import type { DataView } from '@prisma/client';
import { z } from 'zod/mini';
import { TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '@happier-dev/plugin-sdk/database';
import { projectNativeAnalyticsConversionSeries, projectNativeAnalyticsTrendSeries, type AnalyticsViewSeriesResult } from '@happier-dev/plugins-analytics-views/view-series';
import type { HostedViewAlertSeriesRequest } from './hostedDatabaseViewSource';
import { createHostedAnalyticsService } from '@/app/deployments/hostedAnalyticsService';
import { decryptString } from '@/modules/encrypt';
import { sealHostedDataViewRunProjection } from './hostedDataViewRunProjection';

export const HostedAnalyticsViewSourceSchema = z.strictObject({
    operation: z.enum(['trend', 'breakdown', 'retention', 'funnel']),
    input: z.unknown(),
    measure: z.optional(z.enum(['events', 'uniqueActors', 'conversionFromStart'])),
});

interface HostedAnalyticsViewSourceInput {
    readonly view: DataView;
    readonly expectedRevision: number;
    readonly requesterAccountId: string;
    readonly env: NodeJS.ProcessEnv;
    readonly analyticsService?: ReturnType<typeof createHostedAnalyticsService>;
    readonly signal: AbortSignal;
    readonly leaseExpiresAt: Date;
    readonly alertSeries?: HostedViewAlertSeriesRequest;
    readonly digestScheduledFor?: number;
}

interface HostedAnalyticsViewSourceSuccess {
    readonly status: 200;
    readonly body: Readonly<{
        ok: true;
        projectionCiphertext: Uint8Array;
        rowCount: number;
        metricSeries?: AnalyticsViewSeriesResult;
    }>;
}

interface HostedAnalyticsViewSourceRefusal {
    readonly status: number;
    readonly body: Readonly<{ ok: false; code: string }>;
}

function refuse(status: number, code: string): HostedAnalyticsViewSourceRefusal {
    return { status, body: { ok: false, code } };
}

const RESULT_ROW_KEYS = { trend: 'buckets', breakdown: 'rows', retention: 'cohorts', funnel: 'steps' } as const;

/** Execute a consented, revision-pinned native analytics source under the admitted Run requester. */
export async function runHostedAnalyticsViewSource(input: HostedAnalyticsViewSourceInput): Promise<HostedAnalyticsViewSourceSuccess | HostedAnalyticsViewSourceRefusal> {
    const { view, expectedRevision, requesterAccountId, env, signal, leaseExpiresAt } = input;
    if (view.sourceKind !== 'analytics_view') return refuse(400, 'invalid_data_view_source');
    if (view.invalidatedAt || view.revision !== expectedRevision) return refuse(409, 'data_view_revision_invalidated');
    if (!Number.isSafeInteger(view.rowLimit) || view.rowLimit < 1 || view.rowLimit > 1000
        || !Number.isSafeInteger(view.outputBytesLimit) || view.outputBytesLimit < 1 || view.outputBytesLimit > 65536) {
        return refuse(409, 'data_view_invalid_limits');
    }

    let source: z.output<typeof HostedAnalyticsViewSourceSchema>;
    try {
        source = HostedAnalyticsViewSourceSchema.parse(JSON.parse(decryptString(
            ['storage', 'dataViews', view.accountId, view.id], new Uint8Array(view.hostedSourceCiphertext),
        )));
    } catch {
        return refuse(409, 'data_view_source_unavailable');
    }

    let query = source.input;
    let projectionInput: { viewRef: { dataViewId: string; revision: number }; bucketMs: number; range: { from: number; to: number } }
        | undefined;
    const seriesSchema = source.operation === 'trend' && (source.measure === 'events' || source.measure === 'uniqueActors')
        ? TELEMETRY_ANALYTICS_SCHEMAS_V1.trend.input
        : source.operation === 'funnel' && source.measure === 'conversionFromStart'
            ? TELEMETRY_ANALYTICS_SCHEMAS_V1.funnelRead.hostedInput
            : undefined;
    if (input.alertSeries && !seriesSchema) return refuse(409, 'period_measure_mapping_required');
    const scheduledFor = input.alertSeries?.scheduledFor ?? input.digestScheduledFor;
    if (scheduledFor !== undefined && seriesSchema) {
        const series = seriesSchema.safeParse(source.input);
        if (!series.success || series.data.bucketMs === undefined) return refuse(409, 'data_view_source_unavailable');
        const to = scheduledFor;
        const from = Math.max(0, to - (series.data.until - series.data.since));
        query = { ...series.data, since: from, until: to };
        projectionInput = { viewRef: { dataViewId: view.id, revision: view.revision },
            bucketMs: series.data.bucketMs, range: { from, to } };
    }

    const deadline = AbortSignal.timeout(Math.max(0, Math.min(20_000, leaseExpiresAt.getTime() - Date.now())));
    const querySignal = AbortSignal.any([signal, deadline]);
    if (querySignal.aborted) return refuse(signal.aborted ? 409 : 504, signal.aborted ? 'data_view_cancelled' : 'data_view_query_timeout');
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<HostedAnalyticsViewSourceRefusal>(resolve => {
        onAbort = () => resolve(refuse(signal.aborted ? 409 : 504, signal.aborted ? 'data_view_cancelled' : 'data_view_query_timeout'));
        querySignal.addEventListener('abort', onAbort, { once: true });
    });
    const response = await Promise.race([
        (input.analyticsService ?? createHostedAnalyticsService(env)).queryHostedAnalytics(
            requesterAccountId, { authenticationAuthority: 'account_automation' }, source.operation, query, querySignal,
        ), aborted,
    ]).finally(() => { if (onAbort) querySignal.removeEventListener('abort', onAbort); });
    if ('code' in response.body) return refuse(response.status, response.body.code);
    const rowKey = RESULT_ROW_KEYS[source.operation];
    const rows = response.body.result as Record<typeof rowKey, unknown[]> & { conversionBuckets?: unknown[] };
    const rowCount = rows.conversionBuckets?.length ?? rows[rowKey].length;
    const completeEventPeriods = projectionInput && source.measure === 'events'
        ? Math.floor(projectionInput.range.to / projectionInput.bucketMs)
            - Math.ceil(projectionInput.range.from / projectionInput.bucketMs)
        : 0;
    if (Math.max(rowCount, completeEventPeriods) > view.rowLimit) return refuse(413, 'data_view_row_limit_exceeded');
    const projectionCiphertext = sealHostedDataViewRunProjection({ accountId: view.accountId, viewId: view.id }, {
        sourceKind: view.sourceKind, projection: response.body.result,
    });
    if (projectionCiphertext.byteLength > view.outputBytesLimit) return refuse(413, 'data_view_output_limit_exceeded');
    if (!projectionInput) return { status: 200, body: { ok: true, projectionCiphertext, rowCount } };
    let metricSeries: AnalyticsViewSeriesResult;
    if (source.measure === 'conversionFromStart') {
        const funnel = TELEMETRY_ANALYTICS_SCHEMAS_V1.funnelRead.hostedResult.safeParse(response.body.result);
        if (!funnel.success) return refuse(422, 'data_view_result_unavailable');
        metricSeries = projectNativeAnalyticsConversionSeries({ ...projectionInput, result: funnel.data });
    } else {
        const trend = TELEMETRY_ANALYTICS_SCHEMAS_V1.trend.result.safeParse(response.body.result);
        if (!trend.success || source.measure === undefined) return refuse(422, 'data_view_result_unavailable');
        metricSeries = projectNativeAnalyticsTrendSeries({ ...projectionInput, measure: source.measure, result: trend.data });
    }
    return { status: 200, body: { ok: true, projectionCiphertext, rowCount, metricSeries } };
}
