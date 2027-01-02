import { AnalyticsViewReadAdmissionV1Schema, bindProductAnalyticsReadingV1, isAnalyticsViewVisitMeasureV1,
    PRODUCT_ANALYTICS_VIEW_COLLECTOR_ADMISSION_ACTION_V1, type ProductAnalyticsReadingInputV1, type ProductAnalyticsSelectionV1 } from '@happier-dev/database-protocol/v1';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import {
    isPluginActionApprovalRequestCreated, parsePluginHostActionInvocation, type ActionsService, type PluginAccountActionContext,
} from '@happier-dev/plugin-sdk/actions';
import {
    TELEMETRY_ANALYTICS_SCHEMAS_V1,
    productAnalyticsCollectorActions,
    resolveProductAnalyticsPlacement,
} from '@happier-dev/plugin-sdk/database';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import type { ProtocolSchemaOutput, WorkflowReadingV1ProtocolSchema } from '@happier-dev/plugin-sdk/protocol';

import type { AnalyticsViewDefinitionV1, AnalyticsViewSeriesInputV1, SavedAnalyticsViewV1 } from './viewContract.js';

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
export function productAnalyticsSource(view: Pick<ProductView, 'source'>, query = view.source.query) {
    const placement = resolveProductAnalyticsPlacement({ telemetryMachineId: view.source.collectorMachineId, telemetryPlacement: 'hosted' });
    if (placement.kind === 'collector') {
        return { ...placement, action: productAnalyticsCollectorActions[query.operation], input: query.input } as const;
    }
    const { serverId, environmentId } = query.input;
    return { kind: 'hosted', action: hostedAnalyticsActionId, input: { serverId, environmentId } } as const;
}

export function collectorViewIsRemote(source: ReturnType<typeof productAnalyticsSource>, viewMachineId: string | undefined) {
    return source.kind === 'collector' && source.machineId !== viewMachineId;
}

export const collectorViewUnavailable = 'collector_on_another_machine';

