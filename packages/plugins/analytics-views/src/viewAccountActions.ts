import {
    AnalyticsViewSourcePlacementInputV1Schema, DatabaseSourcePlacementResultV1Schema, ProductAnalyticsReadingInputV1Schema,
    SAVED_DATABASE_QUERY_CONNECTION_PLACEMENT_ACTION_V1, type ProductAnalyticsReadingInputV1,
} from '@happier-dev/database-protocol/v1';
import type { PluginContributionRef } from '@happier-dev/plugin-sdk';
import { databaseActionLocalIdV1, isPluginActionApprovalRequestCreated, type PluginAccountActionContext, type PluginActionReadInvalidation } from '@happier-dev/plugin-sdk/actions';
import { DATABASE_PLUGIN_ID_V1, DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/database';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import {
    defineProtocolUnion,
    projectNativeJsonValueForTransport,
    ProtocolActionApprovalRequestCreatedResultSchema,
    ProtocolArtifactCreateOutputV1Schema,
    WorkflowMetricSeriesResultV1ProtocolSchema, WorkflowReadingV1ProtocolSchema,
    type ProtocolSchemaOutput,
} from '@happier-dev/plugin-sdk/protocol';
import { ANALYTICS_VIEW_ACTION_IDS } from './actionIds.js';
import { encodeAnalyticsViewArtifact } from './viewArtifact.js';
import { AnalyticsViewDefinitionInputV1Schema, AnalyticsViewSeriesInputV1Schema, AnalyticsViewSourceEstimateV1Schema,
    type AnalyticsViewDefinitionInputV1, type AnalyticsViewSeriesInputV1 } from './viewContract.js';
import { observePinnedAnalyticsViewSource } from './viewObservation.js';
import { readAnalyticsViewSeries } from './viewSeriesAction.js';
import { readProductAnalyticsSelection } from './viewProductAnalytics.js';
import { readAnalyticsView, readPinnedAnalyticsView } from './viewStorage.js';

const accountAction = {
    execution: { target: 'account', invokingUi: true, account: { artifactId: 'view-authoring', exportName: 'activateAccount' } },
    scopes: ['global'], surfaces: ['ui', 'cli', 'agent', 'mcp', 'plugin'],
} as const;

export const runViewStatement = {
    pluginId: DATABASE_PLUGIN_ID_V1,
    localId: databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1),
};

const createResult = defineProtocolUnion([ProtocolArtifactCreateOutputV1Schema, ProtocolActionApprovalRequestCreatedResultSchema]);

const createViewAction = {
    ...accountAction,
    dangerLevel: 'writesRemote', title: { key: 'plugins.analytics-views.actions.create', fallback: 'Create Data View' },
    confirmation: { title: { key: 'plugins.analyticsViews.text.createThisDataViewQuestion', fallback: 'Create this Data View?' } }, confirmationWhen: { presentUserUi: false },
    inputSchema: AnalyticsViewDefinitionInputV1Schema,
    resultSchema: createResult,
    async run(input: AnalyticsViewDefinitionInputV1, { services, signal }: PluginAccountActionContext) {
        return projectNativeJsonValueForTransport(await services.actions.execute(
            'artifact.create', encodeAnalyticsViewArtifact(input), { signal },
        )) as ProtocolSchemaOutput<typeof createResult>;
    },
} as const;

export function createAnalyticsViewAccountActions(queryReadAction: PluginContributionRef) {
    return {
        [ANALYTICS_VIEW_ACTION_IDS.create]: createViewAction,
        [ANALYTICS_VIEW_ACTION_IDS.readAnalyticsSelection]: {
            ...accountAction,
            title: { key: 'actionPresentation.titles.plugin_readSelectedAnalyticsSeries', fallback: 'Read selected Analytics series' },
            dangerLevel: 'safe', readOnly: true, returnsContent: 'none',
            inputSchema: ProductAnalyticsReadingInputV1Schema,
            resultSchema: WorkflowReadingV1ProtocolSchema,
            run(input: ProductAnalyticsReadingInputV1, context: PluginAccountActionContext) {
                return readProductAnalyticsSelection(input, context);
            },
        },
        [ANALYTICS_VIEW_ACTION_IDS.sourcePlacement]: {
            ...accountAction,
            title: { key: 'plugins.analytics-views.actions.source-placement', fallback: 'Read Data View source placement' },
            dangerLevel: 'safe', readOnly: true, returnsContent: 'none',
            inputSchema: AnalyticsViewSourcePlacementInputV1Schema,
            resultSchema: DatabaseSourcePlacementResultV1Schema,
            async run({ artifactId, revision }: ReturnType<typeof AnalyticsViewSourcePlacementInputV1Schema.parse>, context: PluginAccountActionContext) {
                const view = revision ? await readPinnedAnalyticsView(context, { artifactId, revision })
                    : await readAnalyticsView(context, artifactId);
                if (view.source.kind !== 'database-query') return null;
                const result = await context.services.actions.execute(
                    SAVED_DATABASE_QUERY_CONNECTION_PLACEMENT_ACTION_V1, view.source.savedQuery, { signal: context.signal });
                if (isPluginActionApprovalRequestCreated(result)) {
                    throw new PluginError({ code: 'analytics_view_source_approval_required', details: result });
                }
                return DatabaseSourcePlacementResultV1Schema.parse(result);
            },
        },
        [ANALYTICS_VIEW_ACTION_IDS.readSeries]: {
            ...accountAction, title: { key: 'plugins.analytics-views.actions.read-series', fallback: 'Read Data View series' }, dangerLevel: 'safe', readOnly: true, returnsContent: 'none',
            inputSchema: AnalyticsViewSeriesInputV1Schema,
            resultSchema: defineProtocolUnion([WorkflowMetricSeriesResultV1ProtocolSchema, AnalyticsViewSourceEstimateV1Schema]),
            async run(input: AnalyticsViewSeriesInputV1, context: PluginAccountActionContext): ReturnType<typeof readAnalyticsViewSeries> {
                const result = await readAnalyticsViewSeries(context, input, runViewStatement);
                if ('provenance' in result && !('unavailable' in result)) {
                    Object.assign(result.provenance, { viewId: input.viewRef.artifactId });
                }
                return result;
            },
            async observeRead({ viewRef }: AnalyticsViewSeriesInputV1, invalidate: PluginActionReadInvalidation, context: PluginAccountActionContext) {
                const view = await readPinnedAnalyticsView(context, viewRef);
                return observePinnedAnalyticsViewSource(view, queryReadAction,
                    context.services.actions, invalidate, context.signal);
            },
        },
    } as const;
}
