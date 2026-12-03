import { PluginError, type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { databaseActionMetadata, type ActionInputFieldHint, type PluginActionDefinition, type PluginActionInputById } from '@happier-dev/plugin-sdk/actions';
import { projectNativeJsonValueForTransport, type ProtocolComposableSchema } from '@happier-dev/plugin-sdk/protocol';
import * as database from '@happier-dev/database-protocol';
import { localCaptureBackground } from '../background.js';
import type { CaptureSourceAdmission } from '../actions.js';

const schemas = database.TELEMETRY_ANALYTICS_SCHEMAS_V1;
type Address = { serverId: string; environmentId: string };
type AnalyticsActionSchemas<I, O> = { input: ProtocolComposableSchema<I>; result: ProtocolComposableSchema<O, O & JsonValue> };
const inputFields: readonly ActionInputFieldHint[] = [
    { path: 'serverId', title: 'Home', widget: 'text' },
    { path: 'environmentId', title: 'Environment', widget: 'text' },
];

export function requireProductEvents(capabilities: { events?: boolean } | undefined): void {
    if (capabilities?.events !== true) throw new PluginError({ code: 'events_disabled' });
}

export function createAnalyticsActions(admitSource: CaptureSourceAdmission): Record<string, PluginActionDefinition> {
    async function selection(input: Address, context: PluginInvocationContext, id: database.DatabaseActionIdV1) {
        const { serverId, environmentId } = input;
        const { partition, capabilities, readProductAnalytics } =
            await admitSource({ source: { kind: 'environment', serverId, environmentId } }, context, id);
        const product = id === database.TELEMETRY_FUNNEL_READ_ACTION_ID_V1 ? await readProductAnalytics?.() : undefined;
        requireProductEvents(product ? { events: product.eventsEnabled } : capabilities);
        return { partition, product, store: localCaptureBackground.analyticsStore(context) };
    }

    function action<I extends Address, O>(
        id: database.DatabaseActionIdV1, schema: AnalyticsActionSchemas<I, O>,
        fields: typeof inputFields,
        run: (input: I, context: PluginInvocationContext) => Promise<O>,
    ): PluginActionDefinition {
        return {
            ...databaseActionMetadata[id],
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
        return action(id, schema, fields, async (input, context) => run(input, await selection(input, context, id), context));
    }

    const windowFields = [{ path: 'since', title: 'Start (epoch ms)', widget: 'integer' },
        { path: 'until', title: 'End (epoch ms)', widget: 'integer' }] as const;
    const pageFields = [{ path: 'limit', title: 'Page size', widget: 'integer' },
        { path: 'offset', title: 'Page offset', widget: 'integer' }] as const;
    const filters = { path: 'filters', title: 'Filters', widget: 'json' } as const;
    const event = { path: 'event', title: 'Event name', widget: 'text' } as const;
    return {
        [database.databaseActionLocalIdV1(database.TELEMETRY_EVENTS_NAMES_LIST_ACTION_ID_V1)]:
            read(database.TELEMETRY_EVENTS_NAMES_LIST_ACTION_ID_V1, schemas.names, [...windowFields, ...pageFields],
                (input, { store, partition }) => store.listCatalog({ ...input, partition, kind: 'names' })),
        [database.databaseActionLocalIdV1(database.TELEMETRY_EVENTS_PROPERTIES_LIST_ACTION_ID_V1)]:
            read(database.TELEMETRY_EVENTS_PROPERTIES_LIST_ACTION_ID_V1, schemas.properties, [...windowFields, ...pageFields, event],
                (input, { store, partition }) => store.listCatalog({ ...input, partition, kind: 'properties' })),
        [database.databaseActionLocalIdV1(database.TELEMETRY_EVENTS_TREND_ACTION_ID_V1)]:
            read(database.TELEMETRY_EVENTS_TREND_ACTION_ID_V1, schemas.trend, [...windowFields, { path: 'bucketMs', title: 'Bucket width (ms)', widget: 'integer' }, event, filters],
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
        [database.databaseActionLocalIdV1(database.TELEMETRY_FUNNEL_READ_ACTION_ID_V1)]:
            read(database.TELEMETRY_FUNNEL_READ_ACTION_ID_V1, schemas.funnelRead, [...windowFields, filters],
                async (input, { store, partition, product }) => {
                    if (!product) throw new PluginError({ code: 'deployment_target_role_unavailable' });
                    const definition = product.funnel;
                    return { definition, steps: definition ? (await store.queryFunnel({ ...input, partition, steps: definition.steps })).steps : [] };
                }),
        [database.databaseActionLocalIdV1(database.TELEMETRY_FUNNEL_SET_ACTION_ID_V1)]:
            action(database.TELEMETRY_FUNNEL_SET_ACTION_ID_V1, schemas.funnelSet,
                [{ path: 'expectedRevision', title: 'Current funnel revision', widget: 'integer' },
                    { path: 'steps', title: 'Ordered steps', widget: 'json' }],
                async (input, context) => {
                    const { serverId, environmentId, expectedRevision, steps } = input;
                    const current = await context.services.actions.execute('deployments.environments.get', { serverId, environmentId }, { signal: context.signal });
                    if (!('ok' in current) || !current.ok) throw new PluginError({ code: 'ok' in current ? current.error : 'approval_required' });
                    const { environment } = current;
                    const patch = { telemetryFunnel: { expectedRevision, steps } };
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
