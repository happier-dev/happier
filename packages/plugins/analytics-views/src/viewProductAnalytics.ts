import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import {
    isPluginActionApprovalRequestCreated, parsePluginHostActionInvocation, parseQualifiedPluginActionId, type ActionsService,
} from '@happier-dev/plugin-sdk/actions';
import {
    TELEMETRY_ANALYTICS_SCHEMAS_V1,
    TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1,
    TELEMETRY_EVENTS_TREND_ACTION_ID_V1,
} from '@happier-dev/plugin-sdk/database';
import type { PluginUiDeclarativeNodeV2 } from '@happier-dev/plugin-sdk/ui';

import type { SavedAnalyticsViewV1 } from './viewContract.js';

type ProductView = Extract<SavedAnalyticsViewV1, { presentation: { kind: 'chart' } }>;
type ProductReadContext = Pick<PluginInvocationContext, 'signal' | 'invokedAtMs'> & {
    services: { actions: Pick<ActionsService, 'execute'> };
};
const schemas = TELEMETRY_ANALYTICS_SCHEMAS_V1;
const collectorActions = {
    trend: parseQualifiedPluginActionId(TELEMETRY_EVENTS_TREND_ACTION_ID_V1)!,
    breakdown: parseQualifiedPluginActionId(TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1)!,
};

export function isProductAnalyticsView(view: SavedAnalyticsViewV1): view is ProductView {
    return view.presentation.kind === 'chart';
}

export async function readProductAnalyticsChart(view: ProductView, context: ProductReadContext) {
    const { collectorMachineId, query } = view.source;
    const { signal, invokedAtMs } = context;
    const { measure } = view.presentation;
    const output = collectorMachineId
        ? await context.services.actions.execute(collectorActions[query.operation], query.input, { signal, machineId: collectorMachineId })
        : await executeHostedAnalytics(query, context);
    if (isPluginActionApprovalRequestCreated(output)) return output;
    // Both Actions dispatch as the admitted viewer. The collector returns the result directly.
    const native = collectorMachineId ? output : (output as { result: unknown }).result;
    const result = query.operation === 'trend'
        ? {
            style: 'line' as const,
            rows: schemas.trend.result.parse(native).buckets.flatMap(bucket => {
                const value = bucket[measure];
                if (value === null) return [];
                const partial = bucket.at + query.input.bucketMs > Math.min(query.input.until, invokedAtMs)
                    || bucket.at < query.input.since;
                const period = new Date(bucket.at).toISOString();
                return [{ key: partial ? `${period} (to date)` : period, value, partial }];
            }),
            hasMore: false,
        }
        : chartBreakdown(schemas.breakdown.result.parse(native), measure);
    return { title: view.title, source: view.source, observedAtMs: invokedAtMs, measure, chart: result };
}

function executeHostedAnalytics(query: ProductView['source']['query'], { services, signal }: ProductReadContext) {
    const { actionId, input } = parsePluginHostActionInvocation('deployments.environments.analytics.query', query);
    return services.actions.execute(actionId, input, { signal });
}

function chartBreakdown(result: ReturnType<typeof schemas.breakdown.result.parse>, measure: ProductView['presentation']['measure']) {
    return {
        style: 'bar' as const,
        rows: result.rows.flatMap(row => {
            const value = row[measure];
            return value === null ? [] : [{ key: row.key, value, partial: false }];
        }),
        hasMore: result.hasMore,
    };
}

type ChartRead = Extract<Awaited<ReturnType<typeof readProductAnalyticsChart>>, { chart: unknown }>;

export function productAnalyticsChartNodes({ measure, chart }: ChartRead): PluginUiDeclarativeNodeV2[] {
    const label = measure === 'events' ? 'Events' : 'Unique visitors';
    const partial = chart.rows.some(row => row.partial);
    return [
        { kind: 'text', text: 'Source: Product Analytics' },
        ...(partial ? [{ kind: 'text' as const, text: `${label} (to date)` }] : []),
        ...(chart.hasMore ? [{ kind: 'text' as const, text: 'More results are available from the source.' }] : []),
        {
            kind: 'chart', label, style: chart.style,
            data: { kind: 'value', value: { rows: chart.rows } }, rows: ['rows'],
            x: { path: ['key'], type: 'string' }, y: { path: ['value'], type: 'number' },
            ...(partial ? { partial: { field: { path: ['partial'], type: 'boolean' as const }, label: '(to date)' } } : {}),
        },
    ];
}
