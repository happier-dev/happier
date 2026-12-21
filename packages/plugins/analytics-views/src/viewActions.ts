import { AnalyticsViewReadChartV1Schema, AnalyticsViewReadInputV1Schema, AnalyticsViewSourceEstimateV1Schema,
    DataViewRefV1Schema, type DatabaseStatementReadSavedQueryInputV1 } from '@happier-dev/database-protocol/v1';
import type { PluginContributionRef, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated, type ActionsService, type PluginActionReadInvalidation } from '@happier-dev/plugin-sdk/actions';
import { DatabaseOperationResultV1Schema, type DatabaseOperationResultV1 } from '@happier-dev/plugin-sdk/database';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import {
    defineProtocolLiteral,
    defineProtocolNumber,
    defineProtocolObject,
    defineProtocolString,
    defineProtocolUnion,
    projectNativeJsonValueForTransport,
    ProtocolActionApprovalRequestCreatedResultSchema,
} from '@happier-dev/plugin-sdk/protocol';
import { ANALYTICS_VIEWS_PLUGIN_ID, ANALYTICS_VIEW_ACTION_IDS, ANALYTICS_VIEW_DETAIL_RESOURCE_ID, ANALYTICS_VIEW_DOCUMENT_ID, ANALYTICS_VIEW_WIDGET_ID } from './actionIds.js';
import {
    AnalyticsViewHostedConsentInputV1Schema, AnalyticsViewHostedConsentResultV1Schema,
    AnalyticsViewUpdateInputV1Schema, AnalyticsViewUpdateResultV1Schema,
    isDatabaseQueryAnalyticsViewV1,
    resolveAnalyticsViewDefinitionV1,
    type AnalyticsViewHostedConsentInputV1, type AnalyticsViewUpdateInputV1,
} from './viewContract.js';
import { projectFailedViewSourceResult, retainViewSourceBillingOperand } from './viewSourceBilling.js';
import { projectDatabaseViewChart } from './viewChart.js';
import { createAnalyticsViewAccountActions, runViewStatement } from './viewAccountActions.js';
import { AnalyticsViewArtifactIdV1Schema } from './viewInput.js';
import { collectorViewUnavailable, readProductAnalyticsChart } from './viewProductAnalytics.js';
import { observeAnalyticsView } from './viewObservation.js';
import {
    consentToHostedAnalyticsView, listAnalyticsViews, readAnalyticsView, updateAnalyticsView,
} from './viewStorage.js';

type ActionContext = Pick<PluginInvocationContext, 'signal' | 'invokedAtMs' | 'chosenMachine' | 'caller'> & {
    services: { actions: Pick<ActionsService, 'execute'> };
};

const text = defineProtocolString({ minLength: 1 });
const closed = { policy: 'closed' } as const;
const artifactRef = { artifactId: AnalyticsViewArtifactIdV1Schema };
const viewResult = { title: text, source: DataViewRefV1Schema };
const observedView = { ...viewResult, observedAtMs: defineProtocolNumber() };
const preserve = { policy: 'additive-open/preserve' } as const;
const readResult = defineProtocolUnion([
    ProtocolActionApprovalRequestCreatedResultSchema,
    AnalyticsViewSourceEstimateV1Schema,
    defineProtocolObject({ ...observedView, result: DatabaseOperationResultV1Schema }, preserve),
    defineProtocolObject({ ...observedView, chart: AnalyticsViewReadChartV1Schema }, preserve),
    defineProtocolObject({ ...viewResult, unavailable: defineProtocolLiteral(collectorViewUnavailable) }, closed),
    // Workbench owns the typed failure. Keep the optional private billing input until Workflow settlement.
    defineProtocolObject({ ok: defineProtocolLiteral(false), code: text, status: text }, preserve),
]);

