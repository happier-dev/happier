import { PluginError, type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { databaseActionMetadata, type ActionInputFieldHint, type PluginActionDefinition, type PluginActionInputById } from '@happier-dev/plugin-sdk/actions';
import { defineProtocolArray, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolString,
    defineProtocolUnion, projectNativeJsonValueForTransport, type ProtocolComposableSchema } from '@happier-dev/plugin-sdk/protocol';
import * as database from '@happier-dev/database-protocol';
import { localCaptureBackground } from '../background.js';
import type { CaptureSourceAdmission } from '../actions.js';
import { resolveDeploymentTelemetryFunnelsV1 } from '@happier-dev/plugin-sdk/database';
import { editFunnelList, selectFunnel } from './funnels.js';
import { analyticsReadActionIds, type AnalyticsReadActionId } from './actionIds.js';
import { referralChannels } from './attribution.js';
import { webVitalMetricSchema, webVitalPageSize } from './webVitals.js';

const schemas = database.TELEMETRY_ANALYTICS_SCHEMAS_V1;
type Address = { serverId: string; environmentId: string };
type AnalyticsActionSchemas<I, O> = { input: ProtocolComposableSchema<I>; result: ProtocolComposableSchema<O, O & JsonValue> };
const inputFields: readonly ActionInputFieldHint[] = [
    { path: 'serverId', title: 'Home', widget: 'text' },
    { path: 'environmentId', title: 'Environment', widget: 'text' },
];
const text = defineProtocolString({ minLength: 1 });
const integer = defineProtocolNumber({ integer: true, minimum: 0 });
const positive = defineProtocolNumber({ integer: true, minimum: 1 });
const nullableText = defineProtocolUnion([defineProtocolString(), defineProtocolLiteral(null)]);
const closed = { policy: 'closed' } as const;
const windowShape = { serverId: text, environmentId: text, since: integer, until: integer };
const webVitalsSchemas = {
    input: defineProtocolObject({
        ...windowShape, bucketMs: positive, metric: webVitalMetricSchema.optional(),
        limit: defineProtocolNumber({ integer: true, minimum: 1, maximum: webVitalPageSize }).optional(),
        offset: integer.optional(),
    }, closed),
    result: defineProtocolObject({
        rows: defineProtocolArray(defineProtocolObject({
            at: integer, metric: webVitalMetricSchema, path: nullableText, deploymentId: nullableText,
            p75: defineProtocolNumber({ minimum: 0 }), samples: positive,
        }, closed)),
        hasMore: defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]),
    }, closed),
};
const referralChannelSchemas = {
    input: defineProtocolObject(windowShape, closed),
    result: defineProtocolObject({
        rows: defineProtocolArray(defineProtocolObject({
            channel: defineProtocolString({ pattern: `^(?:${referralChannels.join('|')})$` }), entries: positive,
        }, closed)),
    }, closed),
};

export function requireProductEvents(capabilities: { events?: boolean } | undefined): void {
    if (capabilities?.events !== true) throw new PluginError({ code: 'events_disabled' });
}

