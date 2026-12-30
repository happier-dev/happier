import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import type { McpServersSettingsV1 } from '@happier-dev/protocol';
import { canonicalMcpOAuthResourceUrlV1 } from '@happier-dev/protocol/mcp/oauth/mcpOAuthResourceV1';
import { isMcpProtocol2026OrNewer, readSep3415HomeRenewalUrlV1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import type { Sep3415HomeRenewalV1 } from '@happier-dev/protocol/plugins/webhooks/managedRepositoryWebhookRpcV1';
import { listMcpServerCatalogSavedSecretRefsV1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { canWatchMcpServerEventsOnMachineV1, readMachineMcpServerEventsObservationV1, readMcpServerConnectionV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';

import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { IssueMcpTestRequestAuth } from '@/daemon/connectedServices/requestAuth/createDaemonMcpRequestAuthForTest';
import type { connectRemoteMcpClient, createRemoteMcpOutputRedaction } from '@/mcp/bridges/connectRemoteMcpClient';
import type { OutboundMcpHttpTransport } from '@/mcp/bridges/outboundMcpHttpTransport';
import { MCP_APP_CLIENT_CAPABILITIES } from '@/mcp/mcpAppClientCapabilities';
import { materializeMcpServerConfigRecord } from '@/mcp/servers/materializeMcpServerConfigRecord';
import { readMcpServersSettingsFromAccountSettings } from '@/mcp/servers/readMcpServersSettingsFromAccountSettings';
import { resolveSessionCapabilitiesForDirectory } from '@/mcp/servers/resolveSessionCapabilitiesForDirectory';
import type { StoredCredentials } from '@/persistence';
import { getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createCliMcpServerStore } from '@/settings/mcp/mcpServerStore';
import { readSavedSecretMaterializerForOperation } from '@/settings/secrets/savedSecretCatalogRead';
import { createInvocationSavedSecretOperationContextV1, type SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createMcpClientSep3415Transport, mcpServerAdvertisesEventsExtension, type Sep3415ClientTransport } from './sep3415EventObserver';

export async function connectMachineMcpEventServer(input: Readonly<{
    machineId: string;
    serverId: string;
    settings: McpServersSettingsV1;
    signal?: AbortSignal;
    operation?: SavedSecretOperationContextV1;
    issueRequestAuth?: IssueMcpTestRequestAuth;
}>) {
    input.signal?.throwIfAborted();
    const declared = input.settings.servers.find(server => server.id === input.serverId);
    if (!declared || !canWatchMcpServerEventsOnMachineV1(declared, input.machineId)) return null;
    const resolved = resolveSessionCapabilitiesForDirectory({
        settings: input.settings, machineId: input.machineId, directory: null,
        selection: { mcp: { v: 1, managedServersEnabled: false, forceIncludeServerIds: [declared.id], forceExcludeServerIds: [] } },
    });
    const item = Object.values(resolved.selectedServersByName).find(server => server.serverId === declared.id);
    const remote = item?.config.remote;
    if (!item?.enabled || !remote) return null;

    const assertCurrent = async () => {
        input.signal?.throwIfAborted();
        if (input.operation && !await input.operation.isCurrent(input.signal)) throw new Error('mcp_event_source_retired');
    };
    const references = [...new Set(listMcpServerCatalogSavedSecretRefsV1({ v: 1, servers: [item.config], bindings: [] })
        .map(reference => reference.secretId))].map(ref => ({ ref }));
    const secrets = references.length > 0 && input.operation
        ? await readSavedSecretMaterializerForOperation({ expectedScopeKey: resolveAccountSettingsScopeKey(input.operation.credentials),
            references, operationContext: input.operation, signal: input.signal }) : undefined;
    const requestAuth = remote.auth?.kind === 'oauth' && input.issueRequestAuth
        ? await input.issueRequestAuth({ serverId: declared.id, resource: canonicalMcpOAuthResourceUrlV1(remote.url),
            materializationId: randomUUID() }, input.operation ?? null, input.signal ? { signal: input.signal } : undefined)
        : undefined;
    let materialized: Awaited<ReturnType<typeof materializeMcpServerConfigRecord>> | undefined;
    let redaction: ReturnType<typeof createRemoteMcpOutputRedaction> | undefined;
    let client: Awaited<ReturnType<typeof connectRemoteMcpClient>> | undefined;
    const close = async () => {
        try { await client?.close(); }
        finally {
            redaction?.close();
            try { materialized?.cleanup(); } finally { await requestAuth?.cleanup(); }
        }
    };
    try {
        materialized = await materializeMcpServerConfigRecord({
            resolved: { directory: homedir(), strictMode: true, serversByName: { [item.name]: item } },
            ...(secrets ? { savedSecretMaterializer: secrets.materializer } : {}),
            ...(requestAuth ? { requestAuthByServerId: { [declared.id]: requestAuth } } : {}),
            sessionConnections: { hostOnlyNames: new Set([item.name]) }, tmpDir: null,
            signal: input.signal, assertCurrent,
        });
        const materializedRemote = materialized.sessionConnections?.[item.name];
        if (materializedRemote?.kind !== 'remote') throw new Error('mcp_event_source_unavailable');
        const config = materializedRemote.config;
        // The daemon registers this connector at startup. Only a selected event source needs the remote MCP SDK.
        const { connectRemoteMcpClient, createRemoteMcpOutputRedaction } = await import('@/mcp/bridges/connectRemoteMcpClient');
        redaction = createRemoteMcpOutputRedaction(config);
        client = await connectRemoteMcpClient(config, redaction, input.signal, MCP_APP_CLIENT_CAPABILITIES);
        await assertCurrent();
        if (!mcpServerAdvertisesEventsExtension(client)) {
            await close();
            return null;
        }
        const requiresMachineOnlySecret = config.auth !== undefined || Object.keys(config.headers).length > 0 || config.redactionValues.length > 0;
        const negotiated = client.transport as Partial<OutboundMcpHttpTransport> | undefined;
        const homeRenewalUrl = !requiresMachineOnlySecret && config.transport === 'http' && config.url === remote.url
            && isMcpProtocol2026OrNewer(negotiated?.protocolVersion) ? readSep3415HomeRenewalUrlV1(remote.url) : undefined;
        return { client, close, transport: createMcpClientSep3415Transport(client, redaction), requiresMachineOnlySecret,
            homeRenewalFor(eventName: string, args: unknown): string | Sep3415HomeRenewalV1 | undefined {
                if (!homeRenewalUrl) return undefined;
                const argumentHeaders = negotiated?.readEventArgumentHeaders?.(eventName, args);
                return argumentHeaders ? { url: homeRenewalUrl, argumentHeaders } : homeRenewalUrl;
            } };
    } catch (error) {
        await close().catch(() => undefined);
        throw error;
    }
}

/** Borrows the existing MCP settings, secret and remote-connection owners at demand. */
export function createMachineMcpEventConnector(input: Readonly<{
    credentials: StoredCredentials;
    readMachineId: () => string;
    readServerHttpBaseUrl: () => string;
    issueRequestAuth?: IssueMcpTestRequestAuth;
}>) {
    return (serverId: string, signal?: AbortSignal) => runWithServerHttpBaseUrl(input.readServerHttpBaseUrl(), async () => {
        const machineId = input.readMachineId();
        const lifetime = getActiveAccountSettingsSnapshotLifetimeToken();
        const scopeKey = resolveAccountSettingsScopeKey(input.credentials);
        const isCurrent = async (checkSignal?: AbortSignal) => !checkSignal?.aborted && !signal?.aborted
            && machineId === input.readMachineId()
            && getActiveAccountSettingsSnapshotLifetimeToken() === lifetime && getActiveAccountSettingsSnapshot()?.scopeKey === scopeKey;
        const store = createCliMcpServerStore({ credentials: input.credentials, signal });
        const catalog = await store.readCatalogForOperation();
        const snapshot = getActiveAccountSettingsSnapshot();
        if (!snapshot || !await isCurrent(signal)) return null;
        const settings = readMcpServersSettingsFromAccountSettings({ ...snapshot, mcpServerCatalog: catalog });
        const declared = settings.servers.find(server => server.id === serverId);
        if (!declared || !readMachineMcpServerEventsObservationV1(declared, settings.bindings, machineId)?.descriptors.length) return null;
        const operation = createInvocationSavedSecretOperationContextV1({ credentials: input.credentials, snapshot,
            serverHttpBaseUrl: resolveServerHttpBaseUrl(), isCurrent });
        const connected = await connectMachineMcpEventServer({ ...input, machineId, settings, serverId, signal, operation });
        if (!connected) return null;
        const transport: Sep3415ClientTransport = { ...connected.transport,
            async publishCatalogObservation(observed, observationSignal, neededNames) {
                if (!await isCurrent(observationSignal)) return;
                await runWithServerHttpBaseUrl(operation.serverHttpBaseUrl, async () => {
                    const refreshStore = createCliMcpServerStore({ credentials: input.credentials, signal: observationSignal });
                    const refreshed = await refreshStore.readCatalogForOperation();
                    if (refreshed.status !== 'ready' || refreshed.authority !== 'active') return;
                    const current = refreshed.catalog.servers.find(server => server.id === serverId);
                    if (!current?.toolsSnapshot || !readMachineMcpServerEventsObservationV1(current, refreshed.catalog.bindings, machineId)
                        || !isDeepStrictEqual(readMcpServerConnectionV1(current), readMcpServerConnectionV1(declared))) return;
                    const presentNames = new Set(observed.map(event => event.name));
                    const previous = current.toolsSnapshot.events?.descriptors ?? [];
                    const descriptors = [...observed, ...previous.filter(event => neededNames.has(event.name) && !presentNames.has(event.name))];
                    if (isDeepStrictEqual(previous, descriptors)) return;
                    await refreshStore.mutate({ kind: 'tools-snapshot', serverId, snapshot: { ...current.toolsSnapshot,
                        events: { v: 1, configUpdatedAt: current.updatedAt, descriptors } } }, refreshed.revision, refreshed);
                });
            },
        };
        return { ...connected, transport };
    });
}

export type MachineMcpEventConnector = ReturnType<typeof createMachineMcpEventConnector>;
