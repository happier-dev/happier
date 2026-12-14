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

import type { AnalyticsViewDefinitionV1, AnalyticsViewSeriesInputV1 } from './viewContract.js';

import { projectNativeAnalyticsBreakdownChart, projectNativeAnalyticsBucketChart, projectNativeAnalyticsConversionSeries,
    projectNativeAnalyticsTrendSeries, type AnalyticsViewSeriesResult } from './viewSeries.js';

type ProductView = Extract<AnalyticsViewDefinitionV1, { source: { kind: 'product-analytics' } }>;
type ProductReadContext = Pick<PluginInvocationContext, 'signal' | 'invokedAtMs'> & {
    services: { actions: Pick<ActionsService, 'execute'> };
};
const hostedAnalyticsActionId = 'deployments.environments.analytics.query';

function productAnalyticsSource(view: ProductView) {
    const { query, collectorMachineId } = view.source;
    if (query.operation !== 'funnel' && collectorMachineId) return { kind: 'collector', machineId: collectorMachineId } as const;
    const { serverId, environmentId } = query.input;
    return { kind: 'hosted', serverId, environmentId } as const;
}

export function readHostedProductAnalyticsSource(view: ProductView) {
    const source = productAnalyticsSource(view);
    if (source.kind === 'collector') return undefined;
    return {
        action: hostedAnalyticsActionId,
        input: { serverId: source.serverId, environmentId: source.environmentId },
    } as const;
}
const schemas = TELEMETRY_ANALYTICS_SCHEMAS_V1;
type TrendResult = ProtocolSchemaOutput<typeof schemas.trend.result>;
type BreakdownResult = ProtocolSchemaOutput<typeof schemas.breakdown.result>;
const collectorActions = {
    trend: parseQualifiedPluginActionId(TELEMETRY_EVENTS_TREND_ACTION_ID_V1)!,
    breakdown: parseQualifiedPluginActionId(TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1)!,
};

export async function readProductAnalyticsChart(view: ProductView, context: ProductReadContext, range?: AnalyticsViewSeriesInputV1['range']) {
    const { query: savedQuery } = view.source;
    const placement = productAnalyticsSource(view);
    const query = withPeriod(savedQuery, range);
    const source = range ? { ...view.source, query } : view.source;
    if (query.operation === 'funnel') {
        const output = await executeHostedAnalytics(query, context);
        if (isPluginActionApprovalRequestCreated(output)) return output;
        const { invokedAtMs } = context;
        const { since, until, bucketMs } = query.input;
        const buckets = schemas.funnelRead.hostedResult.parse((output as { result: unknown }).result).conversionBuckets ?? [];
        return { title: view.title, source, observedAtMs: invokedAtMs, measure: view.presentation.measure,
            chart: projectNativeAnalyticsBucketChart(buckets, bucket => bucket.conversionFromStart,
                since, Math.min(until, invokedAtMs), bucketMs!) };
    }
    const { signal, invokedAtMs } = context;
    const { measure } = view.presentation;
    if (measure === 'conversionFromStart') throw new PluginError({ code: 'analytics_view_invalid' });
    const output = placement.kind === 'collector'
        ? await context.services.actions.execute(collectorActions[query.operation], query.input, { signal, machineId: placement.machineId })
        : await executeHostedAnalytics(query, context);
    if (isPluginActionApprovalRequestCreated(output)) return output;
    // Collector Actions validate the specific operation result. The hosted Action validates a union of results.
    const hostedResult = placement.kind === 'collector' ? undefined : (output as { result: unknown }).result;
    const result = query.operation === 'trend'
        ? projectNativeAnalyticsBucketChart((placement.kind === 'collector' ? output as TrendResult : schemas.trend.result.parse(hostedResult)).buckets,
            bucket => bucket[measure], query.input.since, Math.min(query.input.until, invokedAtMs), query.input.bucketMs)
        : projectNativeAnalyticsBreakdownChart(placement.kind === 'collector' ? output as BreakdownResult : schemas.breakdown.result.parse(hostedResult), measure);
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
    const placement = productAnalyticsSource(view);
    const { measure } = view.presentation;
    const observedAtMs = context.invokedAtMs;
    if (query.operation === 'breakdown') return { unavailable: 'period_measure_mapping_required', provenance };
    const output = query.operation === 'trend' && placement.kind === 'collector'
        ? await context.services.actions.execute(collectorActions.trend, query.input, { signal: context.signal, machineId: placement.machineId })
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
        result: placement.kind === 'collector' ? output as TrendResult : schemas.trend.result.parse(hostedResult) });
}

function executeHostedAnalytics(query: ProductView['source']['query'], { services, signal }: ProductReadContext): Promise<unknown> {
    const { actionId, input } = parsePluginHostActionInvocation(hostedAnalyticsActionId, query);
    return services.actions.execute(actionId, input, { signal });
}