export function createAnalyticsActions(admitSource: CaptureSourceAdmission): Record<string, PluginActionDefinition> {
    type ReadId = database.DatabaseActionIdV1 | AnalyticsReadActionId;
    function admit({ serverId, environmentId }: Address, context: PluginInvocationContext, id: ReadId) {
        return admitSource({ source: { kind: 'environment', serverId, environmentId } }, context, id);
    }

    async function selection(input: Address, context: PluginInvocationContext, id: ReadId) {
        const { partition, capabilities, readProductAnalytics } = await admit(input, context, id);
        const product = id === database.TELEMETRY_FUNNEL_READ_ACTION_ID_V1 ? await readProductAnalytics?.() : undefined;
        requireProductEvents(product ? { events: product.eventsEnabled } : capabilities);
        return { partition, product, store: localCaptureBackground.analyticsStore(context) };
    }

    function action<I extends Address, O>(
        metadata: Pick<PluginActionDefinition, 'title' | 'dangerLevel' | 'readOnly'>, schema: AnalyticsActionSchemas<I, O>,
        fields: typeof inputFields,
        run: (input: I, context: PluginInvocationContext) => Promise<O>,
    ): PluginActionDefinition {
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
        };
    }

    function read<I extends Address, O>(id: database.DatabaseActionIdV1,
        schema: AnalyticsActionSchemas<I, O>,
        fields: typeof inputFields,
        run: (input: I, selected: Awaited<ReturnType<typeof selection>>, context: PluginInvocationContext) => Promise<O>,
    ) {
        return action(databaseActionMetadata[id], schema, fields,
            async (input, context) => run(input, await selection(input, context, id), context));
    }

    function windowRead<I extends Address & { since: number; until: number }, O>(id: AnalyticsReadActionId, title: string,
        schema: AnalyticsActionSchemas<I, O>, fields: typeof inputFields,
        run: (input: I, selected: Awaited<ReturnType<typeof selection>>) => Promise<O>,
    ) {
        return action({ title, dangerLevel: 'safe', readOnly: true }, schema, fields, async (input, context) => {
            if (input.since >= input.until) throw new PluginError({ code: 'invalid_parameters' });
            return run(input, await selection(input, context, id));
        });
    }

    const windowFields = [{ path: 'since', title: 'Start (epoch ms)', widget: 'integer' },
        { path: 'until', title: 'End (epoch ms)', widget: 'integer' }] as const;
    const pageFields = [{ path: 'limit', title: 'Page size', widget: 'integer' },
        { path: 'offset', title: 'Page offset', widget: 'integer' }] as const;
    const filters = { path: 'filters', title: 'Filters', widget: 'json' } as const;
    const event = { path: 'event', title: 'Event name', widget: 'text' } as const;
    const funnelId = { path: 'funnelId', title: 'Funnel ID', widget: 'text' } as const;
    const bucketWidth = { path: 'bucketMs', title: 'Bucket width (ms)', widget: 'integer' } as const;
    return {
        [analyticsReadActionIds.webVitals]:
            windowRead(analyticsReadActionIds.webVitals, 'Read Web Vitals', webVitalsSchemas,
                [...windowFields, bucketWidth, { path: 'metric', title: 'Metric', widget: 'text' }, ...pageFields],
                (input, { store, partition }) => store.queryWebVitals({ ...input, partition })),
        [analyticsReadActionIds.referralChannels]:
            windowRead(analyticsReadActionIds.referralChannels, 'Read Referral Channels', referralChannelSchemas, windowFields,
                (input, { store, partition }) => store.queryReferralChannels({ ...input, partition })),
        [database.databaseActionLocalIdV1(database.TELEMETRY_EVENTS_NAMES_LIST_ACTION_ID_V1)]:
            read(database.TELEMETRY_EVENTS_NAMES_LIST_ACTION_ID_V1, schemas.names, [...windowFields, ...pageFields],
                (input, { store, partition }) => store.listCatalog({ ...input, partition, kind: 'names' })),
        [database.databaseActionLocalIdV1(database.TELEMETRY_EVENTS_PROPERTIES_LIST_ACTION_ID_V1)]:
            read(database.TELEMETRY_EVENTS_PROPERTIES_LIST_ACTION_ID_V1, schemas.properties, [...windowFields, ...pageFields, event],
                (input, { store, partition }) => store.listCatalog({ ...input, partition, kind: 'properties' })),
        [database.databaseActionLocalIdV1(database.TELEMETRY_EVENTS_TREND_ACTION_ID_V1)]:
            read(database.TELEMETRY_EVENTS_TREND_ACTION_ID_V1, schemas.trend, [...windowFields, bucketWidth, event, filters],
                (input, { store, partition }) => store.queryTrend({ ...input, partition })),
        [database.databaseActionLocalIdV1(database.TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1)]:
            read(database.TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1, schemas.breakdown, [...windowFields, ...pageFields, { path: 'dimension', title: 'Dimension', widget: 'json' }, filters],
                (input, { store, partition }) => store.queryBreakdown({ ...input, partition })),
        [database.databaseActionLocalIdV1(database.TELEMETRY_EVENTS_RETENTION_ACTION_ID_V1)]:
            read(database.TELEMETRY_EVENTS_RETENTION_ACTION_ID_V1, schemas.retention,
                [...windowFields, filters, { path: 'dayOffsets', title: 'Cohort day offsets', widget: 'json' }],
                (input, { store, partition }) => store.queryRetention({ ...input, partition })),
        [database.databaseActionLocalIdV1(database.TELEMETRY_EVENTS_LIVE_ACTION_ID_V1)]:
            read(database.TELEMETRY_EVENTS_LIVE_ACTION_ID_V1, schemas.live, [],
                (_input, { store, partition }, context) => store.queryLive({ partition, until: context.invokedAtMs + 1 })),
        [database.databaseActionLocalIdV1(database.TELEMETRY_EVENTS_EXPORT_ACTION_ID_V1)]:
            action(databaseActionMetadata[database.TELEMETRY_EVENTS_EXPORT_ACTION_ID_V1], schemas.export,
                [...windowFields, ...pageFields, { path: 'format', title: 'Format', widget: 'text' }],
                async (input, context) => {
                    const { partition } = await admit(input, context, database.TELEMETRY_EVENTS_EXPORT_ACTION_ID_V1);
                    return localCaptureBackground.analyticsStore(context).exportEvents({ ...input, partition });
                }),
        [database.databaseActionLocalIdV1(database.TELEMETRY_EVENTS_DELETE_ACTOR_ACTION_ID_V1)]:
            action(databaseActionMetadata[database.TELEMETRY_EVENTS_DELETE_ACTOR_ACTION_ID_V1], schemas.deleteActor,
                [{ path: 'actorId', title: 'Actor ID', widget: 'text' }],
                async (input, context) => {
                    const { partition } = await admit(input, context, database.TELEMETRY_EVENTS_DELETE_ACTOR_ACTION_ID_V1);
                    return localCaptureBackground.analyticsStore(context).deleteActor(partition, input.actorId);
                }),
        [database.databaseActionLocalIdV1(database.TELEMETRY_FUNNEL_READ_ACTION_ID_V1)]:
            read(database.TELEMETRY_FUNNEL_READ_ACTION_ID_V1, schemas.funnelRead, [...windowFields, filters, funnelId],
                async (input, { store, partition, product }) => {
                    if (!product) throw new PluginError({ code: 'deployment_target_role_unavailable' });
                    const definition = product.funnel;
                    const funnels = resolveDeploymentTelemetryFunnelsV1(definition);
                    const active = selectFunnel(funnels, input.funnelId);
                    if (!active && input.funnelId !== undefined) throw new PluginError({ code: 'funnel_not_found' });
                    return active
                        ? { definition, activeFunnelId: active.id, funnels, steps: (await store.queryFunnel({ ...input, partition, steps: active.steps })).steps }
                        : { definition, funnels, steps: [] };
                }),
        [database.databaseActionLocalIdV1(database.TELEMETRY_FUNNEL_SET_ACTION_ID_V1)]:
            action(databaseActionMetadata[database.TELEMETRY_FUNNEL_SET_ACTION_ID_V1], schemas.funnelSet,
                [{ path: 'expectedRevision', title: 'Current funnel revision', widget: 'integer' },
                    funnelId, { path: 'name', title: 'Funnel name', widget: 'text' },
                    { path: 'steps', title: 'Ordered steps', widget: 'json' },
                    { path: 'delete', title: 'Delete this funnel', widget: 'boolean' },
                    { path: 'funnels', title: 'Replace all funnels', widget: 'json' }],
                async (input, context) => {
                    const { serverId, environmentId, expectedRevision, funnelId } = input;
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
                    const existing = await existingRead;
                    const funnels = existing && funnelId
                        ? editFunnelList(existing.funnel, { ...input, funnelId })
                        : input.funnels;
                    if (funnels && new Set(funnels.map(funnel => funnel.id)).size !== funnels.length) {
                        throw new PluginError({ code: 'duplicate_funnel_id' });
                    }
                    const steps = funnels?.[0]?.steps ?? input.steps;
                    if (!steps) throw new PluginError({ code: 'funnel_steps_required' });
                    const patch = { telemetryFunnel: { expectedRevision, steps, ...(funnels ? { funnels } : {}) } };
                    type EnvironmentPatch = NonNullable<PluginActionInputById['deployments.environments.update']['patch']>;
                    const update = {
                        serverId, environmentId, expectedRevision: environment.revision,
                        contentArtifactId: environment.contentArtifactId, contentHeaderVersion: environment.contentHeaderVersion,
                        contentBodyVersion: environment.contentBodyVersion,
                        // The native Action validates this private leaf. The generated DTO
                        // projection follows committed Protocol inputs.
                        patch: patch as typeof patch & EnvironmentPatch,
                    };
                    const result = await context.services.actions.execute('deployments.environments.update', update, { signal: context.signal });
                    if (!('ok' in result) || !result.ok) throw new PluginError({ code: 'ok' in result ? result.error : 'approval_required' });
                    return { ok: true as const };
                }),
    };
}
