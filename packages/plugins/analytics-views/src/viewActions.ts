import type { DatabaseStatementReadSavedQueryInputV1 } from '@happier-dev/database-protocol/v1';
import type { PluginContributionRef, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { databaseActionLocalIdV1, isPluginActionApprovalRequestCreated, type ActionsService, type PluginActionReadInvalidation } from '@happier-dev/plugin-sdk/actions';
import {
    DATABASE_PLUGIN_ID_V1,
    DATABASE_STATEMENT_RUN_ACTION_ID_V1,
    type DatabaseOperationResultV1,
} from '@happier-dev/plugin-sdk/database';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import {
    defineProtocolLiteral,
    defineProtocolObject,
    defineProtocolString,
    defineProtocolUnion,
    projectNativeJsonValueForTransport,
    WorkflowMetricSeriesResultV1ProtocolSchema,
} from '@happier-dev/plugin-sdk/protocol';
import { ANALYTICS_VIEWS_PLUGIN_ID, ANALYTICS_VIEW_ACTION_IDS, ANALYTICS_VIEW_WIDGET_ID } from './actionIds.js';
import {
    AnalyticsViewDefinitionInputV1Schema, AnalyticsViewHostedConsentInputV1Schema, AnalyticsViewHostedConsentResultV1Schema,
    AnalyticsViewSeriesInputV1Schema, AnalyticsViewUpdateInputV1Schema, AnalyticsViewUpdateResultV1Schema,
    isDatabaseQueryAnalyticsViewV1,
    resolveAnalyticsViewDefinitionV1,
    type AnalyticsViewDefinitionInputV1, type AnalyticsViewSeriesInputV1,
    type AnalyticsViewHostedConsentInputV1, type AnalyticsViewUpdateInputV1,
} from './viewContract.js';
import { projectDatabaseViewChart } from './viewChart.js';
import { analyticsViewInputFields, AnalyticsViewArtifactIdV1Schema } from './viewInput.js';
import { readAnalyticsViewSeries, readAnalyticsViewSeriesDefinition } from './viewSeriesAction.js';
import { readProductAnalyticsChart } from './viewProductAnalytics.js';
import { observeAnalyticsView } from './viewObservation.js';
import {
    consentToHostedAnalyticsView, createAnalyticsView, listAnalyticsViews, readAnalyticsView, updateAnalyticsView,
} from './viewStorage.js';

type ActionContext = Pick<PluginInvocationContext, 'signal' | 'invokedAtMs'> & {
    services: { actions: Pick<ActionsService, 'execute'> };
};

const text = defineProtocolString({ minLength: 1 });
const closed = { policy: 'closed' } as const;
const artifactRef = { artifactId: AnalyticsViewArtifactIdV1Schema };
const includeTrustField = defineProtocolLiteral(true).optional();
export const AnalyticsViewReadInputV1Schema = defineProtocolUnion([
    defineProtocolObject({ ...analyticsViewInputFields, includeTrust: includeTrustField }, closed),
    defineProtocolObject({
        definition: AnalyticsViewDefinitionInputV1Schema,
        range: analyticsViewInputFields.range,
        includeTrust: includeTrustField,
    }, closed),
]);

const common = {
    execution: { target: 'daemon' }, scopes: ['global'], surfaces: ['ui', 'cli', 'agent', 'mcp', 'plugin'],
} as const;
const readOnly = { ...common, dangerLevel: 'safe', readOnly: true } as const;
const write = { ...common, dangerLevel: 'writesRemote' } as const;

export function createAnalyticsViewActions(queryReadAction: PluginContributionRef, connectionReadAction: PluginContributionRef) {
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
            async run(input: AnalyticsViewDefinitionInputV1, context: ActionContext) {
                return projectNativeJsonValueForTransport(await createAnalyticsView(context, input));
            },
        },
        [ANALYTICS_VIEW_ACTION_IDS.list]: {
            ...readOnly, title: 'List analytics views', inputSchema: listInput,
            async run(input: ReturnType<typeof listInput.parse>, context: ActionContext) {
                return projectNativeJsonValueForTransport(await listAnalyticsViews(context, input));
            },
        },
        [ANALYTICS_VIEW_ACTION_IDS.read]: {
            ...readOnly, title: 'Read analytics view',
            inputSchema: AnalyticsViewReadInputV1Schema,
            observeRead(input: ReturnType<typeof AnalyticsViewReadInputV1Schema.parse>, invalidate: PluginActionReadInvalidation, context: PluginInvocationContext) {
                if ('artifactId' in input) return observeAnalyticsView(input.artifactId, queryReadAction, invalidate, context);
                return { dispose() {} };
            },
            async run(input: ReturnType<typeof AnalyticsViewReadInputV1Schema.parse>, context: ActionContext) {
                const { range, includeTrust } = input;
                const preview = 'definition' in input;
                const view = preview ? resolveAnalyticsViewDefinitionV1(input.definition) : await readAnalyticsView(context, input.artifactId);
                const parameters = 'parameters' in input ? input.parameters : undefined;
                if (!isDatabaseQueryAnalyticsViewV1(view)) {
                    if (parameters !== undefined) throw new PluginError({ code: 'analytics_view_invalid' });
                    return projectNativeJsonValueForTransport(await readProductAnalyticsChart(view, context, range));
                }
                const operand: DatabaseStatementReadSavedQueryInputV1 = {
                    operation: 'statement.run', mode: 'read',
                    savedQuery: view.source.savedQuery, parameters: [...(parameters ?? view.parameters ?? [])],
                    ...(range ? { range } : {}),
                };
                const output = await context.services.actions.execute(runStatement, operand, { signal: context.signal });
                if (isPluginActionApprovalRequestCreated(output)) return projectNativeJsonValueForTransport(output);
                // The registered Workbench Action validates its result before returning it.
                const result = output as DatabaseOperationResultV1;
                if (!result.ok) return projectNativeJsonValueForTransport(result);
                if (result.operation !== 'statement.run') throw new PluginError({ code: 'analytics_view_invalid_source_result' });
                const trustStatus = includeTrust ? result.provenance?.status : undefined;
                const data = {
                    title: view.title, source: view.source, observedAtMs: context.invokedAtMs,
                    ...(trustStatus === undefined ? {} : { trustStatus }),
                };
                if (preview && view.presentation.kind === 'chart') {
                    return projectNativeJsonValueForTransport({
                        ...data,
                        chart: projectDatabaseViewChart({ mapping: view.presentation.series, range, observedAtMs: data.observedAtMs, result }),
                        ...(result.completeness === undefined ? {} : { completeness: result.completeness }),
                    });
                }
                return projectNativeJsonValueForTransport({
                    ...data, result,
                    ...(view.presentation.kind === 'chart' ? { chartSeries: view.presentation.series } : {}),
                });
            },
        },
        [ANALYTICS_VIEW_ACTION_IDS.readSeries]: {
            ...readOnly, title: 'Read analytics view series',
            inputSchema: AnalyticsViewSeriesInputV1Schema,
            resultSchema: WorkflowMetricSeriesResultV1ProtocolSchema,
            run(input: AnalyticsViewSeriesInputV1, context: PluginInvocationContext) {
                return readAnalyticsViewSeries(context, input, runStatement);
            },
            async observeRead({ viewRef }: AnalyticsViewSeriesInputV1, invalidate: PluginActionReadInvalidation, context: PluginInvocationContext) {
                const view = await readAnalyticsViewSeriesDefinition(context, viewRef);
                return isDatabaseQueryAnalyticsViewV1(view)
                    ? context.services.actions.observe(queryReadAction, view.source.savedQuery, invalidate, { signal: context.signal })
                    : context.services.actions.observe('artifact.get', { artifactId: view.artifactId }, invalidate, { signal: context.signal });
            },
        },
        [ANALYTICS_VIEW_ACTION_IDS.update]: {
            ...write, title: 'Update analytics view', confirmation: { title: 'Update this analytics view?' },
            inputSchema: AnalyticsViewUpdateInputV1Schema,
            resultSchema: AnalyticsViewUpdateResultV1Schema,
            run(input: AnalyticsViewUpdateInputV1, context: PluginInvocationContext) {
                return updateAnalyticsView(context, input);
            },
        },
        [ANALYTICS_VIEW_ACTION_IDS.hostedConsent]: {
            ...common, surfaces: ['ui', 'cli', 'plugin'] as const, personOnly: true as const,
            dangerLevel: 'externalSideEffect' as const, title: 'Consent to host analytics view',
            confirmation: { title: 'Let Happier Cloud read this View’s source and any database login you approve?' },
            inputSchema: AnalyticsViewHostedConsentInputV1Schema,
            resultSchema: AnalyticsViewHostedConsentResultV1Schema,
            run(input: AnalyticsViewHostedConsentInputV1, context: PluginInvocationContext) {
                return consentToHostedAnalyticsView(context, input, queryReadAction, connectionReadAction);
            },
        },
        [ANALYTICS_VIEW_ACTION_IDS.place]: {
            ...write, title: 'Add analytics view to work board',
            confirmation: { title: 'Add this view to the work board?' }, inputSchema: placeInput,
            async run({ artifactId, accountId, serverId, boardId, instanceId }: ReturnType<typeof placeInput.parse>, context: ActionContext) {
                const view = await readAnalyticsView(context, artifactId);
                const placed = await context.services.actions.execute('widgets.item.add', {
                    surface: { serverId, accountId, owner: { kind: 'workBoard', boardId } },
                    instance: {
                        v: 1, id: instanceId,
                        definition: { kind: 'installed', surface: { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_WIDGET_ID } },
                        bindings: { artifactId: { kind: 'value', value: artifactId } },
                        displayName: view.title,
                    },
                }, { signal: context.signal });
                return projectNativeJsonValueForTransport(placed);
            },
        },
    };
}
