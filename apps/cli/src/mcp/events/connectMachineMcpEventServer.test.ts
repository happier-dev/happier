import axios from 'axios';
import { McpServerCatalogV1Schema } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { createServer } from 'node:http';
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import { Server } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { MCP_EVENTS_EXTENSION_ID, McpEventsListRequestSchema, McpEventsPollRequestSchema, SEP3415_MCP_EVENTS_PLUGIN_ID_V1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { McpServersSettingsV1Schema } from '@happier-dev/protocol/mcp/servers/settingsV1';

import { createDaemonMcpEventActivationOwner } from '@/daemon/automation/mcpEventActivation';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { clearActiveAccountSettingsSnapshot, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { connectMachineMcpEventServer, createMachineMcpEventConnector } from './connectMachineMcpEventServer';
import { buildMcpEventContributionLocalId } from './projectMcpEventsToAutomationCatalog';

describe('Machine MCP event source custody', () => {
    afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); clearActiveAccountSettingsSnapshot(); });

    it.each([
        ['found on this computer', { kind: 'machine' as const, machineId: 'declaring-machine', agentId: 'codex' }],
        ['typed in by its owner', undefined],
    ])('lets Home renew a plain event of a server %s including an event with routed arguments', async (_label, origin) => {
        vi.stubGlobal('fetch', async (...[input, init]: ConstructorParameters<typeof Request>) => {
            const body = await new Request(input, init).json() as { id: string | number; method: string };
            const complete = (result: Record<string, unknown>) => Response.json({
                jsonrpc: '2.0', id: body.id, result: { resultType: 'complete', ...result },
            });
            if (body.method === 'server/discover') return complete({
                supportedVersions: ['2026-07-28'], capabilities: { extensions: { [MCP_EVENTS_EXTENSION_ID]: {} } },
                _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'events-peer', version: '1' } },
            });
            if (body.method === 'events/list') return complete({ events: [
                { name: 'release.ready', delivery: ['webhook'], inputSchema: { type: 'object', properties: { channel: { type: 'string' } } } },
                { name: 'incident.created', delivery: ['webhook'],
                    inputSchema: { type: 'object', properties: { region: { type: 'string', 'x-mcp-header': 'Region' } } } },
            ] });
            return complete({ id: 'subscription', cursor: null });
        });
        const url = 'https://mcp.example.test/mcp';
        const connection = await connectMachineMcpEventServer({ machineId: 'declaring-machine', serverId: 'release-server',
            settings: McpServersSettingsV1Schema.parse({ v: 1, strictMode: true, bindings: [], servers: [{
                id: 'release-server', name: 'release', transport: 'http',
                ...(origin ? { origin } : {}),
                remote: { url, headers: {} }, env: {}, createdAt: 1, updatedAt: 1,
            }] }) });
        try {
            const delivery = { callbackUrl: 'https://receiver.example.test/webhook', signingSecret: 'fixture-signing-secret' };
            await connection!.transport.subscribeWebhook!({ name: 'release.ready', arguments: { channel: 'beta' }, ...delivery });
            await connection!.transport.subscribeWebhook!({ name: 'incident.created', arguments: { region: 'eu' }, ...delivery });
            expect(connection!.homeRenewalFor('release.ready', { channel: 'beta' })).toBe(url);
            expect(connection!.homeRenewalFor('incident.created', { region: 'eu' })).toEqual({
                url, argumentHeaders: { 'Mcp-Param-Region': 'eu' },
            });
        } finally {
            await connection?.close();
        }
    });

    it.each([
        ['found on this computer', false], ['typed in by its owner', true],
    ])('declares the events of a server %s only on a computer it may be used on, without dialing', async (_label, typedIn) => {
        const machineId = 'declaring-machine';
        const settings = McpServersSettingsV1Schema.parse({ v: 1, strictMode: true, bindings: [
            { id: 'everywhere', serverId: 'release-server', target: { t: 'allMachines' }, enabled: true, createdAt: 1, updatedAt: 1 },
            { id: 'left-out', serverId: 'release-server', target: { t: 'machine', machineId: 'left-out-machine' }, enabled: false, createdAt: 1, updatedAt: 1 },
        ], servers: [{
            id: 'release-server', name: 'release', transport: 'http',
            ...(typedIn ? {} : { origin: { kind: 'machine' as const, machineId, agentId: 'codex' } }),
            remote: { url: 'https://mcp.example.test', headers: {} }, env: {}, createdAt: 1, updatedAt: 2,
            toolsSnapshot: { checkedAt: 2, machineId, tools: [], events: { v: 1, configUpdatedAt: 2,
                descriptors: [{ name: 'release.ready', delivery: ['poll'] }, { name: 'release.finished', delivery: ['push'] },
                    { name: 'release.shipped', delivery: ['webhook'] }],
            } },
        }] });
        let attemptedConnections = 0;
        const createRegistry = (servingMachineId: string, configUpdatedAt: number, withWebhook: boolean) => {
            const servers = settings.servers.map(server => ({ ...server, updatedAt: configUpdatedAt,
                toolsSnapshot: server.toolsSnapshot && { ...server.toolsSnapshot, events: server.toolsSnapshot.events && {
                    ...server.toolsSnapshot.events,
                    descriptors: server.toolsSnapshot.events.descriptors.filter(descriptor => withWebhook || !descriptor.delivery?.includes('webhook')),
                } },
            }));
            setActiveAccountSettingsSnapshot({ source: 'network', loadedAtMs: 1, settingsVersion: 1, settingsSecretsReadKeys: [], settings: accountSettingsParse({}),
                mcpServerCatalog: { status: 'ready', authority: 'active', revision: configUpdatedAt, diagnostics: [],
                    catalog: McpServerCatalogV1Schema.parse({ v: 1, bindings: settings.bindings, servers }) },
            });
            return resolveExecutablePluginRuntimeRegistry({
                contributes: createResolvedContributionRegistry({}), pluginIds: [SEP3415_MCP_EVENTS_PLUGIN_ID_V1],
                resolveCurrentMachineId: () => servingMachineId,
                async connectMcpEventServer() { attemptedConnections += 1; return null; },
            });
        };
        try {
            for (const [servingMachineId, revision, shouldServe, withWebhook] of [
                [machineId, 2, true, false], [machineId, 2, true, true], ['other-machine', 2, typedIn, true],
                // An edit after the test keeps the events; the owner's own limit takes them away.
                [machineId, 3, true, true], ['left-out-machine', 2, false, true],
            ] as const) {
                const registry = await createRegistry(servingMachineId, revision, withWebhook);
                try {
                    const events = registry.contributes.automationEligibleEvents ?? [];
                    const expected = ['release.ready', 'release.finished', ...(withWebhook ? ['release.shipped'] : [])]
                        .map(name => buildMcpEventContributionLocalId('release-server', name));
                    expect(events.map(entry => entry.event.identity.localId).sort()).toEqual(shouldServe ? expected.toSorted() : []);
                    expect(registry.readReleaseLessMaterializations!().filter(entry => entry.pluginId === SEP3415_MCP_EVENTS_PLUGIN_ID_V1)
                        .map(entry => entry.trustState)).toEqual(shouldServe ? ['trusted'] : []);
                    expect(events.map(entry => entry.setupAction.identity.localId).sort())
                        .toEqual(shouldServe ? expected.map(id => `${id}/setup`).sort() : []);
                    expect(registry.declarationContributes.activationTargets.find(target => target.pluginId === SEP3415_MCP_EVENTS_PLUGIN_ID_V1)
                        ?.manifest.activation?.configuration?.automationEventSources).toBe(shouldServe ? true : undefined);
                    if (shouldServe && withWebhook) {
                        expect(events.find(entry => entry.event.identity.localId === buildMcpEventContributionLocalId('release-server', 'release.shipped')))
                            .toMatchObject({ event: { automation: { source: { supportedObservationTransports: ['durablePush'] } } },
                                webhookEndpointSetup: { kind: 'accountEndpointV1', credential: 'serverGenerated' } });
                    }
                    if (shouldServe) {
                        const pollSource = events.find(entry =>
                            entry.event.identity.localId === buildMcpEventContributionLocalId('release-server', 'release.ready'));
                        const recovery = pollSource?.event.automation.source.historyGapResetActionRef;
                        expect(recovery).toMatchObject({ pluginId: SEP3415_MCP_EVENTS_PLUGIN_ID_V1 });
                        expect(registry.declarationContributes.activationTargets.find(target => target.pluginId === recovery?.pluginId)
                            ?.manifest.contributes.actions.find(action => action.id === recovery?.localId))
                            .toMatchObject({ surfaces: ['plugin', 'ui', 'agent', 'mcp', 'cli'], dangerLevel: 'safe' });
                        const streamSource = events.find(entry =>
                            entry.event.identity.localId === buildMcpEventContributionLocalId('release-server', 'release.finished'));
                        expect(streamSource?.event.automation.source.historyGapResetActionRef).toEqual(recovery);
                        expect(events.filter(entry => entry.event.automation.source.historyGapResetActionRef)).toHaveLength(2);
                        await registry.activateContributionsOnDemand(events.map(({ setupAction }) => ({
                            pluginId: setupAction.identity.pluginId, family: 'actions', localId: setupAction.identity.localId,
                        })));
                        expect(registry.activatedPluginIds.has(SEP3415_MCP_EVENTS_PLUGIN_ID_V1)).toBe(true);
                    }
                    expect(attemptedConnections).toBe(0);
                } finally {
                    await registry.dispose();
                }
            }
        } finally {
            clearActiveAccountSettingsSnapshot();
        }
    });

    it('never connects from a computer the server is turned off for, and keeps following the list after an edit elsewhere', async () => {
        const authorizations: Array<string | null> = [];
        vi.stubGlobal('fetch', async (...[input, init]: ConstructorParameters<typeof Request>) => {
            const request = new Request(input, init);
            authorizations.push(request.headers.get('authorization'));
            const body = await request.json() as { id: string | number };
            return Response.json({ jsonrpc: '2.0', id: body.id, result: { resultType: 'complete',
                supportedVersions: ['2026-07-28'], capabilities: { extensions: { [MCP_EVENTS_EXTENSION_ID]: {} } },
                _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'events-peer', version: '1' } } } });
        });
        let catalog = McpServerCatalogV1Schema.parse({ v: 1, bindings: [
            { id: 'everywhere', serverId: 'release-server', target: { t: 'allMachines' }, enabled: true, createdAt: 1, updatedAt: 1 },
            { id: 'left-out', serverId: 'release-server', target: { t: 'machine', machineId: 'left-out-machine' }, enabled: false, createdAt: 1, updatedAt: 1 },
        ], servers: [{ id: 'release-server', name: 'release', transport: 'http', env: {}, createdAt: 1, updatedAt: 1,
            remote: { url: 'https://mcp.example.test/mcp', headers: { Authorization: { t: 'literal', v: 'Bearer fixture-private-credential' } } },
            toolsSnapshot: { checkedAt: 1, machineId: 'laptop', tools: [],
                events: { v: 1, configUpdatedAt: 1, descriptors: [{ name: 'release.ready', delivery: ['poll'] }] } } }] });
        const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'mcp-event-owner' })).toString('base64url')}.signature`, encryption: null };
        // Home's HTTP answers alone are substituted.
        vi.spyOn(axios, 'get').mockImplementation(async url => ({ status: 200, data: String(url).includes('/entity-rows/mcp')
            ? { status: 'present', revision: 1, content: { t: 'plain', v: catalog } }
            : createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) }));
        const written: unknown[] = [];
        for (const method of ['put', 'post'] as const) vi.spyOn(axios, method).mockImplementation(async (_url, body) => {
            written.push(body);
            return { status: 200, data: { status: 'updated', revision: 2, cursor: 2 } };
        });
        setActiveAccountSettingsSnapshot({ source: 'network', loadedAtMs: 1, settingsVersion: 1, settingsSecretsReadKeys: [],
            settings: accountSettingsParse({}), scopeKey: resolveAccountSettingsScopeKey(credentials),
            mcpServerCatalog: { status: 'ready', authority: 'active', revision: 1, diagnostics: [], catalog } });
        const connectFrom = (machineId: string) => createMachineMcpEventConnector({ credentials, readMachineId: () => machineId,
            readServerHttpBaseUrl: () => 'https://home.example.test' })('release-server');

        expect(await connectFrom('left-out-machine')).toBeNull();
        expect(authorizations).toEqual([]);

        const connected = await connectFrom('laptop');
        try {
            expect(new Set(authorizations)).toEqual(new Set(['Bearer fixture-private-credential']));
            const next = [{ name: 'release.finished', delivery: ['poll' as const] }];
            catalog = { ...catalog, servers: catalog.servers.map(server => ({ ...server, description: 'Releases', updatedAt: 5 })) };
            const signal = new AbortController().signal;
            const publish = connected!.transport.publishCatalogObservation!;
            await publish(next, signal, new Set(['release.ready']));
            expect(JSON.stringify(written)).toContain('release.finished');
            expect(JSON.stringify(written)).toContain('release.ready');

            written.length = 0;
            await publish(next, signal, new Set());
            expect(JSON.stringify(written)).toContain('release.finished');
            expect(JSON.stringify(written)).not.toContain('release.ready');
            // A list read from an earlier address says nothing about the new one.
            written.length = 0;
            catalog = { ...catalog, servers: catalog.servers.map(server => ({ ...server, updatedAt: 6,
                remote: { ...server.remote!, url: 'https://moved.example.test/mcp' } })) };
            await publish(next, signal, new Set());
            expect(written).toEqual([]);
        } finally {
            await connected?.close();
        }
    });

    it('opens only the demanded declaring Machine source with its configured credential and closes when demand ends', async () => {
        const requestAuthorization: string[] = [];
        const http = createServer(async (request, response) => {
            requestAuthorization.push(request.headers.authorization ?? '');
            const mcp = new Server({ name: 'events-fixture', version: '1' }, {
                capabilities: { experimental: { [MCP_EVENTS_EXTENSION_ID]: {} } },
            });

            mcp.setRequestHandler('events/list', { params: McpEventsListRequestSchema.shape.params }, async () => ({ events: [{ name: 'release.ready', delivery: ['poll'] }] }));

            mcp.setRequestHandler('events/poll', { params: McpEventsPollRequestSchema.shape.params }, async (params) => ({
                events: [{ eventId: 'published', name: params.name, timestamp: '2026-12-11T08:00:00.000Z',
                    data: { release: 'v1', reflectedCredential: 'fixture-private-credential' }, cursor: 'checkpoint' }],
                cursor: 'checkpoint', hasMore: false, nextPollMs: 60_000,
            }));
            const transport = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
            response.once('close', () => { void mcp.close(); });
            await mcp.connect(transport);
            await transport.handleRequest(request, response);
        });
        await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
        const address = http.address();
        if (!address || typeof address === 'string') throw new Error('Expected HTTP fixture address');
        const settings = McpServersSettingsV1Schema.parse({ v: 1, strictMode: true, bindings: [], servers: [{
            id: 'release-server', name: 'release', transport: 'http',
            origin: { kind: 'machine', machineId: 'declaring-machine', agentId: 'codex' },
            remote: { url: `http://127.0.0.1:${address.port}/mcp`, headers: {
                Authorization: { t: 'literal', v: 'Bearer fixture-private-credential' },
            } }, env: {}, createdAt: 1, updatedAt: 1,
        }] });
        const signal = new AbortController().signal;
        const connect = (machineId: string, serverId: string, signal?: AbortSignal) =>
            connectMachineMcpEventServer({ machineId, serverId, settings, signal });
        let lastAdmitted: unknown;
        const registry = await resolveExecutablePluginRuntimeRegistry({
            contributes: createResolvedContributionRegistry({}), pluginIds: [], mcpEvents: {
                resolveTransport: () => null,
                async admitOccurrence(occurrence) { lastAdmitted = occurrence; return { kind: 'checkpointSafe' }; },
            },
        });
        const { registerMcpEventTransport, reconcileMcpEventSubscriptions, getMcpEventOpenConnectionCount } = registry;
        if (!registerMcpEventTransport || !reconcileMcpEventSubscriptions || !getMcpEventOpenConnectionCount) {
            throw new Error('Expected the registry to own MCP event custody');
        }
        const activation = createDaemonMcpEventActivationOwner({
            registry: { registerMcpEventTransport, reconcileMcpEventSubscriptions, getMcpEventOpenConnectionCount },
            connectServer: (id, signal) => {
                dialAttempts += 1;
                return connect('declaring-machine', id, signal);
            },
        });
        let dialAttempts = 0;
        try {
            await activation.reconcileDemand([]);
            expect(await connect('other-machine', 'release-server', signal)).toBeNull();
            expect(requestAuthorization).toEqual([]);
            const demand = [{ subscriptionId: 'active-trigger', serverId: 'release-server', eventName: 'release.ready', mode: 'poll' }] as const;
            await Promise.all([activation.reconcileDemand(demand), activation.reconcileDemand(demand)]);
            expect(dialAttempts).toBe(1);
            await expect.poll(() => lastAdmitted).toMatchObject({ subscriptionId: 'active-trigger', payload: {
                trust: 'untrustedExternalEvent', data: { release: 'v1', reflectedCredential: '[REDACTED]' },
            } });
            expect(requestAuthorization.length).toBeGreaterThan(1);
            expect(new Set(requestAuthorization)).toEqual(new Set(['Bearer fixture-private-credential']));
            await activation.reconcileDemand([]);
            expect(activation.getDemandedServerCount()).toBe(0);
            expect(activation.getOpenConnectionCount()).toBe(0);
        } finally {
            await activation.dispose();
            await registry.dispose();
            http.closeAllConnections();
            await new Promise<void>(resolve => http.close(() => resolve()));
        }
    });
});
