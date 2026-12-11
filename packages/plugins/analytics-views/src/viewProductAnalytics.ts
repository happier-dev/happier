import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import {
    isPluginActionApprovalRequestCreated, parsePluginHostActionInvocation, parseQualifiedPluginActionId, type ActionsService,
} from '@happier-dev/plugin-sdk/actions';
import {
    TELEMETRY_ANALYTICS_SCHEMAS_V1,
    TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1,
    TELEMETRY_EVENTS_TREND_ACTION_ID_V1,
} from '@happier-dev/plugin-sdk/database';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { ProtocolSchemaOutput } from '@happier-dev/plugin-sdk/protocol';

import type { AnalyticsViewSeriesInputV1, SavedAnalyticsViewV1 } from './viewContract.js';

import { projectNativeAnalyticsConversionSeries, projectNativeAnalyticsTrendSeries, type AnalyticsViewSeriesResult } from './viewSeries.js';

type ProductView = Extract<SavedAnalyticsViewV1, { source: { kind: 'product-analytics' } }>;
type ProductReadContext = Pick<PluginInvocationContext, 'signal' | 'invokedAtMs'> & {
    services: { actions: Pick<ActionsService, 'execute'> };
};
const schemas = TELEMETRY_ANALYTICS_SCHEMAS_V1;
type TrendResult = ProtocolSchemaOutput<typeof schemas.trend.result>;
type BreakdownResult = ProtocolSchemaOutput<typeof schemas.breakdown.result>;
const collectorActions = {
    trend: parseQualifiedPluginActionId(TELEMETRY_EVENTS_TREND_ACTION_ID_V1)!,
    breakdown: parseQualifiedPluginActionId(TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1)!,
};

export async function readProductAnalyticsChart(view: ProductView, context: ProductReadContext, range?: AnalyticsViewSeriesInputV1['range']) {
    const { collectorMachineId, query: savedQuery } = view.source;
    const query = withPeriod(savedQuery, range);
    const source = range ? { ...view.source, query } : view.source;
    if (query.operation === 'funnel') {
        const output = await executeHostedAnalytics(query, context);
        if (isPluginActionApprovalRequestCreated(output)) return output;
        const { invokedAtMs } = context;
        const { since, until, bucketMs } = query.input;
        const buckets = schemas.funnelRead.hostedResult.parse((output as { result: unknown }).result).conversionBuckets ?? [];
        return { title: view.title, source, observedAtMs: invokedAtMs, measure: view.presentation.measure,
            chart: { style: 'line' as const, rows: chartBuckets(buckets, bucket => bucket.conversionFromStart,
                since, Math.min(until, invokedAtMs), bucketMs!), hasMore: false } };
    }
    const { signal, invokedAtMs } = context;
    const { measure } = view.presentation;
    if (measure === 'conversionFromStart') throw new PluginError({ code: 'analytics_view_invalid' });
    const output = collectorMachineId
        ? await context.services.actions.execute(collectorActions[query.operation], query.input, { signal, machineId: collectorMachineId })
        : await executeHostedAnalytics(query, context);
    if (isPluginActionApprovalRequestCreated(output)) return output;
    // Collector Actions validate the specific operation result. The hosted Action validates a union of results.
    const hostedResult = collectorMachineId ? undefined : (output as { result: unknown }).result;
    const result = query.operation === 'trend'
        ? {
            style: 'line' as const,
            rows: chartBuckets((collectorMachineId ? output as TrendResult : schemas.trend.result.parse(hostedResult)).buckets,
                bucket => bucket[measure], query.input.since, Math.min(query.input.until, invokedAtMs), query.input.bucketMs),
            hasMore: false,
        }
        : chartBreakdown(collectorMachineId ? output as BreakdownResult : schemas.breakdown.result.parse(hostedResult), measure);
    return { title: view.title, source, observedAtMs: invokedAtMs, measure, chart: result };
}

function withPeriod(query: ProductView['source']['query'], range: AnalyticsViewSeriesInputV1['range'] | undefined): ProductView['source']['query'] {
    if (!range) return query;
    const period = { since: range.from, until: range.to };
    switch (query.operation) {
        case 'trend': return { operation: query.operation, input: { ...query.input, ...period } };
        case 'breakdown': return { operation: query.operation, input: { ...query.input, ...period } };
        case 'funnel': return { operation: query.operation, input: { ...query.input, ...period } };
    }
}

export async function readProductAnalyticsSeries(
    view: ProductView, { viewRef, range }: AnalyticsViewSeriesInputV1, context: ProductReadContext,
): Promise<AnalyticsViewSeriesResult> {
    const provenance = { queryRef: viewRef };
    if (range.from >= range.to) return { unavailable: 'range_out_of_bounds', provenance };
    const query = withPeriod(view.source.query, range);
    const { collectorMachineId } = view.source;
    const { measure } = view.presentation;
    const observedAtMs = context.invokedAtMs;
    if (query.operation === 'breakdown') return { unavailable: 'period_measure_mapping_required', provenance };
    const output = query.operation === 'trend' && collectorMachineId
        ? await context.services.actions.execute(collectorActions.trend, query.input, { signal: context.signal, machineId: collectorMachineId })
        : await executeHostedAnalytics(query, context);
    if (isPluginActionApprovalRequestCreated(output)) {
        throw new PluginError({ code: 'analytics_view_source_approval_required', details: output });
    }
    const hostedResult = (output as { result: unknown }).result;
    if (query.operation === 'funnel') {
        return projectNativeAnalyticsConversionSeries({ viewRef, range, observedAtMs, bucketMs: query.input.bucketMs!,
            result: schemas.funnelRead.hostedResult.parse(hostedResult) });
    }
    if (measure === 'conversionFromStart') throw new PluginError({ code: 'analytics_view_invalid' });
    return projectNativeAnalyticsTrendSeries({ viewRef, range, observedAtMs, bucketMs: query.input.bucketMs, measure,
        result: collectorMachineId ? output as TrendResult : schemas.trend.result.parse(hostedResult) });
}

function chartBuckets<T extends { at: number }>(
    buckets: readonly T[], readValue: (bucket: T) => number | null, since: number, until: number, bucketMs: number,
) {
    return buckets.flatMap(bucket => {
        const value = readValue(bucket);
        if (value === null) return [];
        const partial = bucket.at + bucketMs > until || bucket.at < since;
        const period = new Date(bucket.at).toISOString();
        return [{ key: partial ? `${period} (to date)` : period, value, partial }];
    });
}

function executeHostedAnalytics(query: ProductView['source']['query'], { services, signal }: ProductReadContext): Promise<unknown> {
    const { actionId, input } = parsePluginHostActionInvocation('deployments.environments.analytics.query', query);
    return services.actions.execute(actionId, input, { signal });
}

function chartBreakdown(result: BreakdownResult, measure: Exclude<ProductView['presentation']['measure'], 'conversionFromStart'>) {
    return {
        style: 'bar' as const,
        rows: result.rows.flatMap(row => {
            const value = row[measure];
            return value === null ? [] : [{ key: row.key, value, partial: false }];
        }),
        hasMore: result.hasMore,
    };
}
