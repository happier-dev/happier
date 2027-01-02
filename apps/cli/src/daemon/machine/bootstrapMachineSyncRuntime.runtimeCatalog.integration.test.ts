import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { afterAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createServerUrlServerFeaturesSnapshotStore } from '@/features/serverFeaturesSnapshotStore';
import fastify from 'fastify';
import { logger } from '@/ui/logger';
import { configuration } from '@/configuration';
import {
    PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2,
    IrohMachineHandshakeV1Schema,
    FeaturesResponseSchema,
    ProviderConnectionIdSchema,
    accountSettingsParse,
    V2SessionByIdResponseSchema,
    type MachineLiveStreamRelayEnvelopeV1,
    type FeaturesResponse,
    type PeerLoopbackEndpointCandidateV1,
    type PeerTcpTunnelRelayEnvelope,
    type SessionRuntimeIssueV1,
    type SessionUsageLimitRecoveryV1,
} from '@happier-dev/protocol';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER } from '@happier-dev/protocol/actions/externalActionHttpTransportV1';
import type { ManagedConnectionState, ManagedConnectionPhase } from '@happier-dev/connection-supervisor';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

const usageLimitRecoveryMutationCustodyMocks = vi.hoisted(() => {
    const handle = {
        bindRecoveredJournals: vi.fn(async () => ({
            boundSessionIds: [],
            retainedSessionIds: [],
        })),
        close: vi.fn(async () => undefined),
        stage: vi.fn(async () => undefined),
        stageWorkState: vi.fn(async () => undefined),
    };
    return {
        ...handle,
        create: vi.fn(() => handle),
    };
});

const runtimeLeaseMocks = vi.hoisted(() => ({
    acquireAuthoritativePluginRuntimeRegistryLease: vi.fn(),
    tryAcquireAuthoritativePluginRuntimeRegistryLease: vi.fn(),
}));

vi.mock('../connectedServices/usageLimitRecovery/createDaemonUsageLimitRecoveryMutationCustody', () => ({
    createDaemonSessionMutationCustody: usageLimitRecoveryMutationCustodyMocks.create,
}));

vi.mock('@/plugins/runtime/reload/runtimeLease', () => ({
    acquireAuthoritativePluginRuntimeRegistryLease:
        runtimeLeaseMocks.acquireAuthoritativePluginRuntimeRegistryLease,
    tryAcquireAuthoritativePluginRuntimeRegistryLease:
        runtimeLeaseMocks.tryAcquireAuthoritativePluginRuntimeRegistryLease,
}));

import { startAdmittedTransferTcpProxy } from '@/machines/transfer/admittedTransferTcpProxy.testkit';
import { requestDirectPeerTransferToFile } from '@/machines/transfer/directPeerTransport';
import { createBufferTransferPayloadSource } from '@/machines/transfer/transferPayloadSource';
import { buildLoopbackDirectTransferCandidate } from '@/workspaces/sync/directTransferSeedClient';
import { bindTransferEnvelope } from '@happier-dev/transfers';
import type { DaemonState, Machine } from '@/api/types';
import { ApiMachineClient } from '@/api/apiMachine';
import { createLocalServicePreviewRoutes } from '@/daemon/local/services/preview/routes';
import { createLocalServicePreviewRegistry } from '@/daemon/local/services/preview/registry';
import { createCliRegistryHostV1 } from '@/registries/createCliRegistryHost';
import { DEFAULT_MEMORY_SETTINGS } from '@/settings/memorySettings';
import { RuntimeAuthRecoveryScheduler } from '../connectedServices/runtimeAuth/RuntimeAuthRecoveryScheduler';

import { buildUnavailableMemoryEmbeddingsDiagnostics } from '../memory/resolveOperationalMemoryEmbeddingsSettings';
import type { MemoryWorkerHandle } from '../memory/memoryWorker';
import type { AutomationWorkerHandle } from '../automation/automationWorker';
import type { VoiceInferenceWorkerHandle } from '../voiceInference/voiceInferenceWorker';
import type { StartPeerMediationLoopbackServerOptions } from '../peer/mediation/loopback/server';

import { bootstrapMachineSyncRuntime, retireMachineSyncRuntimeAttempt } from './bootstrapMachineSyncRuntime';
import type {
    BootstrapMachineSyncRuntimeParams,
    BootstrapMachineSyncRuntimeResult,
} from './bootstrapMachineSyncRuntime';
import type { SpawnSessionResult } from '@/rpc/handlers/registerSessionHandlers';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { createDeferred } from '@/testkit/async/deferred';
import { createApiMachineTransportFixture } from '@/testkit/apiMachineTransport';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture, createCompactSessionListRowFixture,
    createSessionReadBatchResponseFixture } from '@/testkit/backends/sessionFixtures';
