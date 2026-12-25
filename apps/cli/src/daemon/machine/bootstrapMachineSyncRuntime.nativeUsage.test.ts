import axios from 'axios';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { FeaturesResponseSchema, SessionLookupByTagsRequestV2Schema } from '@happier-dev/protocol';
import { resolveExternalSessionsSourceKey } from '@happier-dev/protocol/sessions/external/sourceCatalog';
import {
    USAGE_NATIVE_EVENT_INGEST_BATCH_PATH, UsageEventIngestRequestSchema, UsageNativeEventIngestBatchRequestSchema,
    type UsageEventIngestRequest,
} from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { registerMachineExternalSessionsRpcHandlers } from '@/api/machine/rpcHandlers.externalSessions';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveExternalSessionIdentityTag } from '@/api/session/external/linking/externalSessionTagLookupCandidates';
import { configuration } from '@/configuration';
import { readOrCreateDeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import { ExecutionBudgetRegistry } from '@/daemon/executionBudget/ExecutionBudgetRegistry';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createCliRegistryHostV1 } from '@/registries/createCliRegistryHost';
import { createApiMachineTransportFixture } from '@/testkit/apiMachineTransport';
import { createDeferred } from '@/testkit/async/deferred';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { deriveNativeUsageAccountingIdentity } from '@/usage/collector/nativeUsageAccountingIdentity';
import { createDaemonServerWorkBudget, createDaemonServerWorkScheduler } from '@/daemon/serverWork';
import { createNativeUsageCaptureStoreFixture } from '@/usage/collector/nativeUsageCaptureStore.testkit';
import { withConfiguredDaemonTestHome } from '../testkit/fakeDaemonLifecycle.testkit';
import {
    bootstrapMachineSyncRuntime, retireMachineSyncRuntimeAttempt, type BootstrapMachineSyncRuntimeParams,
} from './bootstrapMachineSyncRuntime';

