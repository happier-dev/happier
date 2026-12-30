import { analyticsViewDetailLocationV1 } from '@happier-dev/database-protocol/v1';
import type { PluginClientApi } from '@happier-dev/plugin-sdk';
import type { PluginActionDefinition } from '@happier-dev/plugin-sdk/actions';
import {
    defineProtocolArray, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolString, defineProtocolUnion,
    projectNativeJsonValueForTransport, type ProtocolSchemaOutput,
} from '@happier-dev/plugin-sdk/protocol';
import type { PluginUiContextEnrichmentV1 } from '@happier-dev/plugin-sdk/ui';

import {
    ANALYTICS_VIEW_ACTION_IDS, ANALYTICS_VIEW_DETAIL_ID, ANALYTICS_VIEW_DETAIL_UI_ARTIFACT_ID, ANALYTICS_VIEW_OPEN_ACTION_ID,
} from './actionIds.js';
import { AnalyticsViewWidgetInputV1Schema } from './viewInput.js';
import { AnalyticsViewRangeV1Schema } from './viewContract.js';

export const databaseViewQueryFailure = {
    code: 'database_engine_error',
    title: {
        key: 'happier.plugin-ui.state.dataViewQueryFailed',
        fallback: 'The database refused the query. Check the saved query, its columns and what the saved login may read.',
    },
} as const;

export const AnalyticsViewDetailSchema = defineProtocolObject({
    sourceKind: defineProtocolUnion([defineProtocolLiteral('database-query'), defineProtocolLiteral('product-analytics')]),
    dimensions: defineProtocolArray(defineProtocolString()),
    sourceRevision: defineProtocolNumber({ integer: true, minimum: 1 }).optional(),
    observedAtMs: defineProtocolNumber({ integer: true, minimum: 0 }).optional(),
    period: AnalyticsViewRangeV1Schema.optional(),
    environmentId: defineProtocolString({ minLength: 1 }).optional(),
    chartSelection: defineProtocolObject({
        style: defineProtocolUnion([defineProtocolLiteral('line'), defineProtocolLiteral('bar')]),
        measure: defineProtocolString({ minLength: 1 }),
    }, { policy: 'closed' }).optional(),
}, { policy: 'closed' });
export type AnalyticsViewDetail = ProtocolSchemaOutput<typeof AnalyticsViewDetailSchema>;

export const openAnalyticsViewAction = {
    scopes: ['global'], surfaces: ['ui', 'plugin'], personOnly: true, dangerLevel: 'safe', title: { key: 'plugins.analytics-views.actions.open-view', fallback: 'Open Data View' },
    inputSchema: AnalyticsViewWidgetInputV1Schema,
    execution: { target: 'client', platforms: ['web', 'ios', 'android'], client: {
        artifactId: ANALYTICS_VIEW_DETAIL_UI_ARTIFACT_ID, exportName: 'activate',
    } },
} as const satisfies PluginActionDefinition;

export function activateAnalyticsViewDetail(api: PluginClientApi): void {
    api.actions.register(ANALYTICS_VIEW_OPEN_ACTION_ID, async (raw, { ui, signal }) => {
        const input = AnalyticsViewWidgetInputV1Schema.parse(raw);
        await ui.openSurface(ANALYTICS_VIEW_DETAIL_ID, projectNativeJsonValueForTransport(input),
            { signal, ...analyticsViewDetailLocationV1(input) });
        return null;
    });
}

export function analyticsViewContext(
    input: ReturnType<typeof AnalyticsViewWidgetInputV1Schema.parse>,
    detail: AnalyticsViewDetail,
): PluginUiContextEnrichmentV1 {
    return {
        recordRef: { kind: 'analytics-view', id: input.artifactId },
        detail: { viewId: input.artifactId, ...detail },
        commands: [{ title: 'Read this Data View', command: {
            kind: 'executeAction', action: ANALYTICS_VIEW_ACTION_IDS.read,
            input: projectNativeJsonValueForTransport(input),
        } }],
    };
}