export async function readProductAnalyticsChart(
    view: ProductView | Extract<SavedAnalyticsViewV1, { source: ProductView['source'] }>,
    context: ProductReadContext & Pick<PluginInvocationContext, 'chosenMachine'>,
    range?: AnalyticsViewSeriesInputV1['range'], mounted = false,
) {
    const { signal, invokedAtMs } = context;
    const { since, until } = view.source.query.input;
    const period = range ?? ('revision' in view ? { from: invokedAtMs - (until - since), to: invokedAtMs } : undefined);
    const query = withPeriod(view.source.query, period);
    const placement = productAnalyticsSource(view, query);
    const source = period ? { ...view.source, query } : view.source;
    const remoteCollector = collectorViewIsRemote(placement, context.chosenMachine?.machineId);
    if (mounted && remoteCollector) {
        return { title: view.title, source, unavailable: collectorViewUnavailable } as const;
    }
    const { measure } = view.presentation;
    const output = placement.kind === 'collector'
        ? await context.services.actions.execute(placement.action, placement.input, remoteCollector ? { signal, machineId: placement.machineId } : { signal })
        : await executeHostedAnalytics(query, context);
    if (isPluginActionApprovalRequestCreated(output)) return output;
    const hostedResult = placement.kind === 'collector' ? undefined : (output as { result: unknown }).result;
    const display = { title: view.title, source, observedAtMs: invokedAtMs, measure };
    const window = { since: query.input.since, until: query.input.until, observedAtMs: invokedAtMs };
    switch (query.operation) {
        case 'funnel': {
            const result = placement.kind === 'collector' ? output as FunnelResult : schemas.funnelRead.hostedResult.parse(hostedResult);
            return { ...display, chart: projectNativeAnalyticsBucketChart(result.conversionBuckets ?? [],
                bucket => bucket.conversionFromStart, { ...window, bucketMs: (query.input.bucketMs ?? query.input.comparisonBucketMs)! }) };
        }
        case 'overview': {
            if (!isAnalyticsViewVisitMeasureV1(measure)) break;
            const result = placement.kind === 'collector' ? output as OverviewResult : schemas.overview.result.parse(hostedResult);
            if (!result.visitMetrics) throw new PluginError({ code: 'analytics_view_invalid_source_result' });
            return { ...display, chart: projectNativeAnalyticsVisitChart(result.visitMetrics.current, measure, { ...window, bucketMs: query.input.bucketMs }) };
        }
        case 'trend': {
            if (measure !== 'events' && measure !== 'uniqueActors') break;
            const result = placement.kind === 'collector' ? output as TrendResult : schemas.trend.result.parse(hostedResult);
            return { ...display, chart: projectNativeAnalyticsBucketChart(result.buckets, bucket => bucket[measure],
                { ...window, bucketMs: query.input.bucketMs, retainedSince: result.retainedSince }, measure === 'events') };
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

export async function readProductAnalyticsSeriesAdmission(
    view: ProductView, range: AnalyticsViewSeriesInputV1['range'],
    context: ProductReadContext & Pick<PluginAccountActionContext, 'accountScope'>,
) {
    if (range.from >= range.to) throw new PluginError({ code: 'range_out_of_bounds' });
    const query = withPeriod(view.source.query, range);
    if (query.operation === 'breakdown') return { kind: 'view-only', refusal: 'period_measure_mapping_required' } as const;
    const placement = productAnalyticsSource(view, query);
    try {
        const output = placement.kind === 'collector'
            ? await context.services.actions.execute(PRODUCT_ANALYTICS_VIEW_COLLECTOR_ADMISSION_ACTION_V1, query,
                { signal: context.signal, machineId: placement.machineId })
            : await executeHostedAnalytics(query, context, true);
        if (isPluginActionApprovalRequestCreated(output)) {
            throw new PluginError({ code: 'analytics_view_source_approval_required', details: output });
        }
        if (placement.kind === 'collector') return AnalyticsViewReadAdmissionV1Schema.parse(output);
        if (!output || typeof output !== 'object' || !('result' in output)
            || !output.result || typeof output.result !== 'object' || !('admitted' in output.result)
            || output.result.admitted !== true) throw new PluginError({ code: 'analytics_view_invalid_source_result' });
        const requesterAccountId = context.accountScope?.accountId;
        if (!requesterAccountId) throw new PluginError({ code: 'analytics_view_requester_unavailable' });
        return { kind: 'runnable', requesterAccountId } as const;
    } catch (error) {
        if (isPluginError(error) && (error.code === 'deployment_access_denied' || error.code === 'deployment_unavailable'
            || error.code === 'deployment_target_role_unavailable' || error.code === 'capture_source_unavailable')) {
            return { kind: 'view-only', refusal: error.code } as const;
        }
        throw error;
    }
}

export async function readProductAnalyticsSeries(
    view: ProductAnalyticsSelectionV1, { viewRef, range }: {
        viewRef: AnalyticsViewSeriesInputV1['viewRef'] | ProductAnalyticsSelectionV1;
        range: AnalyticsViewSeriesInputV1['range'];
    }, context: ProductReadContext,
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
            rollingWindowDays: query.input.rollingWindowDays,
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

/** Resolve the selected series through the same telemetry read as a Data View. */
export async function readProductAnalyticsSelection(
    { selection, range }: ProductAnalyticsReadingInputV1, context: ProductReadContext,
): Promise<ProtocolSchemaOutput<typeof WorkflowReadingV1ProtocolSchema>> {
    const binding = bindProductAnalyticsReadingV1(selection);
    if (!binding) return { kind: 'unavailable', reason: 'period_measure_mapping_required' };
    const series = await readProductAnalyticsSeries(selection, { viewRef: selection, range }, context);
    if (series.unavailable !== undefined) return { kind: 'unavailable', reason: series.unavailable };
    const { measure, unit, subject } = binding;
    return { kind: 'series', measure, unit, subject, period: range, series };
}

function executeHostedAnalytics(
    query: ProductView['source']['query'], { services, signal }: ProductReadContext, admissionOnly?: true,
): Promise<unknown> {
    const { actionId, input } = parsePluginHostActionInvocation(hostedAnalyticsActionId, admissionOnly ? { ...query, admissionOnly } : query);
    return services.actions.execute(actionId, input, { signal });
}