import { answerLatestTurnInputsRead } from '@/testkit/backends/latestTurnInputs';
import { buildUsageLimitIssueFingerprint, SESSION_USAGE_LIMIT_WAITS_PATH_V1 } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { settleLostRuntimeAuthUsageLimitWait } from '../connectedServices/usageLimitRecovery/settleLostRuntimeAuthUsageLimitWait';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { setActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createDirectTransferServerLifecycle } from '@/machines/transfer/directTransferServerLifecycle';
import { reserveEphemeralPort } from '@/testkit/http/portUtils';
import { withConfiguredDaemonTestHome } from '../testkit/fakeDaemonLifecycle.testkit';
import { readSessionMarker, writeSessionMarker } from '../sessionRegistry';
import { createRequesterSessionCredentialCustody, listRequesterSessionCredentialBindings, type RequesterSessionRuntimeContext } from '../sessionEncryption/requesterSessionCredentials';
import { requesterSessionCredentialPath } from '../sessionEncryption/requesterSessionCustody';
import { writePrivateOwnerFile } from '../privateBearerFile';
import { readAccountChangesCursor, readAccountE2eeCustody, writeAccountE2eeCustodyForServerId, writeStoredCredentialsForServerId, type StoredCredentials } from '@/persistence';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { randomBytes } from 'node:crypto';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { sealMachineInstallationKeySelfBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { StoredMachinePublishedDaemonStateV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { MACHINE_ENDPOINT_PROOF_REQUIRED } from '@happier-dev/protocol/connectivity/iroh/endpointDescriptorV1';
import { readExpectedMachineEndpoint, readMachineCarrierPublication } from '@/daemon/peer/iroh/machineCarrier';
import { readCliInstalledActiveAccountKeys } from '@/api/client/accountModeAdmission';
import { createMachineContentCodec } from '@/api/machine/machineStoredContent';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { SESSION_MANAGER_NOTICE_HTTP_PATH_V1, sessionManagerNoticeAcknowledgementPathV1 } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readProcessIdentityByPid } from '../processIdentity';
import { isSessionRunnerActive } from '../sessions/isSessionRunnerActive';
import type { TrackedSession } from '../types';
import { SessionMetadataTuplePatchV1Schema } from '@happier-dev/protocol';
import { MachineInstallationProofV1Schema } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { SocketRpcMachineAdmissionContextV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { z } from 'zod/mini';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { SESSION_FOLLOW_ZERO_FRONTIER_V1 } from '@happier-dev/protocol/sessions/follow/sessionFollowFrontierV1';
import { buildSessionFollowReceiverChangeEntityIdV1 } from '@happier-dev/protocol/sessions/follow/changes';
import { SessionFollowObserveInactiveResponseV1Schema, SessionFollowObserveSourceRoutesRequestV1Schema, SessionFollowObserveSourceRoutesResponseV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { SessionFollowInputV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import { createSessionFollowOccurrenceDispatcher } from '@/agent/runtime/session/follow/sessionFollowOccurrenceDispatcher.testkit';
import { TransferSessionStore } from '@happier-dev/transfers/node';
import { normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import type { SessionFollowRuleInvalidation } from '@/agent/runtime/session/follow/sessionFollowRuleCache';
import { DISCUSSION_CHANGE_HINT_V1, DISCUSSION_READ_STATE_CHANGE_HINT_V1 } from '@happier-dev/protocol/discussions';
import { HAPPIER_DISCUSSION_INVALIDATED_HOST_EVENT_ID_V1 } from '@happier-dev/protocol/plugins/events/hostV1';
import { createProductionPluginInvocationServiceOwners } from '@/plugins/runtime/invocation/services/production';

type ConnectedApiMachineForBootstrap = NonNullable<Awaited<ReturnType<BootstrapMachineSyncRuntimeParams['createConnectedApiMachine']>>>;

function emptyMachineRpcLifecycleRegistration(
    ...[handlers]: Parameters<ConnectedApiMachineForBootstrap['setRPCHandlers']>
): ReturnType<ConnectedApiMachineForBootstrap['setRPCHandlers']> {
    // The concrete boundary always returns a lifecycle registration. These
    // focused bootstrap fixtures only reach its reconnect restore, with no wait to restore.
    const unreached = (): never => { throw new Error('unexpected_machine_rpc_lifecycle_call'); };
    const createTransfers = () => ({ transferSessionStore: new TransferSessionStore({ ttlMs: 1 }),
        downloadStore: new TransferSessionStore({ ttlMs: 1 }), dispose: async () => {} });
    return {
        restoreSessionAccountUsageLimitRecovery: async () => {}, disposeTerminalSessions: async () => {}, probeInactiveUsageLimitRecovery: unreached,
        hostCapabilities: { invokeRpc: unreached, invoke: unreached, stopWarmup: async () => {} },
        retireFiniteExecution: async () => {}, cleanupRequesterMachineTerminals: async () => ({ kind: 'settled' }),
        getFiniteTerminalSessions: unreached, readRecordedProgramFailures: unreached, projectFiniteExecutionInstalled: false,
        sessionsRoleFamily: { handlers }, connectivityResources: [],
        promptAssetTransfers: createTransfers(), registryTransfers: createTransfers(),
        voiceSpeech: { dispose: async () => {} }, voiceClientCredentials: { dispose: async () => {} },
        voiceClientMediatedCredentials: { dispose: async () => {} }, dispose: async () => {},
    };
}

function createManagedConnectionState(phase: ManagedConnectionPhase): ManagedConnectionState {
    return {
        phase,
        reason: phase === 'online' ? null : 'transport_disconnect',
        attempt: 1,
        nextRetryAt: null,
        lastConnectedAt: phase === 'online' ? 1_000 : null,
        lastDisconnectedAt: phase === 'online' ? null : 1_000,
        lastErrorMessage: null,
    };
}

function requireManagedConnectionStateListener(
    listener: ((state: ManagedConnectionState) => void) | null,
): (state: ManagedConnectionState) => void {
    if (!listener) throw new Error('expected machine connection state listener');
    return listener;
}

function createVoiceInferenceWorkerHandle(): VoiceInferenceWorkerHandle {
    return {
        readProcessRoots: () => [],
        stop: vi.fn(async () => {}),
        getStatus: vi.fn(async () => ({
            serviceState: 'ready' as const,
            normalization: {
                inputTransport: 'upload_transfer' as const,
                strategy: 'daemon_decode' as const,
                systemFfmpegAllowed: false as const,
            },
            models: [],
        })),
        listModels: vi.fn(async () => []),
        getModelsStatus: vi.fn(async () => []),
        waitForModelInstallChange: vi.fn(async () => []),
        reportMissingInstalledPackFile: vi.fn(async () => undefined),
        resolveInstalledPack: async () => { throw new Error('test_pack_unavailable'); },
        runBackgroundRemoval: async () => { throw new Error('test_background_removal_unavailable'); },
        warmModelPack: vi.fn(async () => {}),
        installModel: vi.fn(async () => ({
            packId: 'stt-pack',
            pluginIdentity: null,
            kind: 'stt_sherpa' as const,
            model: 'sherpa',
            version: '1',
            executionSupport: ['daemon' as const],
            installState: 'installed' as const,
            progress: null,
            lastError: null,
            updatedAtMs: 0,
        })),
        acceptModelPackLicense: vi.fn(async () => ({
            packId: 'stt-pack',
            pluginIdentity: null,
            kind: 'stt_sherpa' as const,
            model: 'sherpa',
            version: '1',
            executionSupport: ['daemon' as const],
            installState: 'installed' as const,
            progress: null,
            lastError: null,
            updatedAtMs: 0,
        })),
        removeModel: vi.fn(async () => {}),
        synthesizeTts: vi.fn(async () => ({
            requestId: 'tts-1',
            output: { codec: 'wav', mimeType: 'audio/wav' } as const,
            bytes: new Uint8Array(4),
            sizeBytes: 4,
            name: 'fake.wav',
        })),
        cancelTts: vi.fn(async () => {}),
        transcribeAudio: vi.fn(async () => ({
            requestId: 'stt-1',
            text: 'hello',
            language: 'en',
            modelPackId: 'stt-pack',
        })),
        createStreamingTranscriptionSession: vi.fn(async () => {
            throw Object.assign(new Error('streaming runtime unavailable'), { code: 'runtime_unavailable' });
        }),
        cancelStt: vi.fn(async () => {}),
    };
}

function createPeerMediationServerFeatures(options: Readonly<{
    rpcDirectPeerEnabled?: boolean;
    tunnelDirectPeerEnabled?: boolean;
    tunnelServerRoutedEnabled?: boolean;
    liveStreamDirectPeerEnabled?: boolean;
    grantSigningKeyExpiresAt?: number | null;
}> = {}): FeaturesResponse {
    return FeaturesResponseSchema.parse({
        features: {
            machines: {
                enabled: true,
                rpc: {
                    enabled: true,
                    directPeer: { enabled: options.rpcDirectPeerEnabled ?? true },
                },
                tunnel: {
                    enabled: true,
                    directPeer: { enabled: options.tunnelDirectPeerEnabled ?? false },
                    serverRouted: { enabled: options.tunnelServerRoutedEnabled ?? false },
                },
                liveStream: {
                    enabled: true,
                    directPeer: { enabled: options.liveStreamDirectPeerEnabled ?? false },
                },
            },
        },
        capabilities: {
            machines: {
                peerMediation: {
                    grantSigningKeys: [{
                        keyId: 'grant-key-1',
                        publicKey: 'grant-public-key-1',
                        expiresAt: options.grantSigningKeyExpiresAt === undefined
                            ? 602_000
                            : options.grantSigningKeyExpiresAt,
                    }],
                },
            },
        },
    });
}

function createProviderServerFeatures(enabled: boolean): FeaturesResponse {
    return FeaturesResponseSchema.parse({
        features: {
            providers: {
                enabled,
                localDiscovery: { enabled },
                localModelManagement: { enabled },
            },
        },
        capabilities: {},
    });
}

describe('bootstrapMachineSyncRuntime', () => {
    // The real singleton's shutdown is terminal, not a per-case reset.
    afterAll(async () => { await pluginReloadController.shutdown(); });
    it('recovers independent Sessions, requester bindings, Follow and Workflow while an earlier startup waits', async () => {
        await withConfiguredDaemonTestHome({ prefix: 'bootstrap-independent-recovery-' }, async ({ homeDir }) => {
            const machineId = 'recovery-machine';
            const accountId = 'recovery-account';
            const installationId = (await readOrCreateInstallationIdentity()).installationId;
            const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption: null };
            const sessionIds = ['c111111111111111111111111', 'c222222222222222222222222'];
            const requesterIds = ['c333333333333333333333333', 'c444444444444444444444444'];
            const firstStartup = createDeferred();
            const firstReplyRecovery = createDeferred();
            const firstStartupEntered = createDeferred();
            const firstReplyRecoveryEntered = createDeferred();
            const effects: string[] = [];
            const sessions = sessionIds.map(id => createSessionRecordFixture({ id, encryptionMode: 'plain',
                metadataLayoutVersion: 0, active: false, pendingCount: 1, pendingVersion: 1,
                pendingActivationAuthorization: { requestId: `resume-${id}`, requestedAt: 1, status: 'waiting' },
                metadata: JSON.stringify({ machineId, path: homeDir, flavor: 'claude', claudeSessionId: `native-${id}`,
                    runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} } }) }));
            const app = fastify();
            app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({ version: 1, updatedAt: 1 }));
            // The later Session is deliberately on the next page: discovery must
            // continue while the first Session's physical startup is unresolved.
            app.get('/v2/sessions', async request => new URL(request.url, 'http://fixture').searchParams.has('cursor')
                ? { sessions: [createCompactSessionListRowFixture(sessions[1])], nextCursor: null, hasNext: false }
                : { sessions: [createCompactSessionListRowFixture(sessions[0])], nextCursor: 'next', hasNext: true });
            app.post('/v2/sessions/read-batch', async request => createSessionReadBatchResponseFixture({ request: request.body, sessions }));
            app.get('/v2/sessions/:sessionId', async request => ({ session: sessions.find(session => session.id === (request.params as { sessionId: string }).sessionId) }));
            app.get('/v2/sessions/:sessionId/pending', async request => ({ pending: [{
                localId: `resume-${(request.params as { sessionId: string }).sessionId}`, messageRole: 'user',
                requestedAction: { v: 1, kind: 'send_now' }, deliveryStatus: { status: 'queued' },
            }] }));
            app.post('/v2/sessions/:sessionId/follows/inactive-observations', async () => ({ ok: false, v: 1, error: 'forbidden' }));
            app.post('/v2/follows/pending-receivers', async () => ({ ok: true, v: 1, sessionIds: [] }));
            const restoreHttp = installAxiosFastifyAdapter({ app, origin: new URL(resolveServerHttpBaseUrl()).origin });
            let connectOptions: { onConnect?: () => Promise<void> | void } | undefined;
            const transport = { ...createApiMachineTransportFixture(),
                setRPCHandlers: vi.fn(emptyMachineRpcLifecycleRegistration), registerLiveStreamRelayRoutes: vi.fn(),
                connect: (options: typeof connectOptions) => { connectOptions = options; },
                updateDaemonState: async () => 'published' as const, updateMachineMetadata: async () => 'published' as const,
                emitExternalSessionTranscriptUpdate: vi.fn(),
                sendMachineLiveStreamRelayEnvelope: vi.fn(), listPendingRequesterSessionBootstraps: async () => [],
                getPeerMediationMachineRpcHandlerManager: () => ({ invokeLocal: async () => ({ ok: true }) }),
                requestSessionMessageReplyRecoveryForSession: async (sessionId: string) => {
                    effects.push(`requester:${sessionId}`);
                    if (sessionId === requesterIds[0]) {
                        firstReplyRecoveryEntered.resolve();
                        await firstReplyRecovery.promise;
                    }
                },
            };
            let runtime: BootstrapMachineSyncRuntimeResult | undefined;
            let connecting: Promise<void> | undefined;
            try {
                runtime = await bootstrapMachineSyncRuntime({ cliVersion: 'test', machineId, credentials,
                    machine: { id: machineId, encryptionMode: 'plain', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 },
                    preferredHost: 'host', happyHomeDir: homeDir, happyLibDir: homeDir,
                    filesystemAccessPolicy: { kind: 'osUser' }, takeoverRequested: false, isShuttingDown: () => false,
                    createConnectedApiMachine: () => transport as unknown as ConnectedApiMachineForBootstrap,
                    attachTransferRuntimeStatePublisher: async () => {}, startAutomationWorkerForMachine: () => null,
                    startMemoryWorkerForMachine: async () => null, startVoiceInferenceWorkerForMachine: async () => null,
                    // Only physical startup and socket/HTTP transport are held;
                    // Pending eligibility, snapshots and activation run for real.
                    spawnSessionForInternalResume: async options => {
                        effects.push(`spawn:${options.existingSessionId}`);
                        if (options.existingSessionId === sessionIds[0]) {
                            firstStartupEntered.resolve();
                            await firstStartup.promise;
                        }
                        return { type: 'success', sessionId: options.existingSessionId! };
                    },
                    spawnSession: async () => { throw new Error('Recovery must use internal resume'); },
                    stopSession: async () => ({ status: 'stopped' }), isSessionAlreadyRunning: async () => false,
                    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'recovery-home', machineId }),
                    readRequesterSessionCredentialBindings: async () => ({ status: 'ready', bindings: requesterIds.map(sessionId => ({
                        sessionId, attribution: { serverId: 'recovery-home', accountId: 'requester-account', machineId, installationId },
                    })) }),
                    resolveRequesterSessionRuntimeContext: async () => null,
                    releaseRequesterSessionRuntimeContext: async () => {},
                    dispatchSessionFollowOccurrence: async request => { if ('accountFollowSourcesChanged' in request) effects.push('follow'); },
                    recoverWorkflowRuns: async trigger => { effects.push(`workflow:${trigger}`); },
                    loadLocalSessionMetadataForHandoff: async () => null, beforeShutdown: async () => {}, requestShutdown: () => {},
                    directPeerServerLifecycle: null, directTransferRegistryHost: createCliRegistryHostV1(),
                    connectedServiceRefreshLoopHandle: null, connectedServiceQuotasLoopHandle: null, daemonServerWorkScheduler: {} as never,
                });
                if (!connectOptions?.onConnect) throw new Error('Machine connect callback missing');
                let connected = false;
                connecting = Promise.resolve(connectOptions.onConnect()).then(() => { connected = true; });
                await Promise.all([firstStartupEntered.promise, firstReplyRecoveryEntered.promise]);
                await vi.waitFor(() => expect([...effects]).toEqual(expect.arrayContaining([
                    `spawn:${sessionIds[0]}`, `spawn:${sessionIds[1]}`,
                    `requester:${requesterIds[0]}`, `requester:${requesterIds[1]}`, 'follow', 'workflow:startup',
                ])));
                expect(connected).toBe(false);
                firstStartup.resolve();
                firstReplyRecovery.resolve();
                await connecting;
                expect(connected).toBe(true);
                await connectOptions.onConnect();
                expect(effects).toContain('workflow:reconnect');
            } finally {
                firstStartup.resolve(); firstReplyRecovery.resolve();
                await connecting;
                if (runtime) await retireMachineSyncRuntimeAttempt(runtime);
                restoreHttp(); await app.close();
            }
        });
    });
    it('ends only the wait whose recovery this computer lost when the daemon reconnects', async () => {
        await withConfiguredDaemonTestHome({ prefix: 'bootstrap-wait-reconnect-' }, async ({ homeDir }) => {
            const machineId = 'wait-machine';
            const lostSession = 'c123456789012345678901234';
            const presentSession = 'c123456789012345678901235';
            const accountId = 'wait-account';
            const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.fixture`, encryption: null };
            const runtimeAuth = new RuntimeAuthRecoveryScheduler({ nowMs: Date.now,
                recover: async () => { throw new Error('Reconnect must not probe linked waits'); } });
            await runtimeAuth.beginClassifiedFailure({ reportId: 'runtime-auth:still-present',
                sessionId: presentSession, switchesThisTurn: 0,
                classification: { kind: 'usage_limit', serviceId: 'happier.agent.codex/openai-codex', profileId: 'fixture',
                    groupId: null, resetsAtMs: null, planType: null, rateLimits: null, source: 'structured_provider_error' } });
            const retained = runtimeAuth.readForSession(presentSession);
            expect(retained).toHaveLength(1);
            const makeRow = (id: string, attemptId: string, latestTurnStatus: 'failed' | 'completed' = 'failed') => {
                const recovery: SessionUsageLimitRecoveryV1 = { v: 1, status: 'waiting', issueFingerprint: id, armedAtMs: 1,
                    resetAtMs: null, nextCheckAtMs: null, attemptCount: 0, maxAttempts: 3, lastProbeError: null,
                    resumePromptMode: 'off', selectedAuth: { kind: 'native' }, runtimeAuthRecoveryAttemptId: attemptId };
                const fields = buildSessionMetadataEnvelopeFields({ credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain',
                    writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
                    metadata: { machineId, flavor: 'codex', sessionUsageLimitRecoveryV1: recovery }, agentState: null });
                return createSessionRecordFixture({ id, active: false, latestTurnStatus, metadataLayoutVersion: 1,
                    encryptionMode: 'plain', ownerAccountId: accountId, metadata: fields.sharedMetadata.ciphertext,
                    ownerMetadata: fields.ownerMetadata, agentState: fields.agentState, share: null });
            };
            const retainedAttemptId = retained[0]?.attemptId;
            if (!retainedAttemptId) throw new Error('The present Session keeps its recovery attempt');
            const rows = new Map([
                // A later turn doesn't end this wait either: only its lost recovery could.
                [lostSession, makeRow(lostSession, 'lost-attempt', 'completed')],
                [presentSession, makeRow(presentSession, retainedAttemptId)],
            ]);
            const writes: unknown[] = [];
            const app = fastify();
            app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture());
            app.get(SESSION_USAGE_LIMIT_WAITS_PATH_V1, async () => ({ waits: [...rows.keys()].map(sessionId => ({
                sessionId, intentRevision: 7, status: 'armed', dueAtMs: null,
            })), nextCursor: null }));
            app.get('/v2/sessions', async () => ({ sessions: [], nextCursor: null, hasNext: false }));
            app.get('/v2/sessions/:sessionId', async request => ({ session: rows.get((request.params as { sessionId: string }).sessionId) }));
            app.patch('/v2/sessions/:sessionId', async request => {
                const { sessionId } = request.params as { sessionId: string };
                const patch = SessionMetadataTuplePatchV1Schema.parse(request.body);
                if (patch.mode !== 'owner') throw new Error('Expected an owner patch');
                const row = rows.get(sessionId)!;
                writes.push({ sessionId, wait: patch.usageLimitWaitV1 });
                row.metadata = patch.sharedMetadata.ciphertext;
                row.ownerMetadata = patch.ownerMetadata;
                row.metadataVersion += 1;
                return { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: row.metadataVersion },
                    agentState: { version: row.agentStateVersion } };
            });
            const restoreHttp = installAxiosFastifyAdapter({ app, origin: new URL(resolveServerHttpBaseUrl()).origin });
            const { createDaemonSessionMutationCustody } = await vi.importActual<
                typeof import('../connectedServices/usageLimitRecovery/createDaemonUsageLimitRecoveryMutationCustody')
            >('../connectedServices/usageLimitRecovery/createDaemonUsageLimitRecoveryMutationCustody');
            const custody = createDaemonSessionMutationCustody({ credentials });
            let connectOptions: { onConnect?: () => Promise<void> | void } | undefined;
            const transport = { ...createApiMachineTransportFixture(),
                setRPCHandlers: vi.fn(emptyMachineRpcLifecycleRegistration), registerLiveStreamRelayRoutes: vi.fn(),
                listPendingRequesterSessionBootstraps: async () => [],
                connect: vi.fn((options: { onConnect?: () => Promise<void> | void }) => { connectOptions = options; }),
                updateDaemonState: vi.fn(async () => 'published' as const), updateMachineMetadata: vi.fn(async () => 'published' as const),
            };
            const runtime = await bootstrapMachineSyncRuntime({ cliVersion: 'test', machineId,
                spawnSessionForInternalResume: async () => { throw new Error('Unexpected internal resume'); },
                machine: { id: machineId, encryptionMode: 'plain', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 },
                credentials, preferredHost: 'host', happyHomeDir: homeDir, happyLibDir: homeDir,
                filesystemAccessPolicy: { kind: 'osUser' }, takeoverRequested: false, isShuttingDown: () => false,
                createConnectedApiMachine: () => transport as unknown as ConnectedApiMachineForBootstrap,
                attachTransferRuntimeStatePublisher: async () => {}, startAutomationWorkerForMachine: () => null,
                startMemoryWorkerForMachine: async () => null, startVoiceInferenceWorkerForMachine: async () => null,
                spawnSession: async () => { throw new Error('Reconnect must not spawn linked waits'); },
                stopSession: async () => ({ status: 'stopped' }), isSessionAlreadyRunning: async () => false,
                resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'srv_wait_home', machineId }),
                getServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
                    features: { sessions: { enabled: true, usageLimitRecovery: { enabled: true } } },
                    capabilities: { serverIdentity: { serverIdentityId: 'srv_wait_home' } },
                }) }), loadLocalSessionMetadataForHandoff: async () => null, beforeShutdown: async () => {}, requestShutdown: () => {},
                directPeerServerLifecycle: null, directTransferRegistryHost: createCliRegistryHostV1(),
                connectedServiceRefreshLoopHandle: null, connectedServiceQuotasLoopHandle: null, daemonServerWorkScheduler: {} as never,
                daemonSessionMutationCustody: custody,
                settleLostRuntimeAuthUsageLimitWait: sessionId => settleLostRuntimeAuthUsageLimitWait({ sessionId, credentials,
                    mutationCustody: custody, recordedRecoveries: runtimeAuth, machine: { id: machineId, host: 'host', homeDir } }),
            });
            try {
                if (!connectOptions?.onConnect) throw new Error('Machine connect callback missing');
                await connectOptions.onConnect();
                await expect.poll(() => writes, { message: 'lost Runtime Auth wait cancellation write' }).toMatchObject([
                    { sessionId: lostSession, wait: { status: 'cleared', dueAtMs: null } },
                ]);
                expect(tryDecryptSessionOwnerMetadataView({ credentials, rawSession: rows.get(lostSession)!,
                    accountEncryptionMode: 'plain' })?.sessionUsageLimitRecoveryV1).toMatchObject({
                    status: 'cancelled', runtimeAuthRecoveryAttemptId: 'lost-attempt',
                });
                expect(tryDecryptSessionOwnerMetadataView({ credentials, rawSession: rows.get(presentSession)!,
                    accountEncryptionMode: 'plain' })?.sessionUsageLimitRecoveryV1).toMatchObject({
                    status: 'waiting', runtimeAuthRecoveryAttemptId: retained[0]!.attemptId,
                });
            } finally {
                runtimeAuth.dispose();
                await retireMachineSyncRuntimeAttempt(runtime);
                await custody.close();
                restoreHttp();
                await app.close();
            }
        });
    });

    it.each(['accepted', 'stopped', 'denied', 'busy', 'idle_host', 'storage_retry', 'unknown_retry'] as const)('admits a Discussion receiver original before local resume (%s)', async state => {
        await withConfiguredDaemonTestHome({ prefix: 'bootstrap-discussion-' }, async ({ homeDir }) => {
            const accountId = 'discussion-account';
            const machineId = 'discussion-machine';
            const sessionId = 'c123456789012345678901234';
            const installationId = (await readOrCreateInstallationIdentity()).installationId;
            const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption: null };
            const target = { homeId: 'srv_discussion_home', accountId, sessionId, machineId, installationId };
            const addressing = { discussionId: 'discussion', messageId: 'question', throughSeq: 2, participantSessionId: sessionId };
            const actor = { v: 1, accountId, profile: null };
            const message = { id: 'question', discussionId: 'discussion', localId: 'question', seq: 2,
                authorAccountId: accountId, accountActor: actor, producerV1: null, mentionedAccountIds: [], createdAt: 1,
                addressingV1: { throughSeq: 2, participantSessionIds: [sessionId] },
                content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Answer this question' },
                    { t: 'mention', participant: { kind: 'session', sessionId } }] } } };
            const destination = createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', metadataLayoutVersion: 0,
                metadata: JSON.stringify({ machineId, path: homeDir, flavor: 'claude', claudeSessionId: 'native',
                    runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} }, ...(state === 'stopped'
                        ? { sessionExplicitStopV1: { v: 1, cause: 'explicit_stop', requestId: 'stop', requestedAtMs: 1 } } : {}) }),
                active: state === 'busy' || state === 'idle_host', latestTurnStatus: state === 'busy' ? 'in_progress' : 'completed', pendingCount: 0 });
            const app = fastify();
            const homeRequests: string[] = [];
            app.addHook('onRequest', async request => { homeRequests.push(`${request.method} ${request.url}`); });
            app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({ version: 1, updatedAt: 1 }));
            app.get('/v2/sessions', async () => ({ sessions: [createCompactSessionListRowFixture(destination)], nextCursor: null, hasNext: false }));
            app.post('/v2/sessions/read-batch', async request => createSessionReadBatchResponseFixture({ request: request.body, sessions: [destination] }));
            app.get(`/v2/sessions/${sessionId}`, async () => ({ session: destination }));
            app.get(`/v2/sessions/${sessionId}/messages/reply-capability`, async () => ({ v: 1, protocolVersions: [1] }));
            app.get(`/v2/sessions/${sessionId}/delivery-mutes`, async () => ({ scopes: [] }));
            app.post('/v2/follows/pending-receivers', async () => ({ ok: true, v: 1, sessionIds: [sessionId] }));
            app.post(`/v2/sessions/${sessionId}/follows/inactive-observations`, async () => ({ ok: true, v: 1, sessionId, target,
                currentSourceSessionIds: [], observations: [{ source: { kind: 'discussion', discussionId: 'discussion' }, destinationSessionId: sessionId, addressing,
                    policy: { preset: 'important' }, event: { kind: 'needs_you', type: 'decision', mode: 'wait' } }] }));
            app.get('/v1/discussions/discussion/messages', async () => ({ messages: [message], hasMoreOlder: false, messageSeq: 2 }));
            app.get('/v1/discussions/discussion', async () => ({ discussion: { id: 'discussion', ownerAccountId: accountId,
                encryptionMode: 'plain', anchor: null, access: 'owner', keyReadiness: true, dataEncryptionKey: null,
                creationLocalId: 'creation', titleContent: { t: 'plain', v: { v: 1, title: 'Question' } },
                latestMessage: { id: message.id, localId: message.localId, seq: message.seq, authorAccountId: accountId,
                    accountActor: actor, producerV1: null, createdAt: 1 }, messageSeq: 2, lastReadSeq: 0, unreadCount: 1,
                unreadMentionCount: 0, recentAuthorAccountIds: [accountId], archivedAt: null, capabilities: { postMessages: true,
                    rename: true, archive: true, restore: false, askAgent: true, sendToSession: true, manageAccess: true, leave: false } } }));
            const restoreHttp = installAxiosFastifyAdapter({ app, origin: new URL(resolveServerHttpBaseUrl()).origin });
            const effects: string[] = [];
            const retryStorage = state === 'storage_retry' || state === 'unknown_retry';
            let connectOptions: { onConnect?: () => Promise<void> | void } | undefined;
            const enqueue = vi.fn<ConnectedApiMachineForBootstrap['enqueueSessionPendingByMachine']>(async request => {
                expect(request).toMatchObject({ sessionId, reply: { mode: 'return', discussion: addressing },
                    requestedAction: { v: 1, kind: 'enqueue' } });
                // It keeps its turn behind waiting messages; only a Session it may start is asked for beside it.
                expect('resumeWhenAvailable' in request ? request.resumeWhenAvailable : undefined).toBe(state === 'accepted' || state === 'denied' || retryStorage ? true : undefined);
                effects.push('pending');
                if (retryStorage && enqueue.mock.calls.length === 1) return state === 'storage_retry'
                    ? { status: 'rejected', code: 'session_input_storage_unavailable' }
                    : { status: 'outcomeUnknown', localId: request.localId, code: 'session_input_admission_outcome_unknown' };
                return state === 'denied' ? { status: 'rejected', code: 'session_input_target_unavailable' }
                    : { status: 'accepted', localId: request.localId };
            });
            const followListeners: Parameters<ConnectedApiMachineForBootstrap['onSessionFollowRulesChanged']>[0][] = [];
            const transport = { ...createApiMachineTransportFixture(),
                setRPCHandlers: vi.fn(emptyMachineRpcLifecycleRegistration), registerLiveStreamRelayRoutes: vi.fn(),
                connect: vi.fn((options: { onConnect?: () => Promise<void> | void }) => { connectOptions = options; }),
                onSessionFollowRulesChanged: vi.fn((listener: typeof followListeners[number]) => { followListeners.push(listener); return () => {}; }),
                updateDaemonState: vi.fn(async () => 'published' as const), updateMachineMetadata: vi.fn(async () => 'published' as const),
                emitExternalSessionTranscriptUpdate: vi.fn(),
                sendMachineLiveStreamRelayEnvelope: vi.fn(), enqueueSessionPendingByMachine: enqueue,
                getPeerMediationMachineRpcHandlerManager: vi.fn(() => ({ invokeLocal: async () => ({ ok: true }) })),
            };
            const runtime = await bootstrapMachineSyncRuntime({ cliVersion: 'test', machineId,
                machine: { id: machineId, encryptionMode: 'plain', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 },
                credentials, preferredHost: 'host', happyHomeDir: homeDir, happyLibDir: homeDir,
                filesystemAccessPolicy: { kind: 'osUser' }, takeoverRequested: false, isShuttingDown: () => false,
                createConnectedApiMachine: () => transport as unknown as ConnectedApiMachineForBootstrap,
                attachTransferRuntimeStatePublisher: async () => {}, startAutomationWorkerForMachine: () => null,
                startMemoryWorkerForMachine: async () => null, startVoiceInferenceWorkerForMachine: async () => null,
                spawnSession: async options => { expect(options.existingSessionId).toBe(sessionId); expect(options.executionAuthorization).toBeUndefined();
                    effects.push('spawn'); return { type: 'success', sessionId }; },
                spawnSessionForInternalResume: async () => { throw new Error('A new Follow update is not retained recovery'); },
                stopSession: async () => ({ status: 'stopped' }), isSessionAlreadyRunning: async () => state === 'busy' || state === 'idle_host',
                resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: target.homeId, machineId }),
                getServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
                    features: { sessions: { enabled: true, conversations: { enabled: true } }, sharing: { enabled: true, session: { enabled: true } } },
                    capabilities: { serverIdentity: { serverIdentityId: target.homeId } },
                }) }), loadLocalSessionMetadataForHandoff: async () => null, beforeShutdown: async () => {}, requestShutdown: () => {},
                directPeerServerLifecycle: null, directTransferRegistryHost: createCliRegistryHostV1(),
                connectedServiceRefreshLoopHandle: null, connectedServiceQuotasLoopHandle: null, daemonServerWorkScheduler: {} as never,
            });
            try {
                if (!connectOptions?.onConnect) throw new Error('Machine connect callback missing');
                // The client connects, then reports that it has read what changed on the Home.
                const connectAndCatchUp = async () => {
                    await connectOptions!.onConnect!();
                    for (const listener of followListeners) await listener({ full: false, workflowRunIds: [], receiversCaughtUp: true });
                };
                await connectAndCatchUp();
                await vi.waitFor(() => expect(effects, JSON.stringify(homeRequests)).toEqual(state === 'accepted' ? ['pending', 'spawn'] : ['pending']));
                if (retryStorage) {
                    await connectAndCatchUp();
                    await vi.waitFor(() => expect(effects, JSON.stringify(homeRequests)).toEqual(['pending', 'pending', 'spawn']));
                    expect(enqueue.mock.calls[1]?.[0].localId).toBe(enqueue.mock.calls[0]?.[0].localId);
                }
            } finally { await retireMachineSyncRuntimeAttempt(runtime); restoreHttp(); await app.close(); }
        });
    });
    it.each([
        ['admits the exact terminal Turn and resumes an absent Follow receiver on reconnect and daemon recreation', false],
        ['publishes signed Discussion resource changes to the exact Account and Home', true],
        ['continues exact guest Follow observation after Full Work sign-in is dropped', false],
    ] as const)('%s', async (name, discussionOnly) => {
        const accessChange = name === 'continues exact guest Follow observation after Full Work sign-in is dropped';
        const channel = await createRequesterCurrentnessSocketHarness();
        onTestFinished(() => channel.close());
        await withConfiguredDaemonTestHome({ prefix: 'bootstrap-follow-wake-' }, async ({ homeDir }) => {
            const agentRuntime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
                runtimeOptions: { pluginIds: ['happier.agent.claude'] } });
            onTestFinished(() => agentRuntime.dispose());
            const accountId = 'follow-wake-account';
            const machineId = 'follow-wake-machine';
            const destinationSessionId = 'c123456789012345678901234';
            const sourceSessionId = 'c123456789012345678901235';
            const installationId = (await readOrCreateInstallationIdentity()).installationId;
            const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption: null };
            // The daemon has its Account's settings before its feed reconnects.
            setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {},
                settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
            onTestFinished(() => resetActiveAccountSettingsSnapshotForTests());
            const target = { homeId: 'srv_follow_home', accountId, sessionId: destinationSessionId, machineId, installationId };
            const requesterAccountId = 'manager-notice-requester';
            const requesterSessionId = 'c123456789012345678901237';
            const requesterCredentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: requesterAccountId })).toString('base64url')}.signature`,
                encryption: null };
            const requesterAttribution = { serverId: target.homeId, accountId: requesterAccountId, machineId, installationId };
            const requesterAuthorization = `Bearer ${requesterCredentials.token}`;
            const noticeRevision = 1;
            const noticeDeliveries: string[] = [];
            const noticeReads: (string | undefined)[] = [];
            const noticeAcks: number[] = [];
            let noticePending = true;
            let requesterSessionReadMode: 'ready' | 'unconfirmed' | 'forbidden' = 'ready';
            let requesterSessionReads = 0;
            const requesterFollowReads: (string | undefined)[] = [];
            const scopedFollowReads: unknown[] = [];
            const scopedDispatches: unknown[] = [];
            let requesterMachineAccess = true;
            let noticeSettingsVersion = 42;
            let noticeHint: 'with-other-work' | 'alone' | undefined;
            const metadata = { machineId, path: homeDir, flavor: 'claude', claudeSessionId: 'follow-native-session',
                runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} } };
            const requesterMetadata = buildSessionMetadataEnvelopeFields({
                writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
                credentials: requesterCredentials, accountEncryptionMode: 'plain', storedContentMode: 'plain',
                metadata: { ...metadata, host: 'host.local' }, agentState: null,
            });
            const requesterSession = createSessionRecordFixture({ id: requesterSessionId, ownerAccountId: requesterAccountId,
                encryptionMode: 'plain', metadataLayoutVersion: 1, metadata: requesterMetadata.sharedMetadata.ciphertext,
                ownerMetadata: requesterMetadata.ownerMetadata, share: null, active: true, manager: { sessionId: sourceSessionId } });
            let destination = createSessionRecordFixture({ id: destinationSessionId, encryptionMode: 'plain',
                metadata: JSON.stringify(metadata), metadataLayoutVersion: 0, active: false, pendingCount: 0 });
            // #52 replayed receiver-demand hints for 1,981 distinct Sessions;
            // only the destination below has pending Follow work.
            const otherSessions = Array.from({ length: 1980 }, (_, index) => createSessionRecordFixture({
                id: `c${String(index + 1000).padStart(23, '0')}`, encryptionMode: 'plain',
                metadata: JSON.stringify(metadata), metadataLayoutVersion: 0, active: false, pendingCount: 0,
            }));
            const recoveryRequests: string[] = [];
            let pendingReceiverReads = 0;
            let pendingReceiverIds = [destinationSessionId];
            let sourceTurnId = 'failed-source-turn';
            const source = createSessionRecordFixture({ id: sourceSessionId, encryptionMode: 'plain',
                metadata: JSON.stringify({ machineId, path: homeDir, flavor: 'claude' }),
                ownerAccountId: accountId,
                metadataLayoutVersion: 0, latestTurnId: sourceTurnId, latestTurnStatus: 'failed' });
            const observation = { sourceSessionId, destinationSessionId, relation: 'manager', attachedAt: 1,
                policy: { preset: 'important' }, delivered: SESSION_FOLLOW_ZERO_FRONTIER_V1,
                observed: { ...SESSION_FOLLOW_ZERO_FRONTIER_V1, turn: { id: sourceTurnId, status: 'failed' } } };
            const publishSourceTurn = (turnId: string) => {
                sourceTurnId = turnId;
                source.latestTurnId = turnId;
                observation.observed.turn.id = turnId;
            };
            const observationReads: unknown[] = [];
            const acknowledged: unknown[] = [];
            const admittedTurns: ReturnType<typeof SessionFollowInputV1Schema.parse>[] = [];
            let listReads = 0;
            let homeAvailable = true;
            let targetAdmitted = true;
            let holdDuringHydration = false;
            const explicitStop = { v: 1, cause: 'explicit_stop', requestId: 'held-follow', requestedAtMs: 1 };
            const app = fastify();
            const followHomeRequests: string[] = [];
            let receiverHintBase = -(otherSessions.length + 1);
            let liveReceiverHintOnly = false;
            let pendingDiscussion: { id: string; resource: boolean } | undefined;
            app.addHook('onRequest', async request => { followHomeRequests.push(`${request.method} ${request.url}`); });
            app.get('/v1/account/profile', async () => ({ id: accountId }));
            app.get('/v2/changes', async request => {
                const after = Number((request.query as { after?: string }).after ?? 0);
                if (noticeHint && liveReceiverHintOnly) {
                    const receiverIds = noticeHint === 'alone' ? [requesterSessionId] : [requesterSessionId, destinationSessionId];
                    const rows = receiverIds.map((id, index) => ({ cursor: receiverHintBase + index + 1, kind: 'account',
                        entityId: buildSessionFollowReceiverChangeEntityIdV1(id), changedAt: 1, hint: null as { settingsVersion: number } | null }));
                    if (noticeHint === 'with-other-work') rows.push({ cursor: receiverHintBase + 3, kind: 'account',
                        entityId: 'self', changedAt: 1, hint: { settingsVersion: noticeSettingsVersion } });
                    const changes = rows.filter(change => change.cursor > after);
                    return { changes, nextCursor: changes.at(-1)?.cursor ?? after };
                }
                const changes = [destinationSessionId, ...(liveReceiverHintOnly ? [] : otherSessions.map(session => session.id))]
                    .map((sessionId, index) => ({ cursor: receiverHintBase + index + 1, kind: 'account',
                        entityId: buildSessionFollowReceiverChangeEntityIdV1(sessionId), changedAt: 1, hint: null }))
                    .filter(change => change.cursor > after).slice(0, 200);
                if (pendingDiscussion && liveReceiverHintOnly && receiverHintBase + 1 > after) {
                    return { changes: [{ kind: 'discussion', cursor: receiverHintBase + 1, entityId: pendingDiscussion.id,
                        changedAt: 1, hint: pendingDiscussion.resource ? DISCUSSION_CHANGE_HINT_V1 : DISCUSSION_READ_STATE_CHANGE_HINT_V1 }],
                        nextCursor: receiverHintBase + 1 };
                }
                return { changes, nextCursor: changes.at(-1)?.cursor ?? after };
            });
            app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({ version: 1, updatedAt: 1 }));
            app.get('/v2/account/session-follow-rules', async () => ({ rules: [{
                ruleId: 'source-discovery', version: 1, receiver: { kind: 'session', sessionId: destinationSessionId },
                sources: [{ sourceSessionId, delivered: SESSION_FOLLOW_ZERO_FRONTIER_V1 }],
                content: { t: 'plain', v: { v: 1, enabled: true,
                    filter: normalizeSessionListFilterV1({ homeServerIds: [target.homeId], scope: 'all_accessible',
                        show: ['sessions'], startedBy: ['you', 'other_account', 'triggers', 'agents'] }), policy: { preset: 'important' } } },
            }] }));
            app.get('/v2/account/session-follow-preferences', async () => ({ assigned: false, direct: false, team: false, group: false }));
            app.get(`/v2/sessions/${destinationSessionId}/follows/sessions`, async () => ({ sources: [] }));
            app.get(`/v2/sessions/${destinationSessionId}/delivery-mutes`, async () => ({ scopes: [] }));
            app.get('/v2/sessions', async () => { listReads += 1; return {
                sessions: [destination, ...otherSessions].map(createCompactSessionListRowFixture), nextCursor: null, hasNext: false,
            }; });
            app.post('/v2/sessions/read-batch', async request => createSessionReadBatchResponseFixture({
                request: request.body, sessions: [destination, ...otherSessions],
            }));
            app.get(SESSION_MANAGER_NOTICE_HTTP_PATH_V1, async request => {
                if ((request.query as { sessionId?: string }).sessionId !== requesterSessionId) return { notices: [], nextCursor: null };
                noticeReads.push(request.headers.authorization);
                if (request.headers.authorization !== requesterAuthorization) return { notices: [], nextCursor: null };
                return { notices: noticePending ? [{ sessionId: requesterSessionId, revision: noticeRevision, state: 'pending' }] : [], nextCursor: null };
            });
            app.get(`/v2/sessions/${requesterSessionId}`, async (request, reply) => {
                expect(request.headers.authorization).toBe(requesterAuthorization);
                requesterSessionReads += 1;
                if (requesterSessionReadMode === 'forbidden') return reply.code(403).send({ error: 'session_access_forbidden' });
                return V2SessionByIdResponseSchema.parse({
                    session: requesterSessionReadMode === 'unconfirmed' ? { ...requesterSession, metadata: '{}' } : requesterSession,
                });
            });
            app.post(`/v2/sessions/${requesterSessionId}/pending`, async request => {
                expect(request.headers.authorization).toBe(requesterAuthorization);
                const body = z.object({ localId: z.string() }).parse(request.body);
                noticeDeliveries.push(body.localId);
                return { didWrite: true, message: { localId: body.localId } };
            });
            app.patch(`/v2/sessions/${requesterSessionId}`, async request => {
                expect(request.headers.authorization).toBe(requesterAuthorization);
                expect(SessionMetadataTuplePatchV1Schema.parse(request.body)).toMatchObject({ mode: 'owner' });
                return { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: 2 }, agentState: { version: 0 } };
            });
            app.post(sessionManagerNoticeAcknowledgementPathV1(requesterSessionId), async (request, reply) => {
                expect(request.headers.authorization).toBe(requesterAuthorization);
                const { revision } = z.object({ revision: z.number() }).parse(request.body);
                noticeAcks.push(revision);
                noticePending = false;
                return reply.code(204).send();
            });
            app.post('/v2/follows/pending-receivers', async () => {
                pendingReceiverReads += 1;
                return { ok: true, v: 1, sessionIds: pendingReceiverIds };
            });
            app.post('/v2/sessions/:sessionId/follows/inactive-observations', async request => {
                recoveryRequests.push((request.params as { sessionId: string }).sessionId);
                return { ok: false, v: 1, error: 'forbidden' };
            });
            app.get(`/v2/sessions/${destinationSessionId}`, async () => ({ session: destination }));
            app.get(`/v2/sessions/${sourceSessionId}`, async () => {
                if (holdDuringHydration) destination = { ...destination,
                    metadata: JSON.stringify({ ...metadata, sessionExplicitStopV1: explicitStop }) };
                return { session: source };
            });
            app.get(`/v1/sessions/${sourceSessionId}/messages`, async () => ({ messages: [], hasMore: false,
                nextBeforeSeq: null, nextAfterSeq: null }));
            // Home HTTP is the boundary: terminal recovery now verifies one
            // Turn original and uses ordinary generated Pending before resume.
            app.post(`/v2/sessions/${sourceSessionId}/follows/occurrence-routes`, async request => {
                expect(SessionFollowObserveSourceRoutesRequestV1Schema.parse(request.body)).toEqual({
                    v: 1, destinationSessionId, sourceTurn: { id: sourceTurnId, status: 'failed' },
                });
                return SessionFollowObserveSourceRoutesResponseV1Schema.parse({ ok: true, v: 1,
                    sourceSessionId, routes: [observation] });
            });
            app.post(`/v2/sessions/${destinationSessionId}/pending`, async request => {
                const body = request.body;
                if (!body || typeof body !== 'object') throw new Error('Missing generated Follow input');
                const delivery = SessionFollowInputV1Schema.parse(Reflect.get(body, 'followDeliveryV1'));
                expect(delivery).toEqual({ v: 1, delivery: 'wake', event: { kind: 'failed_or_stopped' },
                    original: { sourceSessionId, sourceTurn: { id: sourceTurnId, status: 'failed' } } });
                admittedTurns.push(delivery);
                return { didWrite: true };
            });
            app.post(`/v2/sessions/${destinationSessionId}/follows/inactive-observations`, async (request, reply) => {
                recoveryRequests.push(destinationSessionId);
                expect(request.headers['x-happier-request-purpose']).toBe('session-follow:receiver-recovery');
                observationReads.push(request.body);
                if (!homeAvailable) return reply.code(503).send({ error: 'unavailable' });
                if (!targetAdmitted) return { ok: false, v: 1, error: 'forbidden' };
                return SessionFollowObserveInactiveResponseV1Schema.parse({ ok: true, v: 1, sessionId: destinationSessionId, target,
                    currentSourceSessionIds: [sourceSessionId], observations: [observation] });
            });
            app.post(`/v2/sessions/${destinationSessionId}/follows/acknowledge`, async request => {
                acknowledged.push(request.body);
                return { ok: true, v: 1 };
            });
            app.post(`/v2/sessions/${requesterSessionId}/follows/inactive-observations`, async (request, reply) => {
                requesterFollowReads.push(request.headers.authorization);
                const signedStart = request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER];
                if (signedStart) {
                    scopedFollowReads.push({ signedStart, signature: request.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER], body: request.body });
                    if (!requesterMachineAccess) return reply.code(403).send({ ok: false, v: 1, error: 'forbidden' });
                }
                return SessionFollowObserveInactiveResponseV1Schema.parse({
                    ok: true, v: 1, sessionId: requesterSessionId,
                    target: { ...target, accountId: requesterAccountId, sessionId: requesterSessionId },
                    currentSourceSessionIds: signedStart ? [sourceSessionId] : [],
                    observations: signedStart ? [{ sourceSessionId, destinationSessionId: requesterSessionId, relation: 'follower',
                        policy: observation.policy, delivered: observation.delivered, observed: observation.observed }] : [],
                });
            });
            const homeOrigin = new URL(resolveServerHttpBaseUrl()).origin;
            const restoreHttp = installAxiosFastifyAdapter({ app, origin: homeOrigin, restoreSignedRequests: accessChange });
            const fetch = globalThis.fetch;
            const features = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
                const url = input instanceof Request ? input.url : String(input);
                return url === `${homeOrigin}/v1/features`
                    ? Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: target.homeId } } })
                    : fetch(input, init);
            });
            const launches: string[] = [];
            try {
                // Recreate only the daemon composition; durable Home observations stay unchanged.
                for (let daemonAttempt = 0; daemonAttempt < 2; daemonAttempt += 1) {
                    destination = { ...destination, active: false };
                    let running = false;
                    let requesterState: 'unavailable' | 'ready' | 'retired' | undefined;
                    let custodyFromDisk = false;
                    const accountSettingsVersions: (number | null)[] = [];
                    let changedSession: Parameters<ConnectedApiMachineForBootstrap['onSessionChanged']>[0] | undefined;
                    let followChanged: Parameters<ConnectedApiMachineForBootstrap['onSessionFollowRulesChanged']>[0] | undefined;
                    let connectOptions: { onConnect?: () => Promise<void> | void } | undefined;
                    let invalidateRules: ((change?: SessionFollowRuleInvalidation) => void) | undefined;
                    const feed = new ApiMachineClient(credentials.token, { id: machineId, encryptionMode: 'plain',
                        metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 }, undefined,
                    { resolveCurrentServerIdentityId: () => target.homeId });
                    feed.onConnectedServicesProjection(async () => {});
                    feed.onAccountSettingsVersionHint(hint => { accountSettingsVersions.push(hint.settingsVersion); });
                    const transport = { ...createApiMachineTransportFixture(),
                        setRPCHandlers: vi.fn(emptyMachineRpcLifecycleRegistration), registerLiveStreamRelayRoutes: vi.fn(),
                        connect: vi.fn((options: { onConnect?: () => Promise<void> | void }) => { connectOptions = options; }),
                        updateDaemonState: vi.fn(async () => 'published' as const),
                        updateMachineMetadata: vi.fn(async () => 'published' as const),
                        onSessionChanged: vi.fn((listener: NonNullable<typeof changedSession>) => {
                            changedSession = listener;
                            return () => { changedSession = undefined; };
                        }),
                        onSessionFollowRulesChanged: vi.fn((listener: NonNullable<typeof followChanged>) => {
                            // The bootstrap also registers the Discussion event presenter.
                            followChanged ??= listener;
                            const stop = feed.onSessionFollowRulesChanged(listener);
                            return () => { stop(); followChanged = undefined; };
                        }),
                        emitExternalSessionTranscriptUpdate: vi.fn(),
                        sendMachineLiveStreamRelayEnvelope: vi.fn(),
                        getPeerMediationMachineRpcHandlerManager: vi.fn(() => ({ invokeLocal: async () => ({ ok: true }) })),
                    };
                    // Machine socket and process spawn are external boundaries; scan, admission,
                    // source hydration and inactive resume remain the real bootstrap composition.
                    const machineClient = transport as unknown as ConnectedApiMachineForBootstrap;
                    const spawn = async (options: Parameters<BootstrapMachineSyncRuntimeParams['spawnSessionForInternalResume']>[0]): Promise<SpawnSessionResult> => {
                        expect(options.existingSessionId).toBe(destinationSessionId);
                        expect(options.executionAuthorization).toBeUndefined();
                        launches.push(destinationSessionId);
                        running = true;
                        destination = { ...destination, active: true };
                        return { type: 'success', sessionId: destinationSessionId };
                    };
                    const dispatcher = createSessionFollowOccurrenceDispatcher({ accountId, credentials, serverId: target.homeId,
                        serverHttpBaseUrl: new URL(resolveServerHttpBaseUrl()).origin, machineId, installationId,
                        signal: new AbortController().signal, isCurrent: async () => true,
                        subscribeInvalidation: listener => { invalidateRules = listener; return () => { invalidateRules = undefined; }; },
                        spawnSession: spawn, isSessionAlreadyRunning: async () => running,
                        resolveSourceKeyContext: async () => ({ serverIdentityId: target.homeId, authority: 'account_automation', surface: 'api' }),
                        isPersonalCurrent: () => false, dispatchPersonal: async () => {} });
                    const runtime = await bootstrapMachineSyncRuntime({
                        cliVersion: '0.0.0-test', machineId,
                        machine: { id: machineId, encryptionMode: 'plain', metadata: null, metadataVersion: 0,
                            daemonState: null, daemonStateVersion: 0 },
                        credentials, preferredHost: 'host.local', happyHomeDir: homeDir, happyLibDir: homeDir,
                        filesystemAccessPolicy: { kind: 'osUser' }, takeoverRequested: false, isShuttingDown: () => false,
                        createConnectedApiMachine: () => machineClient,
                        attachTransferRuntimeStatePublisher: async () => {}, startAutomationWorkerForMachine: () => null,
                        startMemoryWorkerForMachine: async () => null, startVoiceInferenceWorkerForMachine: async () => null,
                        spawnSession: spawn,
                        spawnSessionForInternalResume: async () => { throw new Error('A new Follow update is not retained recovery'); },
                        stopSession: async () => ({ status: 'stopped' }), isSessionAlreadyRunning: async () => running,
                        resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: target.homeId, machineId }),
                        dispatchSessionFollowOccurrence: async request => {
                            if ('observations' in request && request.scopedReceiver) {
                                scopedDispatches.push(request);
                                return { receiverSessionIds: [] };
                            }
                            if ('observations' in request) return dispatcher.dispatchReceiverRange(request);
                            if ('sourceSessionIdChanged' in request) return {
                                receiverSessionIds: await dispatcher.readReceiverSessionIds(request.sourceSessionIdChanged),
                            };
                            if ('accountFollowSourcesChanged' in request) return dispatcher.dispatchAccountSourceRange(request.accountFollowSourcesChanged);
                            throw new Error('Unexpected Follow request in receiver recovery');
                        },
                        readRequesterSessionCredentialBindings: async () => custodyFromDisk
                            ? await listRequesterSessionCredentialBindings({ happyHomeDir: homeDir, serverId: target.homeId, machineId, installationId })
                            : ({ status: 'ready', bindings: requesterState ? [{
                            sessionId: requesterSessionId, attribution: requesterAttribution,
                        }] : [] }),
                        // Stand in for the admitted requester Home with the ports this feed uses.
                        resolveRequesterSessionRuntimeContext: async () => requesterState === 'unavailable' ? null : ({
                            bootstrap: { attribution: requesterAttribution, credentials: requesterCredentials,
                                serverHttpBaseUrl: new URL(resolveServerHttpBaseUrl()).origin },
                            isCurrent: async () => requesterState === 'ready',
                            bindSessionFollowSourceReconciliation: () => {},
                        } satisfies Pick<RequesterSessionRuntimeContext, 'isCurrent' | 'bindSessionFollowSourceReconciliation'> & {
                            bootstrap: Pick<RequesterSessionRuntimeContext['bootstrap'],
                                'attribution' | 'credentials' | 'serverHttpBaseUrl'>;
                        }) as unknown as RequesterSessionRuntimeContext,
                        releaseRequesterSessionRuntimeContext: async () => {},
                        loadLocalSessionMetadataForHandoff: async () => null, beforeShutdown: async () => {}, requestShutdown: () => {},
                        directPeerServerLifecycle: null, directTransferRegistryHost: createCliRegistryHostV1(),
                        connectedServiceRefreshLoopHandle: null, connectedServiceQuotasLoopHandle: null,
                        daemonServerWorkScheduler: {} as never,
                    });
                    try {
                        if (!connectOptions?.onConnect) throw new Error('Machine connect callback missing');
                        const reconnect = async () => {
                            const before = recoveryRequests.length;
                            const beforeList = pendingReceiverReads;
                            // The real Account feed publishes its continuity reset before recovery.
                            invalidateRules?.({ full: true, continuityReset: true });
                            receiverHintBase += otherSessions.length + 1;
                            await (feed as unknown as { syncChangesOnConnect(options: { reason: 'reconnect' }): Promise<void> })
                                .syncChangesOnConnect({ reason: 'reconnect' });
                            await connectOptions!.onConnect!();
                            await vi.waitFor(() => expect(recoveryRequests.slice(before)).toHaveLength(pendingReceiverIds.length));
                            expect(recoveryRequests.slice(before), 'N inactive Sessions and K pending receivers require K observations')
                                .toEqual(pendingReceiverIds);
                            expect(pendingReceiverReads - beforeList, 'one Account-scoped pending receiver read per reconnect').toBe(1);
                        };
                        const pushFollowChange = async () => {
                            receiverHintBase += otherSessions.length + 1;
                            liveReceiverHintOnly = true;
                            try {
                                await (feed as unknown as { syncChangesOnConnect(options: { reason: 'live' }): Promise<void> })
                                    .syncChangesOnConnect({ reason: 'live' });
                            } finally { liveReceiverHintOnly = false; }
                        };
                        pendingReceiverIds = [];
                        await reconnect();
                        expect(launches).toHaveLength(daemonAttempt);
                        pendingReceiverIds = [destinationSessionId];
                        destination = { ...destination, metadata: JSON.stringify({ ...metadata, sessionExplicitStopV1: explicitStop }) };
                        await reconnect();
                        expect(launches).toHaveLength(daemonAttempt);
                        destination = { ...destination, metadata: JSON.stringify(metadata), archivedAt: 1 };
                        await reconnect();
                        expect(launches).toHaveLength(daemonAttempt);
                        destination = { ...destination, archivedAt: null };
                        homeAvailable = false;
                        await reconnect();
                        expect(launches).toHaveLength(daemonAttempt);
                        const readsBeforeFailure = observationReads.length;
                        await expect(Promise.resolve(pushFollowChange())).resolves.toBeUndefined();
                        expect(observationReads, 'a failed receiver hint is consumed once instead of replaying the Account page')
                            .toHaveLength(readsBeforeFailure + 1);
                        vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] });
                        try { await vi.advanceTimersByTimeAsync(60_000); }
                        finally { vi.useRealTimers(); }
                        expect(observationReads, 'failure adds no recovery requests until another real trigger')
                            .toHaveLength(readsBeforeFailure + 1);
                        homeAvailable = true;
                        // The first lifetime proves reconnect wake; the recreated
                        // daemon below proves the exact change-feed wake path.
                        if (daemonAttempt === 0) {
                            await reconnect();
                            expect(admittedTurns.length, JSON.stringify([...new Set(followHomeRequests)])).toBeGreaterThan(0);
                            expect(launches).toHaveLength(1);
                        }
                        const launchesBeforeChanges = launches.length;
                        expect(changedSession).toBeTypeOf('function');
                        if (!changedSession) throw new Error('Exact changed Session subscription missing');
                        if (!followChanged) throw new Error('Exact Follow subscription missing');
                        const observationCount = observationReads.length;
                        for (let cursor = 1; cursor <= 100; cursor++) {
                            await changedSession({ sessionId: destinationSessionId, cursor });
                        }
                        vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] });
                        try { await vi.advanceTimersByTimeAsync(60_000); }
                        finally { vi.useRealTimers(); }
                        expect(observationReads, 'unrelated Session arrivals and an idle minute do not observe Follow')
                            .toHaveLength(observationCount);
                        expect(launches).toHaveLength(launchesBeforeChanges);
                        if (discussionOnly) {
                            const eventServices = createProductionPluginInvocationServiceOwners({
                                installedHostEventAccount: { serverId: target.homeId, accountId },
                            });
                            const watchLifetime = new AbortController();
                            const discussion = { eventId: HAPPIER_DISCUSSION_INVALIDATED_HOST_EVENT_ID_V1,
                                scope: { kind: 'account' } } as const;
                            const listen = (requesterAccountId: string, requesterHome: string, receiver: string[]) => eventServices.createServices({
                                plugin: { id: 'acme.discussions', version: '1' }, contribution: { id: 'listen', qualifiedId: 'acme.discussions/actions/listen' },
                                occurrenceId: 'discussion-test', correlationId: 'discussion-test', surface: 'agent',
                                session: { id: destinationSessionId }, signal: watchLifetime.signal, isOccurrenceCurrent: () => !watchLifetime.signal.aborted,
                                actionRequestAttributionV1: { requestRef: 'request', requester: { accountId: requesterAccountId, serverId: requesterHome },
                                    persona: { serverId: target.homeId, sessionId: destinationSessionId }, origin: null },
                            }, eventServices.createOrdinaryServiceBinding('discussion-test', 'discussion-test')).events.host.subscribe(discussion,
                                event => { receiver.push(event.payload.discussionId); });
                            const matching: string[] = [];
                            const foreignAccount: string[] = [];
                            const foreignHome: string[] = [];
                            listen(accountId, target.homeId, matching);
                            listen('another-account', target.homeId, foreignAccount);
                            listen(accountId, 'another-home', foreignHome);
                            const release = vi.fn(async () => {});
                            runtimeLeaseMocks.tryAcquireAuthoritativePluginRuntimeRegistryLease.mockReturnValue({
                                registry: { stableEventsBroker: eventServices.stableEventsBroker }, release,
                            });
                            try {
                                const profileReads = followHomeRequests.filter(request => request === 'GET /v1/account/profile').length;
                                pendingDiscussion = { id: 'private-read-state', resource: false };
                                await pushFollowChange();
                                expect(matching).toEqual([]);
                                pendingDiscussion = { id: 'affected-discussion', resource: true };
                                await pushFollowChange();
                                await vi.waitFor(() => expect(matching).toEqual(['affected-discussion']));
                                expect(foreignAccount).toEqual([]);
                                expect(foreignHome).toEqual([]);
                                expect(release).toHaveBeenCalled();
                                expect(followHomeRequests.filter(request => request === 'GET /v1/account/profile')).toHaveLength(profileReads);
                            } finally {
                                pendingDiscussion = undefined;
                                runtimeLeaseMocks.tryAcquireAuthoritativePluginRuntimeRegistryLease.mockReset();
                                watchLifetime.abort();
                                await eventServices.dispose();
                            }
                            return;
                        }
                        if (accessChange) {
                            const hint = { full: false, workflowRunIds: [], receiverSessionIds: [requesterSessionId], requesterOnly: true } as const;
                            const trackingKey = legacyPidSessionTrackingKey(12_351);
                            await writeSessionMarker({ trackingKey, pid: 12_351, processStartTimeMs: 1,
                                happySessionId: requesterSessionId,
                                respawn: { version: 1, directory: homeDir, permissionMode: 'read-only' },
                                scopedSessionRequester: { homeServerIdentityId: target.homeId, attribution: requesterAttribution,
                                    sessionKeyDigest: 'c'.repeat(64), picks: {}, start: { v: 1, token: 'signed-start', binding: {
                                        actionId: 'session.spawn_new', authentication: { kind: 'account', tokenEpoch: 1 },
                                        accountEncryptionMode: 'e2ee', accountId: requesterAccountId, custodianAccountId: accountId,
                                        serverIdentityId: target.homeId, machineId, installationId, restrictedTarget: true,
                                        restrictedSessionSpawnCodec: true,
                                        requestId: 'start', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId },
                                    } } },
                            });
                            // Work sign-in custody is the input here. The live journey separately proved its withdrawal.
                            requesterState = 'ready';
                            const before = requesterFollowReads.length;
                            await followChanged(hint);
                            expect(requesterFollowReads.slice(before)).toEqual([requesterAuthorization]);
                            requesterState = undefined;
                            expect(await readSessionMarker(trackingKey)).toMatchObject({ scopedSessionRequester: { attribution: requesterAttribution } });
                            const beforeRestrictedHint = followHomeRequests.length;
                            await followChanged(hint);
                            expect(followHomeRequests.slice(beforeRestrictedHint), 'the exact guest receiver still needs observation after Work sign-in is dropped')
                                .toContain(`POST /v2/sessions/${requesterSessionId}/follows/inactive-observations`);
                            expect(requesterFollowReads.slice(before + 1)).toEqual([`Bearer ${credentials.token}`]);
                            expect(scopedFollowReads).toEqual([{ signedStart: 'signed-start', signature: expect.any(String),
                                body: { v: 1, machineId, installationId } }]);
                            expect(scopedDispatches).toEqual([expect.objectContaining({ destinationSessionId: requesterSessionId,
                                scopedReceiver: expect.objectContaining({ accountId: requesterAccountId }),
                                observations: [expect.objectContaining({ sourceSessionId, destinationSessionId: requesterSessionId })] })]);
                            expect(followHomeRequests.slice(beforeRestrictedHint).filter(request => request.includes('/follows/')))
                                .toEqual([`POST /v2/sessions/${requesterSessionId}/follows/inactive-observations`]);

                            requesterState = 'ready';
                            await followChanged(hint);
                            expect(requesterFollowReads.at(-1)).toBe(requesterAuthorization);
                            requesterState = undefined;
                            requesterMachineAccess = false;
                            await followChanged(hint);
                            expect(scopedFollowReads).toHaveLength(2);
                            expect(scopedDispatches).toHaveLength(1);

                            // Full access came back, but no App has brought their sign-in again: the kept start still serves this Session.
                            requesterMachineAccess = true;
                            for (const [index, state] of (['unavailable', 'retired'] as const).entries()) {
                                requesterState = state;
                                await followChanged(hint);
                                expect(scopedFollowReads, state).toHaveLength(3 + index);
                                expect(scopedDispatches, state).toHaveLength(2 + index);
                            }
                            return;
                        }
                        if (daemonAttempt === 0) {
                            // A crash left the requester Session's custody file empty, so its requester is
                            // unknown: its notice and Follow wait and never read as the installed Account.
                            const damagedCustodyPath = requesterSessionCredentialPath({ happyHomeDir: homeDir,
                                sessionId: requesterSessionId, attribution: requesterAttribution });
                            await writePrivateOwnerFile({ path: damagedCustodyPath, contents: '' });
                            custodyFromDisk = true;
                            noticeHint = 'alone';
                            const followReadsBeforeDamagedCustody = requesterFollowReads.length;
                            await expect(pushFollowChange(), 'an unreadable requester file does not refuse the Account page').resolves.toBeUndefined();
                            expect(await readAccountChangesCursor(accountId)).toBe(receiverHintBase + 1);
                            expect(noticeReads, 'an unknown requester never reads its notice as the installed Account').toEqual([]);
                            expect(requesterFollowReads, 'an unknown requester never reads its Follow as the installed Account')
                                .toHaveLength(followReadsBeforeDamagedCustody);
                            expect(noticePending).toBe(true);
                            expect(await readFile(damagedCustodyPath, 'utf8')).toBe('');
                            custodyFromDisk = false;
                            await rm(damagedCustodyPath);
                            requesterState = 'unavailable';
                            noticeHint = 'with-other-work';
                            const observationsBeforeNotice = observationReads.length;
                            const settingsBeforeNotice = accountSettingsVersions.length;
                            await expect(pushFollowChange(), 'a pending requester notice does not refuse the Account page').resolves.toBeUndefined();
                            expect(observationReads).toHaveLength(observationsBeforeNotice + 1);
                            expect(accountSettingsVersions.slice(settingsBeforeNotice)).toEqual([42]);
                            expect(await readAccountChangesCursor(accountId)).toBe(receiverHintBase + 3);
                            expect(noticeReads).toEqual([]);
                            expect(noticeDeliveries).toEqual([]);
                            expect(noticePending).toBe(true);
                            expect(noticeAcks).toEqual([]);

                            const warn = vi.spyOn(logger, 'warn');
                            try {
                                requesterState = 'ready';
                                for (const mode of ['unconfirmed', 'forbidden'] as const) {
                                    requesterSessionReadMode = mode;
                                    noticeSettingsVersion += 1;
                                    const observationsBeforeRefusal = observationReads.length;
                                    const requesterFollowBeforeRefusal = requesterFollowReads.length;
                                    await expect(pushFollowChange(), `a ${mode} manager notice does not refuse the Account page`)
                                        .resolves.toBeUndefined();
                                    expect(observationReads).toHaveLength(observationsBeforeRefusal + 1);
                                    expect(requesterFollowReads.slice(requesterFollowBeforeRefusal), 'the same requester still reconciles Follow')
                                        .toEqual([requesterAuthorization]);
                                    expect(accountSettingsVersions.at(-1)).toBe(noticeSettingsVersion);
                                    expect(await readAccountChangesCursor(accountId)).toBe(receiverHintBase + 3);
                                    expect(noticeReads.at(-1)).toBe(requesterAuthorization);
                                    expect(noticeDeliveries).toEqual([]);
                                    expect(noticeAcks).toEqual([]);
                                    expect(noticePending).toBe(true);
                                    expect(warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
                                        sessionId: requesterSessionId,
                                        error: expect.objectContaining(mode === 'unconfirmed'
                                            ? { message: 'manager_notice_unconfirmed' }
                                            : { code: 'session_access_forbidden' }),
                                    }));
                                }
                                expect(accountSettingsVersions.slice(settingsBeforeNotice)).toEqual([42, 43, 44]);
                                expect(noticeReads).toEqual([requesterAuthorization, requesterAuthorization]);

                                // ORCH-RUNTIME, 2026-12-14 17:08 UTC: preserve definite retirement
                                // while letting the Account feed page advance.
                                noticeHint = 'alone';
                                requesterState = 'retired';
                                const readsBeforeRetirement = requesterSessionReads;
                                const followReadsBeforeRetirement = requesterFollowReads.length;
                                await expect(pushFollowChange()).resolves.toBeUndefined();
                                expect(await readAccountChangesCursor(accountId)).toBe(receiverHintBase + 1);
                                expect(requesterSessionReads).toBe(readsBeforeRetirement);
                                expect(requesterFollowReads).toHaveLength(followReadsBeforeRetirement);
                                expect(noticeReads).toEqual([requesterAuthorization, requesterAuthorization]);
                                expect(noticeDeliveries).toEqual([]);
                                expect(noticeAcks).toEqual([]);
                                expect(noticePending).toBe(true);
                                expect(warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
                                    sessionId: requesterSessionId,
                                    error: expect.objectContaining({ code: 'manager_notice_requester_context_retired' }),
                                }));
                            } finally {
                                warn.mockRestore();
                            }
                            requesterState = 'ready';
                            requesterSessionReadMode = 'ready';
                            await pushFollowChange();
                            expect(noticeDeliveries).toEqual([`manager-notice:${requesterSessionId}:relation-${noticeRevision}:${sourceSessionId}`]);
                            expect(noticeAcks).toEqual([noticeRevision]);
                            expect(noticePending).toBe(false);
                            await pushFollowChange();
                            expect(noticeDeliveries).toHaveLength(1);
                            expect(noticeReads.every(authorization => authorization === requesterAuthorization)).toBe(true);
                            noticeHint = undefined;
                            requesterState = undefined;
                        }
                        const scansBeforeUnrelatedChange = listReads;
                        await changedSession({ sessionId: 'c123456789012345678901236', cursor: 1 });
                        expect(listReads).toBe(scansBeforeUnrelatedChange);
                        expect(launches).toHaveLength(launchesBeforeChanges);
                        targetAdmitted = false;
                        await pushFollowChange();
                        expect(launches).toHaveLength(launchesBeforeChanges);
                        targetAdmitted = true;
                        holdDuringHydration = true;
                        publishSourceTurn(`held-source-turn-${daemonAttempt}`);
                        await pushFollowChange();
                        expect(launches).toHaveLength(launchesBeforeChanges);
                        holdDuringHydration = false;
                        destination = { ...destination, metadata: JSON.stringify(metadata) };
                        const observationsBeforeSourceChange = observationReads.length;
                        publishSourceTurn(`receiver-wake-turn-${daemonAttempt}`);
                        await pushFollowChange();
                        expect(observationReads, 'one real Follow invalidation demands one observation')
                            .toHaveLength(observationsBeforeSourceChange + 1);
                        expect(launches).toHaveLength(daemonAttempt + 1);
                        await reconnect();
                        const readsBeforeSourceDiscovery = observationReads.length;
                        const admissionsBeforeSourceDiscovery = admittedTurns.length;
                        // A new terminal Turn is new source work; replaying the
                        // same accepted original must not create another input.
                        publishSourceTurn(`fresh-source-turn-${daemonAttempt}`);
                        await changedSession({ sessionId: sourceSessionId, cursor: 101 });
                        expect(observationReads, 'a known private-rule source uses its narrow range, not receiver-wide recovery')
                            .toHaveLength(readsBeforeSourceDiscovery);
                        expect(admittedTurns.length, 'source discovery still reaches real original admission')
                            .toBeGreaterThan(admissionsBeforeSourceDiscovery);
                        await changedSession({ sessionId: 'c123456789012345678901236', cursor: 102 });
                        expect(observationReads, 'a source with no admitted range does not observe the receiver')
                            .toHaveLength(readsBeforeSourceDiscovery);
                        vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] });
                        try { await vi.advanceTimersByTimeAsync(60_000); }
                        finally { vi.useRealTimers(); }
                        expect(observationReads, 'settled source discovery has no periodic receiver recovery')
                            .toHaveLength(readsBeforeSourceDiscovery);
                    } finally { dispatcher.dispose(); await retireMachineSyncRuntimeAttempt(runtime); await feed.shutdown(); }
                }
                expect(observationReads).toContainEqual({ v: 1, machineId, installationId });
                expect(launches).toEqual([destinationSessionId, destinationSessionId]);
                expect(admittedTurns.length).toBeGreaterThanOrEqual(2);
                // A launch is not accepted native input. The resumed host retains hydration,
                // dispatch/currentness and source-progress ACK responsibility.
                expect(acknowledged).toEqual([]);
            } finally { features.mockRestore(); restoreHttp(); await app.close(); }
        });
    });

    it('starts machine sync with token-only credentials through the admitted Home route before Account settings are admitted', async ({ onTestFinished }) => {
        usageLimitRecoveryMutationCustodyMocks.create.mockClear();
        runtimeLeaseMocks.tryAcquireAuthoritativePluginRuntimeRegistryLease.mockReset();
        const featureRequests: string[] = [];
        const home = fastify();
        home.get('/v1/features', async request => {
            featureRequests.push(request.url);
            const peerFeatures = createPeerMediationServerFeatures({ rpcDirectPeerEnabled: false, tunnelServerRoutedEnabled: true });
            return { ...peerFeatures, features: { ...peerFeatures.features, providers: createProviderServerFeatures(true).features.providers } };
        });
        const runtimeOrigin = await home.listen({ port: 0, host: '127.0.0.1' });
        onTestFinished(() => home.close());
        const nativeFetch = globalThis.fetch;
        // External network boundary: canonical identity is unreachable on this device;
        // requests to the admitted runtime route still use a real HTTP server and parser.
        vi.stubGlobal('fetch', ((input, init) => {
            const url = input instanceof Request ? input.url : String(input);
            if (!url.startsWith(`${runtimeOrigin}/`)) return Promise.reject(new TypeError('canonical_home_unreachable'));
            return nativeFetch(input, init);
        }) satisfies typeof fetch);
        onTestFinished(() => { vi.unstubAllGlobals(); });
        const featureStore = createServerUrlServerFeaturesSnapshotStore({ serverUrl: runtimeOrigin });
        expect(await featureStore.refresh()).toMatchObject({ status: 'ready' });
        const token = [
            Buffer.from('{}').toString('base64url'),
            Buffer.from(JSON.stringify({ sub: 'account-token-only' })).toString('base64url'),
            'signature',
        ].join('.');
        const automationWorker: AutomationWorkerHandle = {
            stop: vi.fn(),
            refreshAssignments: vi.fn(async () => {}),
            catchUp: vi.fn(async () => {}),
            pause: vi.fn(),
            resume: vi.fn(),
            handleServerUpdate: vi.fn(),
            liveWorkProducer: { read: () => ({ coverage: 'complete', items: [] }), subscribe: () => () => {} },
        };
        let isShuttingDown = false;
        const onUpdateRef: { current: ((update: unknown) => void) | null } = {
            current: null,
        };
        const fakeConnectedApiMachine = {
            ...createApiMachineTransportFixture(),
            setRPCHandlers: vi.fn(emptyMachineRpcLifecycleRegistration),
            registerLiveStreamRelayRoutes: vi.fn(),
            onUpdate: vi.fn((listener: (update: unknown) => void) => {
                onUpdateRef.current = listener;
                return () => {};
            }),
            connect: vi.fn(),
            updateDaemonState: vi.fn(async () => {}),
            updateMachineMetadata: vi.fn(async () => {}),
            emitExternalSessionTranscriptUpdate: vi.fn(),
            sendMachineLiveStreamRelayEnvelope: vi.fn(),
            getPeerMediationMachineRpcHandlerManager: vi.fn(() => ({
                invokeLocal: async () => ({ ok: true }),
            })),
        };
        const connectedApiMachine = fakeConnectedApiMachine as unknown as ConnectedApiMachineForBootstrap;
        const startAutomationWorkerForMachine = vi.fn(() => automationWorker);
        const startMemoryWorkerForMachine = vi.fn(async (): Promise<MemoryWorkerHandle | null> => null);
        const startVoiceInferenceWorkerForMachine = vi.fn(async (): Promise<VoiceInferenceWorkerHandle | null> => null);
        const deviceLocalSecretStorage = {
            sealJson: vi.fn(() => 'sealed'),
            openJson: vi.fn(() => null),
            deriveOpaqueIdentity: vi.fn(() => 'a'.repeat(64)),
        } as never;
        const machine: Machine = {
            id: 'machine-token-only',
            encryptionMode: 'plain',
            metadata: null,
            metadataVersion: 0,
            daemonState: null,
            daemonStateVersion: 0,
        };

        const result = await runWithServerHttpBaseUrl(runtimeOrigin, () => bootstrapMachineSyncRuntime({
            cliVersion: '0.0.0-test',
            machineId: machine.id,
            machine,
            credentials: { token, encryption: null },
            deviceLocalSecretStorage,
            preferredHost: 'host.local',
            happyHomeDir: '/tmp/happy-home',
            happyLibDir: '/tmp/happy-lib',
            filesystemAccessPolicy: { kind: 'osUser' },
            takeoverRequested: false,
            isShuttingDown: () => isShuttingDown,
            createConnectedApiMachine: vi.fn(() => connectedApiMachine),
            attachTransferRuntimeStatePublisher: vi.fn(async () => {}),
            startAutomationWorkerForMachine,
            startMemoryWorkerForMachine,
            spawnSessionForInternalResume: vi.fn(async (): Promise<SpawnSessionResult> => ({ type: 'success', sessionId: 'sess-1' })),
            spawnSession: vi.fn(async (): Promise<SpawnSessionResult> => ({ type: 'success', sessionId: 'sess-1' })),
            stopSession: vi.fn(async () => ({ status: 'stopped' as const })),
            isSessionAlreadyRunning: vi.fn(async () => false),
            loadLocalSessionMetadataForHandoff: vi.fn(async () => null),
            beforeShutdown: vi.fn(async () => {}),
            requestShutdown: vi.fn(),
            directPeerServerLifecycle: null,
            directTransferRegistryHost: createCliRegistryHostV1(),
            connectedServiceRefreshLoopHandle: null,
            connectedServiceQuotasLoopHandle: null,
            daemonServerWorkScheduler: {} as never,
            startVoiceInferenceWorkerForMachine,
            getServerFeaturesSnapshot: featureStore.getSnapshot,
            subscribeServerFeaturesSnapshot: featureStore.subscribe,
            peerMediationMachineRpc: {
                accountId: 'account-token-only',
                nowMs: () => 1_000,
            },
        }));

        expect(result.apiMachine).toBe(connectedApiMachine);
        onTestFinished(() => retireMachineSyncRuntimeAttempt(result));
        expect(featureRequests).toEqual(['/v1/features']);
        expect(fakeConnectedApiMachine.onPeerTcpTunnelRelayEnvelope).toHaveBeenCalledOnce();
        expect(fakeConnectedApiMachine.connect).toHaveBeenCalledOnce();
        expect(startAutomationWorkerForMachine).toHaveBeenCalledWith(machine.id);
        expect(startMemoryWorkerForMachine).toHaveBeenCalledWith(machine.id);
        expect(startVoiceInferenceWorkerForMachine).toHaveBeenCalledWith(machine.id, 'account-token-only');
        expect(result.daemonSessionMutationCustody).not.toBeNull();
        expect(usageLimitRecoveryMutationCustodyMocks.create).toHaveBeenCalledWith({
            credentials: { token, encryption: null },
        });
        expect(fakeConnectedApiMachine.onAccountSettingsVersionHint).toHaveBeenCalledOnce();
        expect(
            fakeConnectedApiMachine.onPendingSessionActivationHint,
        ).toHaveBeenCalledOnce();

        const rpcHandlers = fakeConnectedApiMachine.setRPCHandlers.mock.calls[0]?.[0] as Record<string, unknown>;
        const rpcDeps = fakeConnectedApiMachine.setRPCHandlers.mock.calls[0]?.[1];
        if (!rpcDeps?.providerRpc || !rpcDeps.stageUsageLimitRecoveryMutation) {
            throw new Error('Expected Provider and durable-mutation RPC dependencies');
        }
        expect(result.providerOperationsProducer).not.toBeNull();
        expect(result.providerOperationsProducer?.machineServices).toBe(
            rpcDeps.providerRpc.services,
        );
        expect(rpcHandlers.abandonSpawnSessionByNonce)
            .toEqual(expect.any(Function));
        expect(rpcHandlers.sessionSpawnV1OutcomeRequired).toBe(true);
        expect(rpcDeps.deviceLocalSecretStorage).toBe(
            deviceLocalSecretStorage,
        );
        const usageLimitRecoveryMutation = {
            v: 1,
            sessionId: 'session-1',
            mutationId: 'mutation-1',
            fieldId: 'runtime.usageLimitRecovery',
            deliveryClass: 'durable_required',
            op: { kind: 'clear' },
            source: 'daemon',
            observedAt: 1,
        } as const;
        const rawSession = V2SessionByIdResponseSchema.parse({
            session: {
                id: 'session-1',
                seq: 0,
                createdAt: 1,
                updatedAt: 1,
                active: false,
                activeAt: 1,
                encryptionMode: 'plain',
                metadata: '{}',
                metadataVersion: 1,
                agentState: null,
                agentStateVersion: 0,
                dataEncryptionKey: null,
            },
        }).session;
        await expect(rpcDeps.stageUsageLimitRecoveryMutation({
            mutation: usageLimitRecoveryMutation,
            rawSession,
        })).resolves.toBeUndefined();
        expect(usageLimitRecoveryMutationCustodyMocks.stage).toHaveBeenCalledWith({
            mutation: usageLimitRecoveryMutation,
            rawSession,
        });
        await expect(rpcDeps.providerRpc.services.mutateConnection({
            action: 'delete',
            connectionId: ProviderConnectionIdSchema.parse('connection-1'),
            machineId: 'another-machine',
        })).resolves.toMatchObject({ status: 'error', error: { code: 'provider_not_enabled_on_machine' } });
        const previewMigrationRequest = {
            machineId: machine.id,
            sourceProfileId: 'company',
            reviewedMapping: {
                connection: {
                    v: 1,
                    id: ProviderConnectionIdSchema.parse('pc_company'),
                    source: {
                        kind: 'custom',
                        template: {
                            v: 1,
                            name: 'Company gateway',
                            endpointTemplates: [{
                                id: 'chat',
                                protocol: 'openai-chat',
                                baseUrl: 'https://gateway.example/v1',
                                capabilities: {
                                    streaming: 'unknown',
                                    toolRoundTrips: 'unknown',
                                    statefulResponses: 'unknown',
                                    reasoningControls: 'unknown',
                                },
                            }],
                            catalog: {
                                source: 'manual',
                                manualModelPolicy: 'allowed',
                            },
                        },
                    },
                    role: 'named',
                    displayName: 'Company gateway',
                    displayNameMode: 'custom',
                    deployment: { kind: 'external' },
                    revision: 0,
                    createdAt: 10,
                    updatedAt: 10,
                },
                credentialMoves: [],
                routingEnvironmentVariableNames: ['OPENAI_BASE_URL'],
                manualModelIds: ['company-model'],
            },
        } satisfies Parameters<
            typeof rpcDeps.providerRpc.services.previewProfileMigration
        >[0];
        await expect(
            rpcDeps.providerRpc.services.previewProfileMigration(previewMigrationRequest),
        // The concrete migration service is present; this fixture has no admitted
        // settings. Feature policy is enforced by the RPC admission owner.
        ).resolves.toMatchObject({ status: 'error', error: { code: 'provider_settings_invalid' } });

        const receiveUpdate = onUpdateRef.current;
        if (!receiveUpdate) throw new Error('Expected machine update listener');
        const lifecycleUpdate = {
            body: {
                t: 'automation-run-state-changed',
                runId: 'run-1',
                automationId: 'automation-1',
                runCause: {
                    kind: 'trigger',
                    triggerId: 'trigger-schedule-1',
                    triggerRevision: 1,
                    triggerKind: 'schedule',
                    occurrenceKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
                    occurredAt: 1,
                    evidence: { scheduledFor: 1 },
                },
                previousState: null,
                currentState: 'queued',
                transitionedAt: 1,
                claimedByMachineId: null,
            },
        } as const;
        const releaseWithoutBroker = vi.fn(async () => {});
        runtimeLeaseMocks.tryAcquireAuthoritativePluginRuntimeRegistryLease.mockReturnValueOnce({
            registry: {},
            release: releaseWithoutBroker,
        });
        receiveUpdate(lifecycleUpdate);
        await vi.waitFor(() => expect(releaseWithoutBroker).toHaveBeenCalledOnce());
        expect(automationWorker.handleServerUpdate).toHaveBeenCalledWith(lifecycleUpdate);

        const publishHostEventEnvelope = vi.fn();
        const releaseWithBroker = vi.fn(async () => {});
        runtimeLeaseMocks.tryAcquireAuthoritativePluginRuntimeRegistryLease.mockReturnValueOnce({
            registry: { stableEventsBroker: { publishHostEventEnvelope } },
            release: releaseWithBroker,
        });
        // A cancellation that landed after dispatch permission can only be
        // published as uncertain, so `cause` is the whole reason a plugin
        // observer can tell it apart from ordinary uncertainty. Dropping it
        // here would silently downgrade the observation.
        const causedLifecycleUpdate = {
            body: {
                t: 'automation-run-state-changed',
                runId: 'run-1',
                automationId: 'automation-1',
                runCause: {
                    kind: 'trigger',
                    triggerId: 'trigger-schedule-1',
                    triggerRevision: 1,
                    triggerKind: 'schedule',
                    occurrenceKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
                    occurredAt: 2,
                    evidence: { scheduledFor: 2 },
                },
                previousState: 'running',
                currentState: 'outcome_uncertain',
                transitionedAt: 2,
                claimedByMachineId: 'machine-1',
                transitionCause: 'cancelledAfterDispatchPermitted',
            },
        } as const;
        receiveUpdate(causedLifecycleUpdate);
        expect(automationWorker.handleServerUpdate).toHaveBeenCalledTimes(2);
        expect(publishHostEventEnvelope).toHaveBeenCalledWith({
            eventId: '@happier/automation/run-state-changed',
            scope: { kind: 'account' },
            payload: {
                runId: 'run-1',
                automationId: 'automation-1',
                runCause: {
                    kind: 'trigger',
                    triggerId: 'trigger-schedule-1',
                    triggerRevision: 1,
                    triggerKind: 'schedule',
                    occurrenceKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
                    occurredAt: 2,
                    evidence: { scheduledFor: 2 },
                },
                previousState: 'running',
                currentState: 'outcome_uncertain',
                transitionedAt: 2,
                claimedByMachineId: 'machine-1',
                transitionCause: 'cancelledAfterDispatchPermitted',
            },
        });
        await vi.waitFor(() => expect(releaseWithBroker).toHaveBeenCalledOnce());
        const deletionUpdate = {
            body: { t: 'automation-delete', automationId: 'automation-1', deletedAt: 3 },
        } as const;
        receiveUpdate(deletionUpdate);
        expect(automationWorker.handleServerUpdate).toHaveBeenLastCalledWith(deletionUpdate);

        isShuttingDown = true;
        receiveUpdate(lifecycleUpdate);
        receiveUpdate(deletionUpdate);
        expect(runtimeLeaseMocks.tryAcquireAuthoritativePluginRuntimeRegistryLease).toHaveBeenCalledTimes(2);
        expect(automationWorker.handleServerUpdate).toHaveBeenCalledTimes(3);
    });

    it('does not start machine-bound workers without a machine client', async () => {
        const startAutomationWorkerForMachine = vi.fn((): AutomationWorkerHandle => ({
            stop: vi.fn(),
            refreshAssignments: vi.fn(async () => {}),
            catchUp: vi.fn(async () => {}),
            pause: vi.fn(),
            resume: vi.fn(),
            handleServerUpdate: vi.fn(),
            liveWorkProducer: { read: () => ({ coverage: 'complete', items: [] }), subscribe: () => () => {} },
        }));
        const memoryWorker: MemoryWorkerHandle = {
            stop: vi.fn(),
            waitForReady: async () => {},
            reloadSettings: vi.fn(async () => {}),
            clearIndex: vi.fn(async () => {}),
            ensureUpToDate: vi.fn(async () => {}),
      removeSessions: vi.fn(async () => {}),
      reconcileRetainedSessionAccess: vi.fn(async () => {}),
      listIndexedSessionIds: vi.fn(() => []),
      applySessionArchivedState: vi.fn(async () => {}),
            getSettings: vi.fn(() => DEFAULT_MEMORY_SETTINGS),
            getEmbeddingsDiagnostics: vi.fn(() =>
                buildUnavailableMemoryEmbeddingsDiagnostics(DEFAULT_MEMORY_SETTINGS.embeddings),
            ),
            getWorkerStatus: vi.fn(() => ({
                state: 'idle' as const,
                lastTickAtMs: null,
                lastInventoryAtMs: null,
                currentSessionId: null,
                currentPhase: null,
            })),
            borrowSearchIndexReaders: () => { throw new Error('Memory search is outside this fixture'); },
            getTier1DbPath: vi.fn(() => null),
            getDeepDbPath: vi.fn(() => null),
        };
        const startMemoryWorkerForMachine = vi.fn(async (): Promise<MemoryWorkerHandle> => memoryWorker);
        const startVoiceInferenceWorkerForMachine = vi.fn(async (): Promise<VoiceInferenceWorkerHandle | null> => null);
        const createConnectedApiMachine = vi.fn(() => null);
        const attachTransferRuntimeStatePublisher = vi.fn(async () => {});
        const machine: Machine = {
            id: 'machine-disabled',
            encryptionKey: new Uint8Array(),
            encryptionVariant: 'legacy',
            metadata: null,
            metadataVersion: 0,
            daemonState: null,
            daemonStateVersion: 0,
        };

        const result = await bootstrapMachineSyncRuntime({
            cliVersion: '0.0.0-test',
            machineId: 'machine-disabled',
            machine,
            preferredHost: 'host.local',
            happyHomeDir: '/tmp/happy-home',
            happyLibDir: '/tmp/happy-lib',
            filesystemAccessPolicy: { kind: 'osUser' },
            takeoverRequested: false,
            isShuttingDown: () => false,
            createConnectedApiMachine,
            attachTransferRuntimeStatePublisher,
            startAutomationWorkerForMachine,
            startMemoryWorkerForMachine,
            spawnSessionForInternalResume: vi.fn(async (): Promise<SpawnSessionResult> => ({ type: 'success', sessionId: 'sess-1' })),
            spawnSession: vi.fn(async (): Promise<SpawnSessionResult> => ({ type: 'success', sessionId: 'sess-1' })),
            stopSession: vi.fn(async () => ({ status: 'stopped' as const })),
            isSessionAlreadyRunning: vi.fn(async () => false),
            loadLocalSessionMetadataForHandoff: vi.fn(async () => null),
            beforeShutdown: vi.fn(async () => {}),
            requestShutdown: vi.fn(),
            directPeerServerLifecycle: null,
            directTransferRegistryHost: createCliRegistryHostV1(),
            connectedServiceRefreshLoopHandle: null,
            connectedServiceQuotasLoopHandle: null,
            daemonServerWorkScheduler: {} as never,
            startVoiceInferenceWorkerForMachine,
        });

        expect(createConnectedApiMachine).toHaveBeenCalledTimes(1);
        expect(attachTransferRuntimeStatePublisher).not.toHaveBeenCalled();
        expect(startAutomationWorkerForMachine).not.toHaveBeenCalled();
        expect(startMemoryWorkerForMachine).not.toHaveBeenCalled();
        expect(result).toEqual({
            apiMachine: null,
            apiMachineForSessions: null,
            automationWorker: null,
            roleActivations: null,
            daemonConnectivityCoordinator: null,
            daemonSessionMutationCustody: null,
            stopProviderAccountSettings: expect.any(Function),
            refreshPeerMediationEndpointPublication: expect.any(Function),
            cancelInactiveSessionUsageLimitRecoveryAfterExplicitStop: expect.any(Function),
            recoverWaitingSessionStart: expect.any(Function),
            disposeInactiveSessionUsageLimitRecovery: expect.any(Function),
            providerOperationsProducer: null,
            machineConnectionStateCleanup: null,
            stopPeerMediationLoopbackServer: expect.any(Function),
            stopMachineIrohAcceptor: expect.any(Function),
            resumeMachineConnectionPublications: expect.any(Function),
        });
    });

    it('retires resources already created by an aborted bootstrap attempt', async () => {
        const workerStopFailure = new Error('automation-worker-stop-failure');
        const worker: AutomationWorkerHandle = {
            stop: vi.fn(() => {
                throw workerStopFailure;
            }),
            refreshAssignments: vi.fn(async () => {}),
            catchUp: vi.fn(async () => {}),
            pause: vi.fn(),
            resume: vi.fn(),
            handleServerUpdate: vi.fn(),
            liveWorkProducer: { read: () => ({ coverage: 'complete', items: [] }), subscribe: () => () => {} },
        };
        const sharedMutationCustody = {
            stageStopHold: async () => { throw new Error('Unexpected stop hold in this fixture'); },
            flushStopHold: async () => { throw new Error('Unexpected stop hold in this fixture'); },
            bindRecoveredJournals: vi.fn(async () => ({
                boundSessionIds: [],
                retainedSessionIds: [],
            })),
            close: vi.fn(async () => {}),
            stage: vi.fn(async () => {}),
            stageWorkState: vi.fn(async () => {}),
            stageTranscriptMessage: async () => { throw new Error('Unexpected recording attachment in this fixture'); },
            stageTranscriptEvent: vi.fn(async () => ({ persisted: true as const, delivered: true })),
        };
        const memoryFailure = new Error('memory-bootstrap-failure');
        const fakeConnectedApiMachine = createApiMachineTransportFixture();
        const machine: Machine = {
            id: 'machine-aborted-bootstrap',
            encryptionMode: 'plain',
            metadata: null,
            metadataVersion: 0,
            daemonState: null,
            daemonStateVersion: 0,
        };

        await expect(bootstrapMachineSyncRuntime({
            cliVersion: '0.0.0-test',
            machineId: machine.id,
            machine,
            credentials: { token: 'token', encryption: null },
            daemonSessionMutationCustody: sharedMutationCustody,
            preferredHost: 'host.local',
            happyHomeDir: '/tmp/happy-home',
            happyLibDir: '/tmp/happy-lib',
            filesystemAccessPolicy: { kind: 'osUser' },
            takeoverRequested: false,
            isShuttingDown: () => false,
            createConnectedApiMachine: vi.fn(() => fakeConnectedApiMachine as unknown as ConnectedApiMachineForBootstrap),
            attachTransferRuntimeStatePublisher: vi.fn(async () => {}),
            startAutomationWorkerForMachine: vi.fn(() => worker),
            startMemoryWorkerForMachine: vi.fn(async () => {
                throw memoryFailure;
            }),
            startVoiceInferenceWorkerForMachine: vi.fn(async (): Promise<VoiceInferenceWorkerHandle | null> => null),
            spawnSessionForInternalResume: vi.fn(async (): Promise<SpawnSessionResult> => ({ type: 'success', sessionId: 'sess-1' })),
            spawnSession: vi.fn(async (): Promise<SpawnSessionResult> => ({ type: 'success', sessionId: 'sess-1' })),
            stopSession: vi.fn(async () => ({ status: 'stopped' as const })),
            isSessionAlreadyRunning: vi.fn(async () => false),
            loadLocalSessionMetadataForHandoff: vi.fn(async () => null),
            beforeShutdown: vi.fn(async () => {}),
            requestShutdown: vi.fn(),
            directPeerServerLifecycle: null,
            directTransferRegistryHost: createCliRegistryHostV1(),
            connectedServiceRefreshLoopHandle: null,
            connectedServiceQuotasLoopHandle: null,
            daemonServerWorkScheduler: {} as never,
        })).rejects.toBe(memoryFailure);

        expect(worker.stop).toHaveBeenCalledOnce();
        expect(fakeConnectedApiMachine.shutdown).toHaveBeenCalledOnce();
        expect(sharedMutationCustody.close).not.toHaveBeenCalled();
    });

    it('retires the machine client when projection subscription aborts bootstrap before workers start', async () => {
        const attachmentFailure = new Error('projection-subscription-failure');
        const fakeConnectedApiMachine = createApiMachineTransportFixture();
        const onConnectedServicesProjection = vi.fn(() => { throw attachmentFailure; });
        const machine: Machine = {
            id: 'machine-attachment-failure',
            encryptionMode: 'plain',
            metadata: null,
            metadataVersion: 0,
            daemonState: null,
            daemonStateVersion: 0,
        };
        const startAutomationWorkerForMachine = vi.fn();

        await expect(bootstrapMachineSyncRuntime({
            cliVersion: '0.0.0-test',
            machineId: machine.id,
            machine,
            credentials: { token: 'token', encryption: null },
            preferredHost: 'host.local',
            happyHomeDir: '/tmp/happy-home',
            happyLibDir: '/tmp/happy-lib',
            filesystemAccessPolicy: { kind: 'osUser' },
            takeoverRequested: false,
            isShuttingDown: () => false,
            createConnectedApiMachine: vi.fn(() => ({ ...fakeConnectedApiMachine, onConnectedServicesProjection }) as unknown as ConnectedApiMachineForBootstrap),
            reconcileConnectedServicesProjection: async () => {},
            attachTransferRuntimeStatePublisher: vi.fn(async () => {}),
            startAutomationWorkerForMachine,
            startMemoryWorkerForMachine: vi.fn(async (): Promise<MemoryWorkerHandle | null> => null),
            startVoiceInferenceWorkerForMachine: vi.fn(async (): Promise<VoiceInferenceWorkerHandle | null> => null),
            spawnSessionForInternalResume: vi.fn(async (): Promise<SpawnSessionResult> => ({ type: 'success', sessionId: 'sess-1' })),
            spawnSession: vi.fn(async (): Promise<SpawnSessionResult> => ({ type: 'success', sessionId: 'sess-1' })),
            stopSession: vi.fn(async () => ({ status: 'stopped' as const })),
            isSessionAlreadyRunning: vi.fn(async () => false),
            loadLocalSessionMetadataForHandoff: vi.fn(async () => null),
            beforeShutdown: vi.fn(async () => {}),
            requestShutdown: vi.fn(),
            directPeerServerLifecycle: null,
            directTransferRegistryHost: createCliRegistryHostV1(),
            connectedServiceRefreshLoopHandle: null,
            connectedServiceQuotasLoopHandle: null,
            daemonServerWorkScheduler: {} as never,
        })).rejects.toBe(attachmentFailure);

        expect(fakeConnectedApiMachine.shutdown).toHaveBeenCalledOnce();
        expect(startAutomationWorkerForMachine).not.toHaveBeenCalled();
    });

    /**
     * A retired attempt kept its inactive usage-limit recovery timers armed, so the failed
     * attempt could still wake a probe and stage durable session work after a replacement
     * attempt hydrated the same durable store.
     */
    it('paces inactive usage-limit recovery and stops waking it on retirement', async ({ onTestFinished }) => {
        const storedRecoveryIntents = new Map<string, unknown>();
        const inactiveUsageLimitRecoveryStore = {
            read: (sessionId: string) => storedRecoveryIntents.get(sessionId) ?? null,
            readAll: () => Array.from(storedRecoveryIntents.entries()),
            write: (sessionId: string, intent: unknown) => {
                storedRecoveryIntents.set(sessionId, intent);
            },
        };
        const fakeConnectedApiMachine = {
            ...createApiMachineTransportFixture(),
            setRPCHandlers: vi.fn(emptyMachineRpcLifecycleRegistration),
            registerLiveStreamRelayRoutes: vi.fn(),
            connect: vi.fn(),
            updateDaemonState: vi.fn(async () => {}),
            updateMachineMetadata: vi.fn(async () => {}),
            emitExternalSessionTranscriptUpdate: vi.fn(),
            getPeerMediationMachineRpcHandlerManager: vi.fn(() => ({
                invokeLocal: async () => ({ ok: true }),
            })),
        };
        const machine: Machine = {
            id: 'machine-retired-recovery',
            encryptionMode: 'plain',
            metadata: null,
            metadataVersion: 0,
            daemonState: null,
            daemonStateVersion: 0,
        };

        const runtime = await bootstrapMachineSyncRuntime({
            cliVersion: '0.0.0-test',
            machineId: machine.id,
            machine,
            credentials: { token: 'token', encryption: null },
            preferredHost: 'host.local',
            happyHomeDir: '/tmp/happy-home',
            happyLibDir: '/tmp/happy-lib',
            filesystemAccessPolicy: { kind: 'osUser' },
            takeoverRequested: false,
            isShuttingDown: () => false,
            createConnectedApiMachine: vi.fn(() => fakeConnectedApiMachine as unknown as ConnectedApiMachineForBootstrap),
            attachTransferRuntimeStatePublisher: vi.fn(async () => {}),
            startAutomationWorkerForMachine: vi.fn((): AutomationWorkerHandle => ({
                stop: vi.fn(),
                refreshAssignments: vi.fn(async () => {}),
                catchUp: vi.fn(async () => {}),
                pause: vi.fn(),
                resume: vi.fn(),
                handleServerUpdate: vi.fn(),
                liveWorkProducer: { read: () => ({ coverage: 'complete', items: [] }), subscribe: () => () => {} },
            })),
            startMemoryWorkerForMachine: vi.fn(async (): Promise<MemoryWorkerHandle | null> => null),
            startVoiceInferenceWorkerForMachine: vi.fn(async (): Promise<VoiceInferenceWorkerHandle | null> => null),
            spawnSessionForInternalResume: vi.fn(async (): Promise<SpawnSessionResult> => ({ type: 'success', sessionId: 'sess-1' })),
            spawnSession: vi.fn(async (): Promise<SpawnSessionResult> => ({ type: 'success', sessionId: 'sess-1' })),
            stopSession: vi.fn(async () => ({ status: 'stopped' as const })),
            isSessionAlreadyRunning: vi.fn(async () => false),
            loadLocalSessionMetadataForHandoff: vi.fn(async () => null),
            beforeShutdown: vi.fn(async () => {}),
            requestShutdown: vi.fn(),
            directPeerServerLifecycle: null,
            directTransferRegistryHost: createCliRegistryHostV1(),
            connectedServiceRefreshLoopHandle: null,
            connectedServiceQuotasLoopHandle: null,
            daemonServerWorkScheduler: {} as never,
            inactiveUsageLimitRecoveryStore,
        });

        const scheduleInactiveCheck = (
            fakeConnectedApiMachine.setRPCHandlers.mock.calls[0]?.[1] as {
                scheduleInactiveSessionUsageLimitRecoveryCheck?: (input: {
                    sessionId: string;
                    recovery: Record<string, unknown>;
                    runCheckNow: () => Promise<unknown>;
                }) => Promise<void> | void;
            }
        ).scheduleInactiveSessionUsageLimitRecoveryCheck;
        onTestFinished(() => runtime.disposeInactiveSessionUsageLimitRecovery());
        const armRecovery = async (sessionId: string, resetAtMs: number, runCheckNow: () => Promise<unknown>) => {
            await scheduleInactiveCheck?.({
                sessionId,
                recovery: {
                    v: 1,
                    issueFingerprint: `usage-limit:codex:${sessionId}:100:${resetAtMs}`,
                    status: 'waiting',
                    resumePromptMode: 'off',
                    armedAtMs: Date.now(),
                    resetAtMs,
                    nextCheckAtMs: resetAtMs,
                    attemptCount: 0,
                    maxAttempts: 3,
                    lastProbeError: null,
                    selectedAuth: { kind: 'native' },
                },
                runCheckNow,
            });
        };

        const startTimes: number[] = [];
        const probe = async () => {
            startTimes.push(Date.now());
            return { ok: true, status: 'resumed' };
        };
        const resetAtMs = Date.now() + 40;
        for (const id of ['sess-1', 'sess-2', 'sess-3']) await armRecovery(id, resetAtMs, probe);
        await vi.waitFor(() => expect(startTimes).toHaveLength(3), { timeout: 5_000 });
        expect(startTimes[0]).toBeGreaterThanOrEqual(resetAtMs);
        expect(startTimes[1] - startTimes[0]).toBeGreaterThanOrEqual(950);
        expect(startTimes[2] - startTimes[1]).toBeGreaterThanOrEqual(950);

        await retireMachineSyncRuntimeAttempt(runtime);

        const afterRetirement = vi.fn(async () => ({ ok: true, status: 'ready' }));
        await armRecovery('sess-after-retirement', Date.now() + 40, afterRetirement);
        await new Promise((resolve) => setTimeout(resolve, 200));

        expect(afterRetirement).not.toHaveBeenCalled();
    });

    it('updates server-work connectivity and rebinds retained usage custody on every online transition', async ({ onTestFinished }) => {
        usageLimitRecoveryMutationCustodyMocks.bindRecoveredJournals.mockClear();
        const presentation = new RuntimeAuthRecoveryScheduler({ nowMs: () => Date.now(),
            recover: async () => { throw new Error('Terminal presentation must not recover a Provider'); } });
        onTestFinished(() => presentation.dispose());
        let receiverAvailable = false;
        let presentationRequests = 0;
        let admittedPresentations = 0;
        await presentation.beginClassifiedFailure({ reportId: 'runtime-auth-report:bootstrap-presentation',
            sessionId: 'presentation-session', switchesThisTurn: 0,
            classification: { kind: 'usage_limit', serviceId: 'happier.agent.codex/openai-codex', profileId: 'fixture',
                groupId: null, resetsAtMs: null, planType: null, rateLimits: null, source: 'structured_provider_error' } });
        await presentation.cancel({ sessionId: 'presentation-session' });
        const unavailable = createDeferred<void>();
        presentation.schedulePendingVisibleEventDrain({ delayMs: 0, onError: () => unavailable.resolve(),
            // External Session delivery boundary; the presentation scheduler remains real.
            deliver: async () => {
                presentationRequests += 1;
                if (!receiverAvailable) throw Object.assign(new Error('Session unavailable'), { code: 'session_unavailable' });
                admittedPresentations += 1;
            } });
        await unavailable.promise;
        let quiescing = false;
        let connectionStateListener: ((state: ManagedConnectionState) => void) | null = null;
        const pauseExternalSessionPassiveFollow = vi.fn(async () => {});
        const resumeExternalSessionPassiveFollow = vi.fn(async () => {});
        const automationWorker: AutomationWorkerHandle = {
            stop: vi.fn(),
            refreshAssignments: vi.fn(async () => {}),
            catchUp: vi.fn(async () => {}),
            pause: vi.fn(),
            resume: vi.fn(),
            handleServerUpdate: vi.fn(),
            liveWorkProducer: { read: () => ({ coverage: 'complete', items: [] }), subscribe: () => () => {} },
        };
        const fakeConnectedApiMachine = {
            ...createApiMachineTransportFixture(),
            setRPCHandlers: vi.fn(() => ({
                connectivityResources: [{
                    name: 'externalSessionPassiveFollow',
                    pause: pauseExternalSessionPassiveFollow,
                    resume: resumeExternalSessionPassiveFollow,
                }],
            })),
            registerLiveStreamRelayRoutes: vi.fn(),
            onConnectionStateChange: vi.fn((listener: (state: ManagedConnectionState) => void) => {
                connectionStateListener = listener;
                return () => {};
            }),
            connect: vi.fn(),
            updateDaemonState: vi.fn(async () => {}),
            updateMachineMetadata: vi.fn(async () => {}),
            emitExternalSessionTranscriptUpdate: vi.fn(),
            sendMachineLiveStreamRelayEnvelope: vi.fn(),
            getPeerMediationMachineRpcHandlerManager: vi.fn(() => ({
                invokeLocal: async () => ({ ok: true }),
            })),
        };
        // Test harness boundary: bootstrap accepts the concrete ApiMachineClient class, so this fixture supplies only methods the bootstrap path calls.
        const connectedApiMachine = fakeConnectedApiMachine as unknown as ConnectedApiMachineForBootstrap;
        const setDaemonServerWorkOnline = vi.fn();
        const onMachineConnectionOnline = vi.fn(async () => {});
        const machine: Machine = {
            id: 'machine-1',
            encryptionKey: new Uint8Array(32).fill(7),
            encryptionVariant: 'legacy',
            metadata: null,
            metadataVersion: 0,
            daemonState: null,
            daemonStateVersion: 1,
        };

        const params = {
            cliVersion: '0.0.0-test',
            machineId: 'machine-1',
            machine,
            credentials: {
                token: 'token',
                encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
            },
            preferredHost: 'host.local',
            happyHomeDir: '/tmp/happy-home',
            happyLibDir: '/tmp/happy-lib',
            filesystemAccessPolicy: { kind: 'osUser' as const },
            takeoverRequested: false,
            isShuttingDown: () => quiescing,
            createConnectedApiMachine: vi.fn(() => connectedApiMachine),
            attachTransferRuntimeStatePublisher: vi.fn(async () => {}),
            startAutomationWorkerForMachine: vi.fn(() => automationWorker),
            startMemoryWorkerForMachine: vi.fn(async (): Promise<MemoryWorkerHandle | null> => null),
            spawnSessionForInternalResume: vi.fn(async (): Promise<SpawnSessionResult> => ({ type: 'success', sessionId: 'sess-1' })),
            spawnSession: vi.fn(async (): Promise<SpawnSessionResult> => ({ type: 'success', sessionId: 'sess-1' })),
            stopSession: vi.fn(async () => ({ status: 'stopped' as const })),
            isSessionAlreadyRunning: vi.fn(async () => false),
            loadLocalSessionMetadataForHandoff: vi.fn(async () => null),
            beforeShutdown: vi.fn(async () => {}),
            requestShutdown: vi.fn(),
            directPeerServerLifecycle: null,
            directTransferRegistryHost: createCliRegistryHostV1(),
            connectedServiceRefreshLoopHandle: null,
            connectedServiceQuotasLoopHandle: null,
            daemonServerWorkScheduler: {} as never,
            startVoiceInferenceWorkerForMachine: vi.fn(async (): Promise<VoiceInferenceWorkerHandle | null> => null),
        } satisfies BootstrapMachineSyncRuntimeParams;

        await bootstrapMachineSyncRuntime(Object.assign(params, {
            setDaemonServerWorkOnline,
            onMachineConnectionOnline,
            wakeRuntimeAuthRecoveryPresentation: (sessionId?: string) => presentation.wakePendingVisibleEventDrain(sessionId),
        }));

        const applyConnectionState = requireManagedConnectionStateListener(connectionStateListener);
        expect(applyConnectionState).toEqual(expect.any(Function));
        applyConnectionState(createManagedConnectionState('offline'));
        expect(setDaemonServerWorkOnline).toHaveBeenLastCalledWith(false);
        expect(onMachineConnectionOnline).not.toHaveBeenCalled();
        await vi.waitFor(() => {
            expect(pauseExternalSessionPassiveFollow).toHaveBeenCalledTimes(1);
            expect(automationWorker.pause).toHaveBeenCalledTimes(1);
        });
        expect(resumeExternalSessionPassiveFollow).not.toHaveBeenCalled();
        expect(automationWorker.resume).not.toHaveBeenCalled();

        applyConnectionState(createManagedConnectionState('online'));
        expect(setDaemonServerWorkOnline).toHaveBeenLastCalledWith(true);
        await vi.waitFor(() => {
            expect(usageLimitRecoveryMutationCustodyMocks.bindRecoveredJournals).toHaveBeenCalledTimes(1);
            expect(onMachineConnectionOnline).toHaveBeenCalledTimes(1);
        });
        expect(usageLimitRecoveryMutationCustodyMocks.bindRecoveredJournals).toHaveBeenLastCalledWith([]);

        applyConnectionState(createManagedConnectionState('online'));
        await vi.waitFor(() => {
            expect(usageLimitRecoveryMutationCustodyMocks.bindRecoveredJournals).toHaveBeenCalledTimes(2);
        });
        expect(onMachineConnectionOnline).toHaveBeenCalledTimes(2);
        expect(pauseExternalSessionPassiveFollow).toHaveBeenCalledTimes(1);
        expect(resumeExternalSessionPassiveFollow).toHaveBeenCalledTimes(1);
        expect(automationWorker.pause).toHaveBeenCalledTimes(1);
        expect(automationWorker.resume).toHaveBeenCalledTimes(1);

        await new Promise(resolve => setTimeout(resolve, 0));
        const beforeReceiverChange = presentationRequests;
        const sessionChanged = fakeConnectedApiMachine.onSessionChanged.mock.calls[0]?.[0];
        if (!sessionChanged) throw new Error('Expected installed Session feed boundary');
        await sessionChanged({ sessionId: 'presentation-session', cursor: 1,
            followSourceChanged: false, followReceiverAvailabilityChanged: false });
        await sessionChanged({ sessionId: 'unrelated-session', cursor: 2,
            followSourceChanged: false, followReceiverAvailabilityChanged: true });
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(presentationRequests).toBe(beforeReceiverChange);
        receiverAvailable = true;
        await sessionChanged({ sessionId: 'presentation-session', cursor: 3,
            followSourceChanged: false, followReceiverAvailabilityChanged: true });
        await vi.waitFor(() => expect(admittedPresentations).toBe(1));
        expect(presentationRequests).toBe(beforeReceiverChange + 1);
        expect(presentation.readForSession('presentation-session')[0].pendingVisibleEvents ?? []).toEqual([]);

        quiescing = true;
        applyConnectionState(createManagedConnectionState('offline'));
        applyConnectionState(createManagedConnectionState('online'));
        await Promise.resolve();

        expect(setDaemonServerWorkOnline).toHaveBeenCalledTimes(3);
        expect(usageLimitRecoveryMutationCustodyMocks.bindRecoveredJournals).toHaveBeenCalledTimes(2);
        expect(onMachineConnectionOnline).toHaveBeenCalledTimes(2);
        expect(pauseExternalSessionPassiveFollow).toHaveBeenCalledTimes(1);
        expect(resumeExternalSessionPassiveFollow).toHaveBeenCalledTimes(1);
        expect(automationWorker.pause).toHaveBeenCalledTimes(1);
        expect(automationWorker.resume).toHaveBeenCalledTimes(1);
    });

    it.each([false, true])('starts the peer mediation machine RPC loopback route and publishes its endpoint on connect (withdrawal failure: %s)', async (failWithdrawal) => {
        const loopbackApp = fastify();
        await loopbackApp.listen({ host: '127.0.0.1', port: 0 });
        let now = 2_000;
        const stopPeerMediationLoopbackServer = vi.fn(async () => { await loopbackApp.close(); });
        const endpoint: PeerLoopbackEndpointCandidateV1 = {
            v: 1,
            routeKind: 'loopback_direct',
            url: 'http://127.0.0.1:46011',
            endpointFingerprint: 'endpoint_rpc_1',
            expiresAt: 602_000,
        };
        const startPeerMediationLoopbackServer = vi.fn(async () => ({
            app: loopbackApp,
            url: 'http://127.0.0.1:46011',
            endpoint,
            stop: stopPeerMediationLoopbackServer,
        }));
        const streamCaptureAdapter = {
            start: vi.fn(async () => ({ ok: false as const, reasonCode: 'capture_unavailable' })),
        };
        const connectOptionsRef: { current: { onConnect?: () => Promise<void> | void } | null } = { current: null };
        const existingTransferState: DaemonState['transfer'] = {
            supported: { import: true, export: true },
            listenerClasses: {
                loopback_http: { enabled: true, configured: true, active: true },
                tailscale_serve_https: { enabled: false, configured: false, active: false },
            },
            lifecycle: { mode: 'lazy_idle_shutdown', version: 1 },
        };
        let daemonState: DaemonState | null = {
            status: 'running',
            transfer: existingTransferState,
        };
        let quiescing = false;
        let publicationReceipt: Promise<void> | undefined;
        let rejectPublication = false;
        const updateDaemonState = vi.fn(async (handler: (state: DaemonState | null) => DaemonState) => {
            if (updateDaemonState.mock.calls.length === 1) {
                quiescing = true;
                return 'suppressed' as const;
            }
            if (rejectPublication) throw new Error('state publication unavailable');
            daemonState = handler(daemonState);
            await publicationReceipt;
            return 'published' as const;
        });
        const catchUp = vi.fn(async () => {});
        const firstMetadataPublicationStarted = createDeferred<void>();
        const firstMetadataPublication = createDeferred<'suppressed'>();
        const updateMachineMetadata = vi.fn(async () => {
            if (updateMachineMetadata.mock.calls.length === 1) {
                firstMetadataPublicationStarted.resolve();
                return await firstMetadataPublication.promise;
            }
            return 'published' as const;
        });
        const fakeConnectedApiMachine = {
            ...createApiMachineTransportFixture(),
            setRPCHandlers: vi.fn(emptyMachineRpcLifecycleRegistration),
            registerLiveStreamRelayRoutes: vi.fn(),
            connect: vi.fn((options: { onConnect?: () => Promise<void> | void }) => {
                connectOptionsRef.current = options;
            }),
            updateDaemonState,
            updateMachineMetadata,
            emitExternalSessionTranscriptUpdate: vi.fn(),
            sendMachineLiveStreamRelayEnvelope: vi.fn(),
            getPeerMediationMachineRpcHandlerManager: vi.fn(() => ({
                invokeLocal: async () => ({ ok: true }),
            })),
        };
        // Test harness boundary: bootstrap accepts the concrete ApiMachineClient class, so this fixture supplies only methods the bootstrap path calls.
        const connectedApiMachine = fakeConnectedApiMachine as unknown as ConnectedApiMachineForBootstrap;
        const createConnectedApiMachine = vi.fn(() => connectedApiMachine);
        const attachTransferRuntimeStatePublisher = vi.fn(async () => {});
        const startVoiceInferenceWorkerForMachine = vi.fn(async (): Promise<VoiceInferenceWorkerHandle | null> => null);
        const machine: Machine = {
            id: 'machine-1',
            encryptionKey: new Uint8Array(32).fill(7),
            encryptionVariant: 'legacy',
            metadata: null,
            metadataVersion: 0,
            daemonState,
            daemonStateVersion: 1,
        };

        const params = Object.assign({
            cliVersion: '0.0.0-test',
            machineId: 'machine-1',
            machine,
            preferredHost: 'host.local',
            happyHomeDir: '/tmp/happy-home',
            happyLibDir: '/tmp/happy-lib',
            filesystemAccessPolicy: { kind: 'osUser' as const },
            takeoverRequested: false,
            isShuttingDown: () => quiescing,
            createConnectedApiMachine,
            attachTransferRuntimeStatePublisher,
            startAutomationWorkerForMachine: vi.fn((): AutomationWorkerHandle => ({
                stop: vi.fn(),
                refreshAssignments: vi.fn(async () => {}),
                catchUp,
                pause: vi.fn(),
                resume: vi.fn(),
                handleServerUpdate: vi.fn(),
                liveWorkProducer: { read: () => ({ coverage: 'complete', items: [] }), subscribe: () => () => {} },
            })),
            startMemoryWorkerForMachine: vi.fn(async (): Promise<MemoryWorkerHandle | null> => null),
            spawnSessionForInternalResume: vi.fn(async (): Promise<SpawnSessionResult> => ({ type: 'success', sessionId: 'sess-1' })),
            spawnSession: vi.fn(async (): Promise<SpawnSessionResult> => ({ type: 'success', sessionId: 'sess-1' })),
            stopSession: vi.fn(async () => ({ status: 'stopped' as const })),
            isSessionAlreadyRunning: vi.fn(async () => false),
            loadLocalSessionMetadataForHandoff: vi.fn(async () => null),
            beforeShutdown: vi.fn(async () => {}),
            requestShutdown: vi.fn(),
            directPeerServerLifecycle: null,
            directTransferRegistryHost: createCliRegistryHostV1(),
            connectedServiceRefreshLoopHandle: null,
            connectedServiceQuotasLoopHandle: null,
            daemonServerWorkScheduler: {} as never,
            startVoiceInferenceWorkerForMachine,
        }, {
            peerMediationMachineRpc: {
                accountId: 'account_1',
                serverFeatures: createPeerMediationServerFeatures({
                    rpcDirectPeerEnabled: true,
                    liveStreamDirectPeerEnabled: true,
                }),
                nowMs: () => Date.now(),
                endpointFingerprint: () => 'endpoint_rpc_1',
                stream: { captureAdapter: streamCaptureAdapter },
                startPeerMediationLoopbackServer,
            },
        });

        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        vi.setSystemTime(now);
        let result: BootstrapMachineSyncRuntimeResult | undefined;
        try {
            result = await bootstrapMachineSyncRuntime(params);
            expect(startVoiceInferenceWorkerForMachine).toHaveBeenCalledWith('machine-1', 'account_1');
            const connectOptions = connectOptionsRef.current;
            if (!connectOptions?.onConnect) throw new Error('expected machine connect options');
            await connectOptions.onConnect();

            expect(startPeerMediationLoopbackServer).toHaveBeenCalledWith(expect.objectContaining({
                expected: expect.objectContaining({
                    accountId: 'account_1',
                    machineId: 'machine-1',
                    flowKind: 'machine_rpc',
                    routeKind: 'loopback_direct',
                    endpointFingerprint: 'endpoint_rpc_1',
                }),
                rpc: expect.objectContaining({
                    rpcHandlerManager: expect.objectContaining({
                        invokeLocal: expect.any(Function),
                    }),
                }),
                stream: { captureAdapter: streamCaptureAdapter },
                expectedByFlow: expect.objectContaining({
                    live_stream: expect.objectContaining({
                        flowKind: 'live_stream',
                        routeKind: 'loopback_direct',
                        endpointFingerprint: 'endpoint_rpc_1',
                    }),
                }),
            }));
            expect(updateDaemonState).toHaveBeenCalled();
            // Endpoint admission runs first. Its suppression began shutdown,
            // so unrelated reconnect work must respect the existing stop signal.
            expect(catchUp).not.toHaveBeenCalled();
            expect(updateMachineMetadata).not.toHaveBeenCalled();
            expect(daemonState).not.toHaveProperty('peerMediation');
            expect(updateDaemonState).toHaveBeenCalledTimes(1);

            quiescing = false;
            const firstConnectionPublicationsResume = result.resumeMachineConnectionPublications();
            await firstMetadataPublicationStarted.promise;
            expect(updateMachineMetadata).toHaveBeenCalledTimes(1);
            const joiningConnectionPublicationsResume = result.resumeMachineConnectionPublications();
            firstMetadataPublication.resolve('suppressed');
            await Promise.all([firstConnectionPublicationsResume, joiningConnectionPublicationsResume]);
            expect(updateDaemonState).toHaveBeenCalledTimes(3);
            expect(updateMachineMetadata).toHaveBeenCalledTimes(2);
            expect(daemonState).toMatchObject({
                status: 'running',
                transfer: existingTransferState,
                peerMediation: {
                    loopback: {
                        endpoint: {
                            routeKind: 'loopback_direct',
                            endpointFingerprint: 'endpoint_rpc_1',
                        },
                        flows: {
                            machine_rpc: { active: true },
                            live_stream: { active: true },
                        },
                    },
                },
            });

            const writesBeforeRenewal = updateDaemonState.mock.calls.length;
            await vi.advanceTimersByTimeAsync(endpoint.expiresAt - 300_001 - Date.now());
            expect(daemonState?.peerMediation?.loopback?.endpoint).toEqual(endpoint);
            expect(updateDaemonState).toHaveBeenCalledTimes(writesBeforeRenewal);
            await vi.advanceTimersByTimeAsync(1);
            now = Date.now();
            expect(daemonState).toMatchObject({
                transfer: existingTransferState,
                peerMediation: { loopback: { endpoint: { ...endpoint, expiresAt: now + 600_000 } } },
            });
            expect(catchUp).toHaveBeenCalledTimes(2);
            expect(updateMachineMetadata).toHaveBeenCalledTimes(2);
            // An owner withdrawal arriving while the earlier advert is being
            // published must drain after its receipt, without waiting for reconnect.
            const heldReceipt = createDeferred<void>();
            publicationReceipt = heldReceipt.promise;
            await vi.advanceTimersByTimeAsync(300_000);
            now = Date.now();
            rejectPublication = failWithdrawal;
            await loopbackApp.close();
            publicationReceipt = undefined;
            heldReceipt.resolve();
            if (failWithdrawal) {
                await result.resumeMachineConnectionPublications();
                expect(daemonState?.peerMediation?.loopback).toBeDefined();
            } else {
                await vi.waitFor(() => expect(daemonState?.peerMediation?.loopback).toBeUndefined());
            }
            await result.stopPeerMediationLoopbackServer();
            expect(stopPeerMediationLoopbackServer).toHaveBeenCalledOnce();
            if (failWithdrawal) {
                // Once the listener is retired, the retained failure must
                // still reconcile on resume without another endpoint event.
                expect(daemonState?.peerMediation?.loopback).toBeDefined();
                rejectPublication = false;
                await result.resumeMachineConnectionPublications();
            }
            expect(daemonState?.peerMediation?.loopback).toBeUndefined();
            now += 600_000;
            await vi.advanceTimersByTimeAsync(600_000);
            await connectOptions.onConnect();
            expect(daemonState?.peerMediation?.loopback).toBeUndefined();
            expect(daemonState?.transfer).toEqual(existingTransferState);
        } finally {
            if (result) await retireMachineSyncRuntimeAttempt(result);
            await loopbackApp.close();
            vi.useRealTimers();
        }
    });

    it('passes usage-limit recovery callbacks to machine RPC handlers and admits inactive continuation through Pending', async ({ onTestFinished }) => {
        const credentials = {
            token: `e30.${Buffer.from(JSON.stringify({ sub: 'usage-recovery-account' })).toString('base64url')}.signature`,
            encryption: null,
        };
        // Account state is a real fixture, not a mocked readiness decision.
        // Only the Home HTTP boundary is replaced beneath warm/catalog owners.
        setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {},
            settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
            scopeKey: resolveAccountSettingsScopeKey(credentials) });
        const resumeSessionId = 'c123456789012345678901234';
        const issue = {
            v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit', code: 'usage_limit',
            agentId: 'claude', agentTurnId: 'interrupted-turn', occurredAt: 100,
            usageLimit: { v: 1, resetAtMs: 200, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' },
        } satisfies SessionRuntimeIssueV1;
        const recovery = {
            v: 1, status: 'paused', armedAtMs: 110, resetAtMs: 200, nextCheckAtMs: null,
            attemptCount: 1, maxAttempts: 3, lastProbeError: null, resumePromptMode: 'standard',
            issueFingerprint: buildUsageLimitIssueFingerprint(issue), selectedAuth: { kind: 'native' },
        } satisfies SessionUsageLimitRecoveryV1;
        const resumeMetadata = {
            machineId: 'machine-1', path: '/repo/from-raw', flavor: 'claude', claudeSessionId: 'vendor-ready',
            sessionUsageLimitRecoveryV1: recovery,
        };
        const resumeSession = createSessionRecordFixture({ id: resumeSessionId, active: false,
            encryptionMode: 'plain', metadata: JSON.stringify(resumeMetadata),
            latestTurnId: 'canonical-failed-turn', latestTurnStatus: 'failed', lastRuntimeIssue: issue });
        const pendingSubmissions: unknown[] = [];
        const app = fastify();
        app.get('/v1/account/encryption/currentness', async () => ({ mode: 'plain', version: 1,
            settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
        app.get('/v1/account/entity-rows/notification-channels', async () => ({ status: 'present', revision: 1,
            content: { t: 'plain', v: { v: 1, channels: [] } } }));
        app.get(`/v2/sessions/${resumeSessionId}`, async () => ({ session: resumeSession }));
        // The stopped turn worked for the Session's own Account, so it goes on as the owner's.
        for (const path of ['turns', 'messages']) {
            app.get(`/v1/sessions/${resumeSessionId}/${path}`, async request =>
                answerLatestTurnInputsRead(`${resolveServerHttpBaseUrl()}${request.url}`, resumeSessionId, 'canonical-failed-turn')?.data);
        }
        app.post(`/v2/sessions/${resumeSessionId}/pending`, async (request) => {
            pendingSubmissions.push(request.body);
            return { didWrite: true, terminal: false };
        });
        const restoreHttp = installAxiosFastifyAdapter({ app, origin: new URL(resolveServerHttpBaseUrl()).origin });
        let runtime: BootstrapMachineSyncRuntimeResult | undefined;
        onTestFinished(async () => {
            try { if (runtime) await retireMachineSyncRuntimeAttempt(runtime); }
            finally { restoreHttp(); resetActiveAccountSettingsSnapshotForTests(); await app.close(); }
        });
        let providerServerFeaturesSnapshot: CliServerFeaturesSnapshot | undefined = {
            status: 'error',
            reason: 'timeout',
        };
        const storedRecoveryIntents = new Map<string, unknown>([
            ['sess-hydrated', {
                v: 1,
                issueFingerprint: 'persisted-limit',
                status: 'waiting',
                resumePromptMode: 'standard',
                armedAtMs: 1_000,
                resetAtMs: 2_000,
                nextCheckAtMs: 2_000,
                attemptCount: 0,
                maxAttempts: 3,
                lastProbeError: null,
                selectedAuth: { kind: 'native' },
            }],
        ]);
        const inactiveUsageLimitRecoveryStore = {
            read: (sessionId: string) => storedRecoveryIntents.get(sessionId) ?? null,
            readAll: vi.fn(() => Array.from(storedRecoveryIntents.entries())),
            write: vi.fn((sessionId: string, intent: unknown) => {
                storedRecoveryIntents.set(sessionId, intent);
            }),
        };
        let machineConnectionStateListener: ((state: ManagedConnectionState) => void) | null = null;
        const fakeConnectedApiMachine = {
            ...createApiMachineTransportFixture(),
            setRPCHandlers: vi.fn(emptyMachineRpcLifecycleRegistration),
            registerLiveStreamRelayRoutes: vi.fn(),
            onConnectionStateChange: vi.fn((listener: (state: ManagedConnectionState) => void) => {
                machineConnectionStateListener = listener;
                return () => {
                    machineConnectionStateListener = null;
                };
            }),
            connect: vi.fn(),
            updateDaemonState: vi.fn(async () => {}),
            updateMachineMetadata: vi.fn(async () => {}),
            emitExternalSessionTranscriptUpdate: vi.fn(),
            getPeerMediationMachineRpcHandlerManager: vi.fn(() => ({
                invokeLocal: async () => ({ ok: true }),
            })),
        };
        const connectedApiMachine = fakeConnectedApiMachine as unknown as ConnectedApiMachineForBootstrap;
        const spawnSession = vi.fn(async (): Promise<SpawnSessionResult> => ({ type: 'success', sessionId: 'sess-ready' }));
        const cancelConnectedServiceRuntimeAuthRecovery = vi.fn(async () => ({ ok: true }));
        const awaitAgentSessionOpen = vi.fn();
        const onMachineConnectionOnline = vi.fn(async () => {
            providerServerFeaturesSnapshot = {
                status: 'ready',
                features: createProviderServerFeatures(true),
            };
            throw new Error('browser route refresh failed after feature recovery');
        });
        const machine: Machine = {
            id: 'machine-1',
            encryptionKey: new Uint8Array(32).fill(7),
            encryptionVariant: 'legacy',
            metadata: null,
            metadataVersion: 0,
            daemonState: null,
            daemonStateVersion: 1,
        };

        runtime = await bootstrapMachineSyncRuntime({
            cliVersion: '0.0.0-test',
            machineId: 'machine-1',
            machine,
            credentials,
            preferredHost: 'host.local',
            happyHomeDir: '/tmp/happy-home',
            happyLibDir: '/tmp/happy-lib',
            filesystemAccessPolicy: { kind: 'osUser' },
            takeoverRequested: false,
            isShuttingDown: () => false,
            createConnectedApiMachine: vi.fn(() => connectedApiMachine),
            attachTransferRuntimeStatePublisher: vi.fn(async () => {}),
            startAutomationWorkerForMachine: vi.fn((): AutomationWorkerHandle => ({
                stop: vi.fn(),
                refreshAssignments: vi.fn(async () => {}),
                catchUp: vi.fn(async () => {}),
                pause: vi.fn(),
                resume: vi.fn(),
                handleServerUpdate: vi.fn(),
                liveWorkProducer: { read: () => ({ coverage: 'complete', items: [] }), subscribe: () => () => {} },
            })),
            startMemoryWorkerForMachine: vi.fn(async (): Promise<MemoryWorkerHandle | null> => null),
            spawnSessionForInternalResume: spawnSession,
            spawnSession,
            stopSession: vi.fn(async () => ({ status: 'stopped' as const })),
            awaitAgentSessionOpen,
            isSessionAlreadyRunning: vi.fn(async () => false),
            loadLocalSessionMetadataForHandoff: vi.fn(async () => null),
            beforeShutdown: vi.fn(async () => {}),
            requestShutdown: vi.fn(),
            directPeerServerLifecycle: null,
            directTransferRegistryHost: createCliRegistryHostV1(),
            connectedServiceRefreshLoopHandle: null,
            connectedServiceQuotasLoopHandle: null,
            daemonServerWorkScheduler: {} as never,
            startVoiceInferenceWorkerForMachine: vi.fn(async (): Promise<VoiceInferenceWorkerHandle | null> => null),
            inactiveUsageLimitRecoveryStore,
            cancelConnectedServiceRuntimeAuthRecovery,
            getServerFeaturesSnapshot: () => providerServerFeaturesSnapshot,
            peerMediationMachineRpc: { serverFeatures: null },
            onMachineConnectionOnline,
        });

        const rpcDeps = fakeConnectedApiMachine.setRPCHandlers.mock.calls[0]?.[1] as {
            resumeInactiveSessionWhenUsageLimitReady?: (input: {
                sessionId: string;
                rawSession: Record<string, unknown>;
                metadata: Record<string, unknown>;
            }) => Promise<unknown>;
            scheduleInactiveSessionUsageLimitRecoveryCheck?: (input: {
                sessionId: string;
                recovery: Record<string, unknown>;
                runCheckNow: () => Promise<unknown>;
            }) => Promise<void> | void;
            cancelInactiveSessionUsageLimitRecoveryCheck?: unknown;
            cancelConnectedServiceRuntimeAuthRecovery?: unknown;
            awaitAgentSessionOpen?: unknown;
            providerRpc?: Readonly<{
                machineId: string;
                services: Readonly<{
                    probe: unknown;
                    models: unknown;
                    loadModel: unknown;
                    cancelModelLoad: unknown;
                    previewProfileMigration: unknown;
                    confirmProfileMigration: unknown;
                    confirmProfileMigrationConflict: unknown;
                }>;
                featureGate: Readonly<{
                    isEnabled: (featureId: 'providers') => boolean;
                }>;
            }>;
        };
        expect(rpcDeps.awaitAgentSessionOpen).toBe(awaitAgentSessionOpen);

        // Once to rebuild the waits early, once to arm their timers after the recovery runners are installed.
        expect(inactiveUsageLimitRecoveryStore.readAll).toHaveBeenCalledTimes(2);
        expect(rpcDeps.scheduleInactiveSessionUsageLimitRecoveryCheck).toEqual(expect.any(Function));
        expect(rpcDeps.cancelInactiveSessionUsageLimitRecoveryCheck).toEqual(expect.any(Function));
        expect(rpcDeps.cancelConnectedServiceRuntimeAuthRecovery).toBe(cancelConnectedServiceRuntimeAuthRecovery);
        expect(rpcDeps.providerRpc).toMatchObject({
            machineId: 'machine-1',
            services: {
                probe: expect.any(Function),
                models: expect.any(Function),
                loadModel: expect.any(Function),
                cancelModelLoad: expect.any(Function),
                previewProfileMigration: expect.any(Function),
                confirmProfileMigration: expect.any(Function),
                confirmProfileMigrationConflict: expect.any(Function),
            },
            featureGate: { isEnabled: expect.any(Function) },
        });
        expect(rpcDeps.providerRpc?.featureGate.isEnabled('providers')).toBe(false);

        requireManagedConnectionStateListener(machineConnectionStateListener)(createManagedConnectionState('online'));
        await vi.waitFor(() => expect(onMachineConnectionOnline).toHaveBeenCalledOnce());
        expect(rpcDeps.providerRpc?.featureGate.isEnabled('providers')).toBe(true);

        providerServerFeaturesSnapshot = {
            status: 'ready',
            features: createProviderServerFeatures(false),
        };
        expect(rpcDeps.providerRpc?.featureGate.isEnabled('providers')).toBe(false);

        providerServerFeaturesSnapshot = {
            status: 'ready',
            features: createPeerMediationServerFeatures(),
        };
        expect(rpcDeps.providerRpc?.featureGate.isEnabled('providers')).toBe(false);
        await rpcDeps.scheduleInactiveSessionUsageLimitRecoveryCheck?.({
            sessionId: 'sess-scheduled',
            recovery: {
                v: 1,
                issueFingerprint: 'scheduled-limit',
                status: 'waiting',
                resumePromptMode: 'standard',
                armedAtMs: 2_000,
                resetAtMs: 3_000,
                nextCheckAtMs: 3_000,
                attemptCount: 0,
                maxAttempts: 3,
                lastProbeError: null,
                selectedAuth: { kind: 'native' },
            },
            runCheckNow: vi.fn(async () => ({ status: 'waiting' })),
        });
        expect(storedRecoveryIntents.get('sess-scheduled')).toMatchObject({
            issueFingerprint: 'scheduled-limit',
        });
        await expect(rpcDeps.resumeInactiveSessionWhenUsageLimitReady?.({
            sessionId: resumeSessionId,
            rawSession: resumeSession,
            metadata: resumeMetadata,
        })).resolves.toEqual({ status: 'continued' });
        expect(pendingSubmissions).toEqual([expect.objectContaining({
            localId: expect.stringMatching(/^connected-service-continuation:/),
            requestedAction: { v: 1, kind: 'send_now' },
            content: { t: 'plain', v: expect.objectContaining({ role: 'user', content: {
                type: 'text', text: expect.any(String),
            } }) },
        })]);
        expect(pendingSubmissions[0]).not.toHaveProperty('deliveryMode');
        expect(spawnSession).not.toHaveBeenCalled();
    });

    it('binds server-relayed live-stream starts to the daemon capture source', async () => {
        let liveStreamRelayListener: ((payload: MachineLiveStreamRelayEnvelopeV1) => void) | null = null;
        let liveStreamRelayRoutes: {
            start: (startRequest: unknown) => Promise<{ ok: true; streamId: string } | { ok: false; reasonCode: string }>;
        } | null = null;
        let connectionStateListener: ((state: ManagedConnectionState) => void) | null = null;
        const stopCapture = vi.fn();
        const sentLiveStreamEnvelopes: MachineLiveStreamRelayEnvelopeV1[] = [];
        const fakeConnectedApiMachine = {
            ...createApiMachineTransportFixture(),
            onConnectionStateChange: vi.fn((listener: (state: ManagedConnectionState) => void) => {
                const previous = connectionStateListener;
                connectionStateListener = state => { previous?.(state); listener(state); };
                return () => {};
            }),
            registerLiveStreamRelayRoutes: vi.fn((routes: NonNullable<typeof liveStreamRelayRoutes>) => {
                liveStreamRelayRoutes = routes;
            }),
            setRPCHandlers: vi.fn(emptyMachineRpcLifecycleRegistration),
            connect: vi.fn(),
            updateDaemonState: vi.fn(async () => {}),
            updateMachineMetadata: vi.fn(async () => {}),
            emitExternalSessionTranscriptUpdate: vi.fn(),
            onMachineLiveStreamRelayEnvelope: vi.fn((listener: (payload: MachineLiveStreamRelayEnvelopeV1) => void) => {
                liveStreamRelayListener = listener;
                return () => {
                    liveStreamRelayListener = null;
                };
            }),
            sendMachineLiveStreamRelayEnvelope: vi.fn((payload: MachineLiveStreamRelayEnvelopeV1) => {
                sentLiveStreamEnvelopes.push(payload);
            }),
            getPeerMediationMachineRpcHandlerManager: vi.fn(() => ({
                invokeLocal: async () => ({ ok: true }),
            })),
        };
        const connectedApiMachine = fakeConnectedApiMachine as unknown as ConnectedApiMachineForBootstrap;
        const appliedSidebandControls: unknown[] = [];
        const machine: Machine = {
            id: 'machine-1',
            encryptionKey: new Uint8Array(32).fill(7),
            encryptionVariant: 'legacy',
            metadata: null,
            metadataVersion: 0,
            daemonState: null,
            daemonStateVersion: 1,
        };
        const caps = {
            maxBitrateBps: 64_000,
            maxFramesPerSecond: 12,
            maxFrameBytes: 8_192,
            maxDurationMs: 60_000,
            maxTotalBytes: 128_000,
        };

        await bootstrapMachineSyncRuntime({
            cliVersion: '0.0.0-test',
            machineId: 'machine-1',
            machine,
            preferredHost: 'host.local',
            happyHomeDir: '/tmp/happy-home',
            happyLibDir: '/tmp/happy-lib',
            filesystemAccessPolicy: { kind: 'osUser' },
            takeoverRequested: false,
            isShuttingDown: () => false,
            createConnectedApiMachine: vi.fn(() => connectedApiMachine),
            attachTransferRuntimeStatePublisher: vi.fn(async () => {}),
            startAutomationWorkerForMachine: vi.fn((): AutomationWorkerHandle => ({
                stop: vi.fn(),
                refreshAssignments: vi.fn(async () => {}),
                catchUp: vi.fn(async () => {}),
                pause: vi.fn(),
                resume: vi.fn(),
                handleServerUpdate: vi.fn(),
                liveWorkProducer: { read: () => ({ coverage: 'complete', items: [] }), subscribe: () => () => {} },
            })),
            startMemoryWorkerForMachine: vi.fn(async (): Promise<MemoryWorkerHandle | null> => null),
            spawnSessionForInternalResume: vi.fn(async (): Promise<SpawnSessionResult> => ({ type: 'success', sessionId: 'sess-1' })),
            spawnSession: vi.fn(async (): Promise<SpawnSessionResult> => ({ type: 'success', sessionId: 'sess-1' })),
            stopSession: vi.fn(async () => ({ status: 'stopped' as const })),
            isSessionAlreadyRunning: vi.fn(async () => false),
            loadLocalSessionMetadataForHandoff: vi.fn(async () => null),
            beforeShutdown: vi.fn(async () => {}),
            requestShutdown: vi.fn(),
            directPeerServerLifecycle: null,
            directTransferRegistryHost: createCliRegistryHostV1(),
            connectedServiceRefreshLoopHandle: null,
            connectedServiceQuotasLoopHandle: null,
            daemonServerWorkScheduler: {} as never,
            startVoiceInferenceWorkerForMachine: vi.fn(async (): Promise<VoiceInferenceWorkerHandle | null> => null),
            peerMediationMachineRpc: {
                nowMs: () => 2_000,
                stream: {
                    readActiveControlLease: ({ streamId, sourceId }) => ({
                        v: 1,
                        leaseId: 'lease_1',
                        streamId,
                        sourceId,
                        holderId: 'viewer_1',
                        mode: 'exclusive',
                        acquiredAtMs: 1_000,
                        expiresAtMs: 3_000,
                    }),
                    captureAdapter: {
                        start: async (input) => {
                            input.offerFrame({
                                v: 1,
                                streamId: input.streamId,
                                sequence: 1,
                                timestampMs: 2_000,
                                payloadKind: 'image_keyframe',
                                payloadEncoding: 'binary_base64',
	                                payloadBase64: 'AQID',
	                                payloadSizeBytes: 3,
	                            });
	                            return {
	                                ok: true,
	                                session: {
	                                    stop: stopCapture,
	                                    applySidebandControl: (control) => {
	                                        appliedSidebandControls.push(control);
	                                        return { ok: true };
	                                    },
	                                },
	                            };
	                        },
	                    },
	                },
            },
        });

        expect(fakeConnectedApiMachine.onMachineLiveStreamRelayEnvelope).toHaveBeenCalledOnce();
        // SIM-P0-1: the start now arrives over machine RPC (the server never forwards `start`
        // envelopes into machine rooms), so the bootstrap must expose the relay start route.
        expect(fakeConnectedApiMachine.registerLiveStreamRelayRoutes).toHaveBeenCalledOnce();
        const relayRoutes = liveStreamRelayRoutes as {
            start: (startRequest: unknown) => Promise<{ ok: true; streamId: string } | { ok: false; reasonCode: string }>;
        } | null;
        if (!relayRoutes) throw new Error('expected live-stream relay start route');
        const relayListener = liveStreamRelayListener as ((payload: MachineLiveStreamRelayEnvelopeV1) => void) | null;
        if (!relayListener) throw new Error('expected live-stream relay listener');
        const startResult = await relayRoutes.start({
            v: 1,
            streamId: 'stream_1',
            streamFamily: 'screen',
            routeKind: 'server_relay',
            sourceMachineId: 'machine-1',
            targetMachineId: 'viewer-machine',
            ...caps,
            authorization: {
                payload: {
                    v: 1,
                    grantId: 'grant_1',
                    accountId: 'account_1',
                    sourceMachineId: 'machine-1',
                    targetMachineId: 'viewer-machine',
                    flowKind: 'live_stream',
                    routeKind: 'server_relay',
                    streamId: 'stream_1',
                    streamFamily: 'screen',
                    ...caps,
                    iat: 1_000,
                    exp: 62_000,
                    aud: 'happier-live-stream-relay-authorization',
                },
                signature: {
                    keyId: 'relay-key-1',
                    alg: 'ml-dsa-65',
                    valueBase64Url: 'signature',
                },
            },
        });
        expect(startResult).toEqual({ ok: true, streamId: 'stream_1' });

	        expect(sentLiveStreamEnvelopes.map((envelope) => envelope.message.kind)).toEqual(['start', 'frame']);
	        relayListener({
	            v: 1,
	            sourceMachineId: 'machine-1',
	            targetMachineId: 'viewer-machine',
	            message: {
	                kind: 'sideband_control',
	                control: {
	                    v: 1,
	                    streamId: 'stream_1',
	                    sourceId: 'source_1',
	                    eventId: 'tap_1',
	                    leaseId: 'lease_1',
	                    kind: 'tap',
	                    x: 0.25,
	                    y: 0.75,
	                },
	            },
	        });

	        expect(appliedSidebandControls).toEqual([
	            expect.objectContaining({ kind: 'tap', eventId: 'tap_1' }),
        ]);

        // The Home forgets every stream of a computer whose connection ended: its viewers open new ones.
        const publishConnection = connectionStateListener as ((state: ManagedConnectionState) => void) | null;
        expect(stopCapture).not.toHaveBeenCalled();
        publishConnection?.({ phase: 'offline', reason: 'server_unreachable', attempt: 1, nextRetryAt: null,
            lastConnectedAt: 1_000, lastDisconnectedAt: 2_000, lastErrorMessage: null });
        await vi.waitFor(() => expect(stopCapture).toHaveBeenCalledOnce());
    });

    it('binds server-relayed TCP tunnel envelopes to the daemon relay terminator', async () => {
        const tcpTunnelRelayListener: {
            current: ((payload: PeerTcpTunnelRelayEnvelope) => void | Promise<void>) | null;
        } = { current: null };
        const sentTcpTunnelEnvelopes: PeerTcpTunnelRelayEnvelope[] = [];
        const fakeConnectedApiMachine = {
            ...createApiMachineTransportFixture(),
            setRPCHandlers: vi.fn(emptyMachineRpcLifecycleRegistration),
            registerLiveStreamRelayRoutes: vi.fn(),
            connect: vi.fn(),
            updateDaemonState: vi.fn(async () => {}),
            updateMachineMetadata: vi.fn(async () => {}),
            emitExternalSessionTranscriptUpdate: vi.fn(),
            sendMachineLiveStreamRelayEnvelope: vi.fn(),
            onPeerTcpTunnelRelayEnvelope: vi.fn((listener: (payload: PeerTcpTunnelRelayEnvelope) => void | Promise<void>) => {
                tcpTunnelRelayListener.current = listener;
                return () => {
                    tcpTunnelRelayListener.current = null;
                };
            }),
            sendPeerTcpTunnelRelayEnvelope: vi.fn((payload: PeerTcpTunnelRelayEnvelope) => {
                sentTcpTunnelEnvelopes.push(payload);
            }),
            getPeerMediationMachineRpcHandlerManager: vi.fn(() => ({
                invokeLocal: async () => ({ ok: true }),
            })),
        };
        const connectedApiMachine = fakeConnectedApiMachine as unknown as ConnectedApiMachineForBootstrap;
        const machine: Machine = {
            id: 'machine-1',
            encryptionKey: new Uint8Array(32).fill(7),
            encryptionVariant: 'legacy',
            metadata: null,
            metadataVersion: 0,
            daemonState: null,
            daemonStateVersion: 1,
        };
        const result = await bootstrapMachineSyncRuntime({
            cliVersion: '0.0.0-test',
            machineId: 'machine-1',
            machine,
            preferredHost: 'host.local',
            happyHomeDir: '/tmp/happy-home',
            happyLibDir: '/tmp/happy-lib',
            filesystemAccessPolicy: { kind: 'osUser' },
            takeoverRequested: false,
            isShuttingDown: () => false,
            createConnectedApiMachine: vi.fn(() => connectedApiMachine),
            attachTransferRuntimeStatePublisher: vi.fn(async () => {}),
            startAutomationWorkerForMachine: vi.fn((): AutomationWorkerHandle => ({
                stop: vi.fn(),
                refreshAssignments: vi.fn(async () => {}),
                catchUp: vi.fn(async () => {}),
                pause: vi.fn(),
                resume: vi.fn(),
                handleServerUpdate: vi.fn(),
                liveWorkProducer: { read: () => ({ coverage: 'complete', items: [] }), subscribe: () => () => {} },
            })),
            startMemoryWorkerForMachine: vi.fn(async (): Promise<MemoryWorkerHandle | null> => null),
            spawnSessionForInternalResume: vi.fn(async (): Promise<SpawnSessionResult> => ({ type: 'success', sessionId: 'sess-1' })),
            spawnSession: vi.fn(async (): Promise<SpawnSessionResult> => ({ type: 'success', sessionId: 'sess-1' })),
            stopSession: vi.fn(async () => ({ status: 'stopped' as const })),
            isSessionAlreadyRunning: vi.fn(async () => false),
            loadLocalSessionMetadataForHandoff: vi.fn(async () => null),
            beforeShutdown: vi.fn(async () => {}),
            requestShutdown: vi.fn(),
            directPeerServerLifecycle: null,
            directTransferRegistryHost: createCliRegistryHostV1(),
            connectedServiceRefreshLoopHandle: null,
            connectedServiceQuotasLoopHandle: null,
            daemonServerWorkScheduler: {} as never,
            startVoiceInferenceWorkerForMachine: vi.fn(async (): Promise<VoiceInferenceWorkerHandle | null> => null),
            peerMediationMachineRpc: {
                accountId: 'account_1',
                serverFeatures: createPeerMediationServerFeatures({
                    rpcDirectPeerEnabled: false,
                    tunnelServerRoutedEnabled: true,
                }),
                nowMs: () => 2_000,
            },
        });

        expect(fakeConnectedApiMachine.onPeerTcpTunnelRelayEnvelope).toHaveBeenCalledOnce();
        const relayListener = tcpTunnelRelayListener.current;
        if (!relayListener) throw new Error('expected TCP tunnel relay listener');

        const invalidOpenEnvelope: PeerTcpTunnelRelayEnvelope = {
            v: 1,
            scopeUserId: 'account_1',
            sender: { kind: 'user' },
            recipient: { kind: 'machine', machineId: 'machine-1' },
            frame: {
                v: 1,
                kind: 'open',
                open: {
                    v: 1,
                    kind: 'open',
                    tunnelId: 'tun_invalid_auth',
                    targetMachineId: 'machine-1',
                    routeKind: 'server_relay',
                    destination: { host: '127.0.0.1', port: 3000 },
                    selectedEncoding: PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2,
                    relayAuthorization: {
                        // Migrated v:1 -> v:2 on 2026-08-23 (lane D3) when relay authorization V1
                        // was removed from the wire union. V1 had no minter and always failed
                        // verification, so this fixture asserted rejection through a shape no
                        // producer could create. V2 is the only shape a verifier accepts; the
                        // signature below is still unverifiable, so the contract under test —
                        // an invalid relay authorization aborts with `relay_authorization_invalid`
                        // — is unchanged and now runs against a reachable shape.
                        payload: {
                            v: 2,
                            grantId: 'relay_grant_1',
                            accountId: 'account_1',
                            targetMachineId: 'machine-1',
                            flowKind: 'tcp_tunnel',
                            routeKind: 'server_relay',
                            tunnelId: 'tun_invalid_auth',
                            relaySocketId: 'socket_invalid_auth',
                            destination: { host: '127.0.0.1', port: 3000 },
                            capProfileId: 'interactive',
                            maxFrameBytes: 64 * 1024,
                            maxIdleMs: 30_000,
                            maxDurationMs: 300_000,
                            maxTotalBytes: 64 * 1024 * 1024,
                            iat: 1_000,
                            exp: 301_000,
                            aud: 'happier-tcp-tunnel-relay-authorization',
                        },
                        signature: {
                            keyId: 'grant-key-1',
                            alg: 'ml-dsa-65',
                            valueBase64Url: Buffer.from(new Uint8Array(3309).fill(1)).toString('base64url'),
                        },
                    },
                },
            },
        };
        await Promise.resolve(relayListener(invalidOpenEnvelope));

        expect(sentTcpTunnelEnvelopes).toEqual([
            expect.objectContaining({
                frame: expect.objectContaining({
                    kind: 'abort',
                    tunnelId: 'tun_invalid_auth',
                    reasonCode: 'relay_authorization_invalid',
                }),
            }),
        ]);

        result.machineConnectionStateCleanup?.();
        expect(tcpTunnelRelayListener.current).toBeNull();
    });

    it.each([
        { keyKind: 'contentKey' }, { keyKind: 'contentRoot' }, { keyKind: 'installationSignature' },
        { keyKind: 'contentRoot', turnEncryptionOn: true },
    ] as const)('publishes the live Machine endpoint proof for $keyKind (encryption enabled after startup: $turnEncryptionOn)', async variant => {
    const { keyKind } = variant;
    const turnEncryptionOn = 'turnEncryptionOn' in variant;
    await withConfiguredDaemonTestHome({ prefix: 'machine-endpoint-proof-' }, async ({ homeDir }) => {
        const lifecycleOrder: string[] = [];
        const loopbackApp = fastify();
        const stopPeerMediationLoopbackServer = vi.fn(async () => {
            lifecycleOrder.push('loopback:stop');
            await loopbackApp.close();
        });
        // The voice role registers the real streaming family; its consumers reach the relay terminator.
        const machineRpcLifecycleRegistration = {} as unknown as ReturnType<ConnectedApiMachineForBootstrap['setRPCHandlers']>;
        const endpoint: PeerLoopbackEndpointCandidateV1 = {
            v: 1,
            routeKind: 'loopback_direct',
            url: 'http://127.0.0.1:46012',
            endpointFingerprint: 'endpoint_tunnel_1',
            expiresAt: 602_000,
        };
        let loopbackStartOptions: StartPeerMediationLoopbackServerOptions | null = null;
        const startPeerMediationLoopbackServer = vi.fn(async (options: StartPeerMediationLoopbackServerOptions) => {
            loopbackStartOptions = options;
            lifecycleOrder.push('loopback:start');
            await loopbackApp.listen({ host: '127.0.0.1', port: 0 });
            return {
                app: loopbackApp,
                url: 'http://127.0.0.1:46012',
                endpoint,
                stop: stopPeerMediationLoopbackServer,
            };
        });
        const ingressCloses: Array<ReturnType<typeof vi.fn>> = [];
        const acquireWorkspaceSyncMachineIngress = vi.fn(async () => {
            const close = vi.fn(async () => undefined);
            ingressCloses.push(close);
            queueMicrotask(() => { void close(); });
            return {
                port: 48191,
                localCapability: 'a'.repeat(64),
                close,
            };
        });
        const resolveProviderBrokerApplicationTarget = vi.fn(async () => ({
            port: 49_191,
            localCapability: 'b'.repeat(64),
        }));
        const resolveRunnerBrokerReadinessApplicationTarget = vi.fn(async () => ({
            port: 49_192,
            localCapability: 'c'.repeat(64),
        }));
        const machineIrohRuntime = {
            available: true as const,
            endpoint: { endpointId: 'a'.repeat(64), directAddresses: ['127.0.0.1:7777'] },
            startAttemptAcceptor: vi.fn(async () => { lifecycleOrder.push('acceptor:start'); }),
            stopActiveTunnels: vi.fn(async () => { lifecycleOrder.push('tunnels:stop'); }),
            stopAttemptAcceptor: vi.fn(async () => { lifecycleOrder.push('acceptor:stop'); }),
            openTransport: vi.fn(),
            openTunnel: vi.fn(),
            openHttpTunnel: vi.fn(),
            shutdown: vi.fn(async () => {}),
        };
        const connectOptionsRef: { current: { onConnect?: () => Promise<void> | void } | null } = { current: null };
        let daemonState: DaemonState | null = { status: 'running' };
        const updateDaemonState = vi.fn(async (handler: (state: DaemonState | null) => DaemonState) => {
            daemonState = handler(daemonState);
        });
        const fakeConnectedApiMachine = {
            ...createApiMachineTransportFixture(),
            setRPCHandlers: vi.fn(() => machineRpcLifecycleRegistration),
            connect: vi.fn((options: { onConnect?: () => Promise<void> | void }) => {
                connectOptionsRef.current = options;
            }),
            updateDaemonState,
            updateMachineMetadata: vi.fn(async () => {}),
            emitExternalSessionTranscriptUpdate: vi.fn(),
            getPeerMediationMachineRpcHandlerManager: vi.fn(() => ({
                invokeLocal: async () => ({ ok: true }),
            })),
        };
        // Test harness boundary: bootstrap accepts the concrete ApiMachineClient class, so this fixture supplies only methods the bootstrap path calls.
        const connectedApiMachine = fakeConnectedApiMachine as unknown as ConnectedApiMachineForBootstrap;
        const encryptedMachine: Machine = {
            id: 'machine-1',
            encryptionMode: 'e2ee',
            encryptionKey: new Uint8Array(32).fill(7),
            encryptionVariant: 'legacy',
            metadata: null,
            metadataVersion: 0,
            daemonState,
            daemonStateVersion: 1,
        };
        const { encryptionKey: _key, encryptionVariant: _variant, ...plainMachineFields } = encryptedMachine;
        const machine: Machine = turnEncryptionOn ? { ...plainMachineFields, encryptionMode: 'plain' } : encryptedMachine;
        // Keep the capability fold/publication real; avoid unrelated constructor
        // RPC registration while the transport fixture controls bootstrap lifecycle.
        Object.setPrototypeOf(fakeConnectedApiMachine, ApiMachineClient.prototype);
        Reflect.set(fakeConnectedApiMachine, 'machine', machine);
        Reflect.set(fakeConnectedApiMachine, 'lifecycleDependencies', {});
        const readCapabilities = () => (connectedApiMachine as unknown as {
            resolveCurrentMachineOperationProtocolCapabilitiesForPublication(): Promise<Record<string, unknown> | null>;
        }).resolveCurrentMachineOperationProtocolCapabilitiesForPublication();
        const previewRoutes = createLocalServicePreviewRoutes({
            machineId: machine.id,
            registry: createLocalServicePreviewRegistry(),
        });
        const currentAuthority: { snapshot: CliServerFeaturesSnapshot } = {
            snapshot: { status: 'error', reason: 'network' },
        };
        const resolvePeerMediationTrustRoots = () => {
            const snapshot = currentAuthority.snapshot;
            return snapshot.status === 'ready'
                ? snapshot.features.capabilities.machines.peerMediation.grantSigningKeys
                : [];
        };
        const finiteTransfers = createDirectTransferServerLifecycle({
            bindPort: await reserveEphemeralPort(), listenerClasses: ['loopback_http'],
        });

        const readerCredentials: StoredCredentials = {
            token: `header.${Buffer.from(JSON.stringify({ sub: 'account_1' })).toString('base64url')}.signature`,
            encryption: keyKind === 'contentKey'
                ? { type: 'legacy', secret: new Uint8Array(32).fill(7) }
                : { type: 'rotatedContent', contentRoot: new Uint8Array(32).fill(7), recoveryLocator: new Uint8Array(32).fill(8) },
        };
        const contentRoot = new Uint8Array(32).fill(7);
        const homeId = 'home-1';
        const accountId = 'account_1';
        const restricted = keyKind === 'installationSignature';
        const bindInstallation = async (identity: Awaited<ReturnType<typeof readOrCreateInstallationIdentity>>) => {
            const installationPublicKey = Buffer.from(readInstallationMlDsa65PublicKey(identity), 'base64url');
            const recipient = await createXWingDraft11Recipient(randomBytes(32));
            return {
                installationId: identity.installationId,
                installationMlDsa65PublicKey: installationPublicKey.toString('base64url'),
                installationXWingPublicKey: Buffer.from(recipient.publicKey).toString('base64url'),
                installationKeySelfBindingV1: sealMachineInstallationKeySelfBindingV1({ contentRoot, randomBytes, restricted: true,
                    target: { homeId, accountId, machineId: machine.id, installationId: identity.installationId,
                        installationMlDsa65PublicKey: installationPublicKey, installationXWingPublicKey: recipient.publicKey } }),
            };
        };
        const installation = restricted ? await bindInstallation(await readOrCreateInstallationIdentity()) : undefined;
        const credentials = installation ? { token: `header.${Buffer.from(JSON.stringify({
            sub: accountId, sid: 'restricted-sign-in',
            restrictedMachine: { v: 1, homeId, machineId: machine.id, installationId: installation.installationId },
            provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' },
        })).toString('base64url')}.signature`, encryption: null }
            : turnEncryptionOn ? { ...readerCredentials, accountE2eeCustody: 'historical' as const } : readerCredentials;
        if (turnEncryptionOn) await writeStoredCredentialsForServerId(configuration.activeServerId, credentials);
        const result = await bootstrapMachineSyncRuntime({
            cliVersion: '0.0.0-test',
            machineId: 'machine-1',
            machine,
            credentials,
            preferredHost: 'host.local',
            happyHomeDir: '/tmp/happy-home',
            happyLibDir: '/tmp/happy-lib',
            filesystemAccessPolicy: { kind: 'osUser' },
            takeoverRequested: false,
            isShuttingDown: () => false,
            createConnectedApiMachine: vi.fn(() => connectedApiMachine),
            attachTransferRuntimeStatePublisher: vi.fn(async () => {}),
            startAutomationWorkerForMachine: vi.fn((): AutomationWorkerHandle => ({
                stop: vi.fn(),
                refreshAssignments: vi.fn(async () => {}),
                catchUp: vi.fn(async () => {}),
                pause: vi.fn(),
                resume: vi.fn(),
                handleServerUpdate: vi.fn(),
                liveWorkProducer: { read: () => ({ coverage: 'complete', items: [] }), subscribe: () => () => {} },
            })),
            startMemoryWorkerForMachine: vi.fn(async (): Promise<MemoryWorkerHandle | null> => null),
            spawnSessionForInternalResume: vi.fn(async (): Promise<SpawnSessionResult> => ({ type: 'success', sessionId: 'sess-1' })),
            spawnSession: vi.fn(async (): Promise<SpawnSessionResult> => ({ type: 'success', sessionId: 'sess-1' })),
            stopSession: vi.fn(async () => ({ status: 'stopped' as const })),
            isSessionAlreadyRunning: vi.fn(async () => false),
            loadLocalSessionMetadataForHandoff: vi.fn(async () => null),
            beforeShutdown: vi.fn(async () => {}),
            requestShutdown: vi.fn(),
            directPeerServerLifecycle: finiteTransfers,
            machineIrohRuntime,
            resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'home-1', machineId: 'machine-1' }),
            acquireLocalServicePreviewApplication: previewRoutes.acquireNativeApplication,
            acquireWorkspaceSyncMachineIngress,
            directTransferRegistryHost: createCliRegistryHostV1(),
            connectedServiceRefreshLoopHandle: null,
            connectedServiceQuotasLoopHandle: null,
            daemonServerWorkScheduler: {} as never,
            startVoiceInferenceWorkerForMachine: vi.fn(async (): Promise<VoiceInferenceWorkerHandle | null> =>
                createVoiceInferenceWorkerHandle()),
            getServerFeaturesSnapshot: () => currentAuthority.snapshot,
            resolvePeerMediationTrustRoots,
            peerMediationMachineRpc: {
                accountId: 'account_1',
                serverFeatures: createPeerMediationServerFeatures({
                    rpcDirectPeerEnabled: false,
                    tunnelDirectPeerEnabled: true,
                    grantSigningKeyExpiresAt: null,
                }),
                nowMs: () => 2_000,
                endpointFingerprint: () => 'endpoint_tunnel_1',
                startPeerMediationLoopbackServer,
                resolveProviderBrokerApplicationTarget,
                resolveRunnerBrokerReadinessApplicationTarget,
            },
        });
        const connectOptions = connectOptionsRef.current;
        if (!connectOptions?.onConnect) throw new Error('expected machine connect options');
        await connectOptions.onConnect();
        if (turnEncryptionOn) {
            expect(daemonState.peerMediation?.iroh?.endpointProof).toBeUndefined();
            expect(await writeAccountE2eeCustodyForServerId(configuration.activeServerId, credentials.token, 'active')).toBe(true);
            Reflect.set(fakeConnectedApiMachine, 'machine', encryptedMachine);
            await result.refreshPeerMediationEndpointPublication?.();
        }

        const voiceConsumers = result.roleActivations?.voiceBinaryConsumers;
        expect(result.roleActivations?.get('voice')).not.toBeNull();
        expect(startPeerMediationLoopbackServer).toHaveBeenCalledWith(expect.objectContaining({
            expected: expect.objectContaining({
                accountId: 'account_1',
                machineId: 'machine-1',
                flowKind: 'tcp_tunnel',
                routeKind: 'loopback_direct',
                endpointFingerprint: 'endpoint_tunnel_1',
            }),
            tunnel: expect.objectContaining({
                voiceBinaryAppendConsumer: voiceConsumers!.append,
                voiceBinaryTerminalConsumer: voiceConsumers!.terminal,
            }),
        }));
        expect(startPeerMediationLoopbackServer).toHaveBeenCalledWith(expect.not.objectContaining({
            rpc: expect.any(Object),
        }));
        expect(lifecycleOrder).toEqual(['loopback:start', 'acceptor:start']);
        await expect(readCapabilities()).resolves.toEqual({
            localServicePreviewNativeAccess: { protocolVersions: [1] },
        });
        const admission = (loopbackStartOptions as StartPeerMediationLoopbackServerOptions | null)?.irohMachineAdmission;
        if (!admission) throw new Error('expected Iroh machine admission');
        // Admission has already authenticated this strict handshake. Its signed
        // application port scope must not choose the outer carrier's listener.
        const tcpHandshake = IrohMachineHandshakeV1Schema.parse({
            v: 1, accountId: 'account_1', flow: 'tcp_tunnel',
            initiator: { kind: 'account_client', endpointId: 'b'.repeat(64) },
            target: { machineId: 'machine-1', endpointId: 'a'.repeat(64) },
            grant: {
                payload: {
                    v: 2, grantId: 'tcp-fixed-target', accountId: 'account_1', machineId: 'machine-1', flowKind: 'tcp_tunnel', routeKind: 'iroh_peer',
                    scope: { kind: 'tcp_tunnel', tunnelId: 'tcp-1', allowedPorts: [3000] },
                    iat: 1000, exp: 301000, aud: 'happier-daemon-route-grant', endpointFingerprint: 'a'.repeat(64),
                    iroh: { initiator: { kind: 'account_client', endpointId: 'b'.repeat(64) }, target: { machineId: 'machine-1', endpointId: 'a'.repeat(64) }, operationKind: 'tcp_tunnel' },
                    proofKind: 'ephemeral_ml_dsa_65', ephemeralPublicKeyBase64Url: 'A'.repeat(2603),
                },
                signature: { keyId: 'key-1', alg: 'ml-dsa-65', valueBase64Url: 'A'.repeat(4412) },
            },
            proof: { v: 2, kind: 'ephemeral_ml_dsa_65', signedGrantDigestBase64Url: 'A'.repeat(43), nonceBase64Url: 'A'.repeat(22), signatureBase64Url: 'A'.repeat(4412) },
        });
        await expect(admission.resolveApplicationTarget({ handshake: tcpHandshake, authenticatedRemoteEndpointId: 'b'.repeat(64), signal: new AbortController().signal }))
            .resolves.toEqual({ port: 46012 });
        const finiteHandshake = IrohMachineHandshakeV1Schema.parse({ ...tcpHandshake, flow: 'finite_transfer',
            grant: { ...tcpHandshake.grant, payload: { ...tcpHandshake.grant.payload, flowKind: 'bounded_transfer',
                scope: { kind: 'bounded_transfer', mode: 'carrier' },
                iroh: { ...tcpHandshake.grant.payload.iroh, operationKind: 'finite_transfer' } } } });
        try {
            vi.stubEnv('HAPPIER_FEATURE_MACHINES_TRANSFER_DIRECT_PEER__ENABLED', 'true');
            vi.stubEnv('HAPPIER_MACHINE_TRANSFER_DIRECT_PEER_SERVER_ENABLED', 'false');
            await expect(admission.resolveApplicationTarget({ handshake: finiteHandshake,
                authenticatedRemoteEndpointId: 'b'.repeat(64), signal: new AbortController().signal })).resolves.toBeNull();
            vi.stubEnv('HAPPIER_MACHINE_TRANSFER_DIRECT_PEER_SERVER_ENABLED', 'true');
            const finiteTarget = await admission.resolveApplicationTarget({ handshake: finiteHandshake,
                authenticatedRemoteEndpointId: 'b'.repeat(64), signal: new AbortController().signal });
            expect(finiteTarget).toEqual({ port: expect.any(Number), localCapability: expect.stringMatching(/^[0-9a-f]{64}$/) });
            // Another Machine of this Account reads a publication through the same resolver.
            const machineInitiator = { kind: 'machine' as const, machineId: 'machine-copying', endpointId: 'b'.repeat(64) };
            const machineHandshake = IrohMachineHandshakeV1Schema.parse({ ...finiteHandshake, initiator: machineInitiator,
                grant: { ...finiteHandshake.grant, payload: { ...finiteHandshake.grant.payload,
                    iroh: { ...finiteHandshake.grant.payload.iroh, initiator: machineInitiator } } } });
            const carrier = await startAdmittedTransferTcpProxy(async () => {
                const target = await admission.resolveApplicationTarget({ handshake: machineHandshake,
                    authenticatedRemoteEndpointId: 'b'.repeat(64), signal: new AbortController().signal });
                if (!target) throw new Error('expected a finite transfer target');
                return target;
            });
            const directory = await mkdtemp(join(tmpdir(), 'happier-machine-finite-target-'));
            try {
                const published = await finiteTransfers.publishTransferWhenReady({ transferId: 'first-copy',
                    payloadSource: createBufferTransferPayloadSource(Buffer.from('first copy bytes')) });
                const destinationPath = join(directory, 'payload');
                const envelope = bindTransferEnvelope({ homeId: 'home-1', accountId: 'account_1', grantId: 'tcp-fixed-target' });
                if (envelope.format === 'unavailable') throw new Error('Expected the admitted transfer envelope');
                await requestDirectPeerTransferToFile({ transferId: 'first-copy', destinationPath,
                    endpointCandidates: [buildLoopbackDirectTransferCandidate({ transferId: 'first-copy',
                        sourceCandidate: published.endpointCandidates[0]!, localPort: carrier.localPort })],
                    envelope });
                expect(await readFile(destinationPath, 'utf8')).toBe('first copy bytes');
            } finally {
                await carrier.close();
                await rm(directory, { recursive: true, force: true });
            }
        } catch (error) {
            await result.stopPeerMediationLoopbackServer();
            throw error;
        } finally { vi.unstubAllEnvs(); await finiteTransfers.stop(); }
        expect(admission.allowedFlows).toContain('tcp_tunnel');
        expect((loopbackStartOptions as StartPeerMediationLoopbackServerOptions | null)?.resolveTrustRoots).toBe(resolvePeerMediationTrustRoots);
        expect(admission.resolveTrustRoots?.()).toEqual([]);
        const currentReadyWithoutRoots = createPeerMediationServerFeatures();
        currentReadyWithoutRoots.capabilities.machines.peerMediation.grantSigningKeys = [];
        currentAuthority.snapshot = { status: 'ready', features: currentReadyWithoutRoots };
        expect(admission.resolveTrustRoots?.()).toEqual([]);
        const admissionAbort = new AbortController();
        await expect(admission.resolveApplicationTarget({
            handshake: {
                flow: 'workspace_sync',
                accountId: 'account-1',
                operationId: 'operation-1',
                grant: { payload: { exp: 301_000 } },
                initiator: {
                    kind: 'machine',
                    machineId: 'machine-source',
                    endpointId: 'b'.repeat(64),
                },
                target: { machineId: 'machine-1', endpointId: 'a'.repeat(64) },
            },
            authenticatedRemoteEndpointId: 'b'.repeat(64),
            signal: admissionAbort.signal,
        } as never)).resolves.toEqual({ port: 48191, localCapability: 'a'.repeat(64) });
        expect(admission.resolveProviderBrokerApplicationTarget).toBe(resolveProviderBrokerApplicationTarget);
        expect(admission.resolveRunnerBrokerReadinessApplicationTarget).toBe(resolveRunnerBrokerReadinessApplicationTarget);
        expect(acquireWorkspaceSyncMachineIngress).toHaveBeenCalledWith({
            actorAccountId: 'account-1',
            authenticatedRemoteEndpointId: 'b'.repeat(64),
            operationId: 'operation-1',
            sourceMachineId: 'machine-source',
            targetMachineId: 'machine-1',
            expiresAtMs: expect.any(Number),
            signal: admissionAbort.signal,
        });
        await expect(admission.resolveApplicationTarget({
            handshake: {
                flow: 'workspace_sync',
                operationId: 'operation-2',
                grant: { payload: { exp: 301_000 } },
                initiator: {
                    kind: 'machine',
                    machineId: 'machine-source',
                    endpointId: 'b'.repeat(64),
                },
                target: { machineId: 'machine-1', endpointId: 'a'.repeat(64) },
            },
            authenticatedRemoteEndpointId: 'b'.repeat(64),
        } as never)).resolves.toEqual({ port: 48191, localCapability: 'a'.repeat(64) });
        await vi.waitFor(() => expect(ingressCloses.every((close) => close.mock.calls.length === 1)).toBe(true));
        await expect(admission.resolveApplicationTarget({
            handshake: {
                flow: 'workspace_sync',
                operationId: 'operation-account-client',
                initiator: { kind: 'account_client', endpointId: 'c'.repeat(64) },
                target: { machineId: 'machine-1', endpointId: 'a'.repeat(64) },
            },
            authenticatedRemoteEndpointId: 'c'.repeat(64),
        } as never)).resolves.toBeNull();
        expect(acquireWorkspaceSyncMachineIngress).toHaveBeenCalledTimes(2);
        expect(daemonState).toMatchObject({
            status: 'running',
            peerMediation: {
                loopback: {
                    endpoint: {
                        routeKind: 'loopback_direct',
                        endpointFingerprint: 'endpoint_tunnel_1',
                    },
                    flows: {
                        tcp_tunnel: { active: true },
                    },
                },
                iroh: { endpoint: machineIrohRuntime.endpoint },
            },
        });
        const codec = createMachineContentCodec(machine);
        const published = StoredMachinePublishedDaemonStateV1Schema.parse(codec.decodeStored(codec.encodeStored(daemonState)));
        const iroh = published.peerMediation?.iroh;
        expect(iroh?.endpointProof).toEqual({ [keyKind]: expect.any(String) });
        if (!iroh) throw new Error('Expected the endpoint publication');
        const publication = {
            id: machine.id, accountMode: 'e2ee' as const, access: undefined, installation,
            opened: { encryptionMode: 'e2ee' as const, daemonState: published },
            operationProtocolCapabilities: undefined, operationProtocolCapabilitiesRevision: undefined,
        };
        const currentReaderCredentials = turnEncryptionOn ? credentials : readerCredentials;
        if (turnEncryptionOn) {
            await expect(readMachineCarrierPublication({
                client: { getMachine: async (_id, options) => {
                    expect(options.accountKeys && readAccountE2eeCustody(options.accountKeys)).toBe('active');
                    return publication;
                } },
                machineId: machine.id, actingAccountId: accountId, reader: { credentials: currentReaderCredentials, homeId },
            })).resolves.toMatchObject({ expectedRemoteEndpointId: iroh.endpoint.endpointId });
        }
        const reader = { credentials: currentReaderCredentials, homeId,
            activeKeys: await readCliInstalledActiveAccountKeys(currentReaderCredentials) };
        const expectRefusal = (candidate: Parameters<typeof readExpectedMachineEndpoint>[0]) => {
            expect(() => readExpectedMachineEndpoint(candidate, accountId, reader))
                .toThrow(expect.objectContaining({ code: MACHINE_ENDPOINT_PROOF_REQUIRED }));
        };
        expect(readExpectedMachineEndpoint(publication, accountId, reader)).toBe(iroh.endpoint.endpointId);
        expectRefusal({ ...publication, id: 'another-machine' });
        for (const changed of [{ ...iroh, endpoint: { ...iroh.endpoint, endpointId: 'b'.repeat(64) } }, { endpoint: iroh.endpoint }]) {
            const unconfirmed = { ...publication, opened: { ...publication.opened,
                daemonState: { ...published, peerMediation: { ...published.peerMediation, iroh: changed } } } };
            expectRefusal(unconfirmed);
            expect(readExpectedMachineEndpoint(unconfirmed, accountId, reader, 'another-account')).toBe(changed.endpoint.endpointId);
            const reportedForeign = { ...unconfirmed, access: {
                custodian: { accountId: 'another-account', displayName: 'Another Account' },
                role: 'manage' as const, resourceMode: 'e2ee' as const, accessState: 'ready' as const,
            } };
            expect(readExpectedMachineEndpoint(reportedForeign, accountId, reader)).toBe(changed.endpoint.endpointId);
            expect(() => readExpectedMachineEndpoint(reportedForeign, accountId, reader, accountId))
                .toThrow(expect.objectContaining({ code: MACHINE_ENDPOINT_PROOF_REQUIRED }));
            expect(readExpectedMachineEndpoint({ ...unconfirmed, accountMode: 'plain' }, accountId, reader)).toBeUndefined();
            if (installation) expect(readExpectedMachineEndpoint(unconfirmed, accountId, { credentials, homeId, activeKeys: undefined })).toBe(changed.endpoint.endpointId);
        }
        if (installation) {
            const dataKey = { type: 'dataKey' as const, publicKey: new Uint8Array(32).fill(10), machineKey: new Uint8Array(32).fill(11) };
            const dataKeyReader = (root?: Uint8Array) => {
                const credentials = { token: readerCredentials.token, encryption: { ...dataKey, contentRoot: root } };
                return { homeId, credentials, activeKeys: credentials };
            };
            expect(readExpectedMachineEndpoint(publication, accountId, dataKeyReader(contentRoot))).toBe(iroh.endpoint.endpointId);
            expect(() => readExpectedMachineEndpoint(publication, accountId, dataKeyReader()))
                .toThrow(expect.objectContaining({ code: MACHINE_ENDPOINT_PROOF_REQUIRED }));
            const { installationKeySelfBindingV1: _binding, ...unboundInstallation } = installation;
            expectRefusal({ ...publication, installation: unboundInstallation });
            expectRefusal({ ...publication, installation: await bindInstallation(await readOrCreateInstallationIdentity(join(homeDir, 'another-installation.json'))) });
        }

        await result.stopMachineIrohAcceptor();
        await expect(readCapabilities()).resolves.toBeNull();
        await result.stopPeerMediationLoopbackServer();
        expect(ingressCloses).toHaveLength(2);
        for (const close of ingressCloses) expect(close).toHaveBeenCalledOnce();
        expect(daemonState?.peerMediation?.iroh).toBeUndefined();
        expect(lifecycleOrder).toEqual([
            'loopback:start',
            'acceptor:start',
            'tunnels:stop',
            'acceptor:stop',
            'loopback:stop',
        ]);
        expect(stopPeerMediationLoopbackServer).toHaveBeenCalledOnce();
        await result.roleActivations?.stop();
    });
    });

    it.each([true, false])('withdraws a stale Iroh endpoint when peer mediation loopback starts: %s', async (loopbackStarts) => {
        const loopbackApp = fastify();
        const stopPeerMediationLoopbackServer = vi.fn(async () => { await loopbackApp.close(); });
        const endpoint: PeerLoopbackEndpointCandidateV1 = {
            v: 1,
            routeKind: 'loopback_direct',
            url: 'http://127.0.0.1:46012',
            endpointFingerprint: 'endpoint_standard_1',
            expiresAt: 602_000,
        };
        const startPeerMediationLoopbackServer = vi.fn(async () => {
            if (!loopbackStarts) throw new Error('loopback unavailable');
            await loopbackApp.listen({ host: '127.0.0.1', port: 0 });
            return {
                app: loopbackApp,
                url: endpoint.url,
                endpoint,
                stop: stopPeerMediationLoopbackServer,
            };
        });
        const machineIrohRuntime = {
            available: true as const,
            endpoint: { endpointId: 'a'.repeat(64), directAddresses: ['127.0.0.1:7777'] },
            startAttemptAcceptor: vi.fn(async () => {
                throw new Error('native Iroh unavailable');
            }),
            stopActiveTunnels: vi.fn(async () => {}),
            stopAttemptAcceptor: vi.fn(async () => {}),
            openTransport: vi.fn(),
            openTunnel: vi.fn(),
            openHttpTunnel: vi.fn(),
            shutdown: vi.fn(async () => {}),
        };
        const connectOptionsRef: { current: { onConnect?: () => Promise<void> | void } | null } = { current: null };
        let daemonState: DaemonState | null = {
            status: 'running',
            peerMediation: {
                loopback: { endpoint, flows: { machine_rpc: { active: true } } },
                iroh: {
                    endpoint: {
                        endpointId: 'b'.repeat(64),
                        directAddresses: ['127.0.0.1:8888'],
                    },
                },
            },
        };
        const updateDaemonState = vi.fn(async (handler: (state: DaemonState | null) => DaemonState) => {
            daemonState = handler(daemonState);
        });
        const fakeConnectedApiMachine = {
            ...createApiMachineTransportFixture(),
            setRPCHandlers: vi.fn(emptyMachineRpcLifecycleRegistration),
            connect: vi.fn((options: { onConnect?: () => Promise<void> | void }) => {
                connectOptionsRef.current = options;
            }),
            updateDaemonState,
            updateMachineMetadata: vi.fn(async () => {}),
            emitExternalSessionTranscriptUpdate: vi.fn(),
            getPeerMediationMachineRpcHandlerManager: vi.fn(() => ({
                invokeLocal: async () => ({ ok: true }),
            })),
        };
        const connectedApiMachine = fakeConnectedApiMachine as unknown as ConnectedApiMachineForBootstrap;
        const machine: Machine = {
            id: 'machine-1',
            encryptionKey: new Uint8Array(32).fill(7),
            encryptionVariant: 'legacy',
            metadata: null,
            metadataVersion: 0,
            daemonState,
            daemonStateVersion: 1,
        };

        const createConnectedApiMachine = vi.fn((machineForConnection: Machine) => {
            // Model ApiMachineClient discarding an endpoint before connect.
            machineForConnection.daemonState = {
                ...machineForConnection.daemonState!,
                peerMediation: { ...machineForConnection.daemonState?.peerMediation, iroh: undefined },
            };
            return connectedApiMachine;
        });
        const result = await bootstrapMachineSyncRuntime({
            cliVersion: '0.0.0-test',
            machineId: 'machine-1',
            machine,
            preferredHost: 'host.local',
            happyHomeDir: '/tmp/happy-home',
            happyLibDir: '/tmp/happy-lib',
            filesystemAccessPolicy: { kind: 'osUser' },
            takeoverRequested: false,
            isShuttingDown: () => false,
            createConnectedApiMachine,
            attachTransferRuntimeStatePublisher: vi.fn(async () => {}),
            startAutomationWorkerForMachine: vi.fn((): AutomationWorkerHandle => ({
                stop: vi.fn(),
                refreshAssignments: vi.fn(async () => {}),
                catchUp: vi.fn(async () => {}),
                pause: vi.fn(),
                resume: vi.fn(),
                handleServerUpdate: vi.fn(),
                liveWorkProducer: { read: () => ({ coverage: 'complete', items: [] }), subscribe: () => () => {} },
            })),
            startMemoryWorkerForMachine: vi.fn(async (): Promise<MemoryWorkerHandle | null> => null),
            spawnSessionForInternalResume: vi.fn(async (): Promise<SpawnSessionResult> => ({ type: 'success', sessionId: 'sess-1' })),
            spawnSession: vi.fn(async (): Promise<SpawnSessionResult> => ({ type: 'success', sessionId: 'sess-1' })),
            stopSession: vi.fn(async () => ({ status: 'stopped' as const })),
            isSessionAlreadyRunning: vi.fn(async () => false),
            loadLocalSessionMetadataForHandoff: vi.fn(async () => null),
            beforeShutdown: vi.fn(async () => {}),
            requestShutdown: vi.fn(),
            directPeerServerLifecycle: null,
            machineIrohRuntime: loopbackStarts ? machineIrohRuntime : undefined,
            directTransferRegistryHost: createCliRegistryHostV1(),
            connectedServiceRefreshLoopHandle: null,
            connectedServiceQuotasLoopHandle: null,
            daemonServerWorkScheduler: {} as never,
            startVoiceInferenceWorkerForMachine: vi.fn(async (): Promise<VoiceInferenceWorkerHandle | null> => null),
            peerMediationMachineRpc: {
                accountId: 'account_1',
                serverFeatures: createPeerMediationServerFeatures({
                    rpcDirectPeerEnabled: true,
                    tunnelDirectPeerEnabled: true,
                    liveStreamDirectPeerEnabled: true,
                }),
                nowMs: () => 2_000,
                endpointFingerprint: () => 'endpoint_standard_1',
                startPeerMediationLoopbackServer,
            },
        });
        const connectOptions = connectOptionsRef.current;
        if (!connectOptions?.onConnect) throw new Error('expected machine connect options');
        await connectOptions.onConnect();

        if (loopbackStarts) {
            expect(machineIrohRuntime.startAttemptAcceptor).toHaveBeenCalledWith({ admissionPort: 46012 });
        } else {
            expect(machineIrohRuntime.startAttemptAcceptor).not.toHaveBeenCalled();
        }
        expect(stopPeerMediationLoopbackServer).not.toHaveBeenCalled();
        expect(daemonState?.status).toBe('running');
        if (loopbackStarts) {
            expect(daemonState?.peerMediation?.loopback?.endpoint?.endpointFingerprint).toBe('endpoint_standard_1');
        } else {
            expect(daemonState?.peerMediation?.loopback).toBeUndefined();
        }
        expect(daemonState?.peerMediation?.iroh).toBeUndefined();

        await result.stopPeerMediationLoopbackServer();
        expect(stopPeerMediationLoopbackServer).toHaveBeenCalledTimes(loopbackStarts ? 1 : 0);
    });

    it('keeps a metadata publish requested while a failing one is in flight, and runs it after the failure', async () => {
        const connectOptionsRef: { current: { onConnect?: () => Promise<void> | void } | null } = { current: null };
        let storedMetadata: Record<string, unknown> | null = null;
        let metadataCalls = 0;
        const updateMachineMetadata = vi.fn(async (handler: (metadata: unknown) => Record<string, unknown>) => {
            metadataCalls += 1;
            await new Promise((resolve) => setTimeout(resolve, 20));
            // The machine socket gave up (backoff exhausted) on the first publish only.
            if (metadataCalls === 1) throw new Error('Machine socket is not connected');
            storedMetadata = handler(storedMetadata);
            return 'published' as const;
        });
        const fakeConnectedApiMachine = {
            ...createApiMachineTransportFixture(),
            setRPCHandlers: vi.fn(emptyMachineRpcLifecycleRegistration),
            registerLiveStreamRelayRoutes: vi.fn(),
            connect: vi.fn((options: { onConnect?: () => Promise<void> | void }) => {
                connectOptionsRef.current = options;
            }),
            updateDaemonState: vi.fn(async () => 'published' as const),
            updateMachineMetadata,
            emitExternalSessionTranscriptUpdate: vi.fn(),
            sendMachineLiveStreamRelayEnvelope: vi.fn(),
            getPeerMediationMachineRpcHandlerManager: vi.fn(() => ({
                invokeLocal: async () => ({ ok: true }),
            })),
        };
        // Test harness boundary: bootstrap accepts the concrete ApiMachineClient class, so this fixture supplies only methods the bootstrap path calls.
        const connectedApiMachine = fakeConnectedApiMachine as unknown as ConnectedApiMachineForBootstrap;
        const facts = {
            currentVersion: '0.3.1',
            latestVersion: '0.3.2',
            channel: 'stable' as const,
            installSource: 'managed' as const,
            updateCommand: 'happier self update',
            canUpdateRemotely: true,
            lastUpdate: null as null | { targetVersion: string | null; outcome: 'failed'; at: number; message: string | null },
        };
        const recordChanged: { notify: (() => void) | null } = { notify: null };
        const stopWatching = vi.fn();
        const machine: Machine = {
            id: 'machine-k5',
            encryptionKey: new Uint8Array(32).fill(7),
            encryptionVariant: 'legacy',
            metadata: null,
            metadataVersion: 0,
            daemonState: null,
            daemonStateVersion: 0,
        };

        const result = await bootstrapMachineSyncRuntime({
            cliVersion: '0.3.1',
            machineId: machine.id,
            machine,
            preferredHost: 'host.local',
            happyHomeDir: '/tmp/happy-home',
            happyLibDir: '/tmp/happy-lib',
            readCliUpdateFacts: () => ({ ...facts }),
            watchCliUpdateRecord: (onChange) => {
                recordChanged.notify = onChange;
                return stopWatching;
            },
            filesystemAccessPolicy: { kind: 'osUser' },
            takeoverRequested: false,
            isShuttingDown: () => false,
            createConnectedApiMachine: vi.fn(() => connectedApiMachine),
            attachTransferRuntimeStatePublisher: vi.fn(async () => {}),
            startAutomationWorkerForMachine: vi.fn(() => null),
            startMemoryWorkerForMachine: vi.fn(async (): Promise<MemoryWorkerHandle | null> => null),
            spawnSessionForInternalResume: vi.fn(async (): Promise<SpawnSessionResult> => ({ type: 'success', sessionId: 'sess-1' })),
            spawnSession: vi.fn(async (): Promise<SpawnSessionResult> => ({ type: 'success', sessionId: 'sess-1' })),
            stopSession: vi.fn(async () => ({ status: 'stopped' as const })),
            isSessionAlreadyRunning: vi.fn(async () => false),
            loadLocalSessionMetadataForHandoff: vi.fn(async () => null),
            beforeShutdown: vi.fn(async () => {}),
            requestShutdown: vi.fn(),
            directPeerServerLifecycle: null,
            directTransferRegistryHost: createCliRegistryHostV1(),
            connectedServiceRefreshLoopHandle: null,
            connectedServiceQuotasLoopHandle: null,
            daemonServerWorkScheduler: {} as never,
            startVoiceInferenceWorkerForMachine: vi.fn(async (): Promise<VoiceInferenceWorkerHandle | null> => null),
        });
        const onConnect = connectOptionsRef.current?.onConnect;
        if (!onConnect) throw new Error('expected machine connect options');
        // A reconnect arrives while the first publish is still failing.
        await Promise.allSettled([onConnect(), onConnect()]);
        expect(updateMachineMetadata).toHaveBeenCalledTimes(2);
        expect(storedMetadata).toMatchObject({ cliUpdate: facts });
        void result;
    });

    it('publishes a result recorded while a publication is in flight once that publication settles', async () => {
        const connectOptionsRef: { current: { onConnect?: () => Promise<void> | void } | null } = { current: null };
        let storedMetadata: Record<string, unknown> | null = null;
        const heldPublications: Array<() => void> = [];
        const updateMachineMetadata = vi.fn(async (handler: (metadata: unknown) => Record<string, unknown>) => {
            const next = handler(storedMetadata);
            // Deliberately held until the test releases it; it then succeeds.
            await new Promise<void>((release) => { heldPublications.push(release); });
            storedMetadata = next;
            return 'published' as const;
        });
        const fakeConnectedApiMachine = {
            ...createApiMachineTransportFixture(),
            setRPCHandlers: vi.fn(emptyMachineRpcLifecycleRegistration),
            registerLiveStreamRelayRoutes: vi.fn(),
            connect: vi.fn((options: { onConnect?: () => Promise<void> | void }) => {
                connectOptionsRef.current = options;
            }),
            updateDaemonState: vi.fn(async () => 'published' as const),
            updateMachineMetadata,
            emitExternalSessionTranscriptUpdate: vi.fn(),
            sendMachineLiveStreamRelayEnvelope: vi.fn(),
            getPeerMediationMachineRpcHandlerManager: vi.fn(() => ({
                invokeLocal: async () => ({ ok: true }),
            })),
        };
        // Test harness boundary: bootstrap accepts the concrete ApiMachineClient class, so this fixture supplies only methods the bootstrap path calls.
        const connectedApiMachine = fakeConnectedApiMachine as unknown as ConnectedApiMachineForBootstrap;
        const facts = {
            currentVersion: '0.3.1',
            latestVersion: '0.3.2',
            channel: 'stable' as const,
            installSource: 'managed' as const,
            updateCommand: 'happier self update',
            canUpdateRemotely: true,
            lastUpdate: null as null | { targetVersion: string | null; outcome: 'failed'; at: number; message: string | null },
        };
        const recordChanged: { notify: (() => void) | null } = { notify: null };
        const stopWatching = vi.fn();
        const machine: Machine = {
            id: 'machine-k5',
            encryptionKey: new Uint8Array(32).fill(7),
            encryptionVariant: 'legacy',
            metadata: null,
            metadataVersion: 0,
            daemonState: null,
            daemonStateVersion: 0,
        };

        const result = await bootstrapMachineSyncRuntime({
            cliVersion: '0.3.1',
            machineId: machine.id,
            machine,
            preferredHost: 'host.local',
            happyHomeDir: '/tmp/happy-home',
            happyLibDir: '/tmp/happy-lib',
            readCliUpdateFacts: () => ({ ...facts }),
            watchCliUpdateRecord: (onChange) => {
                recordChanged.notify = onChange;
                return stopWatching;
            },
            filesystemAccessPolicy: { kind: 'osUser' },
            takeoverRequested: false,
            isShuttingDown: () => false,
            createConnectedApiMachine: vi.fn(() => connectedApiMachine),
            attachTransferRuntimeStatePublisher: vi.fn(async () => {}),
            startAutomationWorkerForMachine: vi.fn(() => null),
            startMemoryWorkerForMachine: vi.fn(async (): Promise<MemoryWorkerHandle | null> => null),
            spawnSessionForInternalResume: vi.fn(async (): Promise<SpawnSessionResult> => ({ type: 'success', sessionId: 'sess-1' })),
            spawnSession: vi.fn(async (): Promise<SpawnSessionResult> => ({ type: 'success', sessionId: 'sess-1' })),
            stopSession: vi.fn(async () => ({ status: 'stopped' as const })),
            isSessionAlreadyRunning: vi.fn(async () => false),
            loadLocalSessionMetadataForHandoff: vi.fn(async () => null),
            beforeShutdown: vi.fn(async () => {}),
            requestShutdown: vi.fn(),
            directPeerServerLifecycle: null,
            directTransferRegistryHost: createCliRegistryHostV1(),
            connectedServiceRefreshLoopHandle: null,
            connectedServiceQuotasLoopHandle: null,
            daemonServerWorkScheduler: {} as never,
            startVoiceInferenceWorkerForMachine: vi.fn(async (): Promise<VoiceInferenceWorkerHandle | null> => null),
        });
        const onConnect = connectOptionsRef.current?.onConnect;
        if (!onConnect) throw new Error('expected machine connect options');
        const connecting = onConnect();
        await vi.waitFor(() => expect(heldPublications).toHaveLength(1));

        // The update records its end while the connect publication (with the old facts) is held.
        facts.lastUpdate = { targetVersion: '0.3.2', outcome: 'failed', at: 9, message: 'GitHub returned 503. Nothing was changed.' };
        recordChanged.notify?.();
        heldPublications[0]?.();
        await connecting;

        await vi.waitFor(() => expect(heldPublications).toHaveLength(2));
        heldPublications[1]?.();
        await vi.waitFor(() => expect(storedMetadata).toMatchObject({ cliUpdate: { lastUpdate: { outcome: 'failed', targetVersion: '0.3.2' } } }));
        expect(updateMachineMetadata).toHaveBeenCalledTimes(2);
        result.machineConnectionStateCleanup?.();
    });

    it.each(['owner', 'withdrawn-requester', 'withdrawn-requester-successor'] as const)('publishes CLI update facts and settles %s startup orphans only on connect, retrying retained evidence on reconnect or resume', async principal => {
        await withConfiguredDaemonTestHome({ prefix: 'bootstrap-orphan-reconnect-' }, async ({ homeDir }) => {
        const app = fastify();
        const pid = 999_312_859;
        const processStartTimeMs = 123;
        const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'machine-owner' })).toString('base64url')}.signature`, encryption: null };
        // The end is settled only once the daemon could look, with its Account's settings, for messages left without a runner.
        setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {},
            settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
        onTestFinished(() => resetActiveAccountSettingsSnapshotForTests());
        const installation = await readOrCreateInstallationIdentity();
        const attribution = { serverId: 'fixture-home', machineId: 'machine-k5', installationId: installation.installationId, accountId: 'foreign-requester' };
        const requesterCustody = principal !== 'owner'
            ? await createRequesterSessionCredentialCustody({ happyHomeDir: homeDir, sessionId: 'startup-orphan', attribution,
                credentials: { token: 'requester-fixture', encryption: null } }) : null;
        const successorState: { tracked: TrackedSession | null; exited: Promise<unknown> } = {
            tracked: null, exited: Promise.resolve(),
        };
        let controlRetired = false;
        app.get('/v2/sessions', async () => ({ sessions: [], nextCursor: null, hasNext: false }));
        app.get('/v2/sessions/startup-orphan', async () => ({ session: createSessionRecordFixture({ id: 'startup-orphan',
            encryptionMode: 'plain', metadataLayoutVersion: 0, metadataVersion: 1,
            metadata: JSON.stringify({ path: homeDir, hostPid: pid, hostProcessStartTimeMs: processStartTimeMs }) }) }));
        app.get('/v2/sessions/startup-orphan/pending', async () => ({ pending: [] }));
        app.get('/v1/account/encryption/currentness', async () => ({ mode: 'plain', version: 1,
            signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
        app.post('/v1/machines/machine-k5/admission/verify', async request => {
            const body = z.object({ context: SocketRpcMachineAdmissionContextV1Schema, method: z.string(),
                custodySubjectAccountId: z.string(), proof: MachineInstallationProofV1Schema }).parse(request.body);
            expect(body).toMatchObject({ method: 'machine-k5:daemon.machineAccessLoss', custodySubjectAccountId: attribution.accountId,
                context: { actorAccountId: 'machine-owner', custodianAccountId: 'machine-owner', machineId: 'machine-k5',
                    installationId: installation.installationId, role: 'manage', encryptionMode: 'e2ee' } });
            expect(verifyMachineInstallationProof({ payload: { version: 1, machineId: 'machine-k5',
                installationId: installation.installationId, accountId: 'machine-owner', rpcAdmission: {
                    context: body.context, method: body.method, custodySubjectAccountId: body.custodySubjectAccountId,
                } }, proof: body.proof, publicKey: readInstallationMlDsa65PublicKey(installation) })).toBe(true);
            return { v: 1, ok: true };
        });
        app.patch('/v2/sessions/startup-orphan', async request => {
            const mutation = SessionMetadataTuplePatchV1Schema.parse(request.body);
            // An older record is first split unchanged, then the retirement is written to the split record.
            if (mutation.mode === 'owner_migration') {
                return { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: 2 }, agentState: { version: 0 } };
            }
            expect(mutation).toMatchObject({ mode: 'owner', ownerMetadata: { t: 'plain', v: {
                runtime: { terminal: { mode: 'plain', controlServiceabilityV1: { retired: true } } } } } });
            controlRetired = true;
            return { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: 3 }, agentState: { version: 0 } };
        });
        const restoreHttp = installAxiosFastifyAdapter({ app, origin: new URL(resolveServerHttpBaseUrl()).origin });
        try {
        const connectOptionsRef: { current: { onConnect?: () => Promise<void> | void } | null } = { current: null };
        let publicationQuiescing = false;
        let orphanSessionActive = true;
        let captureAttempts = 0;
        const captureMachineSessionTerminal = vi.fn(async () => {
            captureAttempts += 1;
            if (captureAttempts === 1) throw new Error('Socket disconnected before terminal capture ACK');
            return { v: 1 as const, status: 'captured' as const, sessionId: 'startup-orphan',
                authority: { kind: 'generation' as const, publisherGeneration: '1' } };
        });
        const finalizeMachineSessionTerminal = vi.fn(async () => {
            if (principal === 'withdrawn-requester-successor') {
                const child = spawn(process.execPath, ['-e', "process.send('ready'); setInterval(() => {}, 1000)"],
                    { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
                successorState.exited = once(child, 'exit');
                successorState.tracked = { trackingKey: legacyPidSessionTrackingKey(child.pid!), pid: child.pid!, childProcess: child, startedBy: 'daemon', happySessionId: 'startup-orphan' };
                await once(child, 'message');
                const identity = await readProcessIdentityByPid(child.pid!);
                if (!identity) throw new Error('Successor process identity unavailable');
                successorState.tracked.processStartTimeMs = identity.processStartTimeMs;
            }
            orphanSessionActive = successorState.tracked !== null;
            return { v: 1 as const, status: successorState.tracked ? 'superseded' as const : 'closed' as const, sessionId: 'startup-orphan' };
        });
        let storedMetadata: Record<string, unknown> | null = null;
        const updateMachineMetadata = vi.fn(async (handler: (metadata: unknown) => Record<string, unknown>) => {
            storedMetadata = handler(storedMetadata);
            return 'published' as const;
        });
        const stopSessionForRemoval = vi.fn(async (_sessionId: string) => ({ status: 'stopped' as const }));
        type SessionDeletedListener = Parameters<ConnectedApiMachineForBootstrap['onSessionDeletedChange']>[0];
        let onDeletedSession: SessionDeletedListener | undefined;
        const fakeConnectedApiMachine = {
            ...createApiMachineTransportFixture(),
            onSessionDeletedChange: vi.fn((listener: SessionDeletedListener) => {
                onDeletedSession = listener;
                return () => { onDeletedSession = undefined; };
            }),
            setRPCHandlers: vi.fn(emptyMachineRpcLifecycleRegistration),
            registerLiveStreamRelayRoutes: vi.fn(),
            connect: vi.fn((options: { onConnect?: () => Promise<void> | void }) => {
                connectOptionsRef.current = options;
            }),
            captureMachineSessionTerminal,
            finalizeMachineSessionTerminal,
            enqueueDaemonTerminalExactTurnEnd: vi.fn(async () => undefined),
            updateDaemonState: vi.fn(async () => 'published' as const),
            updateMachineMetadata,
            emitExternalSessionTranscriptUpdate: vi.fn(),
            sendMachineLiveStreamRelayEnvelope: vi.fn(),
            getPeerMediationMachineRpcHandlerManager: vi.fn(() => ({
                invokeLocal: async () => ({ ok: true }),
            })),
        };
        // Test harness boundary: bootstrap accepts the concrete ApiMachineClient class, so this fixture supplies only methods the bootstrap path calls.
        const connectedApiMachine = fakeConnectedApiMachine as unknown as ConnectedApiMachineForBootstrap;
        const facts = {
            currentVersion: '0.3.1',
            latestVersion: '0.3.2',
            channel: 'stable' as const,
            installSource: 'managed' as const,
            updateCommand: 'happier self update',
            canUpdateRemotely: true,
            lastUpdate: null as null | { targetVersion: string | null; outcome: 'failed'; at: number; message: string | null },
        };
        const recordChanged: { notify: (() => void) | null } = { notify: null };
        const stopWatching = vi.fn();
        const machine: Machine = {
            id: 'machine-k5',
            encryptionKey: new Uint8Array(32).fill(7),
            encryptionVariant: 'legacy',
            metadata: null,
            metadataVersion: 0,
            daemonState: null,
            daemonStateVersion: 0,
        };

        const result = await bootstrapMachineSyncRuntime({
            cliVersion: '0.3.1',
            credentials,
            machineId: machine.id,
            requesterServerId: attribution.serverId,
            machine,
            preferredHost: 'host.local',
            happyHomeDir: homeDir,
            happyLibDir: '/tmp/happy-lib',
            readCliUpdateFacts: () => ({ ...facts }),
            watchCliUpdateRecord: (onChange) => {
                recordChanged.notify = onChange;
                return stopWatching;
            },
            filesystemAccessPolicy: { kind: 'osUser' },
            takeoverRequested: false,
            isShuttingDown: () => false,
            isPublicationQuiescing: () => publicationQuiescing,
            orphanedDeadDaemonSessions: [],
            resolveRequesterSessionRuntimeContext: vi.fn(async () => null),
            createConnectedApiMachine: vi.fn(() => connectedApiMachine),
            attachTransferRuntimeStatePublisher: vi.fn(async () => {}),
            startAutomationWorkerForMachine: vi.fn(() => null),
            startMemoryWorkerForMachine: vi.fn(async (): Promise<MemoryWorkerHandle | null> => null),
            spawnSessionForInternalResume: vi.fn(async (): Promise<SpawnSessionResult> => ({ type: 'success', sessionId: 'sess-1' })),
            spawnSession: vi.fn(async (): Promise<SpawnSessionResult> => ({ type: 'success', sessionId: 'sess-1' })),
            stopSession: stopSessionForRemoval,
            isSessionAlreadyRunning: async sessionId => await isSessionRunnerActive({ sessionId,
                trackedSessions: successorState.tracked ? [successorState.tracked] : [] }),
            loadLocalSessionMetadataForHandoff: vi.fn(async () => null),
            beforeShutdown: vi.fn(async () => {}),
            requestShutdown: vi.fn(),
            directPeerServerLifecycle: null,
            directTransferRegistryHost: createCliRegistryHostV1(),
            connectedServiceRefreshLoopHandle: null,
            connectedServiceQuotasLoopHandle: null,
            daemonServerWorkScheduler: {} as never,
            startVoiceInferenceWorkerForMachine: vi.fn(async (): Promise<VoiceInferenceWorkerHandle | null> => null),
        });
        const onConnect = connectOptionsRef.current?.onConnect;
        if (!onConnect) throw new Error('expected machine connect options');
        if (!onDeletedSession) throw new Error('expected managed directory deletion subscription');
        await onDeletedSession({ sessionId: 'deleted-session', cursor: 1,
            accountScope: { activeServerDir: configuration.activeServerDir, accountSubject: 'machine-owner' } });
        expect(stopSessionForRemoval).toHaveBeenCalledWith('deleted-session');
        // This obligation appears after bootstrap; reconnect must discover the
        // canonical marker rather than relying on the initial in-memory list.
        await writeSessionMarker({ trackingKey: legacyPidSessionTrackingKey(pid), pid, happySessionId: 'startup-orphan', startedBy: 'daemon', processStartTimeMs,
            ...(requesterCustody ? { requesterWorkAttributionV1: attribution } : {}) });
        expect(captureMachineSessionTerminal).not.toHaveBeenCalled();
        await onConnect();
        expect(orphanSessionActive).toBe(true);
        expect(await readSessionMarker(legacyPidSessionTrackingKey(pid))).not.toBeNull();
        publicationQuiescing = true;
        await result.resumeMachineConnectionPublications();
        expect(captureMachineSessionTerminal).toHaveBeenCalledTimes(1);
        publicationQuiescing = false;
        await result.resumeMachineConnectionPublications();
        expect(orphanSessionActive).toBe(principal === 'withdrawn-requester-successor');
        expect(controlRetired).toBe(principal === 'owner');
        expect(await readSessionMarker(legacyPidSessionTrackingKey(pid))).toBeNull();
        if (requesterCustody) {
            // Orphan recovery does not own requester credential lifetime.
            await expect(access(requesterCustody.path)).resolves.toBeUndefined();
        }
        expect(finalizeMachineSessionTerminal).toHaveBeenCalledWith({
            sessionId: 'startup-orphan', authority: { kind: 'generation', publisherGeneration: '1' },
        });
        await onConnect();
        expect(captureMachineSessionTerminal).toHaveBeenCalledTimes(2);
        expect(updateMachineMetadata).toHaveBeenCalledTimes(1);
        expect(storedMetadata).toMatchObject({ cliUpdate: facts });

        if (principal === 'owner') {
            // Update watcher coverage stays with the original owner case; the
            // foreign cases above decide terminal recovery and successor custody.
            recordChanged.notify?.();
            await vi.waitFor(() => expect(updateMachineMetadata).toHaveBeenCalledTimes(1));
            facts.lastUpdate = { targetVersion: '0.3.2', outcome: 'failed', at: 9, message: 'GitHub returned 503. Nothing was changed.' };
            recordChanged.notify?.();
            await vi.waitFor(() => expect(updateMachineMetadata).toHaveBeenCalledTimes(2));
            expect(storedMetadata).toMatchObject({ cliUpdate: { lastUpdate: { outcome: 'failed', targetVersion: '0.3.2' } } });
        }

        result.machineConnectionStateCleanup?.();
        expect(stopWatching).toHaveBeenCalledTimes(1);
        } finally {
            successorState.tracked?.childProcess?.kill('SIGTERM');
            await successorState.exited;
            restoreHttp(); await app.close();
        }
        });
    });
});
