import { definePlugin, PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import {
    createPluginEventAutomationSetupResultV1JsonSchema,
    PluginEventAutomationHistoryGapResetActionInputV1JsonSchema,
    PluginEventAutomationHistoryGapResetActionInputV1Schema,
    PluginEventAutomationHistoryGapResetActionResultV1JsonSchema,
    type PluginEventAutomationHistoryGapResetActionInputV1,
    type PluginEventAutomationHistoryGapResetActionResultV1,
} from '@happier-dev/plugin-sdk/events';
import type { AutomationEventSourceDefinitionV1 } from '@happier-dev/protocol/automations/automationActionSpecsV1';
import { PluginEventAutomationSetupResultV1Schema } from '@happier-dev/protocol/automations/event-setup-result';
import { buildSep3415EventSourceInstanceIdV1, McpSep3415AutomationEventSourceConfigV1Schema, SEP3415_MCP_EVENTS_PLUGIN_ID_V1,
    SEP3415_WEBHOOK_CONTRIBUTION_LOCAL_ID_V1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { readMcpServersFromCatalogSnapshotV1 } from '@happier-dev/protocol/mcp/servers/serverCatalogV1';
import { readMachineMcpServerEventsObservationV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { PluginJsonSchemaV2 } from '@happier-dev/protocol/plugins/contributions/publicTypes';

import type { LoadedPlugin } from '@/plugins/discovery/load/installed';
import { ingestCanonicalPluginManifest } from '@/plugins/manifest/ingest';
import { projectLoadedPluginRegistry } from '@/plugins/projection/registry/loadedProjection';
import { projectPluginContributionRegistry } from '@/plugins/projection/registry/normalize/registry';
import {
    buildMcpEventContributionLocalId,
    DEFAULT_MCP_EVENTS_HISTORY_GAP_RESET_ACTION_LOCAL_ID,
    projectMcpEventsToAutomationCatalog,
} from './projectMcpEventsToAutomationCatalog';

const pluginId = SEP3415_MCP_EVENTS_PLUGIN_ID_V1;
const webhookHandlerLocalId = 'receive-sep3415-webhook';

export function readDeclaringMachineMcpEventSources(snapshot: ActiveAccountSettingsSnapshot | null, machineId: string) {
    if (!snapshot?.mcpServerCatalog) return [];
    const read = readMcpServersFromCatalogSnapshotV1({ snapshot: snapshot.mcpServerCatalog, strictMode: false });
    if (read.status !== 'ready') return [];
    return read.settings.servers.flatMap(server => {
        const observation = readMachineMcpServerEventsObservationV1(server, machineId);
        return observation && observation.descriptors.length > 0
            ? [{ id: server.id, title: server.title ?? server.name, descriptors: observation.descriptors }]
            : [];
    });
}

/** A daemon-owned first-party Action graph built from this Machine's completed probe. */
export function declareMachineMcpEvents(input: Readonly<{
    sources: ReturnType<typeof readDeclaringMachineMcpEventSources>;
    cliRoot: string;
    version: string;
    readHistoryGapTransport(selector: PluginEventAutomationHistoryGapResetActionInputV1): 'checkpointedPull' | 'socket' | null;
    acknowledgeHistoryGap(
        definition: AutomationEventSourceDefinitionV1,
        signal: AbortSignal,
        reportBaseline: (signal: AbortSignal) => Promise<void>,
    ): Promise<PluginEventAutomationHistoryGapResetActionResultV1>;
}>) {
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
        const delivery: PluginJsonSchemaV2 = { type: 'string', enum: ['webhook'], title: 'Deliver through Home webhook' };
        const sourceConfigSchema: PluginJsonSchemaV2 = { ...source.sourceConfigSchema, properties: {
            ...source.sourceConfigSchema.properties,
            ...(hasWatcherAlternative ? { delivery } : {}),
        } };
        const inputSchema: PluginJsonSchemaV2 = { type: 'object', additionalProperties: false, properties: {
            input: sourceConfigSchema.properties?.input ?? { type: 'object' },
            ...(hasWatcherAlternative ? { delivery } : {}),
        } };
        return [{ entry, setupId, serverId: server.id, name: descriptor.name,
            source,
            sourceConfigSchema, inputSchema, webhook }];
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
            ...Object.fromEntries([...events.values()].map(({ entry, setupId, serverId, name, inputSchema, sourceConfigSchema, webhook }) => [setupId, {
                title: entry.setupAction.title, execution: { target: 'daemon' } as const,
                surfaces: ['plugin', 'ui', 'agent', 'mcp', 'cli'] as const, dangerLevel: 'safe' as const,
                inputSchema, resultSchema: createPluginEventAutomationSetupResultV1JsonSchema(1, sourceConfigSchema),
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
                title: 'Acknowledge an MCP event history gap',
                execution: { target: 'daemon' } as const, surfaces: ['plugin'] as const, dangerLevel: 'writesLocal' as const,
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
                async run() { throw new PluginError({ code: 'target_unavailable', message: 'The Home admits signed MCP deliveries.' }); },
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
        sourceSpec: { kind: 'bundled', locator: input.cliRoot, trustPolicy: 'local_trusted', installPolicy: 'link' } };
    const loadResult = { loadedPlugins: [loaded], diagnosticsByPluginId: {} };
    const projection = projectPluginContributionRegistry({ ...loadResult, canonicalize: (_entry, value) => value, contributionDomain: 'daemonRuntime' });
    const contributes = projectLoadedPluginRegistry({ loadResult, pluginRegistry: projection, provenance: 'first_party', contributionDomain: 'daemonRuntime' });
    return { contributes, module: { manifest: loaded.manifest, activate: plugin.activate } };
}
