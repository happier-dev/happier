import { PluginError, type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { databaseActionMetadata, type PluginActionDefinition, type PluginActionInputById, type PluginActionReadInvalidation } from '@happier-dev/plugin-sdk/actions';
import { projectNativeJsonValueForTransport, type ProtocolComposableSchema } from '@happier-dev/plugin-sdk/protocol';
import * as database from '@happier-dev/database-protocol';
import { AnalyticsViewReadAdmissionV1Schema, ProductAnalyticsViewQueryV1Schema,
    PRODUCT_ANALYTICS_VIEW_COLLECTOR_ADMISSION_ACTION_V1 } from '@happier-dev/database-protocol/v1';
import { productAnalyticsCollectorActions, TELEMETRY_EVENTS_BOT_TRAFFIC_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/database';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId } from '@happier-dev/plugin-sdk/actions';
import { localCaptureBackground } from '../background.js';
import { readCapturedBotTraffic } from '../store/botTraffic.js';
import type { CaptureSourceAdmission } from '../actions.js';
import { judgeDeploymentVersionFlagStepV1, resolveDeploymentTelemetryFunnelsV1, TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '@happier-dev/plugin-sdk/database';
import { readAnalyticsOverview } from './overview.js';
import { readAnalyticsFunnel, readVersionAnalytics, resolveFunnelPatch, selectFunnel } from './funnels.js';
import { analyticsReadActionIds, type AnalyticsCaptureReadActionId, type AnalyticsReadActionId } from './actionIds.js';

const schemas = database.TELEMETRY_ANALYTICS_SCHEMAS_V1;
type Address = { serverId: string; environmentId: string };
type AnalyticsActionSchemas<I, O> = { input: ProtocolComposableSchema<I>; result: ProtocolComposableSchema<O, O & JsonValue> };
const inputFields: Readonly<NonNullable<PluginActionDefinition['inputHints']>['fields']> = [
    { path: 'serverId', title: { key: 'bundledPlugins.shared.home', fallback: 'Home' }, widget: 'text' },
    { path: 'environmentId', title: { key: 'bundledPlugins.shared.environment', fallback: 'Environment' }, widget: 'text' },
];

export function requireProductEvents(capabilities: { events?: boolean } | undefined): void {
    if (capabilities?.events !== true) throw new PluginError({ code: 'events_disabled' });
}

export function createAnalyticsActions(admitSource: CaptureSourceAdmission): Record<string, PluginActionDefinition> {
    const comparison = TELEMETRY_ANALYTICS_SCHEMAS_V1.versionComparison;
    type ReadId = database.DatabaseActionIdV1 | AnalyticsCaptureReadActionId;
    function admit({ serverId, environmentId }: Address, context: PluginInvocationContext, id: ReadId) {
        return admitSource({ source: { kind: 'environment', serverId, environmentId } }, context, id);
    }

    async function admitProductEvents(input: Address & { detail?: { kind: string } }, context: PluginInvocationContext, id: ReadId) {
        const { partition, capabilities, readProductAnalytics } = await admit(input, context, id);
        const needsFunnel = id === database.TELEMETRY_FUNNEL_READ_ACTION_ID_V1
            || (id === database.TELEMETRY_VERSION_COMPARISON_READ_ACTION_ID_V1 && input.detail?.kind === 'way');
        const product = needsFunnel ? await readProductAnalytics?.() : undefined;
        requireProductEvents(product ? { events: product.eventsEnabled } : capabilities);
        return { partition, product };
    }

    async function selection(input: Address & { detail?: { kind: string } }, context: PluginInvocationContext, id: ReadId) {
        return { ...await admitProductEvents(input, context, id), store: localCaptureBackground.analyticsStore(context) };
    }

    function action<I extends Address, O>(
        metadata: Pick<PluginActionDefinition, 'title' | 'dangerLevel' | 'readOnly' | 'returnsContent'>, schema: AnalyticsActionSchemas<I, O>,
        fields: typeof inputFields,
        run: (input: I, context: PluginInvocationContext) => Promise<O>,
    ) {
        return {
            ...metadata,
            inputSchema: schema.input, resultSchema: schema.result,
            scopes: ['global', 'machine'], surfaces: ['ui', 'cli', 'agent', 'mcp', 'plugin'],
            execution: { target: 'daemon' },
            inputHints: { fields: [...inputFields, ...fields] },
            async run(value: JsonValue, context: PluginInvocationContext) {
                // definePlugin ran input admission before invoking this producer.
                return projectNativeJsonValueForTransport(await run(value as I, context));
            },
        } satisfies PluginActionDefinition;
    }

    function read<I extends Address, O>(id: database.DatabaseActionIdV1,
        schema: AnalyticsActionSchemas<I, O>,
        fields: typeof inputFields,
        run: (input: I, selected: Awaited<ReturnType<typeof selection>>, context: PluginInvocationContext) => Promise<O>,
    ) {
        return action(databaseActionMetadata[id], schema, fields,
            async (input, context) => run(input, await selection(input, context, id), context));
    }

    function observedRead<I extends Address, O>(
        id: typeof database.TELEMETRY_EVENTS_TREND_ACTION_ID_V1
            | typeof database.TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1
            | typeof database.TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1
            | typeof database.TELEMETRY_FUNNEL_READ_ACTION_ID_V1,
        schema: AnalyticsActionSchemas<I, O>, fields: typeof inputFields,
        run: (input: I, selected: Awaited<ReturnType<typeof selection>>, context: PluginInvocationContext) => Promise<O>,
    ): PluginActionDefinition {
        return {
            ...read(id, schema, fields, run),
            async observeRead(value: JsonValue, invalidate: PluginActionReadInvalidation, context: PluginInvocationContext) {
                // definePlugin ran the same input admission as for read.
                const { partition } = await admitProductEvents(value as I, context, id);
                context.signal.throwIfAborted();
                return { dispose: localCaptureBackground.subscribe([partition], invalidate, { kinds: ['analytics'] }) };
            },
        };
    }

    function windowRead<I extends Address & { since: number; until: number }, O>(id: AnalyticsReadActionId, title: PluginActionDefinition['title'],
        schema: AnalyticsActionSchemas<I, O>, fields: typeof inputFields,
        run: (input: I, selected: Awaited<ReturnType<typeof selection>>) => Promise<O>,
    ) {
        return action({ title, dangerLevel: 'safe', readOnly: true, returnsContent: 'none' }, schema, fields, async (input, context) => {
            if (input.since >= input.until) throw new PluginError({ code: 'invalid_parameters' });
            return run(input, await selection(input, context, id));
        });
    }

    const windowFields = [{ path: 'since', title: { key: 'plugins.telemetry.text.startEpochMs', fallback: 'Start (epoch ms)' }, widget: 'integer' },
        { path: 'until', title: { key: 'plugins.telemetry.text.endEpochMs', fallback: 'End (epoch ms)' }, widget: 'integer' }] as const;
    const pageFields = [{ path: 'limit', title: { key: 'plugins.telemetry.text.pageSize', fallback: 'Page size' }, widget: 'integer' },
        { path: 'offset', title: { key: 'plugins.telemetry.text.pageOffset', fallback: 'Page offset' }, widget: 'integer' }] as const;
    const filters = { path: 'filters', title: { key: 'plugins.telemetry.text.filters', fallback: 'Filters' }, widget: 'json' } as const;
    const event = { path: 'event', title: { key: 'plugins.telemetry.text.eventName', fallback: 'Event name' }, widget: 'text' } as const;
    const funnelId = { path: 'funnelId', title: { key: 'plugins.telemetry.text.funnelId', fallback: 'Funnel ID' }, widget: 'text' } as const;
    const bucketWidth = { path: 'bucketMs', title: { key: 'plugins.telemetry.text.bucketWidthMs', fallback: 'Bucket width (ms)' }, widget: 'integer' } as const;
    function requireSavedFunnel(product: Awaited<ReturnType<typeof admitProductEvents>>['product'], funnelId?: string) {
        if (!product) throw new PluginError({ code: 'deployment_target_role_unavailable' });
        const definition = product.funnel;
        const funnels = resolveDeploymentTelemetryFunnelsV1(definition);
        const active = selectFunnel(funnels, funnelId);
        if (!active && funnelId !== undefined) throw new PluginError({ code: 'funnel_not_found' });
        return { definition, funnels, active };
    }

    return {
        [PRODUCT_ANALYTICS_VIEW_COLLECTOR_ADMISSION_ACTION_V1.localId]: {
            title: { key: 'plugins.telemetry.actions.funnel.read', fallback: 'Read Funnel' },
            dangerLevel: 'safe', readOnly: true, returnsContent: 'none',
            inputSchema: ProductAnalyticsViewQueryV1Schema, resultSchema: AnalyticsViewReadAdmissionV1Schema,
            scopes: ['machine'], surfaces: ['plugin'],
            execution: { target: 'daemon' },
            async run(value: JsonValue, context: PluginInvocationContext) {
                const query = ProductAnalyticsViewQueryV1Schema.parse(value);
                const action = productAnalyticsCollectorActions[query.operation];
                const { product } = await admitProductEvents(query.input, context, formatQualifiedPluginActionId(action) as database.DatabaseActionIdV1);
                if (query.operation === 'funnel') requireSavedFunnel(product, query.input.funnelId);
                const requesterAccountId = context.requesterAccount?.accountId;
                if (!requesterAccountId) throw new PluginError({ code: 'capture_source_unavailable' });
                return { kind: 'runnable', requesterAccountId };
            },
        } satisfies PluginActionDefinition,
        [analyticsReadActionIds.webVitals]:
            windowRead(analyticsReadActionIds.webVitals, { key: 'plugins.telemetry.actions.events.web-vitals', fallback: 'Read Web Vitals' }, schemas.webVitals,
                [...windowFields, bucketWidth, { path: 'metric', title: { key: 'plugins.telemetry.text.metric', fallback: 'Metric' }, widget: 'text' }, ...pageFields],
                (input, { store, partition }) => store.queryWebVitals({ ...input, partition })),
        [parseQualifiedPluginActionId(TELEMETRY_EVENTS_BOT_TRAFFIC_ACTION_ID_V1)!.localId]:
            action({ title: { key: 'plugins.telemetry.actions.events.bot-traffic', fallback: 'Read Bot Traffic' },
                dangerLevel: 'safe', readOnly: true, returnsContent: 'none' },
            { input: schemas.botTraffic.hostedInput, result: schemas.botTraffic.result }, [...windowFields, ...pageFields],
            async (input, context) => {
                const { partition } = await admit(input, context, TELEMETRY_EVENTS_BOT_TRAFFIC_ACTION_ID_V1);
                const lease = await localCaptureBackground.acquireRuntime(context);
                try {
                    // Admission requires this App to be assigned to this Collector.
                    const page = await readCapturedBotTraffic(await lease.openStorage(), { ...input, partition, signal: context.signal });
                    return { ...page, requestTracesEnabled: true };
                } finally {
                    await lease.release();
                }
            }),
        [analyticsReadActionIds.referralChannels]:
            windowRead(analyticsReadActionIds.referralChannels, { key: 'plugins.telemetry.actions.events.referral-channels', fallback: 'Read Referral Channels' }, schemas.referralChannels, windowFields,
                (input, { store, partition }) => store.queryReferralChannels({ ...input, partition })),
        [database.databaseActionLocalIdV1(database.TELEMETRY_EVENTS_NAMES_LIST_ACTION_ID_V1)]:
            read(database.TELEMETRY_EVENTS_NAMES_LIST_ACTION_ID_V1, schemas.names, [...windowFields, ...pageFields],
                (input, { store, partition }, { signal }) => store.listCatalog({ ...input, partition, kind: 'names', signal })),
        [database.databaseActionLocalIdV1(database.TELEMETRY_EVENTS_PROPERTIES_LIST_ACTION_ID_V1)]:
            read(database.TELEMETRY_EVENTS_PROPERTIES_LIST_ACTION_ID_V1, schemas.properties, [...windowFields, ...pageFields, event],
                (input, { store, partition }) => store.listCatalog({ ...input, partition, kind: 'properties' })),
        [database.databaseActionLocalIdV1(database.TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1)]:
            observedRead(database.TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1, schemas.overview, [...windowFields, bucketWidth, pageFields[0], filters,
                { path: 'includeVisitMetrics', title: { key: 'plugins.telemetry.text.includeVisitsAndBounces', fallback: 'Include visits and bounces' }, widget: 'boolean' }],
                ({ serverId: _serverId, environmentId: _environmentId, ...window }, { store, partition }, { signal }) =>
                    readAnalyticsOverview(store, { ...window, partition, signal })),
        [database.databaseActionLocalIdV1(database.TELEMETRY_EVENTS_TREND_ACTION_ID_V1)]:
            observedRead(database.TELEMETRY_EVENTS_TREND_ACTION_ID_V1, schemas.trend, [...windowFields, bucketWidth, event, filters],
                (input, { store, partition }) => store.queryTrend({ ...input, partition })),
        [database.databaseActionLocalIdV1(database.TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1)]:
            observedRead(database.TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1, schemas.breakdown, [...windowFields, ...pageFields, { path: 'dimension', title: { key: 'plugins.telemetry.text.dimension', fallback: 'Dimension' }, widget: 'json' }, filters],
                (input, { store, partition }) => store.queryBreakdown({ ...input, partition })),
        [database.databaseActionLocalIdV1(database.TELEMETRY_EVENTS_RETENTION_ACTION_ID_V1)]:
            read(database.TELEMETRY_EVENTS_RETENTION_ACTION_ID_V1, schemas.retention,
                [...windowFields, filters, { path: 'dayOffsets', title: { key: 'plugins.telemetry.text.cohortDayOffsets', fallback: 'Cohort day offsets' }, widget: 'json' }],
                (input, { store, partition }) => store.queryRetention({ ...input, partition })),
        [database.databaseActionLocalIdV1(database.TELEMETRY_EVENTS_LIVE_ACTION_ID_V1)]:
            read(database.TELEMETRY_EVENTS_LIVE_ACTION_ID_V1, schemas.live, [],
                (_input, { store, partition }, context) => store.queryLive({ partition, until: context.invokedAtMs + 1 })),
        [database.databaseActionLocalIdV1(database.TELEMETRY_EVENTS_EXPORT_ACTION_ID_V1)]:
            action(databaseActionMetadata[database.TELEMETRY_EVENTS_EXPORT_ACTION_ID_V1], schemas.export,
                [...windowFields, ...pageFields, { path: 'format', title: { key: 'plugins.telemetry.text.format', fallback: 'Format' }, widget: 'text' }],
                async (input, context) => {
                    const { partition } = await admit(input, context, database.TELEMETRY_EVENTS_EXPORT_ACTION_ID_V1);
                    return localCaptureBackground.analyticsStore(context).exportEvents({ ...input, partition });
                }),
        [database.databaseActionLocalIdV1(database.TELEMETRY_EVENTS_DELETE_ACTOR_ACTION_ID_V1)]:
            action({ ...databaseActionMetadata[database.TELEMETRY_EVENTS_DELETE_ACTOR_ACTION_ID_V1],
                title: { key: 'plugins.telemetry.actions.events.delete-actor', fallback: databaseActionMetadata[database.TELEMETRY_EVENTS_DELETE_ACTOR_ACTION_ID_V1].title } }, schemas.deleteActor,
                [{ path: 'actorId', title: { key: 'plugins.telemetry.text.actorId', fallback: 'Actor ID' }, widget: 'text' }],
                async (input, context) => {
                    const { partition } = await admit(input, context, database.TELEMETRY_EVENTS_DELETE_ACTOR_ACTION_ID_V1);
                    return localCaptureBackground.analyticsStore(context).deleteActor(partition, input.actorId);
                }),
        [database.databaseActionLocalIdV1(database.TELEMETRY_VERSION_COMPARISON_READ_ACTION_ID_V1)]:
            read(database.TELEMETRY_VERSION_COMPARISON_READ_ACTION_ID_V1,
                { input: comparison.collectorInput, result: comparison.collectorResult }, [],
                async (input, { store, partition, product }, context) => {
                    const readAt = Date.now();
                    if ('step' in input) {
                        const { key, firstRevision, lastRevision, publishedAtMs, baselineVersionId, challengerVersionId, gaps } = input.step;
                        const versionIds = [baselineVersionId, challengerVersionId];
                        const result = await store.queryVersionComparison({
                            partition, readAt, signal: context.signal, flag: { key, firstRevision, lastRevision },
                            enrollmentStartsAt: publishedAtMs, enrollmentEndsAt: readAt, evidenceEndsAt: readAt,
                            versions: versionIds.map(version => ({ version })), furtherGoals: [], limits: input.limits, gaps,
                        });
                        const { judgment } = judgeDeploymentVersionFlagStepV1(versionIds, input.limits.map(limit => limit.measure.id), result);
                        return { ...result, judgment };
                    }
                    if (input.detail?.kind === 'way' && !product) throw new PluginError({ code: 'deployment_target_role_unavailable' });
                    return readVersionAnalytics(store, { ...input, partition, readAt, signal: context.signal }, product?.funnel ?? null);
                }),
        [database.databaseActionLocalIdV1(database.TELEMETRY_GOAL_RATE_READ_ACTION_ID_V1)]:
            read(database.TELEMETRY_GOAL_RATE_READ_ACTION_ID_V1, schemas.goalRate, windowFields,
                (input, { store, partition }, context) =>
                    store.queryGoalRate({ ...input, partition, readAt: context.invokedAtMs, signal: context.signal })),
        [database.databaseActionLocalIdV1(database.TELEMETRY_FUNNEL_READ_ACTION_ID_V1)]:
            observedRead(database.TELEMETRY_FUNNEL_READ_ACTION_ID_V1, schemas.funnelRead, [...windowFields, filters, funnelId,
                { path: 'comparisonBucketMs', title: { key: 'plugins.telemetry.text.comparisonBucketWidthMs', fallback: 'Comparison bucket width (ms)' }, widget: 'integer' }],
                async (input, { store, partition, product }, { signal }) => {
                    const { definition, funnels, active } = requireSavedFunnel(product, input.funnelId);
                    return active
                        ? { definition, activeFunnelId: active.id, funnels,
                            ...await readAnalyticsFunnel(store, { ...input, partition, steps: active.steps, signal }) }
                        : { definition, funnels, steps: [] };
                }),
        [database.databaseActionLocalIdV1(database.TELEMETRY_FUNNEL_SET_ACTION_ID_V1)]:
            action({ ...databaseActionMetadata[database.TELEMETRY_FUNNEL_SET_ACTION_ID_V1],
                title: { key: 'plugins.telemetry.actions.funnel.set', fallback: databaseActionMetadata[database.TELEMETRY_FUNNEL_SET_ACTION_ID_V1].title } }, schemas.funnelSet,
                [{ path: 'expectedRevision', title: { key: 'plugins.telemetry.text.currentFunnelRevision', fallback: 'Current funnel revision' }, widget: 'integer' },
                    funnelId, { path: 'name', title: { key: 'plugins.telemetry.text.funnelName', fallback: 'Funnel name' }, widget: 'text' },
                    { path: 'steps', title: { key: 'plugins.telemetry.text.orderedSteps', fallback: 'Ordered steps' }, widget: 'json' },
                    { path: 'delete', title: { key: 'plugins.telemetry.text.deleteThisFunnel', fallback: 'Delete this funnel' }, widget: 'boolean' },
                    { path: 'funnels', title: { key: 'plugins.telemetry.text.replaceAllFunnels', fallback: 'Replace all funnels' }, widget: 'json' }],
                async (input, context) => {
                    const { serverId, environmentId, funnelId } = input;
                    const environmentRead = context.services.actions.execute('deployments.environments.get',
                        { serverId, environmentId }, { signal: context.signal });
                    const existingRead = !input.funnels && funnelId
                        ? admit(input, context, database.TELEMETRY_FUNNEL_SET_ACTION_ID_V1).then(({ readProductAnalytics }) => {
                            if (!readProductAnalytics) throw new PluginError({ code: 'deployment_target_role_unavailable' });
                            return readProductAnalytics();
                        })
                        : undefined;
                    // Preserve the caller-facing Environment refusal when both reads fail.
                    void existingRead?.catch(() => {});
                    const current = await environmentRead;
                    if (!('ok' in current) || !current.ok) throw new PluginError({ code: 'ok' in current ? current.error : 'approval_required' });
                    const { environment } = current;
                    if (environment.contentArtifactId === null) throw new PluginError({ code: 'deployment_content_unavailable' });
                    const existing = await existingRead;
                    const patch = { telemetryFunnel: resolveFunnelPatch(input, existing?.funnel ?? null) };
                    const update: PluginActionInputById['deployments.environments.update'] = {
                        serverId, environmentId, expectedRevision: environment.revision,
                        contentArtifactId: environment.contentArtifactId, contentHeaderVersion: environment.contentHeaderVersion,
                        contentBodyVersion: environment.contentBodyVersion, patch,
                    };
                    const result = await context.services.actions.execute('deployments.environments.update', update, { signal: context.signal });
                    if (!('ok' in result) || !result.ok) throw new PluginError({ code: 'ok' in result ? result.error : 'approval_required' });
                    return { ok: true as const };
                }),
    };
}
