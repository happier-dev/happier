import { AnalyticsViewReadChartV1Schema, AnalyticsViewReadInputV1Schema, AnalyticsViewRevisionV1Schema, AnalyticsViewSourceEstimateV1Schema,
    canEditAnalyticsViewChartV1, DataViewRefV1Schema, resolveAnalyticsViewAlertSeriesV1, resolveAnalyticsViewHostedSourceV1, type DatabaseStatementReadSavedQueryInputV1 } from '@happier-dev/database-protocol/v1';
import type { PluginContributionRef, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated, type ActionsService, type PluginActionDefinition, type PluginActionReadObserver } from '@happier-dev/plugin-sdk/actions';
import { DatabaseCompletenessV1Schema, DatabaseOperationResultV1Schema, type DatabaseOperationResultV1 } from '@happier-dev/plugin-sdk/database';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import {
    defineProtocolLiteral,
    defineProtocolNumber,
    defineProtocolObject,
    defineProtocolString,
    defineProtocolUnion,
    projectNativeJsonValueForTransport,
    ProtocolActionApprovalRequestCreatedResultSchema,
    ProtocolArtifactListOutputV1Schema,
    ProtocolWidgetItemAddOutputV1Schema,
    type ProtocolComposableSchema,
    type ProtocolJsonValue,
    type ProtocolSchemaOutput,
} from '@happier-dev/plugin-sdk/protocol';
import { ANALYTICS_VIEWS_PLUGIN_ID, ANALYTICS_VIEW_ACTION_IDS, ANALYTICS_VIEW_DETAIL_RESOURCE_ID, ANALYTICS_VIEW_DOCUMENT_ID, ANALYTICS_VIEW_WIDGET_ID, runViewStatement } from './actionIds.js';
import {
    AnalyticsViewHostedConsentInputV1Schema, AnalyticsViewHostedConsentResultV1Schema,
    AnalyticsViewUpdateInputV1Schema, AnalyticsViewUpdateResultV1Schema,
    isDatabaseQueryAnalyticsViewV1,
    resolveAnalyticsViewDefinitionV1,
    type AnalyticsViewHostedConsentInputV1, type AnalyticsViewUpdateInputV1,
} from './viewContract.js';
import { projectFailedViewSourceResult, retainViewSourceBillingOperand } from './viewSourceBilling.js';
import { projectDatabaseViewChart } from './viewChart.js';
import { AnalyticsViewArtifactIdV1Schema } from './viewInput.js';
import { collectorViewUnavailable, readProductAnalyticsChart } from './viewProductAnalytics.js';
import { databaseViewQueryFailure } from './viewDetail.js';
import { observeAnalyticsView } from './viewObservation.js';
import {
    consentToHostedAnalyticsView, listAnalyticsViews, readAnalyticsView, readPinnedAnalyticsView, updateAnalyticsView,
} from './viewStorage.js';
import { viewTableCursor, viewTableDemand, viewTableInputBinding, viewTableStatement } from './viewTable.js';

type ActionContext = Pick<PluginInvocationContext, 'signal' | 'invokedAtMs' | 'chosenMachine' | 'caller'> & {
    services: { actions: Pick<ActionsService, 'execute'> };
};

const text = defineProtocolString({ minLength: 1 });
const closed = { policy: 'closed' } as const;
const artifactRef = { artifactId: AnalyticsViewArtifactIdV1Schema };
const viewResult = { title: text, source: DataViewRefV1Schema };
const observedView = { ...viewResult, observedAtMs: defineProtocolNumber(),
    watchable: defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]).optional() };
const preserve = { policy: 'additive-open/preserve' } as const;

const listResult = defineProtocolUnion([ProtocolArtifactListOutputV1Schema, ProtocolActionApprovalRequestCreatedResultSchema]);
const placeResult: ProtocolComposableSchema<unknown, ProtocolJsonValue> = defineProtocolUnion([
    ProtocolWidgetItemAddOutputV1Schema, ProtocolActionApprovalRequestCreatedResultSchema,
]);

const statementFields = {
    ...observedView, result: DatabaseOperationResultV1Schema,
    tableRevision: AnalyticsViewRevisionV1Schema.optional(),
    canEditChart: defineProtocolLiteral(true).optional(),
};
const chartFields = { ...observedView, chart: AnalyticsViewReadChartV1Schema, statementCompleteness: DatabaseCompletenessV1Schema.optional() };
const chartUnavailableFields = { ...observedView, chartUnavailable: text };
const unavailableFields = { ...viewResult, unavailable: defineProtocolLiteral(collectorViewUnavailable) };
const failureFields = { ok: defineProtocolLiteral(false), code: text, status: text };

