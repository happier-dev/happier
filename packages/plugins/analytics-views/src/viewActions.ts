import {
    type DatabaseStatementReadSavedQueryInputV1,
    type SavedDatabaseQueryTrustStatusV1,
} from '@happier-dev/database-protocol/v1';
import type { JsonValue, PluginContributionRef, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { databaseActionLocalIdV1, isPluginActionApprovalRequestCreated, type ActionsService } from '@happier-dev/plugin-sdk/actions';
import {
    DATABASE_PLUGIN_ID_V1,
    DATABASE_STATEMENT_RUN_ACTION_ID_V1,
    DatabaseOperationResultV1Schema,
} from '@happier-dev/plugin-sdk/database';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import {
    defineProtocolLiteral,
    defineProtocolObject,
    defineProtocolString,
    projectNativeJsonValueForTransport,
    WorkflowMetricSeriesResultV1ProtocolSchema,
} from '@happier-dev/plugin-sdk/protocol';
import { ANALYTICS_VIEWS_PLUGIN_ID, ANALYTICS_VIEW_ACTION_IDS, ANALYTICS_VIEW_WIDGET_ID } from './actionIds.js';
import {
    AnalyticsViewDefinitionInputV1Schema, AnalyticsViewHostedConsentInputV1Schema, AnalyticsViewParametersV1Schema,
    AnalyticsViewSeriesInputV1Schema, AnalyticsViewUpdateInputV1Schema, AnalyticsViewUpdateResultV1Schema,
    type AnalyticsViewSeriesInputV1,
    type AnalyticsViewHostedConsentInputV1, type AnalyticsViewUpdateInputV1,
} from './viewContract.js';
import { readAnalyticsViewSeries } from './viewSeriesAction.js';
import {
    consentToHostedAnalyticsView, createAnalyticsView, listAnalyticsViews, readAnalyticsView, readAnalyticsViewSourceDefinition, updateAnalyticsView,
    type HostedAnalyticsViewsTransport,
} from './viewStorage.js';

type ActionContext = Pick<PluginInvocationContext, 'signal' | 'invokedAtMs'> & {
    services: { actions: Pick<ActionsService, 'execute'> };
};

const text = defineProtocolString({ minLength: 1 });
const closed = { policy: 'closed' } as const;
const artifactRef = { artifactId: text };
export const AnalyticsViewReadInputV1Schema = defineProtocolObject({
    ...artifactRef, parameters: AnalyticsViewParametersV1Schema.optional(),
    includeTrust: defineProtocolLiteral(true).optional(),
}, closed);

const common = {
    execution: { target: 'daemon' }, scopes: ['global'], surfaces: ['ui', 'cli', 'agent', 'mcp', 'plugin'],
} as const;
const readOnly = { ...common, dangerLevel: 'safe', readOnly: true } as const;
const write = { ...common, dangerLevel: 'writesRemote' } as const;

export function createAnalyticsViewActions(queryReadAction: PluginContributionRef, hosted?: HostedAnalyticsViewsTransport) {
    const listInput = defineProtocolObject({
        audience: defineProtocolLiteral('received').optional(),
        sharedWithTeamId: text.optional(),
        cursor: text.optional(),
    }, closed);
    const placeInput = defineProtocolObject({
        ...artifactRef, serverId: text, accountId: text, boardId: text, instanceId: text,
    }, closed);
    const runStatement = {
        pluginId: DATABASE_PLUGIN_ID_V1,
        localId: databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1),
    };

    return {
        [ANALYTICS_VIEW_ACTION_IDS.create]: {
            ...write, title: 'Create analytics view', confirmation: { title: 'Create this analytics view?' },
            inputSchema: AnalyticsViewDefinitionInputV1Schema,
            async run(raw: JsonValue, context: ActionContext) {
                const input = AnalyticsViewDefinitionInputV1Schema.parse(raw);
                return projectNativeJsonValueForTransport(await createAnalyticsView(context, input));
            },
        },
        [ANALYTICS_VIEW_ACTION_IDS.list]: {
            ...readOnly, title: 'List analytics views', inputSchema: listInput,
            async run(raw: JsonValue, context: ActionContext) {
                return projectNativeJsonValueForTransport(await listAnalyticsViews(context, listInput.parse(raw)));
            },
        },
        [ANALYTICS_VIEW_ACTION_IDS.read]: {
            ...readOnly, title: 'Read analytics view',
            inputSchema: AnalyticsViewReadInputV1Schema,
            async run(raw: JsonValue, context: ActionContext) {
                const { artifactId, parameters, includeTrust } = AnalyticsViewReadInputV1Schema.parse(raw);
                const view = await readAnalyticsView(context, artifactId);
                let trustStatus: SavedDatabaseQueryTrustStatusV1 | undefined;
                if (includeTrust) {
                    const definition = await readAnalyticsViewSourceDefinition(context, queryReadAction, view.source.savedQuery);
                    if (isPluginActionApprovalRequestCreated(definition)) return projectNativeJsonValueForTransport(definition);
                    trustStatus = definition.status;
                }
                const operand: DatabaseStatementReadSavedQueryInputV1 = {
                    operation: 'statement.run', mode: 'read',
                    savedQuery: view.source.savedQuery, parameters: [...(parameters ?? view.parameters ?? [])],
                };
                const output = await context.services.actions.execute(runStatement, operand, { signal: context.signal });
                if (isPluginActionApprovalRequestCreated(output)) return projectNativeJsonValueForTransport(output);
                const result = DatabaseOperationResultV1Schema.parse(output);
                if (!result.ok && trustStatus === undefined) return projectNativeJsonValueForTransport(result);
                if (result.ok && result.operation !== 'statement.run') throw new PluginError({ code: 'analytics_view_invalid_source_result' });
                return projectNativeJsonValueForTransport({
                    title: view.title, source: view.source, observedAtMs: context.invokedAtMs, result,
                    ...(trustStatus === undefined ? {} : { trustStatus }),
                });
            },
        },
        [ANALYTICS_VIEW_ACTION_IDS.readSeries]: {
            ...readOnly, title: 'Read analytics view series',
            inputSchema: AnalyticsViewSeriesInputV1Schema,
            resultSchema: WorkflowMetricSeriesResultV1ProtocolSchema,
            run(input: AnalyticsViewSeriesInputV1, context: PluginInvocationContext) {
                return readAnalyticsViewSeries(context, input, queryReadAction, runStatement);
            },
        },
        [ANALYTICS_VIEW_ACTION_IDS.update]: {
            ...write, title: 'Update analytics view', confirmation: { title: 'Update this analytics view?' },
            inputSchema: AnalyticsViewUpdateInputV1Schema,
            resultSchema: AnalyticsViewUpdateResultV1Schema,
            run(input: AnalyticsViewUpdateInputV1, context: PluginInvocationContext) {
                return updateAnalyticsView(context, input, hosted);
            },
        },
        [ANALYTICS_VIEW_ACTION_IDS.hostedConsent]: {
            ...common, dangerLevel: 'externalSideEffect' as const, title: 'Consent to host analytics view',
            confirmation: { title: 'Let Happier Cloud read this query and database login?' },
            inputSchema: AnalyticsViewHostedConsentInputV1Schema,
            run(input: AnalyticsViewHostedConsentInputV1, context: PluginInvocationContext) {
                return consentToHostedAnalyticsView(context, input, queryReadAction, hosted);
            },
        },
        [ANALYTICS_VIEW_ACTION_IDS.place]: {
            ...write, title: 'Add analytics view to work board',
            confirmation: { title: 'Add this view to the work board?' }, inputSchema: placeInput,
            async run(raw: JsonValue, context: ActionContext) {
                const { artifactId, accountId, serverId, boardId, instanceId } = placeInput.parse(raw);
                await readAnalyticsView(context, artifactId);
                const placed = await context.services.actions.execute('widgets.item.add', {
                    surface: { serverId, accountId, owner: { kind: 'workBoard', boardId } },
                    instance: {
                        v: 1, id: instanceId,
                        definition: { kind: 'installed', surface: { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_WIDGET_ID } },
                        bindings: { artifactId: { kind: 'value', value: artifactId } },
                    },
                }, { signal: context.signal });
                return projectNativeJsonValueForTransport(placed);
            },
        },
    };
}
