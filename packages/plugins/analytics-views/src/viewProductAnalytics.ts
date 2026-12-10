import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import {
    isPluginActionApprovalRequestCreated, parsePluginHostActionInvocation, parseQualifiedPluginActionId, type ActionsService,
} from '@happier-dev/plugin-sdk/actions';
import {
    TELEMETRY_ANALYTICS_SCHEMAS_V1,
    TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1,
    TELEMETRY_EVENTS_TREND_ACTION_ID_V1,
} from '@happier-dev/plugin-sdk/database';
import type { ProtocolSchemaOutput } from '@happier-dev/plugin-sdk/protocol';
import type { PluginUiDeclarativeNodeV2 } from '@happier-dev/plugin-sdk/ui';

import type { AnalyticsViewSeriesInputV1, SavedAnalyticsViewV1 } from './viewContract.js';

type ProductView = Extract<SavedAnalyticsViewV1, { presentation: { kind: 'chart' } }>;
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

export function isProductAnalyticsView(view: SavedAnalyticsViewV1): view is ProductView {
    return view.presentation.kind === 'chart';
}

export async function readProductAnalyticsChart(view: ProductView, context: ProductReadContext, range?: AnalyticsViewSeriesInputV1['range']) {
    const { collectorMachineId, query: savedQuery } = view.source;
    const query = withPeriod(savedQuery, range);
    const { signal, invokedAtMs } = context;
    const { measure } = view.presentation;
    const output = collectorMachineId
        ? await context.services.actions.execute(collectorActions[query.operation], query.input, { signal, machineId: collectorMachineId })
        : await executeHostedAnalytics(query, context);
    if (isPluginActionApprovalRequestCreated(output)) return output;
    // Collector Actions validate the specific operation result. The hosted Action validates a union of results.
    const hostedResult = collectorMachineId ? undefined : (output as { result: unknown }).result;
    const result = query.operation === 'trend'
        ? {
            style: 'line' as const,
            rows: (collectorMachineId ? output as TrendResult : schemas.trend.result.parse(hostedResult)).buckets.flatMap(bucket => {
                const value = bucket[measure];
                if (value === null) return [];
                const partial = bucket.at + query.input.bucketMs > Math.min(query.input.until, invokedAtMs)
                    || bucket.at < query.input.since;
                const period = new Date(bucket.at).toISOString();
                return [{ key: partial ? `${period} (to date)` : period, value, partial }];
            }),
            hasMore: false,
        }
        : chartBreakdown(collectorMachineId ? output as BreakdownResult : schemas.breakdown.result.parse(hostedResult), measure);
    return { title: view.title, source: range ? { ...view.source, query } : view.source, observedAtMs: invokedAtMs, measure, chart: result };
}

function withPeriod(query: ProductView['source']['query'], range: AnalyticsViewSeriesInputV1['range'] | undefined): ProductView['source']['query'] {
    if (!range) return query;
    const period = { since: range.from, until: range.to };
    return query.operation === 'trend'
        ? { operation: query.operation, input: { ...query.input, ...period } }
        : { operation: query.operation, input: { ...query.input, ...period } };
}

function executeHostedAnalytics(query: ProductView['source']['query'], { services, signal }: ProductReadContext): Promise<unknown> {
    const { actionId, input } = parsePluginHostActionInvocation('deployments.environments.analytics.query', query);
    return services.actions.execute(actionId, input, { signal });
}

function chartBreakdown(result: BreakdownResult, measure: ProductView['presentation']['measure']) {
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