type ReadObjectSchema<
    Shape extends Parameters<typeof defineProtocolObject>[0],
    Options extends Parameters<typeof defineProtocolObject>[1],
> = ReturnType<typeof defineProtocolObject<Shape, Options>>;

const statementResult: ReadObjectSchema<typeof statementFields, typeof preserve> = defineProtocolObject(statementFields, preserve);
const chartResult: ReadObjectSchema<typeof chartFields, typeof preserve> = defineProtocolObject(chartFields, preserve);
const chartUnavailableResult: ReadObjectSchema<typeof chartUnavailableFields, typeof preserve> = defineProtocolObject(chartUnavailableFields, preserve);
const unavailableResult: ReadObjectSchema<typeof unavailableFields, typeof closed> = defineProtocolObject(unavailableFields, closed);
// Keep Workbench's typed failure and its optional private input until Workflow settlement.
const failureResult: ReadObjectSchema<typeof failureFields, typeof preserve> = defineProtocolObject(failureFields, preserve);

type ReadResultMembers = readonly [
    typeof ProtocolActionApprovalRequestCreatedResultSchema,
    typeof AnalyticsViewSourceEstimateV1Schema,
    typeof statementResult,
    typeof chartResult,
    typeof chartUnavailableResult,
    typeof unavailableResult,
    typeof failureResult,
];
type ReadResultSchema = ReturnType<typeof defineProtocolUnion<ReadResultMembers>>;
const readResult: ReadResultSchema = defineProtocolUnion([
    ProtocolActionApprovalRequestCreatedResultSchema,
    AnalyticsViewSourceEstimateV1Schema,
    statementResult,
    chartResult,
    chartUnavailableResult,
    unavailableResult,
    failureResult,
]);
type ReadResult = ProtocolSchemaOutput<ReadResultSchema>;

function projectReadResult(result: unknown): ReadResult {
    // The registered result schema checks this JSON projection at the Action boundary.
    return projectNativeJsonValueForTransport(result) as ReadResult;
}

const common = {
    execution: { target: 'daemon' }, scopes: ['global'], surfaces: ['ui', 'cli', 'agent', 'mcp', 'plugin'],
} as const;
const readSafety = { dangerLevel: 'safe', readOnly: true, returnsContent: 'none' } as const;
const readOnly = { ...common, ...readSafety } as const;
const write = { ...common, dangerLevel: 'writesRemote' } as const;

type ReadInput = ProtocolSchemaOutput<typeof AnalyticsViewReadInputV1Schema>;
export type AnalyticsViewReadAction = typeof readSafety & {
    title: PluginActionDefinition['title'];
    description: string;
    inputSchema: typeof AnalyticsViewReadInputV1Schema;
    resultSchema: ReadResultSchema;
    observeRead: PluginActionReadObserver<ReadInput, Parameters<typeof observeAnalyticsView>[3]>;
    run(input: ReadInput, context: ActionContext): Promise<ReadResult>;
};

/** Named, so that the plugin's own declaration doesn't spell the whole result out again. */
type DaemonReadAction = typeof common & AnalyticsViewReadAction;

