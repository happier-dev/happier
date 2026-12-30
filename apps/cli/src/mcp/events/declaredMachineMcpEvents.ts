import { definePlugin, PluginError, type DefinedPlugin, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated, type PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import {
    admitDurablePushPluginEventObservationForSourcesV1,
    createPluginEventAutomationSetupResultV1JsonSchema,
    PluginEventAutomationHistoryGapResetActionInputV1JsonSchema,
    PluginEventAutomationHistoryGapResetActionInputV1Schema,
    PluginEventAutomationHistoryGapResetActionResultV1JsonSchema,
    type PluginEventAutomationHistoryGapResetActionInputV1,
    type PluginEventAutomationHistoryGapResetActionResultV1,
} from '@happier-dev/plugin-sdk/events';
import { decodePluginWebhookActionRawBody, PluginWebhookActionInputSchema, type PluginWebhookActionResult } from '@happier-dev/plugin-sdk/webhooks';
import { PluginEventAutomationSetupResultV1Schema } from '@happier-dev/protocol/automations/event-setup-result';
import { buildSep3415EventSourceInstanceIdV1, McpEventEnvelopeV1Schema, McpSep3415AutomationEventSourceConfigV1Schema, SEP3415_MCP_EVENTS_PLUGIN_ID_V1,
    SEP3415_WEBHOOK_CONTRIBUTION_LOCAL_ID_V1, SEP3415_WEBHOOK_HANDLER_ACTION_LOCAL_ID_V1, type McpEventDefinitionV1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { readMcpServersFromCatalogSnapshotV1 } from '@happier-dev/protocol/mcp/servers/serverCatalogV1';
import { readMachineMcpServerEventsObservationV1, readMcpServerConnectionV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { PluginJsonSchemaV2 } from '@happier-dev/protocol/plugins/contributions/publicTypes';

import type { LoadedPlugin } from '@/plugins/discovery/load/installed';
import { ingestCanonicalPluginManifest } from '@/plugins/manifest/ingest';
import { projectLoadedPluginRegistry } from '@/plugins/projection/registry/loadedProjection';
import type { ResolvedContributionInputs } from '@/plugins/projection/registry/types';
import { projectPluginContributionRegistry } from '@/plugins/projection/registry/normalize/registry';
import { readCurrentBrokerWebhookWorkflowTriggers, readCurrentPluginWebhookInvocationReferenceV1 } from '@/plugins/runtime/webhooks/pluginWebhookInvocationReference';
import {
    buildMcpEventContributionLocalId,
    DEFAULT_MCP_EVENTS_HISTORY_GAP_RESET_ACTION_LOCAL_ID,
    projectMcpEventsToAutomationCatalog,
} from './projectMcpEventsToAutomationCatalog';
import { buildMcpEventDedupeKey, buildMcpEventSourceIdentity, readMcpEventOccurredAtMs, wrapMcpUntrustedExternalEvent } from './sep3415EventSourceIdentity';

const pluginId = SEP3415_MCP_EVENTS_PLUGIN_ID_V1;
const webhookHandlerLocalId = SEP3415_WEBHOOK_HANDLER_ACTION_LOCAL_ID_V1;

type DeclaringMachineMcpEventSource = Readonly<{
    id: string;
    title: string;
    descriptors: readonly McpEventDefinitionV1[];
    /** What a running watcher was connected with: a change here, or a new test, connects it again. */
    watched?: Readonly<{ connection: ReturnType<typeof readMcpServerConnectionV1>; foundAt: number }>;
}>;

export type McpEventHistoryGapSource = Pick<Extract<PluginActionResultById['automation.event.sources.list'], { kind: 'page' }>['definitions'][number],
    'automationId' | 'triggerId' | 'triggerRevision' | 'sourceSelectorId' | 'eventRef' | 'sourceConfig' | 'observationTransport'>;

export function readDeclaringMachineMcpEventSources(snapshot: ActiveAccountSettingsSnapshot | null, machineId: string): readonly DeclaringMachineMcpEventSource[] {
    if (!snapshot?.mcpServerCatalog) return [];
    const read = readMcpServersFromCatalogSnapshotV1({ snapshot: snapshot.mcpServerCatalog, strictMode: false });
    if (read.status !== 'ready') return [];
    return read.settings.servers.flatMap(server => {
        const observation = readMachineMcpServerEventsObservationV1(server, read.settings.bindings, machineId);
        return observation && observation.descriptors.length > 0
            ? [{ id: server.id, title: server.title ?? server.name, descriptors: observation.descriptors,
                watched: { connection: readMcpServerConnectionV1(server), foundAt: observation.configUpdatedAt } }]
            : [];
    });
}

export type DeclaredMachineMcpEvents = Readonly<{
    contributes: ResolvedContributionInputs;
    module: Readonly<{ manifest: LoadedPlugin['manifest']; activate: DefinedPlugin['activate'] }>;
}>;

/** A daemon-owned first-party Action graph built from this Machine's completed probe. */
export function declareMachineMcpEvents(input: Readonly<{
    sources: ReturnType<typeof readDeclaringMachineMcpEventSources>;
    cliRoot: string;
    version: string;
    readHistoryGapTransport(selector: PluginEventAutomationHistoryGapResetActionInputV1): 'checkpointedPull' | 'socket' | null;
    acknowledgeHistoryGap(
        definition: McpEventHistoryGapSource,
        signal: AbortSignal,
        reportBaseline: (signal: AbortSignal) => Promise<void>,
    ): Promise<PluginEventAutomationHistoryGapResetActionResultV1>;
}>): DeclaredMachineMcpEvents | null {
    const declarations = input.sources.flatMap(server => server.descriptors.flatMap(descriptor => {
        const localId = buildMcpEventContributionLocalId(server.id, descriptor.name);
        const setupId = `${localId}/setup`;
        const entries = projectMcpEventsToAutomationCatalog({ serverId: server.id, serverTitle: server.title,
            events: [descriptor], setupActionLocalId: setupId,
            webhookContributionLocalId: SEP3415_WEBHOOK_CONTRIBUTION_LOCAL_ID_V1 });
        const entry = entries[0];
        if (!entry) return [];
        const source = entry.event.automation.source;
        const webhook = source.supportedObservationTransports.includes('durablePush');
        const hasWatcherAlternative = webhook && source.supportedObservationTransports.length > 1;
        const delivery = {
            type: 'string', title: 'Delivery',
            enum: source.supportedObservationTransports.includes('checkpointedPull') ? ['poll', 'webhook'] : ['webhook'],
        } satisfies PluginJsonSchemaV2;
        const sourceConfigSchema: PluginJsonSchemaV2 = { ...source.sourceConfigSchema, properties: {
            ...source.sourceConfigSchema.properties,
            ...(hasWatcherAlternative ? { delivery } : {}),
        } };
        const required = sourceConfigSchema.required?.filter(field => field === 'input');
        const inputSchema: PluginJsonSchemaV2 = {
            type: 'object', additionalProperties: false,
            properties: {
                ...(descriptor.inputSchema && sourceConfigSchema.properties?.input ? { input: sourceConfigSchema.properties.input } : {}),
                ...(hasWatcherAlternative ? { delivery } : {}),
            },
            ...(required?.length ? { required } : {}),
        };
        return [{ entry, setupId, serverId: server.id, name: descriptor.name,
            source,
            sourceConfigSchema, inputSchema, delivery: hasWatcherAlternative ? delivery : undefined, webhook }];
    }));
    const events = new Map(declarations.map(declaration => [declaration.entry.event.identity.localId, declaration]));
    if (events.size === 0) return null;
    const hasWebhook = [...events.values()].some(entry => entry.webhook);
    const hasHistoryGapRecovery = declarations.some(entry => entry.source.historyGapResetActionRef);
    const defaultHistoryGapTransport =
        declarations.some(entry => entry.source.supportedObservationTransports.includes('checkpointedPull'))
            ? 'checkpointedPull' : 'socket';
    const plugin = definePlugin({
        id: pluginId, version: input.version, displayName: 'MCP Events', entrypoints: { daemon: './daemon.mjs' },
        activation: { events: [], configuration: { automationEventSources: true } },
        actions: {
            ...Object.fromEntries([...events.values()].map(({ entry, setupId, serverId, name, inputSchema, sourceConfigSchema, delivery, webhook }) => [setupId, {
                title: entry.setupAction.title, execution: { target: 'daemon' } as const,
                surfaces: ['plugin', 'ui', 'agent', 'mcp', 'cli'] as const, dangerLevel: 'safe' as const,
                inputSchema, resultSchema: createPluginEventAutomationSetupResultV1JsonSchema(1, sourceConfigSchema),
                ...(delivery ? { inputHints: { fields: [{
                    path: 'delivery', title: delivery.title, widget: 'select' as const,
                    options: delivery.enum.map(value => ({ value, label: value })),
                    visibleWhenContextSlot: 'standalone',
                }] } } : {}),
                async run(raw: unknown) {
                    const config = McpSep3415AutomationEventSourceConfigV1Schema.parse({
                        ...(typeof raw === 'object' && raw !== null ? raw : {}), serverId, eventName: name,
                    });
                    if (config.delivery === 'webhook' && !webhook) throw new PluginError({
                        code: 'target_unavailable', message: 'This MCP event does not advertise webhook delivery.',
                    });
                    return PluginEventAutomationSetupResultV1Schema.parse({ v: 1,
                        sourceInstanceId: buildSep3415EventSourceInstanceIdV1(config), sourceContractVersion: 1,
                        sourceConfig: config, displayLabel: entry.event.title,
                    });
                },
            }])),
            ...(hasHistoryGapRecovery ? { [DEFAULT_MCP_EVENTS_HISTORY_GAP_RESET_ACTION_LOCAL_ID]: {
                title: 'Catch up on missed MCP events',
                execution: { target: 'daemon' } as const,
                surfaces: ['plugin', 'ui', 'agent', 'mcp', 'cli'] as const,
                placementBindings: [] as const,
                // Pressing "Catch up" is the whole answer: the missed events are already gone, and later ones start as before.
                dangerLevel: 'safe' as const,
                inputSchema: PluginEventAutomationHistoryGapResetActionInputV1JsonSchema,
                resultSchema: PluginEventAutomationHistoryGapResetActionResultV1JsonSchema,
                async run(raw: unknown, { services, signal }: PluginInvocationContext): Promise<PluginEventAutomationHistoryGapResetActionResultV1> {
                    const selector = PluginEventAutomationHistoryGapResetActionInputV1Schema.parse(raw);
                    // Even a missing selector goes through the requester's scoped exact lookup.
                    const kind = input.readHistoryGapTransport(selector) ?? defaultHistoryGapTransport;
                    const current = await services.actions.execute('automation.event.sources.list', {
                        transport: { kind }, definition: selector,
                    }, { signal });
                    if (isPluginActionApprovalRequestCreated(current) || current.kind !== 'page'
                        || current.nextCursor !== null || current.definitions.length !== 1) return { kind: 'stale' };
                    const definition = current.definitions[0]!;
                    return await input.acknowledgeHistoryGap(definition, signal, async recoverySignal => {
                        const status = await services.actions.execute('automation.event.source.status.report', {
                            kind: 'source', ...selector, eventRef: definition.eventRef,
                            state: 'baselined', code: 'none', lastDispositionAt: Date.now(),
                            nextRetryAt: null, observedDelta: 0, admittedDelta: 0, skippedDelta: 0,
                        }, { signal: recoverySignal });
                        if (isPluginActionApprovalRequestCreated(status)) {
                            throw new PluginError({ code: 'approval_required', message: 'Approval is required to settle this event history gap.' });
                        }
                    });
                },
            } } : {}),
            ...(hasWebhook ? { [webhookHandlerLocalId]: {
                title: 'Receive an MCP webhook', execution: { target: 'daemon' }, surfaces: ['plugin'], dangerLevel: 'safe',
                async run(raw: unknown, context: PluginInvocationContext): Promise<PluginWebhookActionResult> {
                    const input = PluginWebhookActionInputSchema.parse(raw);
                    if (context.caller?.kind !== 'host' || context.caller.domain !== 'ingress'
                        || context.caller.originSurface !== 'webhook' || !input.endpoint.webhookEndpointId
                        || input.verified.verifier !== 'standard_webhooks_v1'
                        || input.endpoint.webhookContribution.pluginId !== pluginId
                        || input.endpoint.webhookContribution.localId !== SEP3415_WEBHOOK_CONTRIBUTION_LOCAL_ID_V1) {
                        return { kind: 'deadLetter', code: 'mcp_webhook_caller_invalid' };
                    }
                    const reference = readCurrentPluginWebhookInvocationReferenceV1();
                    if (reference === null) return { kind: 'retry', code: 'mcp_webhook_admission_unavailable' };
                    const { webhookEndpointId, sourceInstanceId } = reference.endpoint;
                    const event = McpEventEnvelopeV1Schema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decodePluginWebhookActionRawBody(input))));
                    const observationReceivedAt = input.delivery.receivedAtMs;
                    const brokerWorkflowTriggers = readCurrentBrokerWebhookWorkflowTriggers();
                    const disposition = await admitDurablePushPluginEventObservationForSourcesV1(definitions => {
                        const addressed = definitions.find(definition => {
                            if (definition.eventRef.pluginId !== pluginId || definition.sourceInstanceId !== sourceInstanceId) return false;
                            const declaration = events.get(definition.eventRef.localId);
                            return declaration?.webhook === true && declaration.name === event.name
                                && declaration.source.sourceContractVersion === definition.sourceContractVersion;
                        });
                        if (addressed === undefined) return null;
                        return {
                            eventRef: addressed.eventRef,
                            sourceContractVersion: addressed.sourceContractVersion,
                            sourceInstanceIds: [sourceInstanceId],
                            ...(brokerWorkflowTriggers === undefined ? {} : {
                                selectDefinition: definition => brokerWorkflowTriggers.some(target =>
                                    target.automationId === definition.automationId
                                    && target.triggerId === definition.triggerId
                                    && target.triggerRevision === definition.triggerRevision),
                            }),
                            buildObservation: ([definition]) => {
                                const source = McpSep3415AutomationEventSourceConfigV1Schema.parse(definition?.sourceConfig);
                                const sourceIdentity = buildMcpEventSourceIdentity(source);
                                return {
                                    occurrenceId: buildMcpEventDedupeKey(sourceIdentity, event.eventId),
                                    occurredAt: readMcpEventOccurredAtMs(event.timestamp, observationReceivedAt),
                                    observationReceivedAt, observedDelta: input.delivery.attempt === 1 ? 1 : 0,
                                    payload: wrapMcpUntrustedExternalEvent({ sourceIdentity, event, receivedAtMs: observationReceivedAt, eventAlreadyValidated: true }),
                                };
                            },
                        };
                    }, context, webhookEndpointId);
                    return disposition.kind === 'checkpointSafe'
                        ? { kind: 'settled', disposition: 'accepted' }
                        : { kind: 'retry', code: disposition.failure?.code ?? 'mcp_webhook_admission_unavailable' };
                },
            } } : {}),
        },
        ...(hasWebhook ? { webhooks: { [SEP3415_WEBHOOK_CONTRIBUTION_LOCAL_ID_V1]: {
            title: 'MCP events webhook', verifier: { kind: 'standard_webhooks_v1', routing: 'accountEndpoint' },
            handlerAction: { localId: webhookHandlerLocalId },
        } } } : {}),
        events: Object.fromEntries([...events].map(([localId, { entry, source, sourceConfigSchema }]) => [localId, {
            declaration: { kind: 'event' as const, title: entry.event.title,
                ...(entry.event.description ? { description: entry.event.description } : {}),
                ...(entry.event.payloadSchema ? { payloadSchema: entry.event.payloadSchema } : {}),
                automation: { ...entry.event.automation, source: { ...source, sourceConfigSchema } },
            },
        }])),
    });
    const ingested = ingestCanonicalPluginManifest(plugin.manifest, { manifestAuthority: 'bundled_first_party', sourceProvenance: 'localSource', purpose: 'admission' });
    if (!ingested.ok) return null;
    const loaded: LoadedPlugin = { pluginId, pluginRootPath: input.cliRoot, manifestPath: input.cliRoot,
        daemonEntryPath: input.cliRoot, devDaemonEntryPath: null, manifest: ingested.manifest,
        sourceSpec: { kind: 'bundled', locator: input.cliRoot, trustPolicy: 'local_trusted', installPolicy: 'link',
            resolvedVersion: ingested.manifest.version } };
    const loadResult = { loadedPlugins: [loaded], diagnosticsByPluginId: {} };
    const projection = projectPluginContributionRegistry({ ...loadResult, canonicalize: (_entry, value) => value, contributionDomain: 'daemonRuntime' });
    const contributes = projectLoadedPluginRegistry({ loadResult, pluginRegistry: projection, provenance: 'first_party', contributionDomain: 'daemonRuntime' });
    return { contributes, module: { manifest: loaded.manifest, activate: plugin.activate } };
}
