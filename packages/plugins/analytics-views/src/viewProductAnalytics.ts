import { isAnalyticsViewVisitMeasureV1 } from '@happier-dev/database-protocol/v1';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import {
    isPluginActionApprovalRequestCreated, parsePluginHostActionInvocation, parseQualifiedPluginActionId, type ActionsService,
} from '@happier-dev/plugin-sdk/actions';
import {
    TELEMETRY_ANALYTICS_SCHEMAS_V1,
    TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1,
    TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1,
    TELEMETRY_FUNNEL_READ_ACTION_ID_V1,
    TELEMETRY_EVENTS_TREND_ACTION_ID_V1,
} from '@happier-dev/plugin-sdk/database';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { ProtocolSchemaOutput } from '@happier-dev/plugin-sdk/protocol';

import type { AnalyticsViewDefinitionV1, AnalyticsViewSeriesInputV1 } from './viewContract.js';

import { projectNativeAnalyticsBreakdownChart, projectNativeAnalyticsBucketChart, projectNativeAnalyticsConversionSeries,
    projectNativeAnalyticsTrendSeries, projectNativeAnalyticsVisitChart, projectNativeAnalyticsVisitSeries,
    type AnalyticsViewSeriesResult } from './viewSeries.js';

type ProductView = Extract<AnalyticsViewDefinitionV1, { source: { kind: 'product-analytics' } }>;
type ProductReadContext = Pick<PluginInvocationContext, 'signal' | 'invokedAtMs'> & {
    services: { actions: Pick<ActionsService, 'execute'> };
};
const hostedAnalyticsActionId = 'deployments.environments.analytics.query';

const schemas = TELEMETRY_ANALYTICS_SCHEMAS_V1;
type TrendResult = ProtocolSchemaOutput<typeof schemas.trend.result>;
type BreakdownResult = ProtocolSchemaOutput<typeof schemas.breakdown.result>;
type OverviewResult = ProtocolSchemaOutput<typeof schemas.overview.result>;
type FunnelResult = ProtocolSchemaOutput<typeof schemas.funnelRead.result>;
const collectorActions = {
    trend: parseQualifiedPluginActionId(TELEMETRY_EVENTS_TREND_ACTION_ID_V1)!,
    breakdown: parseQualifiedPluginActionId(TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1)!,
    overview: parseQualifiedPluginActionId(TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1)!,
    funnel: parseQualifiedPluginActionId(TELEMETRY_FUNNEL_READ_ACTION_ID_V1)!,
};

export function productAnalyticsSource(view: ProductView, query = view.source.query) {
    const { collectorMachineId } = view.source;
    if (collectorMachineId) {
        return { kind: 'collector', machineId: collectorMachineId, action: collectorActions[query.operation], input: query.input } as const;
    }
    const { serverId, environmentId } = query.input;
    return { kind: 'hosted', action: hostedAnalyticsActionId, input: { serverId, environmentId } } as const;
}

export function collectorViewIsRemote(source: ReturnType<typeof productAnalyticsSource>, viewMachineId: string | undefined) {
    return source.kind === 'collector' && source.machineId !== viewMachineId;
}

export const collectorViewUnavailable = 'collector_on_another_machine';