export function createAnalyticsViewReadAction(queryReadAction: PluginContributionRef, hostedOnly = false): AnalyticsViewReadAction {
    return {
        ...readSafety, title: { key: 'plugins.analytics-views.actions.read', fallback: 'Read Data View' },
        description: 'Read the rows or the chart of a Data View. For the next page of a table, send the returned cursor and tableRevision as page, with the same artifactId, parameters and range as before.',
        inputSchema: AnalyticsViewReadInputV1Schema,
        resultSchema: readResult,
        observeRead(input, invalidate, context) {
            if ('artifactId' in input) return observeAnalyticsView(input.artifactId, queryReadAction, invalidate, context, hostedOnly);
            return { dispose() {} };
        },
        async run(input, context) {
            const { range, includeTrust } = input;
            const preview = 'definition' in input;
            const page = 'page' in input ? input.page : undefined;
            const view = preview ? resolveAnalyticsViewDefinitionV1(input.definition)
                : page ? await readPinnedAnalyticsView(context, { artifactId: input.artifactId, revision: page.revision })
                : await readAnalyticsView(context, input.artifactId);
            if (hostedOnly && (preview || resolveAnalyticsViewHostedSourceV1(view.source).kind !== 'analytics_view')) {
                throw new PluginError({ code: 'analytics_view_invalid' });
            }
            const checkOffer = !preview && includeTrust ? { watchable: resolveAnalyticsViewAlertSeriesV1(view).ok } : {};
            const parameters = 'parameters' in input ? input.parameters : undefined;
            const pricing = input.pricing;
            const { caller } = context;
            const mounted = !preview && caller?.kind === 'plugin' && caller.pluginId === ANALYTICS_VIEWS_PLUGIN_ID
                && (caller.contribution.id === ANALYTICS_VIEW_DOCUMENT_ID
                    || caller.contribution.id === ANALYTICS_VIEW_DETAIL_RESOURCE_ID);
            const pageableTable = !preview && 'revision' in view && isDatabaseQueryAnalyticsViewV1(view)
                && view.presentation.kind === 'table' && pricing?.kind !== 'estimate';
            const binding = pageableTable
                ? { artifactId: input.artifactId, ...(range ? { range } : {}), ...(parameters ? { parameters } : {}) }
                : undefined;
            const cursor = page && viewTableCursor({ complete: false, reason: 'page', continuation: page.cursor });
            if (page && (!binding || !cursor
                || (!mounted && cursor.inputBinding !== viewTableInputBinding(binding, page.revision)))) {
                throw new PluginError({ code: 'analytics_view_invalid',
                    message: 'This cursor belongs to another read. Send it with the same View, revision, parameters and range as the page before, or read again from the first page.' });
            }
            if (!isDatabaseQueryAnalyticsViewV1(view)) {
                if (parameters !== undefined) throw new PluginError({ code: 'analytics_view_invalid' });
                if (pricing?.kind === 'estimate') return { kind: 'source-estimate' };
                const product = await readProductAnalyticsChart(view, context, range, mounted);
                return projectReadResult('chart' in product ? { ...product, ...checkOffer } : product);
            }
            const chartRange = range && view.presentation.kind === 'chart';
            const continuationDemand = cursor?.kind === 'rerun' ? cursor.demand : undefined;
            const demand = mounted && pageableTable && binding ? {
                ...viewTableDemand({
                    binding,
                    revision: view.revision, title: view.title, observedAtMs: context.invokedAtMs,
                    sourceRevision: view.source.savedQuery.revision,
                    detailPage: caller.contribution.id === ANALYTICS_VIEW_DETAIL_RESOURCE_ID,
                }),
                ...(continuationDemand ? { window: continuationDemand.window } : {}),
            } : continuationDemand;
            const sourcePricing = cursor?.kind === 'provider' ? cursor.request : pricing;
            const operand: DatabaseStatementReadSavedQueryInputV1 = {
                operation: 'statement.run', mode: 'read',
                savedQuery: view.source.savedQuery, parameters: [...(parameters ?? view.parameters ?? [])],
                ...(range ? { range: chartRange ? { ...range, binding: 'if-declared' } : range } : {}),
                ...(sourcePricing === undefined ? {} : { pricing: sourcePricing }),
                ...(demand ? { demand } : {}),
            };
            const output = await context.services.actions.execute(runViewStatement, operand, { signal: context.signal });
            if (isPluginActionApprovalRequestCreated(output)) return projectReadResult(output);
            // The registered Workbench Action validates its result before returning it.
            const result = output as DatabaseOperationResultV1;
            const chartAccess = 'access' in view && canEditAnalyticsViewChartV1(view.access) ? { canEditChart: true } : {};
            if (!result.ok) {
                const failure = projectFailedViewSourceResult(result, caller, operand);
                if (mounted && pricing === undefined && view.presentation.kind === 'chart' && result.code === databaseViewQueryFailure.code) {
                    return projectReadResult({
                        title: view.title, source: view.source, observedAtMs: context.invokedAtMs,
                        chartSeries: view.presentation.series, ...chartAccess, result: failure,
                    });
                }
                return failure as ReadResult;
            }
            if (result.operation !== 'statement.run') throw new PluginError({ code: 'analytics_view_invalid_source_result' });
            if (pricing?.kind === 'estimate') return { kind: 'source-estimate',
                ...(result.cost === undefined ? {} : { cost: result.cost }) };
            const trustStatus = includeTrust ? result.provenance?.status : undefined;
            const data = {
                title: view.title, source: view.source, observedAtMs: context.invokedAtMs, ...checkOffer,
                ...retainViewSourceBillingOperand(context.caller, result.cost, operand),
                ...(trustStatus === undefined ? {} : { trustStatus }),
            };
            if (view.presentation.kind === 'chart' && (preview || chartRange)) {
                const projection = projectDatabaseViewChart({ mapping: view.presentation.series, range, observedAtMs: data.observedAtMs, result });
                if (preview && projection.chartUnavailable) {
                    const reason = projection.chartUnavailable;
                    throw new PluginError({ code: 'analytics_view_invalid_source_result',
                        ...(reason === 'invalid_statement_count' ? {} : { details: { reason } }),
                    });
                }
                return projectReadResult({
                    ...data, ...projection,
                    ...(!preview ? { chartSeries: view.presentation.series, sourceRevision: result.provenance?.savedQuery.revision, ...chartAccess } : {}),
                    ...(result.completeness === undefined ? {} : { completeness: result.completeness }),
                    ...(result.cost === undefined ? {} : { sourceCost: result.cost }),
                });
            }
            const statement = pageableTable ? viewTableStatement(result.results) : undefined;
            const next = viewTableCursor(statement?.completeness);
            const tableRevision = pageableTable && (mounted || next) ? view.revision : undefined;
            const tableResult = !mounted && binding && tableRevision && next && statement?.completeness.complete === false
                ? { ...result, results: [{ ...statement, completeness: {
                    ...statement.completeness,
                    continuation: { ...next, inputBinding: viewTableInputBinding(binding, tableRevision) },
                } }] }
                : result;
            return projectReadResult({
                ...data, result: tableResult,
                ...(tableRevision === undefined ? {} : { tableRevision }),
                ...(view.presentation.kind === 'chart' ? {
                    chartSeries: view.presentation.series,
                    ...chartAccess,
                } : {}),
            });
        },
    };
}