it.each(['unchanged source', 'held row'] as const)('wakes native Usage on legacy Session backfill after restart with a %s', async fixture => {
    await withConfiguredDaemonTestHome({ prefix: 'native-usage-restart-' }, async ({ homeDir }) => {
        const authority = { serverId: configuration.activeServerId, accountId: 'owner', machineId: 'machine' };
        const token = 'e30.eyJzdWIiOiJvd25lciJ9.signature';
        const credentials = { token, encryption: null } as const;
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(homeDir, 'device.key') });
        const custodyKey = storage.deriveOpaqueIdentity({ purpose: 'usage_accounting_identity',
            value: JSON.stringify(['capture', authority.serverId, authority.accountId, authority.machineId]) });
        const store = createNativeUsageCaptureStoreFixture({ authority, storage, path: join(homeDir, 'usage', `${custodyKey}.sealed`) });
        const codexHome = join(homeDir, 'codex');
        await mkdir(join(codexHome, 'sessions'), { recursive: true });
        const source = { kind: 'codexHome', home: 'user', homePath: codexHome } as const;
        const descriptor = { agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
            source, sourceKey: resolveExternalSessionsSourceKey(source), root: codexHome, supported: true };
        const sourceId = deriveNativeUsageAccountingIdentity({ authority, storage, ...descriptor }).sourceRootKey;
        // Restart restores the previous daemon's durable checkpoint, including any numeric observations still held for linking.
        const held = fixture === 'held row';
        await store.seed({ v: 1, authority, sources: [{ ...descriptor, sourceId, consented: true,
            pending: held ? [{ nativeSessionId: 'native', observedAt: 100,
                observation: { provider: 'codex', source: 'native', scope: 'turn_delta', key: 'paid', modelId: 'model',
                    tokens: { input: 2, output: 3, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 5 },
                    cost: null, contextUsedTokens: null, contextWindowTokens: null } }] : [],
        }] });
        const requests: Array<{ count: number; coverageOnly: boolean }> = [];
        const linkedSession = 'c111111111111111111111111';
        const externalIdentityTag = resolveExternalSessionIdentityTag({
            machineId: authority.machineId, agentId: 'codex', remoteSessionId: 'native',
        }, descriptor.sourceKey);
        const accepted: Array<{ link: UsageEventIngestRequest['nativeSessionLink']; total: number | null | undefined }> = [];
        const migrationStarted = createDeferred<void>();
        const releaseMigration = createDeferred<void>();
        let backfillComplete = false;
        const get = vi.spyOn(axios, 'get').mockResolvedValue({ status: 404, data: {} });
        const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v2/sessions/lookup-by-tags') {
                const { tags, matchExternalIdentity } = SessionLookupByTagsRequestV2Schema.parse(body);
                const matched = matchExternalIdentity && tags.includes(externalIdentityTag);
                return { status: 200, data: {
                    sessions: matched ? [createSessionRecordFixture({ id: linkedSession })] : [],
                    externalIdentities: matched ? [{ sessionId: linkedSession, externalIdentityTag, tagMatched: false }] : [],
                } };
            }
            if (path === '/v2/usage-events') {
                const event = UsageEventIngestRequestSchema.parse(body);
                requests.push({ count: 1, coverageOnly: false });
                accepted.push({ link: event.nativeSessionLink, total: event.tokens?.total });
                return { status: 200, data: { ok: true } };
            }
            if (path !== USAGE_NATIVE_EVENT_INGEST_BATCH_PATH) return { status: 404, data: {} };
            const { events, sourceCoverage } = UsageNativeEventIngestBatchRequestSchema.parse(body);
            requests.push({ count: events.length, coverageOnly: events.length === 0 && Boolean(sourceCoverage) });
            for (const row of events) {
                const event = UsageEventIngestRequestSchema.parse(row);
                accepted.push({ link: event.nativeSessionLink, total: event.tokens?.total });
            }
            return { status: 200, data: { acknowledgedCount: events.length } };
        });
        const features = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(FeaturesResponseSchema.parse({
            features: {}, capabilities: { server: { usageAnalytics: { version: 1, eventsIngest: { path: '/v2/usage-events' },
                query: { path: '/v2/usage/query' }, legacy: { usageReportsPath: '/v2/usage-reports', usageQueryPath: '/v1/usage/query' } } } },
        })));
        const budgetRegistry = new ExecutionBudgetRegistry();
        const usageWork = budgetRegistry.getLiveWorkProducer();
        let passes = 0;
        const unsubscribe = usageWork.subscribe(async () => { if (!(await usageWork.read()).items.length) passes++; });
        let finishOnline: (() => void) | undefined;
        let connect: (() => void | Promise<void>) | undefined;
        let registration: ReturnType<typeof registerMachineExternalSessionsRpcHandlers> | undefined;
        const rpc = new RpcHandlerManager({ scopePrefix: authority.machineId, localMachineId: authority.machineId, encryptionMode: 'plain' });
        type MachineClient = NonNullable<Awaited<ReturnType<BootstrapMachineSyncRuntimeParams['createConnectedApiMachine']>>>;
        const transport = {
            ...createApiMachineTransportFixture(),
            onConnectionStateChange: (listener: Parameters<MachineClient['onConnectionStateChange']>[0]) => {
                const state = { attempt: 0, nextRetryAt: null, lastConnectedAt: null, lastDisconnectedAt: null, lastErrorMessage: null } as const;
                listener({ ...state, phase: 'offline', reason: 'server_unreachable' });
                finishOnline = () => listener({ ...state, phase: 'online', reason: 'initial_connect' });
                return () => {};
            },
            connect: (options: { onConnect?: typeof connect }) => { connect = options.onConnect; },
            setRPCHandlers: () => {
                registration = registerMachineExternalSessionsRpcHandlers({ rpcHandlerManager: rpc,
                    nativeUsage: { authority, installationId: 'installation', activeServerDir: homeDir, storage, token,
                        serverHttpBaseUrl: resolveServerHttpBaseUrl(), readCredentials: async () => credentials, budgetRegistry,
                        waitForExternalSessionIdentityBackfill: async () => backfillComplete ? [] : null },
                });
                return { requestNativeUsagePublication: registration.requestNativeUsagePublication,
                    connectivityResources: registration.connectivityResource ? [registration.connectivityResource] : [] };
            },
            registerLiveStreamRelayRoutes: () => {}, updateDaemonState: async () => 'published' as const,
            updateMachineMetadata: async () => 'published' as const, emitExternalSessionTranscriptUpdate: () => {},
            sendMachineTransferEnvelope: () => {}, sendMachineLiveStreamRelayEnvelope: () => {},
            listPendingRequesterSessionBootstraps: async () => [], listWaitingGuestStarts: async () => [],
            getPeerMediationMachineRpcHandlerManager: () => rpc,
        };
        let runtime: Awaited<ReturnType<typeof bootstrapMachineSyncRuntime>> | undefined;
        try {
            const admitted = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
                runtimeOptions: { pluginIds: ['happier.agent.codex'] } });
            onTestFinished(() => admitted.dispose());
            runtime = await bootstrapMachineSyncRuntime({ cliVersion: 'test', machineId: authority.machineId, credentials,
                machine: { id: authority.machineId, encryptionMode: 'plain', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 },
                preferredHost: 'host', happyHomeDir: homeDir, happyLibDir: homeDir,
                filesystemAccessPolicy: { kind: 'osUser' }, takeoverRequested: false, isShuttingDown: () => false,
                createConnectedApiMachine: () => transport as unknown as MachineClient,
                attachTransferRuntimeStatePublisher: async () => {}, startAutomationWorkerForMachine: () => null,
                startMemoryWorkerForMachine: async () => null, startVoiceInferenceWorkerForMachine: async () => null,
                spawnSessionForInternalResume: async () => ({ type: 'success', sessionId: 'unused' }),
                spawnSession: async () => ({ type: 'success', sessionId: 'unused' }), stopSession: async () => ({ status: 'stopped' }),
                isSessionAlreadyRunning: async () => false, loadLocalSessionMetadataForHandoff: async () => null,
                beforeShutdown: async () => {}, requestShutdown: () => {}, directPeerServerLifecycle: null,
                directTransferRegistryHost: createCliRegistryHostV1(), connectedServiceRefreshLoopHandle: null,
                connectedServiceQuotasLoopHandle: null,
                daemonServerWorkScheduler: createDaemonServerWorkScheduler({ budget: createDaemonServerWorkBudget({ maxConcurrentWrites: 1 }) }),
                migrateLegacySessionState: async () => {
                    migrationStarted.resolve();
                    await releaseMigration.promise;
                    backfillComplete = true;
                    return true;
                },
            });
            await vi.waitFor(() => expect(passes).toBeGreaterThan(0));
            expect(requests).toEqual([{ count: 0, coverageOnly: true }]);
            finishOnline?.();
            await connect?.();
            await migrationStarted.promise;
            await vi.waitFor(() => expect(requests).toHaveLength(2));
            await vi.waitFor(async () => expect((await usageWork.read()).items).toHaveLength(0));
            expect(requests).toEqual([{ count: 0, coverageOnly: true }, { count: 0, coverageOnly: true }]);
            expect((await store.read()).sources[0]?.pending).toHaveLength(held ? 1 : 0);

            releaseMigration.resolve();
            await vi.waitFor(() => expect(backfillComplete).toBe(true));
            // Sending held rows doesn't count as this computer's work, so only its result shows the wake.
            await vi.waitFor(async () => {
                expect((await store.read()).sources[0]?.pending).toHaveLength(0);
                expect(accepted).toEqual(held ? [{ link: { sessionId: linkedSession, externalIdentityTag }, total: 5 }] : []);
            });
            if (!held) expect(requests).toHaveLength(2);
        } finally {
            releaseMigration.resolve();
            if (runtime) await retireMachineSyncRuntimeAttempt(runtime);
            await registration?.dispose();
            unsubscribe();
            get.mockRestore(); post.mockRestore(); features.mockRestore();
        }
    });
});
