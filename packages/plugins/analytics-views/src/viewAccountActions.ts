import type { PluginContributionRef } from '@happier-dev/plugin-sdk';
import { databaseActionLocalIdV1, type PluginAccountActionContext, type PluginActionReadInvalidation } from '@happier-dev/plugin-sdk/actions';
import { DATABASE_PLUGIN_ID_V1, DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/database';
import { projectNativeJsonValueForTransport, WorkflowMetricSeriesResultV1ProtocolSchema } from '@happier-dev/plugin-sdk/protocol';
import { ANALYTICS_VIEW_ACTION_IDS } from './actionIds.js';
import { encodeAnalyticsViewArtifact } from './viewArtifact.js';
import { AnalyticsViewDefinitionInputV1Schema, AnalyticsViewSeriesInputV1Schema, isDatabaseQueryAnalyticsViewV1,
    type AnalyticsViewDefinitionInputV1, type AnalyticsViewSeriesInputV1 } from './viewContract.js';
import { readAnalyticsViewSeries, readAnalyticsViewSeriesDefinition } from './viewSeriesAction.js';

const accountAction = {
    execution: { target: 'account', invokingUi: true, account: { artifactId: 'view-authoring', exportName: 'activateAccount' } },
    scopes: ['global'], surfaces: ['ui', 'cli', 'agent', 'mcp', 'plugin'],
} as const;

export const runViewStatement = {
    pluginId: DATABASE_PLUGIN_ID_V1,
    localId: databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1),
};

const createViewAction = {
    ...accountAction,
    dangerLevel: 'writesRemote', title: 'Create analytics view',
    confirmation: { title: 'Create this analytics view?' },
    inputSchema: AnalyticsViewDefinitionInputV1Schema,
    async run(input: AnalyticsViewDefinitionInputV1, { services, signal }: PluginAccountActionContext) {
        return projectNativeJsonValueForTransport(await services.actions.execute(
            'artifact.create', encodeAnalyticsViewArtifact(input), { signal },
        ));
    },
} as const;

export function createAnalyticsViewAccountActions(queryReadAction: PluginContributionRef) {
    return {
        [ANALYTICS_VIEW_ACTION_IDS.create]: createViewAction,
        [ANALYTICS_VIEW_ACTION_IDS.readSeries]: {
            ...accountAction, title: 'Read analytics view series', dangerLevel: 'safe', readOnly: true,
            inputSchema: AnalyticsViewSeriesInputV1Schema,
            resultSchema: WorkflowMetricSeriesResultV1ProtocolSchema,
            run(input: AnalyticsViewSeriesInputV1, context: PluginAccountActionContext) {
                return readAnalyticsViewSeries(context, input, runViewStatement);
            },
            async observeRead({ viewRef }: AnalyticsViewSeriesInputV1, invalidate: PluginActionReadInvalidation, context: PluginAccountActionContext) {
                const view = await readAnalyticsViewSeriesDefinition(context, viewRef);
                return isDatabaseQueryAnalyticsViewV1(view)
                    ? context.services.actions.observe(queryReadAction, view.source.savedQuery, invalidate, { signal: context.signal })
                    : context.services.actions.observe('artifact.get', { artifactId: view.artifactId }, invalidate, { signal: context.signal });
            },
        },
    } as const;
}