export function createAnalyticsViewActions(queryReadAction: PluginContributionRef, connectionReadAction: PluginContributionRef) {
    const listInput = defineProtocolObject({
        audience: defineProtocolLiteral('received').optional(),
        sharedWithTeamId: text.optional(),
        cursor: text.optional(),
    }, closed);
    const placeInput = defineProtocolObject({
        ...artifactRef, serverId: text, accountId: text, boardId: text, instanceId: text,
    }, closed);
    const read: DaemonReadAction = { ...common, ...createAnalyticsViewReadAction(queryReadAction) };
    return {
        [ANALYTICS_VIEW_ACTION_IDS.list]: {
            ...readOnly, title: { key: 'plugins.analytics-views.actions.list', fallback: 'List Data Views' }, inputSchema: listInput,
            resultSchema: listResult,
            async run(input: ReturnType<typeof listInput.parse>, context: ActionContext) {
                return projectNativeJsonValueForTransport(await listAnalyticsViews(context, input)) as ProtocolSchemaOutput<typeof listResult>;
            },
        },
        [ANALYTICS_VIEW_ACTION_IDS.read]: read,
        [ANALYTICS_VIEW_ACTION_IDS.update]: {
            ...write, title: { key: 'plugins.analytics-views.actions.update', fallback: 'Update Data View' },
            confirmation: { title: { key: 'plugins.analyticsViews.text.updateThisDataViewQuestion', fallback: 'Update this Data View?' } }, confirmationWhen: { presentUserUi: false },
            inputSchema: AnalyticsViewUpdateInputV1Schema,
            resultSchema: AnalyticsViewUpdateResultV1Schema,
            run(input: AnalyticsViewUpdateInputV1, context: PluginInvocationContext) {
                return updateAnalyticsView(context, input, queryReadAction);
            },
        },
        [ANALYTICS_VIEW_ACTION_IDS.hostedConsent]: {
            ...common, surfaces: ['ui', 'plugin'] as const, personOnly: true as const,
            dangerLevel: 'externalSideEffect' as const, title: { key: 'plugins.analytics-views.actions.hosted-consent', fallback: 'Consent to host Data View' },
            confirmation: { title: { key: 'plugins.analyticsViews.text.letHappierCloudReadThisDataViewsQuestion', fallback: 'Let Happier Cloud read this Data View’s source and any database login you approve?' } },
            inputSchema: AnalyticsViewHostedConsentInputV1Schema,
            resultSchema: AnalyticsViewHostedConsentResultV1Schema,
            run(input: AnalyticsViewHostedConsentInputV1, context: PluginInvocationContext) {
                return consentToHostedAnalyticsView(context, input, queryReadAction, connectionReadAction);
            },
        },
        [ANALYTICS_VIEW_ACTION_IDS.place]: {
            ...write, title: { key: 'plugins.analytics-views.actions.board-place', fallback: 'Add Data View to Board' },
            confirmation: { title: { key: 'plugins.analyticsViews.text.addThisDataViewToTheBoardQuestion', fallback: 'Add this Data View to the Board?' } }, confirmationWhen: { presentUserUi: false },
            inputSchema: placeInput,
            resultSchema: placeResult,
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
