import { realpathSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import axios from 'axios';
import { describe, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { AccountProfileResponseSchema } from '@happier-dev/protocol/account/profile';
import { USAGE_SOURCE_GET_ACTION_ID } from '@happier-dev/protocol/usage/usageSourcesActionIdsV1';
import { FeaturesResponseSchema, type UsageEventIngestRequest } from '@happier-dev/protocol';
import { resolveExternalSessionsSourceKey } from '@happier-dev/protocol/sessions/external/sourceCatalog';
import { USAGE_NATIVE_EVENT_INGEST_BATCH_PATH, UsageEventIngestRequestSchema, UsageNativeEventIngestBatchRequestSchema, type UsageNativeSourceCoverage } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { configuration } from '@/configuration';
import { readOrCreateDeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import { ExecutionBudgetRegistry } from '@/daemon/executionBudget/ExecutionBudgetRegistry';
import { createDaemonConnectivityCoordinator } from '@/daemon/connection/createDaemonConnectivityCoordinator';
import { registerMachineExternalSessionsRpcHandlers } from '@/api/machine/rpcHandlers.externalSessions';
import type { RpcHandler, RpcHandlerContext, RpcHandlerRegistrar } from '@/api/rpc/types';
import { createExternalSessionObservationDaemonProjection } from '@/api/session/external/leases/createExternalSessionObservationDaemonProjection';
import { resolveExternalSessionObservationLinkInput } from '@/api/session/external/leases/resolveExternalSessionObservationLinkInput';
import { createNativeUsageDaemonRuntime } from './nativeUsageDaemonRuntime';
import { createNativeUsageCaptureStoreFixture as createNativeUsageCaptureStore } from './nativeUsageCaptureStore.testkit';
import { deriveNativeUsageAccountingIdentity } from './nativeUsageAccountingIdentity';
import { NATIVE_USAGE_UPLOAD_WINDOW_ROWS } from '../createUsageObservationPublisher';
import { createProjectAccountRowsHttpBoundary } from '@/workspaces/projectAccountRows.testkit';
import { withdrawActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import { createAccountEncryptionCurrentnessRequestFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { resolveExternalSessionIdentityTag } from '@/api/session/external/linking/externalSessionTagLookupCandidates';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createAccountPluginSettingsRecordStorage } from '@/plugins/runtime/context/accountPluginSettingsRecordStorage';
import { publishPluginAccountSettingsWatchInvalidation } from '@/plugins/runtime/context/pluginAccountSettingsChangeBroker';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { resolveBuiltInContributions } from '@/plugins/projection/registry/resolveBuiltInContributions';

vi.mock('node:fs', async importOriginal => {
    const filesystem = await importOriginal<typeof import('node:fs')>();
    const realpathSync = Object.assign(vi.fn(filesystem.realpathSync), { native: filesystem.realpathSync.native });
    return { ...filesystem, realpathSync };
});

describe('native usage daemon lifetime', () => {
    it('retains failed v1 custody and serves a typed Usage error after connectivity resumes', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-import-refusal-'));
        let registration: ReturnType<typeof registerMachineExternalSessionsRpcHandlers> | undefined;
        try {
            const authority = { serverId: configuration.activeServerId, accountId: 'account', machineId: 'machine' };
            const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
            const custodyKey = storage.deriveOpaqueIdentity({ purpose: 'usage_accounting_identity',
                value: JSON.stringify(['capture', authority.serverId, authority.accountId, authority.machineId]) });
            const path = join(directory, 'usage', `${custodyKey}.sealed`);
            const legacy = storage.sealJson({ purpose: 'usage_accounting_capture',
                value: { v: 1, authority, sources: [] } });
            // A directory at the database path makes the real v1 import fail before marker publication.
            await mkdir(`${path}.sqlite`, { recursive: true, mode: 0o700 });
            await writeFile(path, legacy, { mode: 0o600 });
            const handlers = new Map<string, RpcHandler>();
            const registrar: RpcHandlerRegistrar = { registerHandler(method, handler) { handlers.set(method, handler); } };
            const token = `header.${Buffer.from(JSON.stringify({ sub: authority.accountId })).toString('base64url')}.signature`;
            registration = registerMachineExternalSessionsRpcHandlers({
                rpcHandlerManager: registrar as Parameters<typeof registerMachineExternalSessionsRpcHandlers>[0]['rpcHandlerManager'],
                nativeUsage: { authority, installationId: 'installation', activeServerDir: directory,
                    serverHttpBaseUrl: 'https://native-import-refusal.test', token, storage,
                    readCredentials: async () => ({ token, encryption: null }), budgetRegistry: new ExecutionBudgetRegistry() },
            });
            const getSource = handlers.get(USAGE_SOURCE_GET_ACTION_ID);
            if (!getSource || !registration.connectivityResource) throw new Error('Expected daemon Usage registration');
            const target = { serverId: authority.serverId, machineId: authority.machineId };
            const context: RpcHandlerContext = { signal: new AbortController().signal,
                machineAdmission: { actorAccountId: authority.accountId, custodianAccountId: authority.accountId,
                    machineId: authority.machineId, installationId: 'installation', role: 'manage', encryptionMode: 'plain' },
                verifyMachineAdmissionCurrent: async () => true };
            const unavailable = { ok: false, errorCode: 'usage_source_operation_failed' };
            await expect(getSource(target, context)).resolves.toMatchObject(unavailable);
            await registration.connectivityResource.resume();
            await expect(getSource(target, context)).resolves.toMatchObject(unavailable);
            expect(await readFile(path, 'utf8')).toBe(legacy);
        } finally {
            await registration?.dispose();
            await rm(directory, { recursive: true, force: true });
        }
    });
    it('checkpoints each page of fallback acknowledgements before sending the next page from the daemon runtime', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-fallback-'));
        const authority = { serverId: configuration.activeServerId, accountId: 'account', machineId: 'machine' };
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
        const custodyKey = storage.deriveOpaqueIdentity({ purpose: 'usage_accounting_identity',
            value: JSON.stringify(['capture', authority.serverId, authority.accountId, authority.machineId]) });
        const store = createNativeUsageCaptureStore({ path: join(directory, 'usage', `${custodyKey}.sealed`), authority, storage });
        const descriptor = { agent: { pluginId: 'fixture.unavailable', localId: 'agent' },
            source: { kind: 'fixture' }, sourceKey: 'fixture-root', root: directory, supported: false };
        const sourceId = deriveNativeUsageAccountingIdentity({ authority, storage, ...descriptor }).sourceRootKey;
        const window = NATIVE_USAGE_UPLOAD_WINDOW_ROWS;
        await store.seed({ v: 1, authority, sources: [{ ...descriptor, sourceId, consented: true,
            pending: Array.from({ length: window + 2 }, (_, index) => ({
                nativeSessionId: 'native', observedAt: index + 10,
                observation: { provider: 'agent', source: 'native', scope: 'turn_delta', key: `paid-${index}`, modelId: 'model',
                    tokens: { input: 2, output: 3, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 5 },
                    cost: null, contextUsedTokens: null, contextWindowTokens: null },
            })),
        }] });
        const { promise: held, resolve: release } = Promise.withResolvers<void>();
        const { promise: nextPageRequest, resolve: nextPageStarted } = Promise.withResolvers<void>();
        let refusals = 0;
        const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
            if (new URL(url).pathname === USAGE_NATIVE_EVENT_INGEST_BATCH_PATH) {
                const { events } = UsageNativeEventIngestBatchRequestSchema.parse(body);
                if (events.length === 0) return { status: 200, data: { acknowledgedCount: 0 } };
                const firstEvent = UsageEventIngestRequestSchema.parse(events[0]);
                if (firstEvent.observedAt === 10) {
                    refusals++;
                    return { status: 200, data: { acknowledgedCount: 0, failure: { status: 400, error: 'Usage event could not be stored' } } };
                }
                throw Object.assign(new Error('Batch ingest unavailable'), { response: { status: 404 } });
            }
            if (new URL(url).pathname !== '/v2/usage-events') throw new Error('Unexpected Usage request');
            const event = UsageEventIngestRequestSchema.parse(body);
            if (event.observedAt === window + 10) {
                nextPageStarted();
                await held;
            }
            return { status: 200, data: { ok: true } };
        });
        const features = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(FeaturesResponseSchema.parse({ features: {},
            capabilities: { server: { usageAnalytics: { version: 1, eventsIngest: { path: '/v2/usage-events' },
                query: { path: '/v2/usage/query' }, legacy: { usageReportsPath: '/v2/usage-reports', usageQueryPath: '/v1/usage/query' } } } } })));
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`;
        const registration = registerMachineExternalSessionsRpcHandlers({
            rpcHandlerManager: { registerHandler: vi.fn() } as never,
            nativeUsage: { authority, installationId: 'installation', activeServerDir: directory,
                serverHttpBaseUrl: 'https://native-fallback.test', token, storage,
                readCredentials: async () => ({ token, encryption: null }), budgetRegistry: new ExecutionBudgetRegistry() },
        });
        try {
            await nextPageRequest;
            const [source] = (await store.read()).sources;
            expect(source.pending.map(row => row.observation.key)).toEqual(['paid-0', `paid-${window}`, `paid-${window + 1}`]);
            release();
            await vi.waitFor(async () => {
                const [settled] = (await store.read()).sources;
                expect(settled.pending.map(row => row.observation.key)).toEqual(['paid-0']);
                expect(settled.error).toBe('event-storage-rejected');
            });
            expect(refusals).toBe(1);
        } finally {
            release();
            await registration.dispose();
            post.mockRestore(); features.mockRestore();
            await rm(directory, { recursive: true, force: true });
        }
    });
    it('resumes independent connectivity consumers while a consented usage publication is held', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-reconnect-'));
        const authority = { serverId: configuration.activeServerId, accountId: 'account', machineId: 'machine' };
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
        const custodyKey = storage.deriveOpaqueIdentity({ purpose: 'usage_accounting_identity',
            value: JSON.stringify(['capture', authority.serverId, authority.accountId, authority.machineId]) });
        const store = createNativeUsageCaptureStore({ path: join(directory, 'usage', `${custodyKey}.sealed`), authority, storage });
        const descriptor = { agent: { pluginId: 'fixture.unavailable', localId: 'agent' },
            source: { kind: 'fixture' }, sourceKey: 'fixture-root', root: directory, supported: false };
        const sourceId = deriveNativeUsageAccountingIdentity({ authority, storage, ...descriptor }).sourceRootKey;
        await store.seed({ v: 1, authority, sources: [{ ...descriptor, sourceId, consented: true, pending: [{
            nativeSessionId: 'native', observedAt: 10,
            observation: { provider: 'fixture', source: 'native', scope: 'turn_delta', key: 'paid', modelId: 'model',
                tokens: { input: 2, output: 3, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 5 },
                cost: null, contextUsedTokens: null, contextWindowTokens: null },
        }] }] });
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        const facts: string[] = [];
        let rowRequests = 0;
        const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
            if (new URL(url).pathname === USAGE_NATIVE_EVENT_INGEST_BATCH_PATH) {
                const { events, sourceCoverage } = UsageNativeEventIngestBatchRequestSchema.parse(body);
                expect(events).toHaveLength(0);
                if (sourceCoverage) facts.push(sourceCoverage.status);
                return { status: 200, data: { acknowledgedCount: 0 } };
            }
            expect(new URL(url).pathname).toBe('/v2/usage-events');
            rowRequests++;
            await held;
            return { status: 200, data: { ok: true } };
        });
        const features = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(FeaturesResponseSchema.parse({ features: {},
            capabilities: { server: { usageAnalytics: { version: 1, eventsIngest: { path: '/v2/usage-events' },
                query: { path: '/v2/usage/query' }, legacy: { usageReportsPath: '/v2/usage-reports', usageQueryPath: '/v1/usage/query' } } } } })));
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`;
        const registration = registerMachineExternalSessionsRpcHandlers({
            rpcHandlerManager: { registerHandler: vi.fn() } as never,
            nativeUsage: { authority, installationId: 'installation', activeServerDir: directory,
                serverHttpBaseUrl: 'https://native-reconnect.test', token, storage,
                readCredentials: async () => ({ token, encryption: null }), budgetRegistry: new ExecutionBudgetRegistry() },
        });
        const nextResume = vi.fn();
        const coordinator = createDaemonConnectivityCoordinator({ resources: [registration.connectivityResource!,
            { name: 'next', pause: () => {}, resume: nextResume }] });
        const state = { attempt: 0, nextRetryAt: null, lastConnectedAt: null, lastDisconnectedAt: null, lastErrorMessage: null };
        let reconnect: Promise<void> | undefined;
        try {
            await vi.waitFor(() => expect(post).toHaveBeenCalledOnce());
            await coordinator.applyState({ ...state, phase: 'offline', reason: 'server_unreachable' });
            reconnect = coordinator.applyState({ ...state, phase: 'online', reason: 'initial_connect' });
            await vi.waitFor(() => expect(nextResume).toHaveBeenCalledOnce());
            expect(post).toHaveBeenCalledOnce();
            release();
            await reconnect;
            await vi.waitFor(async () => expect((await store.read()).sources[0].pending).toHaveLength(0));
            await vi.waitFor(() => expect(facts).toEqual(['partial']));
            expect(rowRequests).toBe(1);
        } finally {
            release();
            await reconnect;
            await registration.dispose();
            post.mockRestore(); features.mockRestore();
            await rm(directory, { recursive: true, force: true });
        }
    });
    it('discovers a fresh OpenCode source from the Account plugin settings record for this Home', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-opencode-settings-'));
        const serverId = configuration.activeServerId;
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`;
        const credentials = { token, encryption: null };
        let endpoint = 'http://127.0.0.1:41011';
        let revision = 2;
        const holdSettingsResponse = () => ({ issued: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() });
        let heldSettings: ReturnType<typeof holdSettingsResponse> | undefined;
        const requests: string[] = [];
        const profile = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
            expect(new URL(url).pathname).toBe('/v1/account/profile');
            requests.push('profile');
            return { status: 200, data: {
                id: 'account', name: null, firstName: null, lastName: null, username: null, avatar: null,
                linkedProviders: [], linkedIdentityManagementV1: [], connectedServices: [], connectedServicesV2: [],
                connectedServiceCredentialRevisionsV1: [], connectedAccountsV4: [], connectedAccountGroupsV4: [],
                timestamp: Date.now(),
            } };
        });
        setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), settingsVersion: 1,
            loadedAtMs: 1, settingsSecretsReadKeys: [] });
        const accountSettingsRecordAdapter = createAccountPluginSettingsRecordStorage({
            readCredentials: async () => credentials,
            isCurrentAccount: () => true,
            resolveBaseUrl: () => 'https://native-opencode.test',
            http: {
                get: vi.fn(async (url: string) => {
                    if (url.endsWith('/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
                    if (heldSettings) {
                        heldSettings.issued.resolve();
                        await heldSettings.release.promise;
                        requests.push('settings settled');
                    }
                    return { status: 200, data: { status: 'present', revision, content: { t: 'plain', v: { v: 1, values: {
                        opencodeServerBaseUrl: 'http://127.0.0.1:41010',
                        opencodeServerBaseUrlByServerIdV1: { [serverId]: endpoint },
                    } } } } };
                }),
                post: vi.fn(),
            },
        });
        const admitted = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
            runtimeOptions: { pluginIds: ['happier.agent.opencode', 'happier.agent.codex'], accountSettingsRecordAdapter } });
        const observation = createExternalSessionObservationDaemonProjection({ publishField: async () => {} });
        let runtime: ReturnType<typeof createNativeUsageDaemonRuntime> | undefined;
        try {
            runtime = createNativeUsageDaemonRuntime({ authority: { serverId, accountId: 'account', machineId: 'machine' },
                installationId: 'installation', activeServerDir: directory, serverHttpBaseUrl: 'https://native-opencode.test', token,
                storage: await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') }), observation,
                readCredentials: async () => credentials, budgetRegistry: new ExecutionBudgetRegistry() });
            requests.length = 0;
            heldSettings = holdSettingsResponse();
            const discovery = runtime.owner.service.discover();
            await Promise.race([heldSettings.issued.promise, discovery]);
            heldSettings.release.resolve();
            const sources = (await discovery).filter(row => row.agent.pluginId === 'happier.agent.opencode');
            expect.soft(requests.slice(0, 2), 'profile starts while configured settings are outstanding')
                .toEqual(['profile', 'settings settled']);
            expect(sources).toEqual([expect.objectContaining({ consent: 'disabled', root: { kind: 'configured', path: null },
                externalSessionSource: { kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:41011' } })]);

            profile.mockResolvedValueOnce({ status: 401, data: { error: 'invalid_token' } });
            heldSettings = holdSettingsResponse();
            let settled = false;
            const refused = runtime.owner.service.discover().catch((error: unknown) => error).finally(() => { settled = true; });
            await Promise.race([heldSettings.issued.promise, refused]);
            await new Promise<void>(resolve => setImmediate(resolve));
            expect.soft(settled, 'the registry remains in use until its settings read settles').toBe(false);
            heldSettings.release.resolve();
            await expect(refused).resolves.toMatchObject({ code: 'not_authenticated', response: { status: 401 } });
            heldSettings = undefined;

            endpoint = 'http://127.0.0.1:41012';
            revision++;
            publishPluginAccountSettingsWatchInvalidation({ kind: 'record', pluginId: 'happier.agent.opencode', revision });
            await vi.waitFor(async () => expect(await runtime!.owner.service.get()).toContainEqual(expect.objectContaining({
                consent: 'disabled', externalSessionSource: { kind: 'opencodeServer', baseUrl: endpoint },
            })));
        } finally {
            heldSettings?.release.resolve();
            await runtime?.dispose(); await observation.dispose(); await admitted.dispose();
            profile.mockRestore();
            resetActiveAccountSettingsSnapshotForTests();
            await rm(directory, { recursive: true, force: true });
        }
    });

    it.each(['usage', 'follow'] as const)('keeps following a Session after usage stops (%s first)', async first => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-shared-observation-'));
        const authority = { serverId: configuration.activeServerId, accountId: 'account', machineId: 'machine' };
        const token = `header.${Buffer.from(JSON.stringify({ sub: authority.accountId })).toString('base64url')}.signature`;
        const credentials = { token, encryption: null };
        const remoteSessionId = 'ses-followed';
        const sessionId = 'followed-session';
        const streams: ServerResponse[] = [];
        let historyReads = 0;
        const home = 'https://native-observation.test';
        const endpoint = createServer((request, response) => {
            const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
            if (path === '/global/event') {
                streams.push(response);
                response.writeHead(200, { 'content-type': 'text/event-stream' });
                response.write('data: {"payload":{"type":"server.connected","properties":{}}}\n\n');
                return;
            }
            response.setHeader('content-type', 'application/json');
            if (path === '/global/health') response.end(JSON.stringify({ healthy: true, version: '1.2.20' }));
            else if (path === '/session' || path === '/experimental/session') {
                historyReads++;
                response.end(JSON.stringify([{ id: remoteSessionId, directory }]));
            }
            else if (path === `/session/${remoteSessionId}`) response.end(JSON.stringify({ id: remoteSessionId, directory }));
            else if (path === `/session/${remoteSessionId}/message`) response.end('[]');
            else if (path === '/session/status') response.end('{}');
            else response.writeHead(404).end('{}');
        });
        const readProfile = vi.spyOn(axios, 'get').mockResolvedValue({
            status: 200, data: AccountProfileResponseSchema.parse({ id: authority.accountId }),
        });
        const fetchEndpoint = globalThis.fetch;
        const features = vi.spyOn(globalThis, 'fetch').mockImplementation(async (request, init) => {
            const url = new URL(request instanceof Request ? request.url : request);
            return url.origin === home ? Response.json(FeaturesResponseSchema.parse({ features: {} })) : fetchEndpoint(request, init);
        });
        const refresh = vi.fn();
        const observation = createExternalSessionObservationDaemonProjection({
            publishField: async () => {}, requestTranscriptRefresh: refresh, isTranscriptRefreshDemanded: () => true,
        });
        let admitted: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
        let runtime: ReturnType<typeof createNativeUsageDaemonRuntime> | undefined;
        try {
            await new Promise<void>((resolve, reject) => {
                endpoint.once('error', reject);
                endpoint.listen(0, '127.0.0.1', resolve);
            });
            const address = endpoint.address();
            if (!address || typeof address === 'string') throw new Error('Expected native HTTP endpoint');
            const baseUrl = `http://127.0.0.1:${address.port}`;
            const agent = { pluginId: 'happier.agent.opencode', localId: 'opencode' };
            const source = { kind: 'opencodeServer', baseUrl, directory };
            setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), settingsVersion: 1,
                loadedAtMs: 1, settingsSecretsReadKeys: [] });
            const accountSettingsRecordAdapter = createAccountPluginSettingsRecordStorage({
                readCredentials: async () => credentials, isCurrentAccount: () => true,
                resolveBaseUrl: () => home,
                http: { get: async (url: string) => url.endsWith('/encryption')
                    ? { status: 200, data: { mode: 'plain', updatedAt: 1 } }
                    : { status: 200, data: { status: 'present', revision: 1, content: {
                        t: 'plain', v: { v: 1, values: { opencodeServerBaseUrl: baseUrl } },
                    } } }, post: vi.fn() },
            });
            admitted = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
                runtimeOptions: { pluginIds: [agent.pluginId], accountSettingsRecordAdapter } });
            runtime = createNativeUsageDaemonRuntime({ authority, installationId: 'installation', activeServerDir: directory,
                serverHttpBaseUrl: home, token, observation,
                storage: await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') }),
                readCredentials: async () => credentials, budgetRegistry: new ExecutionBudgetRegistry() });
            const service = runtime.owner.service;
            const selected = (await service.discover()).find(row => row.agent.pluginId === agent.pluginId);
            if (!selected) throw new Error('Expected a discoverable native usage source');
            const startUsage = async () => {
                const priorReads = historyReads;
                await service.setConsent(selected.sourceId, true);
                await vi.waitFor(() => expect(streams).toHaveLength(1));
                await vi.waitFor(() => expect(historyReads).toBeGreaterThan(priorReads));
            };
            if (first === 'usage') await startUsage();
            const linkGeneration = '1000';
            const resolved = await resolveExternalSessionObservationLinkInput({ sessionId, credentials, linked: {
                agentId: agent.localId, source, remoteSessionId, linkGeneration, metadata: { externalSessionV1: {
                    v: 1, agentId: agent.localId, source, remoteSessionId, machineId: authority.machineId, linkedAtMs: 1000,
                    linkData: {}, qualifiedIdentity: { v: 1, agent, source: { kind: source.kind, contractVersion: 1 } },
                } },
            } });
            if (!resolved) throw new Error('Expected an admitted native Session link');
            await expect(observation.reconcileTranscriptDemand({ resolved, demanded: true })).resolves.toMatchObject({ state: 'observing' });
            if (first === 'follow') await startUsage();
            await vi.waitFor(() => expect(streams).toHaveLength(1));
            const stream = streams[0];
            const changed = () => stream.write(`data: ${JSON.stringify({ directory, payload: { type: 'message.part.updated',
                properties: { part: { sessionID: remoteSessionId } } } })}\n\n`);
            changed();
            await vi.waitFor(() => expect(refresh).toHaveBeenCalledWith({ sessionId,
                resource: { linkGeneration, occurrenceId: resolved.resource.occurrenceId } }));
            refresh.mockClear();

            await service.stop(selected.sourceId);
            await runtime.flushPending();
            changed();
            await vi.waitFor(() => expect(refresh).toHaveBeenCalledWith({ sessionId,
                resource: { linkGeneration, occurrenceId: resolved.resource.occurrenceId } }));
            expect(streams).toHaveLength(1);

            await admitted.dispose();
            admitted = undefined;
            await vi.waitFor(() => expect(stream.destroyed).toBe(true));
        } finally {
            await runtime?.dispose();
            await observation.dispose();
            await admitted?.dispose();
            endpoint.closeAllConnections();
            await new Promise<void>(resolve => endpoint.close(() => resolve()));
            readProfile.mockRestore();
            features.mockRestore();
            resetActiveAccountSettingsSnapshotForTests();
            await rm(directory, { recursive: true, force: true });
        }
    });

    it('releases parsed Codex records after publishing while the consented capture stays active', async () => {
        // Match the observation memory checks: GC runs in the test worker only.
        setFlagsFromString('--expose_gc');
        const collect: unknown = runInNewContext('gc');
        setFlagsFromString('--no-expose_gc');
        if (typeof collect !== 'function') throw new Error('Retention check requires test-worker GC');
        const collectAfterRead = async () => {
            await new Promise<void>(resolve => setImmediate(resolve));
            collect();
            await new Promise<void>(resolve => setImmediate(resolve));
            collect();
        };
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-codex-retention-'));
        vi.stubEnv('CODEX_HOME', directory);
        const admitted = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
            runtimeOptions: { pluginIds: ['happier.agent.codex'] } });
        const observation = createExternalSessionObservationDaemonProjection({
            publishField: async () => {}, watchFile: () => () => {}, watchTopologyDirectory: () => () => {},
        });
        const profile = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: AccountProfileResponseSchema.parse({ id: 'account' }) });
        const features = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(FeaturesResponseSchema.parse({ features: {},
            capabilities: { server: { usageAnalytics: { version: 1, eventsIngest: { path: '/v2/usage-events' }, query: { path: '/v2/usage/query' },
                legacy: { usageReportsPath: '/v2/usage-reports', usageQueryPath: '/v1/usage/query' } } } } })));
        const published: unknown[] = [];
        let lookups = 0;
        const ingest: Array<{ count: number; coverage?: UsageNativeSourceCoverage['status'] }> = [];
        const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
            const path = new URL(url).pathname;
            if (path === '/v2/sessions/lookup-by-tags') {
                lookups++;
                return { status: 200, data: { sessions: [], externalIdentities: [] } };
            }
            if (path !== USAGE_NATIVE_EVENT_INGEST_BATCH_PATH) throw new Error('Unexpected capture HTTP request');
            const { events, sourceCoverage } = UsageNativeEventIngestBatchRequestSchema.parse(body);
            ingest.push({ count: events.length, coverage: sourceCoverage?.status });
            published.push(...events);
            return { status: 200, data: { acknowledgedCount: events.length } };
        });
        let runtime: ReturnType<typeof createNativeUsageDaemonRuntime> | undefined;
        try {
            const native = join(directory, 'sessions');
            await mkdir(native);
            const sessionId = 'qa-native-retention';
            const timestamp = '2026-11-20T10:00:00.000Z';
            const marker = 'qa-retention-observed-record';
            const transcript = [
                { type: 'session_meta', timestamp, payload: { id: sessionId } },
                ...Array.from({ length: 5 }, () => ({ type: 'response_item', timestamp,
                    payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'x'.repeat(900_000) }] }, marker })),
                { type: 'token_usage_record', timestamp, marker, payload: { thread_id: sessionId, response_id: 'qa-one-inference',
                    model: 'gpt-5.4', usage: { input_tokens: 12, output_tokens: 8, total_tokens: 20 } } },
            ].map(record => JSON.stringify(record)).join('\n') + '\n';
            await writeFile(join(native, 'rollout-retention.jsonl'), transcript);
            const otherThread = 'qa-second-native-thread';
            await writeFile(join(native, 'rollout-second.jsonl'), [
                { type: 'session_meta', timestamp, payload: { id: otherThread } },
                { type: 'token_usage_record', timestamp, payload: { thread_id: otherThread, response_id: 'qa-second-inference',
                    model: 'gpt-5.4', usage: { input_tokens: 14, output_tokens: 8, total_tokens: 22 } } },
            ].map(record => JSON.stringify(record)).join('\n') + '\n');
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`;
            runtime = createNativeUsageDaemonRuntime({ authority: { serverId: configuration.activeServerId, accountId: 'account', machineId: 'machine' },
                installationId: 'installation', activeServerDir: directory, serverHttpBaseUrl: 'https://native-retention.test', token,
                storage: await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') }), observation,
                waitForExternalSessionIdentityBackfill: async () => [],
                readCredentials: async () => ({ token, encryption: null }), budgetRegistry: new ExecutionBudgetRegistry() });
            const source = (await runtime.owner.service.discover()).find(row => row.agent.pluginId === 'happier.agent.codex');
            if (!source) throw new Error('Codex source must be discoverable');
            const parsedRecords: WeakRef<object>[] = [];
            const parsedPayloads: WeakRef<object>[] = [];
            const positiveControl: object[] = [];
            const parse = JSON.parse;
            // Observe the real parser without a mock that records strong references to its return values.
            JSON.parse = (text, reviver) => {
                const value: unknown = parse(text, reviver);
                if (value && typeof value === 'object' && 'marker' in value && value.marker === marker
                    && 'payload' in value && value.payload && typeof value.payload === 'object') {
                    parsedRecords.push(new WeakRef(value));
                    parsedPayloads.push(new WeakRef(value.payload));
                    if (positiveControl.length === 0) positiveControl.push(value);
                }
                return value;
            };
            try {
                await runtime.owner.service.setConsent(source.sourceId, true);
                await runtime.flushPending();
            } finally {
                JSON.parse = parse;
            }
            expect(published).toMatchObject([{ tokens: { total: 20 } }, { tokens: { total: 22 } }]);
            expect((await runtime.owner.service.get(source.sourceId))[0]).toMatchObject({ status: 'ready', consent: 'enabled', pendingCount: 0 });
            expect(parsedRecords).toHaveLength(6);
            await collectAfterRead();
            expect(parsedRecords[0]!.deref()).toBe(positiveControl[0]);
            positiveControl.length = 0;
            await collectAfterRead();
            expect(parsedRecords.map(ref => ref.deref() === undefined)).toEqual(Array(6).fill(true));
            expect(parsedPayloads.map(ref => ref.deref() === undefined)).toEqual(Array(6).fill(true));
            expect(lookups).toBe(1);
            expect(ingest).toEqual([{ count: 2, coverage: 'complete' }]);
        } finally {
            await runtime?.dispose(); await observation.dispose(); await admitted.dispose();
            profile.mockRestore(); features.mockRestore(); post.mockRestore(); vi.unstubAllEnvs();
            await rm(directory, { recursive: true, force: true });
        }
    });

    it('publishes real accounting pages while the saved frontier grows past the observation budget', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-codex-frontier-'));
        const authority = { serverId: configuration.activeServerId, accountId: 'account', machineId: 'machine' };
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
        const custodyKey = storage.deriveOpaqueIdentity({ purpose: 'usage_accounting_identity',
            value: JSON.stringify(['capture', authority.serverId, authority.accountId, authority.machineId]) });
        const store = createNativeUsageCaptureStore({ path: join(directory, 'usage', `${custodyKey}.sealed`), authority, storage });
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`;
        const expected = Array.from({ length: 3_000 }, (_, index) => index + 1);
        const published: (number | null | undefined)[] = [];
        const pages: { observations: number; bytes: number; cursorBytes: number; reading: boolean }[] = [];
        let lastPublishedCursor: string | undefined;
        let sourceId: string | undefined;
        vi.stubEnv('CODEX_HOME', directory);
        const profile = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: AccountProfileResponseSchema.parse({ id: 'account' }) });
        const features = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(FeaturesResponseSchema.parse({ features: {},
            capabilities: { usageAnalytics: { version: 1, eventsIngest: { path: '/v2/usage-events' }, query: { path: '/v2/usage/query' },
                legacy: { usageReportsPath: '/v2/usage-reports', usageQueryPath: '/v1/usage/query' } } } })));
        const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
            if (new URL(url).pathname !== USAGE_NATIVE_EVENT_INGEST_BATCH_PATH) throw new Error('Unexpected Usage request');
            const checkpoint = (await store.read()).sources.find(source => source.sourceId === sourceId);
            if (!checkpoint?.cursor) throw new Error('Accounting page was not persisted before publication');
            if (checkpoint.cursor !== lastPublishedCursor) {
                lastPublishedCursor = checkpoint.cursor;
                pages.push({ observations: checkpoint.pending.length, bytes: Buffer.byteLength(JSON.stringify(checkpoint.pending)),
                    cursorBytes: Buffer.byteLength(checkpoint.cursor), reading: checkpoint.coverage?.reason === 'reading' });
            }
            const { events } = body as { events: UsageEventIngestRequest[] };
            for (const event of events) published.push(event.tokens?.total);
            return { status: 200, data: { acknowledgedCount: events.length } };
        });
        const observation = createExternalSessionObservationDaemonProjection({
            publishField: async () => {}, watchFile: () => () => {}, watchTopologyDirectory: () => () => {},
        });
        let adopted: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
        let runtime: ReturnType<typeof createNativeUsageDaemonRuntime> | undefined;
        let clock: { mockRestore(): void } | undefined;
        try {
            const native = join(directory, 'sessions');
            await mkdir(native);
            const timestamp = '2026-11-20T10:00:00.000Z';
            for (let index = 0; index < expected.length; index += 64) {
                await Promise.all(expected.slice(index, index + 64).map(async total => {
                    const id = `native-${String(total).padStart(4, '0')}`;
                    const records = [
                        { type: 'session_meta', timestamp, payload: { id } },
                        { type: 'token_usage_record', timestamp, payload: { thread_id: id, response_id: `${id}-paid`,
                            model: 'gpt-5.4', usage: { input_tokens: total, output_tokens: 0, total_tokens: total } } },
                    ];
                    await writeFile(join(native, `rollout-${id}.jsonl`), `${records.map(record => JSON.stringify(record)).join('\n')}\n`);
                }));
            }
            adopted = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
                runtimeOptions: { pluginIds: ['happier.agent.codex'] } });
            runtime = createNativeUsageDaemonRuntime({ authority, storage, observation, token,
                installationId: 'installation', activeServerDir: directory, serverHttpBaseUrl: 'https://native-frontier.test',
                readCredentials: async () => ({ token, encryption: null }), budgetRegistry: new ExecutionBudgetRegistry() });
            const service = runtime.owner.service;
            sourceId = (await service.discover()).find(row => row.agent.pluginId === 'happier.agent.codex')?.sourceId;
            if (!sourceId) throw new Error('Codex source must be discoverable');
            // How far it read is saved every ten minutes, so every look at this clock is ten minutes later.
            let looks = 0;
            clock = vi.spyOn(performance, 'now').mockImplementation(() => 600_000 * ++looks);
            await service.setConsent(sourceId, true);
            await vi.waitFor(async () => {
                expect(published).toHaveLength(expected.length);
                expect((await service.get(sourceId))[0]).toMatchObject({ status: 'ready', pendingCount: 0 });
            }, { timeout: 20_000 });
            expect(pages.length).toBeGreaterThan(1);
            expect(pages.some(page => page.reading && page.cursorBytes > 524_288)).toBe(true);
            expect(pages.every(page => page.bytes <= 524_288 && page.observations > 0)).toBe(true);
            expect(pages.at(-1)?.reading).toBe(false);
            expect(published).toEqual(expected);
        } finally {
            clock?.mockRestore();
            await runtime?.dispose(); await observation.dispose(); await adopted?.dispose();
            profile.mockRestore(); features.mockRestore(); post.mockRestore(); vi.unstubAllEnvs();
            await rm(directory, { recursive: true, force: true });
        }
    }, 30_000);

    it('changes and resets an isolated OpenCode directory through the daemon source owner', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-opencode-root-'));
        vi.stubEnv('CODEX_HOME', directory);
        const admitted = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
            runtimeOptions: { pluginIds: ['happier.agent.opencode', 'happier.agent.codex'] } });
        const observation = createExternalSessionObservationDaemonProjection({ publishField: async () => {} });
        const profile = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: AccountProfileResponseSchema.parse({ id: 'account' }) });
        let runtime: ReturnType<typeof createNativeUsageDaemonRuntime> | undefined;
        try {
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`;
            runtime = createNativeUsageDaemonRuntime({ authority: { serverId: configuration.activeServerId, accountId: 'account', machineId: 'machine' },
                installationId: 'installation', activeServerDir: directory, serverHttpBaseUrl: 'https://native-opencode.test', token,
                storage: await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') }), observation,
                readCredentials: async () => ({ token, encryption: null }), budgetRegistry: new ExecutionBudgetRegistry() });
            const acquireRegistry = vi.spyOn(pluginReloadController, 'tryAcquireRuntimeRegistry');
            let sources: Awaited<ReturnType<typeof runtime.owner.service.discover>>;
            try {
                sources = await runtime.owner.service.discover();
                expect(sources.map(source => source.agent.pluginId)).toEqual(expect.arrayContaining([
                    'happier.agent.opencode', 'happier.agent.codex',
                ]));
                expect(acquireRegistry).toHaveBeenCalledTimes(1);
            } finally {
                acquireRegistry.mockRestore();
            }
            const initial = sources.find(source => source.agent.pluginId === 'happier.agent.opencode');
            if (!initial) throw new Error('OpenCode default must be discoverable');
            const root = join(directory, 'isolated');
            const override = await runtime.owner.service.setRoot(initial.sourceId, root);
            expect(override).toMatchObject({ consent: 'disabled', root: { kind: 'override', path: root } });
            expect(override.sourceId).not.toBe(initial.sourceId);
            const reset = await runtime.owner.service.setRoot(override.sourceId, null);
            expect(reset).toMatchObject({ sourceId: initial.sourceId, consent: 'disabled', root: { kind: 'default', path: null } });
            expect((await runtime.owner.service.get(override.sourceId))[0]).toMatchObject({ consent: 'disabled', pendingCount: 0 });
        } finally {
            await runtime?.dispose(); await observation.dispose(); await admitted.dispose(); profile.mockRestore();
            vi.unstubAllEnvs();
            await rm(directory, { recursive: true, force: true });
        }
    });
    it('reapplies a recovered Claude root without its stale failure and resumes daemon capture', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-claude-retry-'));
        vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', directory);
        const admitted = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
            runtimeOptions: { pluginIds: ['happier.agent.claude'] } });
        const observation = createExternalSessionObservationDaemonProjection({ publishField: async () => {},
            watchFile: () => () => {}, watchTopologyDirectory: () => () => {} });
        const profile = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: AccountProfileResponseSchema.parse({ id: 'account' }) });
        const features = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(FeaturesResponseSchema.parse({ features: {},
            capabilities: { server: { usageAnalytics: { version: 1, eventsIngest: { path: '/v2/usage-events' }, query: { path: '/v2/usage/query' },
                legacy: { usageReportsPath: '/v2/usage-reports', usageQueryPath: '/v1/usage/query' } } } } })));
        const published: unknown[] = [];
        const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
            expect(new URL(url).pathname).toBe(USAGE_NATIVE_EVENT_INGEST_BATCH_PATH);
            const { events } = UsageNativeEventIngestBatchRequestSchema.parse(body);
            published.push(...events);
            return { status: 200, data: { acknowledgedCount: events.length } };
        });
        let runtime: ReturnType<typeof createNativeUsageDaemonRuntime> | undefined;
        try {
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`;
            runtime = createNativeUsageDaemonRuntime({ authority: { serverId: configuration.activeServerId, accountId: 'account', machineId: 'machine' },
                installationId: 'installation', activeServerDir: directory, serverHttpBaseUrl: 'https://native-claude.test', token,
                storage: await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') }), observation,
                readCredentials: async () => ({ token, encryption: null }),
                budgetRegistry: new ExecutionBudgetRegistry() });
            const sources = await runtime.owner.service.discover();
            const initial = sources.find(source => source.agent.pluginId === 'happier.agent.claude');
            if (!initial) throw new Error('Claude default must be discoverable');
            const root = join(directory, 'override');
            const override = await runtime.owner.service.setRoot(initial.sourceId, root);
            await runtime.owner.service.setConsent(override.sourceId, true);
            await runtime.flushPending();
            expect((await runtime.owner.service.get(override.sourceId))[0]).toMatchObject({ status: 'unavailable', errorCode: 'source_unavailable' });
            const native = join(root, 'projects', 'qa-project');
            await mkdir(native, { recursive: true });
            await writeFile(join(native, 'native-session.jsonl'), JSON.stringify({ type: 'assistant', sessionId: 'qa-usage-acct-1030-claude', uuid: 'qa-record-a',
                timestamp: '2026-10-30T10:00:00.000Z', message: { id: 'qa-inference-a', model: 'qa-usage-acct-1030-model-a',
                    usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 3, cache_creation_input_tokens: 2 } } }) + '\n');
            await runtime.owner.service.stop(override.sourceId);
            const reset = await runtime.owner.service.setRoot(override.sourceId, null);
            const reapplied = await runtime.owner.service.setRoot(reset.sourceId, root);
            expect(reapplied).toMatchObject({ sourceId: override.sourceId, consent: 'disabled', status: 'found' });
            expect(reapplied).not.toHaveProperty('errorCode');
            await runtime.owner.service.setConsent(override.sourceId, true);
            await runtime.flushPending();
            expect((await runtime.owner.service.get(override.sourceId))[0]).toMatchObject({ status: 'ready', pendingCount: 0, asOfMs: 1793354400000 });
            expect(published).toMatchObject([{ tokens: { total: 20 } }]);
            const defaultOverride = await runtime.owner.service.setRoot(override.sourceId, directory);
            expect(defaultOverride.root.kind).toBe('override');
            const restored = await runtime.owner.service.setRoot(defaultOverride.sourceId, null);
            expect(restored).toMatchObject({ consent: 'enabled', root: { kind: 'default', path: directory } });
        } finally {
            await runtime?.dispose(); await observation.dispose(); await admitted.dispose();
            profile.mockRestore(); features.mockRestore(); post.mockRestore(); vi.unstubAllEnvs();
            await rm(directory, { recursive: true, force: true });
        }
    });
    it.each(['original', 'copied', 'conflicting'] as const)('attributes only a unique project-qualified Browse claim for a Claude record (%s)', async variant => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-claude-claim-'));
        vi.stubEnv('CLAUDE_CONFIG_DIR', directory);
        const admitted = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
            runtimeOptions: { pluginIds: ['happier.agent.claude'] } });
        const observation = createExternalSessionObservationDaemonProjection({ publishField: async () => {},
            watchFile: () => () => {}, watchTopologyDirectory: () => () => {} });
        const profile = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: AccountProfileResponseSchema.parse({ id: 'account' }) });
        const features = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(FeaturesResponseSchema.parse({ features: {},
            capabilities: { server: { usageAnalytics: { version: 1, eventsIngest: { path: '/v2/usage-events' }, query: { path: '/v2/usage/query' },
                legacy: { usageReportsPath: '/v2/usage-reports', usageQueryPath: '/v1/usage/query' } } } } })));
        const root = join(realpathSync(directory), 'owned-root');
        const projectId = 'owned-project';
        const [linked, outside] = ['owned-native-linked', 'owned-native-outside'];
        const machineId = 'machine';
        const sessionId = 'linked-happier-session';
        const sourceKey = resolveExternalSessionsSourceKey({ kind: 'claudeConfig', configDir: root, projectId });
        const externalIdentityTag = resolveExternalSessionIdentityTag({ machineId, agentId: 'claude', remoteSessionId: linked }, sourceKey);
        const copyProjectId = 'zz-copy';
        const copySourceKey = resolveExternalSessionsSourceKey({ kind: 'claudeConfig', configDir: root, projectId: copyProjectId });
        const copyIdentityTag = resolveExternalSessionIdentityTag({ machineId, agentId: 'claude', remoteSessionId: linked }, copySourceKey);
        const claims = [{ sessionId, externalIdentityTag, tagMatched: false }];
        if (variant === 'conflicting') claims.push({ sessionId: 'other-happier-session', externalIdentityTag: copyIdentityTag, tagMatched: false });
        const published: UsageEventIngestRequest[] = [];
        let lookups = 0;
        const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
            const path = new URL(url).pathname;
            if (path === '/v2/sessions/lookup-by-tags') {
                lookups++;
                const { matchExternalIdentity, tags } = body as Readonly<{ matchExternalIdentity?: boolean; tags: readonly string[] }>;
                const found = claims.filter(claim => matchExternalIdentity === true && tags.includes(claim.externalIdentityTag));
                return { status: 200, data: {
                    sessions: found.map(claim => createSessionRecordFixture({ id: claim.sessionId })),
                    externalIdentities: found,
                } };
            }
            if (path !== USAGE_NATIVE_EVENT_INGEST_BATCH_PATH) throw new Error('Unexpected capture HTTP request');
            const { events } = body as { events: UsageEventIngestRequest[] };
            published.push(...events);
            return { status: 200, data: { acknowledgedCount: events.length } };
        });
        let runtime: ReturnType<typeof createNativeUsageDaemonRuntime> | undefined;
        try {
            for (const [project, nativeSessionId, total] of [[projectId, linked, 12], [projectId, outside, 27], ['other-project', linked, 8]] as const) {
                const directory = join(root, 'projects', project);
                await mkdir(directory, { recursive: true });
                await writeFile(join(directory, `${nativeSessionId}.jsonl`), JSON.stringify({
                    type: 'assistant', sessionId: nativeSessionId, uuid: `${project}-${nativeSessionId}-record`,
                    timestamp: '2026-12-11T09:00:00.000Z', message: { id: `${project}-${nativeSessionId}-inference`, model: 'claude-sonnet-4-20250514',
                        usage: { input_tokens: total - 2, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } },
                }) + '\n');
            }
            if (variant !== 'original') {
                const copy = join(root, 'projects', copyProjectId);
                await mkdir(copy, { recursive: true });
                const file = `${linked}.jsonl`;
                await writeFile(join(copy, file), await readFile(join(root, 'projects', projectId, file)));
            }
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`;
            runtime = createNativeUsageDaemonRuntime({ authority: { serverId: configuration.activeServerId, accountId: 'account', machineId },
                installationId: 'installation', activeServerDir: directory, serverHttpBaseUrl: 'https://native-claude-claim.test', token,
                storage: await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') }), observation,
                readCredentials: async () => ({ token, encryption: null }), budgetRegistry: new ExecutionBudgetRegistry(),
                waitForExternalSessionIdentityBackfill: async () => [] });
            const service = runtime.owner.service;
            const initial = (await service.discover()).find(source => source.agent.pluginId === 'happier.agent.claude');
            if (!initial) throw new Error('Claude default must be discoverable');
            const selected = await service.setRoot(initial.sourceId, root);
            await service.setConsent(selected.sourceId, true);
            await vi.waitFor(async () => {
                expect(published).toHaveLength(3);
                expect((await service.get(selected.sourceId))[0]).toMatchObject({ status: 'ready', pendingCount: 0 });
            });
            expect(published.find(event => event.tokens.total === 12)?.nativeSessionLink)
                .toEqual(variant === 'conflicting' ? undefined : { sessionId, externalIdentityTag });
            expect(published.find(event => event.tokens.total === 27)?.nativeSessionLink).toBeUndefined();
            expect(published.find(event => event.tokens.total === 8)?.nativeSessionLink).toBeUndefined();
            expect(lookups).toBe(1);
        } finally {
            await runtime?.dispose(); await observation.dispose(); await admitted.dispose();
            profile.mockRestore(); features.mockRestore(); post.mockRestore(); vi.unstubAllEnvs();
            await rm(directory, { recursive: true, force: true });
        }
    });
    it.each(['account', 'other-account'])('captures Project material for %s once and publishes with the Machine bearer', async capturedAccount => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-project-credentials-'));
        const observation = createExternalSessionObservationDaemonProjection({ publishField: async () => {} });
        const tokenFor = (accountId: string, revision: number) => `header.${Buffer.from(JSON.stringify({ sub: accountId, revision })).toString('base64url')}.signature`;
        const token = tokenFor('account', 1);
        const authority = { serverId: configuration.activeServerId, accountId: 'account', machineId: 'machine' };
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
        const custodyKey = storage.deriveOpaqueIdentity({ purpose: 'usage_accounting_identity',
            value: JSON.stringify(['capture', authority.serverId, authority.accountId, authority.machineId]) });
        const store = createNativeUsageCaptureStore({ path: join(directory, 'usage', `${custodyKey}.sealed`), authority, storage });
        const descriptor = { agent: { pluginId: 'fixture.unavailable', localId: 'agent' },
            source: { kind: 'fixture' }, sourceKey: 'fixture-root', root: directory, supported: false };
        const sourceId = deriveNativeUsageAccountingIdentity({ authority, storage, ...descriptor }).sourceRootKey;
        await store.seed({ v: 1, authority, sources: [{ ...descriptor, sourceId, consented: true, pending: [{
            nativeSessionId: 'native', observedAt: 10, project: { rootPath: '/private/native' },
            observation: { provider: 'fixture', source: 'native', scope: 'turn_delta', key: 'paid', modelId: 'model',
                tokens: { input: 2, output: 3, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 5 },
                cost: null, contextUsedTokens: null, contextWindowTokens: null },
        }] }] });
        const projectRows: unknown[] = [];
        const projectHttp = createProjectAccountRowsHttpBoundary(projectRows);
        const bearers: string[] = [];
        const credentials = { token: tokenFor(capturedAccount, 2),
            encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(8) } };
        const readCurrentness = createAccountEncryptionCurrentnessRequestFixture(credentials);
        const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/encryption/currentness') return await readCurrentness();
            expect(path).toBe('/v1/account/encryption');
            return { status: 200, data: { mode: 'e2ee', updatedAt: 0 } };
        });
        const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
            const bearer = String(config?.headers?.Authorization);
            const path = new URL(String(url)).pathname;
            if (path === USAGE_NATIVE_EVENT_INGEST_BATCH_PATH) {
                const { events } = UsageNativeEventIngestBatchRequestSchema.parse(body);
                expect(bearer).toBe(`Bearer ${token}`);
                if (events.length) bearers.push(bearer);
                return { status: 200, data: { acknowledgedCount: events.length } };
            }
            bearers.push(bearer);
            return await projectHttp(String(url), body);
        });
        const features = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(FeaturesResponseSchema.parse({ features: {},
            capabilities: { server: { usageAnalytics: { version: 1, eventsIngest: { path: '/v2/usage-events' },
                query: { path: '/v2/usage/query' }, legacy: { usageReportsPath: '/v2/usage-reports', usageQueryPath: '/v1/usage/query' } } } } })));
        const readCredentials = vi.fn(async () => credentials);
        const runtime = createNativeUsageDaemonRuntime({ authority, installationId: 'installation', activeServerDir: directory,
            serverHttpBaseUrl: 'https://native-project.test', token, storage, observation, readCredentials,
            budgetRegistry: new ExecutionBudgetRegistry() });
        try {
            await runtime.flushPending();
            expect(readCredentials).toHaveBeenCalledOnce();
            const sameAccount = capturedAccount === authority.accountId;
            expect((await runtime.owner.service.get(sourceId))[0].pendingCount).toBe(sameAccount ? 0 : 1);
            expect(projectRows).toHaveLength(sameAccount ? 1 : 0);
            if (sameAccount) {
                expect(projectRows[0]).toMatchObject({ content: { t: 'encrypted' } });
                expect(bearers.length).toBeGreaterThan(0);
                expect(new Set(bearers)).toEqual(new Set([`Bearer ${token}`]));
            } else expect(bearers).toEqual([]);
        } finally {
            await runtime.dispose(); await observation.dispose(); get.mockRestore(); post.mockRestore(); features.mockRestore();
            withdrawActiveProjectAccountRowsSnapshot(); await rm(directory, { recursive: true, force: true });
        }
    });
    it('retains unchanged source watches and rebinds a retired plugin occurrence', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-reload-'));
        const agentDir = join(directory, 'pi');
        const sessionDir = join(agentDir, 'sessions', '--project--');
        const sessionFile = join(sessionDir, 'session.jsonl');
        await mkdir(sessionDir, { recursive: true });
        await writeFile(sessionFile, JSON.stringify({ type: 'session', version: 3, id: 'native-session',
            timestamp: '2026-01-01T00:00:00.000Z' }) + '\n');
        const runtimeOptions = { contributes: createResolvedContributionRegistry(resolveBuiltInContributions({
            agentIdentity: { pluginId: 'happier.agent.pi', localId: 'pi' },
        })), pluginIds: ['happier.agent.pi'] };
        const admitted = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions });
        let replacement: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
        const watches: { file: string; onChange(file: string): void; stopped: boolean }[] = [];
        const observation = createExternalSessionObservationDaemonProjection({
            publishField: async () => { throw new Error('Native accounting cannot fabricate Sessions'); },
            // OS watchers are the boundary; real occurrence-bound demand owns their lifetime.
            watchFile: (file, onChange) => {
                const watch = { file, onChange, stopped: false };
                watches.push(watch);
                return () => { watch.stopped = true; };
            },
            watchTopologyDirectory: () => () => {},
        });
        resetActiveAccountSettingsSnapshotForTests();
        setActiveAccountSettingsSnapshot({ source: 'network', scopeKey: 'native-reload-account', settingsVersion: 1,
            loadedAtMs: 1, rawSettings: { piAgentDir: agentDir },
            settings: accountSettingsParse({ piAgentDir: agentDir }), settingsSecretsReadKeys: [] });
        const profileRead = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
            if (new URL(url).pathname !== '/v1/account/profile') throw new Error('Unexpected native discovery HTTP read');
            return { status: 200, data: AccountProfileResponseSchema.parse({ id: 'account' }) };
        });
        let ingestAvailable = false;
        const featuresRead = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
            Response.json(FeaturesResponseSchema.parse({ features: {}, capabilities: { server: { usageAnalytics: {
                version: 1, eventsIngest: { path: '/v2/usage-events' }, query: { path: '/v2/usage/query' },
                legacy: { usageReportsPath: '/v2/usage-reports', usageQueryPath: '/v1/usage/query' },
            } } } })));
        const credentialFile = join(directory, 'bearer');
        // The filesystem and HTTP are genuine boundaries; capture and plugin logic remain real.
        const readCredentials = vi.fn(async () => ({ token: await readFile(credentialFile, 'utf8'), encryption: null }));
        const publishedBearers: string[] = [];
        const ingest = vi.spyOn(axios, 'post').mockImplementation(async (url, _body, config) => {
            const path = new URL(String(url)).pathname;
            if (path !== '/v2/usage-events' && path !== USAGE_NATIVE_EVENT_INGEST_BATCH_PATH) {
                throw new Error('Unexpected native ingest HTTP write');
            }
            if (!ingestAvailable || path === USAGE_NATIVE_EVENT_INGEST_BATCH_PATH) throw new axios.AxiosError('Native ingest unavailable', undefined, undefined, undefined,
                { status: 404, statusText: 'Not Found', data: {}, headers: {}, config: { headers: new axios.AxiosHeaders() } });
            publishedBearers.push(String(config?.headers?.Authorization));
            if (publishedBearers.length === 1) await writeFile(credentialFile,
                `header.${Buffer.from(JSON.stringify({ sub: 'replacement-account' })).toString('base64url')}.signature`);
            return { status: 200, data: { ok: true } };
        });
        let settledWakes = 0;
        let runtime: ReturnType<typeof createNativeUsageDaemonRuntime> | undefined;
        const acquireRegistry = vi.spyOn(pluginReloadController, 'tryAcquireRuntimeRegistry');
        try {
            const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`;
            await writeFile(credentialFile, token);
            runtime = createNativeUsageDaemonRuntime({
                authority: { serverId: configuration.activeServerId, accountId: 'account', machineId: 'machine' },
                installationId: 'installation', activeServerDir: directory, serverHttpBaseUrl: 'https://native-reload.test',
                token, storage, observation, readCredentials, invalidateSources: () => { settledWakes += 1; },
                budgetRegistry: new ExecutionBudgetRegistry(),
            });
            const sources = await runtime.owner.service.discover();
            expect(readCredentials).toHaveBeenCalledOnce();
            readCredentials.mockClear();
            const selected = sources.find(source => source.agent.pluginId === 'happier.agent.pi');
            if (!selected) throw new Error('Admitted Pi source was not discovered');
            await runtime.owner.service.setConsent(selected.sourceId, true);
            await runtime.flushPending();
            expect(watches.map(watch => watch.file)).toEqual([sessionFile]);
            for (let index = 0; index < 3; index++) await runtime.owner.service.discover();
            await runtime.flushPending();
            expect(watches).toHaveLength(1);
            expect(watches[0].stopped).toBe(false);

            const incumbent = admitted.registry.agentRuntimesByAgentId.get('pi');
            if (!incumbent) throw new Error('Admitted Pi runtime was not activated');
            const appendInference = async (id: string, timestamp: number) => await appendFile(sessionFile,
                JSON.stringify({ type: 'message', id, parentId: null, timestamp: new Date(timestamp).toISOString(),
                    message: { role: 'assistant', model: 'model', timestamp,
                        usage: { input: 10, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 12 }, content: [] } }) + '\n');
            // Reload must reconcile the unwatched interval without depending on a later OS event.
            await appendInference('during-reload', 1767225601000);
            await admitted.lease.release();
            replacement = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions });
            expect(incumbent.retirementSignal.aborted).toBe(true);
            expect(replacement.registry.agentRuntimesByAgentId.get('pi')?.occurrenceId).not.toBe(incumbent.occurrenceId);
            await vi.waitFor(() => expect(watches).toHaveLength(2));
            expect(watches[0].stopped).toBe(true);
            expect(watches[1]).toMatchObject({ file: sessionFile, stopped: false });
            await vi.waitFor(async () => expect(await runtime!.owner.service.get(selected.sourceId)).toEqual([
                expect.objectContaining({ consent: 'enabled', pendingCount: 1, asOfMs: 1767225601000 }),
            ]), { timeout: 15_000 });
            await runtime.flushPending();
            const sessionsRoot = join(agentDir, 'sessions');
            const canonicalSessionsRoot = realpathSync(sessionsRoot);
            vi.mocked(realpathSync).mockClear();
            await appendInference('after-reload', 1767225602000);
            const leasesBeforeFileChange = acquireRegistry.mock.calls.length;
            watches[1].onChange(sessionFile);
            await vi.waitFor(async () => expect(await runtime!.owner.service.get(selected.sourceId)).toEqual([
                expect.objectContaining({ consent: 'enabled', pendingCount: 2, asOfMs: 1767225602000 }),
            ]), { timeout: 15_000 });
            await runtime.flushPending();
            expect(acquireRegistry.mock.calls.length - leasesBeforeFileChange).toBe(0);
            // The Pi read canonicalizes its session root once. A second lookup would
            // mean the daemon also asked Pi to resolve the already-admitted source.
            expect(vi.mocked(realpathSync).mock.calls.filter(([path]) =>
                path === canonicalSessionsRoot || path === sessionsRoot)).toHaveLength(1);
            ingestAvailable = true;
            readCredentials.mockClear();
            const wakesBefore = settledWakes;
            await runtime.flushPending();
            expect(await runtime.owner.service.get(selected.sourceId)).toEqual([
                expect.objectContaining({ consent: 'enabled', pendingCount: 0 }),
            ]);
            expect(publishedBearers).toEqual([`Bearer ${token}`, `Bearer ${token}`]);
            expect(readCredentials).not.toHaveBeenCalled();
            expect(settledWakes).toBe(wakesBefore + 1);
            // The Machine lifetime keeps its captured bearer; server admission owns revocation.
            await runtime.flushPending();
            expect(readCredentials).not.toHaveBeenCalled();
            expect(publishedBearers).toHaveLength(2);
        } finally {
            await runtime?.dispose(); await observation.dispose(); await replacement?.dispose(); await admitted.dispose();
            profileRead.mockRestore(); featuresRead.mockRestore(); ingest.mockRestore(); acquireRegistry.mockRestore();
            resetActiveAccountSettingsSnapshotForTests(); await rm(directory, { recursive: true, force: true });
        }
    });
    it('retains declared Settings wakes after restoring consent without explicit discovery', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-settings-'));
        await mkdir(join(directory, 'pi', 'sessions'), { recursive: true });
        const pluginIds = ['happier.agent.pi', 'happier.agent.codex'];
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`;
        const credentials = { token, encryption: null };
        const accountSettingsRecordAdapter = createAccountPluginSettingsRecordStorage({
            readCredentials: async () => credentials,
            isCurrentAccount: () => true,
            resolveBaseUrl: () => 'https://server.test',
            http: {
                get: vi.fn(async (url: string) => ({ status: 200, data: url.endsWith('/encryption')
                    ? { mode: 'plain', updatedAt: 1 } : { status: 'absent' } })),
                post: vi.fn(),
            },
        });
        const admitted = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
            runtimeOptions: { contributes: createResolvedContributionRegistry(resolveBuiltInContributions({ pluginIds })), pluginIds,
                accountSettingsRecordAdapter } });
        const observation = createExternalSessionObservationDaemonProjection({
            publishField: async () => { throw new Error('Native accounting cannot fabricate Sessions'); },
            watchFile: () => () => {},
            watchTopologyDirectory: () => () => {},
        });
        let runtime: ReturnType<typeof createNativeUsageDaemonRuntime> | undefined;
        resetActiveAccountSettingsSnapshotForTests();
        const rawSettings = { piAgentDir: join(directory, 'pi') };
        const base = { source: 'network' as const, scopeKey: 'native-settings-account', settingsVersion: 1,
            loadedAtMs: 1, settings: accountSettingsParse(rawSettings), rawSettings, settingsSecretsReadKeys: [] };
        setActiveAccountSettingsSnapshot(base);
        // HTTP is the external boundary; discovery still reads the real Account projection.
        const release = Promise.withResolvers<void>();
        let holdProfile = false;
        const profileRead = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
            if (new URL(url).pathname !== '/v1/account/profile') throw new Error('Unexpected native discovery HTTP read');
            if (holdProfile) await release.promise;
            return { status: 200, data: AccountProfileResponseSchema.parse({ id: 'account' }) };
        });
        try {
            const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
            const readCredentials = vi.fn(async () => credentials);
            const create = () => createNativeUsageDaemonRuntime({
                authority: { serverId: configuration.activeServerId, accountId: 'account', machineId: 'machine' },
                installationId: 'installation', activeServerDir: directory, serverHttpBaseUrl: 'https://server.test',
                token, storage, observation, readCredentials,
                budgetRegistry: new ExecutionBudgetRegistry(),
            });
            runtime = create();
            const sources = await runtime.owner.service.discover();
            const selected = sources.find(source => source.agent.pluginId === 'happier.agent.pi');
            if (!selected) throw new Error('Admitted Pi source was not discovered');
            await runtime.owner.service.setConsent(selected.sourceId, true);
            await runtime.dispose();
            runtime = create();
            await vi.waitFor(async () => expect((await runtime!.owner.service.get(selected.sourceId))[0]).toMatchObject({
                consent: 'enabled', status: expect.not.stringMatching(/^reading$/u),
            }));
            await new Promise<void>(resolve => setImmediate(resolve));
            const reads = readCredentials.mock.calls.length;
            for (let index = 0; index < 25; index++) setActiveAccountSettingsSnapshot({ ...base,
                settingsVersion: index + 2, settings: accountSettingsParse({ ...base.settings, analyticsOptOut: index % 2 === 0 }) });
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(readCredentials).toHaveBeenCalledTimes(reads);
            const readsBeforeWake = profileRead.mock.calls.length;
            holdProfile = true;
            for (let index = 0; index < 6; index++) {
                const replacement = { piAgentDir: join(directory, 'replacement-pi-' + index) };
                setActiveAccountSettingsSnapshot({ ...base, settingsVersion: 27 + index,
                    settings: accountSettingsParse(replacement), rawSettings: replacement });
                if (index === 0) await vi.waitFor(() => expect(profileRead.mock.calls.length).toBeGreaterThan(readsBeforeWake));
                await new Promise<void>(resolve => setImmediate(resolve));
            }
            const whileHeld = profileRead.mock.calls.length - readsBeforeWake;
            holdProfile = false;
            release.resolve();
            await vi.waitFor(async () => expect((await runtime!.owner.service.get()).some(source =>
                source.externalSessionSource?.agentDir === join(directory, 'replacement-pi-5'))).toBe(true));
            expect(whileHeld).toBe(1);
            expect(profileRead.mock.calls.length - readsBeforeWake).toBe(2);
            expect(readCredentials).toHaveBeenCalledTimes(reads);
        } finally {
            release.resolve();
            await runtime?.dispose(); await observation.dispose(); await admitted.dispose();
            profileRead.mockRestore();
            resetActiveAccountSettingsSnapshotForTests(); await rm(directory, { recursive: true, force: true });
        }
    });
    it('rediscovers an empty custody scope on plugin reload after the first requested discovery fails', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-first-discovery-'));
        await mkdir(join(directory, 'sessions'));
        vi.stubEnv('CODEX_HOME', directory);
        const runtimeOptions = { pluginIds: ['happier.agent.codex'] };
        const admitted = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions });
        const observation = createExternalSessionObservationDaemonProjection({ publishField: async () => {} });
        const profile = vi.spyOn(axios, 'get').mockResolvedValueOnce({ status: 503, data: { error: 'unavailable' } })
            .mockResolvedValue({ status: 200, data: AccountProfileResponseSchema.parse({ id: 'account' }) });
        let replacement: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
        let runtime: ReturnType<typeof createNativeUsageDaemonRuntime> | undefined;
        try {
            const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
            runtime = createNativeUsageDaemonRuntime({
                authority: { serverId: configuration.activeServerId, accountId: 'account', machineId: 'machine' },
                installationId: 'installation', activeServerDir: directory, serverHttpBaseUrl: 'https://server.test',
                token: 'token', storage, observation, budgetRegistry: new ExecutionBudgetRegistry(), readCredentials: async () => null,
            });
            await expect(runtime.owner.service.discover()).rejects.toMatchObject({ response: { status: 503 } });
            expect(await runtime.owner.service.get()).toEqual([]);

            await admitted.lease.release();
            replacement = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions });
            await vi.waitFor(async () => expect(await runtime!.owner.service.get()).toContainEqual(expect.objectContaining({
                agent: { pluginId: 'happier.agent.codex', localId: 'codex' }, consent: 'disabled',
            })));
        } finally {
            await runtime?.dispose();
            await observation.dispose();
            await replacement?.dispose();
            await admitted.dispose();
            profile.mockRestore();
            vi.unstubAllEnvs();
            await rm(directory, { recursive: true, force: true });
        }
    });

    it('cancels an active profile read when the Source discovery caller leaves', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-discovery-cancel-'));
        const admitted = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
            runtimeOptions: { pluginIds: ['happier.agent.codex'] } });
        const observation = createExternalSessionObservationDaemonProjection({ publishField: async () => {} });
        const profileStarted = Promise.withResolvers<AbortSignal | undefined>();
        const finishProfile = Promise.withResolvers<void>();
        // Axios is the external boundary. Keep the profile held until the same signal
        // observed by the HTTP request aborts, or until fixture cleanup releases it.
        const profile = vi.spyOn(axios, 'get').mockImplementation(async (_url, options) => {
            const signal = options?.signal as AbortSignal | undefined;
            profileStarted.resolve(signal);
            const cancelled = Promise.withResolvers<never>();
            const abort = () => cancelled.reject(new axios.CanceledError());
            signal?.addEventListener('abort', abort, { once: true });
            try {
                await Promise.race([finishProfile.promise, cancelled.promise]);
                return { status: 200, data: AccountProfileResponseSchema.parse({ id: 'account' }) };
            } finally { signal?.removeEventListener('abort', abort); }
        });
        let runtime: ReturnType<typeof createNativeUsageDaemonRuntime> | undefined;
        let result: Promise<unknown> | undefined;
        try {
            const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
            runtime = createNativeUsageDaemonRuntime({
                authority: { serverId: configuration.activeServerId, accountId: 'account', machineId: 'machine' },
                installationId: 'installation', activeServerDir: directory, serverHttpBaseUrl: 'https://server.test',
                token: 'token', storage, observation, budgetRegistry: new ExecutionBudgetRegistry(), readCredentials: async () => null,
            });
            const caller = new AbortController();
            result = runtime.owner.service.discover(caller.signal).catch((error: unknown) => error);
            const upstreamSignal = await profileStarted.promise;
            caller.abort();
            expect(upstreamSignal?.aborted).toBe(true);
            expect(await result).toMatchObject({ message: 'usage_source_cancelled' });
            expect(await runtime.owner.service.get()).toEqual([]);
        } finally {
            finishProfile.resolve();
            await result;
            await runtime?.dispose();
            await observation.dispose();
            await admitted.dispose();
            profile.mockRestore();
            await rm(directory, { recursive: true, force: true });
        }
    });

    it('starts and reconnects an empty custody scope without discovering or opening native sources', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-daemon-'));
        const observation = createExternalSessionObservationDaemonProjection({
            publishField: async () => { throw new Error('No native Session may be fabricated'); },
            // OS observation boundary: empty, unrequested startup must never acquire a watch.
            watchFile: () => { throw new Error('No native watch may start without consent'); },
        });
        try {
            const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
            const runtime = createNativeUsageDaemonRuntime({
                authority: { serverId: configuration.activeServerId, accountId: 'account', machineId: 'machine' },
                installationId: 'installation', activeServerDir: directory, serverHttpBaseUrl: 'https://server.test',
                token: 'token', storage, observation,
                budgetRegistry: new ExecutionBudgetRegistry(),
                // Missing private material does not admit an unrequested native inventory.
                readCredentials: async () => null,
            });
            try {
                expect(await runtime.owner.service.get()).toEqual([]);
                await runtime.flushPending();
                expect(await runtime.owner.service.get()).toEqual([]);
            } finally { await runtime.dispose(); }
        } finally {
            await observation.dispose();
            await rm(directory, { recursive: true, force: true });
        }
    });
    it('restores consented custody truthfully when its current plugin runtime is unavailable', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-unavailable-'));
        const observation = createExternalSessionObservationDaemonProjection({
            publishField: async () => { throw new Error('No native Session may be fabricated'); },
            watchFile: () => { throw new Error('Unavailable sources cannot acquire a watch'); },
        });
        try {
            const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
            const authority = { serverId: configuration.activeServerId, accountId: 'account', machineId: 'machine' };
            const custodyKey = storage.deriveOpaqueIdentity({ purpose: 'usage_accounting_identity',
                value: JSON.stringify(['capture', authority.serverId, authority.accountId, authority.machineId]) });
            const descriptor = { agent: { pluginId: 'fixture.unavailable', localId: 'agent' },
                source: { kind: 'fixture' }, sourceKey: 'fixture-root', root: directory, supported: true };
            const sourceId = deriveNativeUsageAccountingIdentity({ authority, storage, ...descriptor }).sourceRootKey;
            const store = createNativeUsageCaptureStore({ path: join(directory, 'usage', `${custodyKey}.sealed`), authority, storage });
            await store.seed({ v: 1, authority, sources: [{ ...descriptor, sourceId, consented: true, pending: [] }] });
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`;
            const settledSources: Promise<unknown>[] = [];
            resetActiveAccountSettingsSnapshotForTests();
            const settings = { source: 'network' as const, scopeKey: 'native-account', settingsVersion: 1,
                loadedAtMs: 1, settings: accountSettingsParse({}), settingsSecretsReadKeys: [] };
            setActiveAccountSettingsSnapshot(settings);
            const readCredentials = vi.fn(async () => ({ token, encryption: null }));
            const runtime = createNativeUsageDaemonRuntime({
                authority, installationId: 'installation', activeServerDir: directory, serverHttpBaseUrl: 'https://server.test',
                token, storage, observation,
                budgetRegistry: new ExecutionBudgetRegistry(),
                readCredentials,
                invalidateSources: () => { settledSources.push(runtime.owner.service.get(sourceId)); },
            });
            try {
                await runtime.flushPending();
                expect(await runtime.owner.service.get(sourceId)).toEqual([expect.objectContaining({
                    consent: 'enabled', status: 'unavailable', errorCode: 'source_unavailable', pendingCount: 0,
                })]);
                expect(await Promise.all(settledSources)).toContainEqual([expect.objectContaining({
                    status: 'unavailable', errorCode: 'source_unavailable', pendingCount: 0,
                })]);
                const reads = readCredentials.mock.calls.length;
                for (let index = 0; index < 25; index++) setActiveAccountSettingsSnapshot({ ...settings,
                    settingsVersion: index + 2, settings: accountSettingsParse({ analyticsOptOut: index % 2 === 0 }) });
                await new Promise<void>(resolve => setImmediate(resolve));
                expect(readCredentials).toHaveBeenCalledTimes(reads);
                setActiveAccountSettingsSnapshot({ ...settings, settingsVersion: 27, source: 'cache' });
                await new Promise<void>(resolve => setImmediate(resolve));
                expect(readCredentials).toHaveBeenCalledTimes(reads);
            } finally { await runtime.dispose(); resetActiveAccountSettingsSnapshotForTests(); }
        } finally {
            await observation.dispose();
            await rm(directory, { recursive: true, force: true });
        }
    });
});