export async function readProductAnalyticsChart(
    view: ProductView, context: ProductReadContext & Pick<PluginInvocationContext, 'chosenMachine'>,
    range?: AnalyticsViewSeriesInputV1['range'], mounted = false,
) {
    const query = withPeriod(view.source.query, range);
    const placement = productAnalyticsSource(view, query);
    const source = range ? { ...view.source, query } : view.source;
    const remoteCollector = collectorViewIsRemote(placement, context.chosenMachine?.machineId);
    if (mounted && remoteCollector) {
        return { title: view.title, source, unavailable: collectorViewUnavailable } as const;
    }
    const { signal, invokedAtMs } = context;
    const { measure } = view.presentation;
    const output = placement.kind === 'collector'
        ? await context.services.actions.execute(placement.action, placement.input, remoteCollector ? { signal, machineId: placement.machineId } : { signal })
        : await executeHostedAnalytics(query, context);
    if (isPluginActionApprovalRequestCreated(output)) return output;
    const hostedResult = placement.kind === 'collector' ? undefined : (output as { result: unknown }).result;
    const { since, until } = query.input;
    const observedUntil = Math.min(until, invokedAtMs);
    const display = { title: view.title, source, observedAtMs: invokedAtMs, measure };
    switch (query.operation) {
        case 'funnel': {
            const result = placement.kind === 'collector' ? output as FunnelResult : schemas.funnelRead.hostedResult.parse(hostedResult);
            return { ...display, chart: projectNativeAnalyticsBucketChart(result.conversionBuckets ?? [],
                bucket => bucket.conversionFromStart, since, observedUntil, (query.input.bucketMs ?? query.input.comparisonBucketMs)!) };
        }
        case 'overview': {
            if (!isAnalyticsViewVisitMeasureV1(measure)) break;
            const result = placement.kind === 'collector' ? output as OverviewResult : schemas.overview.result.parse(hostedResult);
            if (!result.visitMetrics) throw new PluginError({ code: 'analytics_view_invalid_source_result' });
            return { ...display, chart: projectNativeAnalyticsVisitChart(result.visitMetrics.current, measure, since, observedUntil, query.input.bucketMs) };
        }
        case 'trend': {
            if (measure !== 'events' && measure !== 'uniqueActors') break;
            const result = placement.kind === 'collector' ? output as TrendResult : schemas.trend.result.parse(hostedResult);
            return { ...display, chart: projectNativeAnalyticsBucketChart(result.buckets, bucket => bucket[measure], since, observedUntil, query.input.bucketMs) };
        }
        case 'breakdown': {
            if (measure !== 'events' && measure !== 'uniqueActors') break;
            const result = placement.kind === 'collector' ? output as BreakdownResult : schemas.breakdown.result.parse(hostedResult);
            return { ...display, chart: projectNativeAnalyticsBreakdownChart(result, measure) };
        }
    }
    throw new PluginError({ code: 'analytics_view_invalid' });
}

function withPeriod(query: ProductView['source']['query'], range: AnalyticsViewSeriesInputV1['range'] | undefined): ProductView['source']['query'] {
    if (!range) return query;
    const period = { since: range.from, until: range.to };
    switch (query.operation) {
        case 'trend': return { operation: query.operation, input: { ...query.input, ...period } };
        case 'overview': return { operation: query.operation, input: { ...query.input, ...period } };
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
    const placement = productAnalyticsSource(view, query);
    const { measure } = view.presentation;
    const observedAtMs = context.invokedAtMs;
    if (query.operation === 'breakdown') return { unavailable: 'period_measure_mapping_required', provenance };
    const output = placement.kind === 'collector'
        ? await context.services.actions.execute(placement.action, placement.input, { signal: context.signal, machineId: placement.machineId })
        : await executeHostedAnalytics(query, context);
    if (isPluginActionApprovalRequestCreated(output)) {
        throw new PluginError({ code: 'analytics_view_source_approval_required', details: output });
    }
    const hostedResult = placement.kind === 'collector' ? undefined : (output as { result: unknown }).result;
    const window = { viewRef, range, observedAtMs };
    if (query.operation === 'funnel') {
        return projectNativeAnalyticsConversionSeries({ ...window, bucketMs: (query.input.bucketMs ?? query.input.comparisonBucketMs)!,
            result: placement.kind === 'collector' ? output as FunnelResult : schemas.funnelRead.hostedResult.parse(hostedResult) });
    }
    if (query.operation === 'overview' && isAnalyticsViewVisitMeasureV1(measure)) {
        const result = placement.kind === 'collector' ? output as OverviewResult : schemas.overview.result.parse(hostedResult);
        return projectNativeAnalyticsVisitSeries({ ...window, bucketMs: query.input.bucketMs, measure, result: result.visitMetrics?.current });
    }
    if (query.operation === 'trend' && (measure === 'events' || measure === 'uniqueActors')) {
        return projectNativeAnalyticsTrendSeries({ ...window, bucketMs: query.input.bucketMs, measure,
            result: placement.kind === 'collector' ? output as TrendResult : schemas.trend.result.parse(hostedResult) });
    }
    throw new PluginError({ code: 'analytics_view_invalid' });
}

function executeHostedAnalytics(query: ProductView['source']['query'], { services, signal }: ProductReadContext): Promise<unknown> {
    const { actionId, input } = parsePluginHostActionInvocation(hostedAnalyticsActionId, query);
    return services.actions.execute(actionId, input, { signal });
}