const common = {
    execution: { target: 'daemon' }, scopes: ['global'], surfaces: ['ui', 'cli', 'agent', 'mcp', 'plugin'],
} as const;
const readOnly = { ...common, dangerLevel: 'safe', readOnly: true, returnsContent: 'none' } as const;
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
    const accountActions = createAnalyticsViewAccountActions(queryReadAction);
    return {
        [ANALYTICS_VIEW_ACTION_IDS.create]: accountActions[ANALYTICS_VIEW_ACTION_IDS.create],
        [ANALYTICS_VIEW_ACTION_IDS.list]: {
            ...readOnly, title: 'List analytics views', inputSchema: listInput,
            async run(input: ReturnType<typeof listInput.parse>, context: ActionContext) {
                return projectNativeJsonValueForTransport(await listAnalyticsViews(context, input));
            },
        },
        [ANALYTICS_VIEW_ACTION_IDS.read]: {
            ...readOnly, title: 'Read analytics view',
            inputSchema: AnalyticsViewReadInputV1Schema,
            resultSchema: readResult,
            observeRead(input: ReturnType<typeof AnalyticsViewReadInputV1Schema.parse>, invalidate: PluginActionReadInvalidation, context: PluginInvocationContext) {
                if ('artifactId' in input) return observeAnalyticsView(input.artifactId, queryReadAction, invalidate, context);
                return { dispose() {} };
            },
            async run(input: ReturnType<typeof AnalyticsViewReadInputV1Schema.parse>, context: ActionContext) {
                const { range, includeTrust } = input;
                const preview = 'definition' in input;
                const view = preview ? resolveAnalyticsViewDefinitionV1(input.definition) : await readAnalyticsView(context, input.artifactId);
                const parameters = 'parameters' in input ? input.parameters : undefined;
                const pricing = input.pricing;
                if (!isDatabaseQueryAnalyticsViewV1(view)) {
                    if (parameters !== undefined) throw new PluginError({ code: 'analytics_view_invalid' });
                    if (pricing?.kind === 'estimate') return { kind: 'source-estimate' };
                    const { caller } = context;
                    const mounted = !preview && caller?.kind === 'plugin' && caller.pluginId === ANALYTICS_VIEWS_PLUGIN_ID
                        && (caller.contribution.id === ANALYTICS_VIEW_DOCUMENT_ID
                            || caller.contribution.id === ANALYTICS_VIEW_DETAIL_RESOURCE_ID);
                    return projectNativeJsonValueForTransport(await readProductAnalyticsChart(view, context, range, mounted));
                }
                const operand: DatabaseStatementReadSavedQueryInputV1 = {
                    operation: 'statement.run', mode: 'read',
                    savedQuery: view.source.savedQuery, parameters: [...(parameters ?? view.parameters ?? [])],
                    ...(range ? { range } : {}), ...(pricing === undefined ? {} : { pricing }),
                };
                const output = await context.services.actions.execute(runViewStatement, operand, { signal: context.signal });
                if (isPluginActionApprovalRequestCreated(output)) return projectNativeJsonValueForTransport(output);
                // The registered Workbench Action validates its result before returning it.
                const result = output as DatabaseOperationResultV1;
                if (!result.ok) return projectFailedViewSourceResult(result, context.caller, operand);
                if (result.operation !== 'statement.run') throw new PluginError({ code: 'analytics_view_invalid_source_result' });
                if (pricing?.kind === 'estimate') return { kind: 'source-estimate',
                    ...(result.cost === undefined ? {} : { cost: result.cost }) };
                const trustStatus = includeTrust ? result.provenance?.status : undefined;
                const data = {
                    title: view.title, source: view.source, observedAtMs: context.invokedAtMs,
                    ...retainViewSourceBillingOperand(context.caller, result.cost, operand),
                    ...(trustStatus === undefined ? {} : { trustStatus }),
                };
                if (preview && view.presentation.kind === 'chart') {
                    return projectNativeJsonValueForTransport({
                        ...data,
                        chart: projectDatabaseViewChart({ mapping: view.presentation.series, range, observedAtMs: data.observedAtMs, result }),
                        ...(result.completeness === undefined ? {} : { completeness: result.completeness }),
                        ...(result.cost === undefined ? {} : { sourceCost: result.cost }),
                    });
                }
                return projectNativeJsonValueForTransport({
                    ...data, result,
                    ...(view.presentation.kind === 'chart' ? { chartSeries: view.presentation.series } : {}),
                });
            },
        },
        [ANALYTICS_VIEW_ACTION_IDS.readSeries]: accountActions[ANALYTICS_VIEW_ACTION_IDS.readSeries],
        [ANALYTICS_VIEW_ACTION_IDS.update]: {
            ...write, title: 'Update analytics view', confirmation: { title: 'Update this analytics view?' },
            inputSchema: AnalyticsViewUpdateInputV1Schema,
            resultSchema: AnalyticsViewUpdateResultV1Schema,
            run(input: AnalyticsViewUpdateInputV1, context: PluginInvocationContext) {
                return updateAnalyticsView(context, input);
            },
        },
        [ANALYTICS_VIEW_ACTION_IDS.hostedConsent]: {
            ...common, surfaces: ['ui'] as const, personOnly: true as const,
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
