import {
    AnalyticsViewReadAdmissionV1Schema, AnalyticsViewSourcePlacementInputV1Schema, AnalyticsViewSourcePlacementResultV1Schema, DatabaseSourcePlacementResultV1Schema,
    ProductAnalyticsReadingInputV1Schema, resolveAnalyticsViewHostedSourceV1,
    SAVED_DATABASE_QUERY_CONNECTION_PLACEMENT_ACTION_V1, type ProductAnalyticsReadingInputV1,
} from '@happier-dev/database-protocol/v1';
import type { PluginContributionRef } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated, type PluginAccountActionContext, type PluginActionReadInvalidation } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import {
    defineProtocolUnion,
    projectNativeJsonValueForTransport,
    ProtocolActionApprovalRequestCreatedResultSchema,
    ProtocolArtifactCreateOutputV1Schema,
    WorkflowMetricSeriesResultV1ProtocolSchema, WorkflowReadingV1ProtocolSchema,
    type ProtocolSchemaOutput,
} from '@happier-dev/plugin-sdk/protocol';
import { ANALYTICS_VIEW_ACTION_IDS, runViewStatement } from './actionIds.js';
import { createAnalyticsViewReadAction, type AnalyticsViewReadAction } from './viewActions.js';
import { encodeAnalyticsViewArtifact } from './viewArtifact.js';
import { AnalyticsViewDefinitionInputV1Schema, AnalyticsViewSeriesInputV1Schema, AnalyticsViewSourceEstimateV1Schema,
    type AnalyticsViewDefinitionInputV1, type AnalyticsViewSeriesInputV1 } from './viewContract.js';
import { observePinnedAnalyticsViewSource } from './viewObservation.js';
import { readAnalyticsViewSeries, readAnalyticsViewSeriesAdmission } from './viewSeriesAction.js';
import { readProductAnalyticsSelection } from './viewProductAnalytics.js';
import { readAnalyticsView, readPinnedAnalyticsView } from './viewStorage.js';

export const analyticsViewAccountExecution = {
    target: 'account', account: { artifactId: 'view-authoring', exportName: 'activateAccount' },
} as const;

const accountAction = {
    execution: { ...analyticsViewAccountExecution, invokingUi: true },
    scopes: ['global'], surfaces: ['ui', 'cli', 'agent', 'mcp', 'plugin'],
} as const;

const createResult = defineProtocolUnion([ProtocolArtifactCreateOutputV1Schema, ProtocolActionApprovalRequestCreatedResultSchema]);

const createViewAction = {
    ...accountAction,
    dangerLevel: 'writesRemote', title: { key: 'plugins.analytics-views.actions.create', fallback: 'Create Data View' },
    description: 'Save a chart as a Data View. A Product Analytics View keeps the length of its period and always ends now. For fixed dates, set the Period of the widget that shows it.',
    confirmation: { title: { key: 'plugins.analyticsViews.text.createThisDataViewQuestion', fallback: 'Create this Data View?' } }, confirmationWhen: { presentUserUi: false },
    inputSchema: AnalyticsViewDefinitionInputV1Schema,
    resultSchema: createResult,
    async run(input: AnalyticsViewDefinitionInputV1, { services, signal }: PluginAccountActionContext) {
        return projectNativeJsonValueForTransport(await services.actions.execute(
            'artifact.create', encodeAnalyticsViewArtifact(input), { signal },
        )) as ProtocolSchemaOutput<typeof createResult>;
    },
} as const;

const hostedReadPlacement = { ...accountAction, surfaces: ['plugin'], placementBindings: [] } as const;
type HostedReadAction = AnalyticsViewReadAction & typeof hostedReadPlacement;

export function createAnalyticsViewAccountActions(queryReadAction: PluginContributionRef) {
    const readHosted: HostedReadAction = { ...createAnalyticsViewReadAction(queryReadAction, true), ...hostedReadPlacement };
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
        [ANALYTICS_VIEW_ACTION_IDS.readHosted]: readHosted,
        [ANALYTICS_VIEW_ACTION_IDS.sourcePlacement]: {
            ...accountAction,
            title: { key: 'plugins.analytics-views.actions.source-placement', fallback: 'Read Data View source placement' },
            dangerLevel: 'safe', readOnly: true, returnsContent: 'none',
            inputSchema: AnalyticsViewSourcePlacementInputV1Schema,
            resultSchema: AnalyticsViewSourcePlacementResultV1Schema,
            async run({ artifactId, revision }: ReturnType<typeof AnalyticsViewSourcePlacementInputV1Schema.parse>, context: PluginAccountActionContext) {
                const view = revision ? await readPinnedAnalyticsView(context, { artifactId, revision })
                    : await readAnalyticsView(context, artifactId);
                const source = resolveAnalyticsViewHostedSourceV1(view.source);
                if (source.kind === 'analytics_view') return { kind: 'hosted' } as const;
                if (source.kind === 'machine_only') return null;
                const result = await context.services.actions.execute(
                    SAVED_DATABASE_QUERY_CONNECTION_PLACEMENT_ACTION_V1, source.savedQuery, { signal: context.signal });
                if (isPluginActionApprovalRequestCreated(result)) {
                    throw new PluginError({ code: 'analytics_view_source_approval_required', details: result });
                }
                return DatabaseSourcePlacementResultV1Schema.parse(result);
            },
        },
        [ANALYTICS_VIEW_ACTION_IDS.readAdmission]: {
            ...accountAction,
            title: { key: 'plugins.analytics-views.actions.read-admission', fallback: 'Check Data View read access' },
            dangerLevel: 'safe', readOnly: true, returnsContent: 'none',
            inputSchema: AnalyticsViewSeriesInputV1Schema,
            resultSchema: AnalyticsViewReadAdmissionV1Schema,
            run: (input: AnalyticsViewSeriesInputV1, context: PluginAccountActionContext) => readAnalyticsViewSeriesAdmission(context, input),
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
