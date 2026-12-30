import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/text';
import { presentVoiceAgentFailure } from './presentVoiceAgentFailure.testSupport';
import { getAgentModelConfig } from '@happier-dev/agents';
import { FeaturesResponseSchema} from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { ExecutionRunEnsureOrStartRequestSchema, ExecutionRunEnsureResponseSchema, type ExecutionRunEnsureOrStartRequest} from '@happier-dev/protocol/execution/runs/index';
import { ExternalActionRequesterInvocationBaseV1Schema, type ExternalActionRequesterInvocationBaseV1 } from '@happier-dev/protocol/sessions/creation/externalActionRequesterInvocationBaseV1';
import { buildBackendTargetKeyV2, convertBackendTargetRefV2ToV1, readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ExecutionRunVoiceAgentIntentInputV1Schema } from '@happier-dev/protocol/execution/runs/startRequest';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createAnsweredMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionRunnerRuntimeStatusFixture } from '@/dev/testkit/fixtures/sessionRunnerRuntimeFixtures';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { storage } from '@/sync/domains/state/storage';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest, settleInitialHomeReadsForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { ExecutionRunPublicStateSchema, ExecutionRunTranscriptSchema, type ExecutionRunStartResponse } from '@happier-dev/protocol/execution/runs/responseSchemas';
import type { SessionExecutionRunGetResult, SessionExecutionRunListResult } from '@/sync/ops/sessionExecutionRuns';
import { parseVoiceAgentRunMetadataV1 } from '@happier-dev/protocol/voice/voiceAgentRunMetadataV1';
import { readVoiceSessionOwnerMetadataFromState } from '@/voice/shared/readVoiceSessionOwnerMetadata';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readLocalConversationSettingsFromAccountSettings } from '@/voice/local/localVoiceSettings';
import { voiceSettingsParse } from '@/sync/domains/settings/voiceSettings';
import { normalizeVoiceSettingsLocalDelta } from '@/sync/domains/settings/voiceSettingsPersistence';
import { settingsParse } from '@/sync/domains/settings/settings';
import { SessionAppliedModelV1Schema } from '@happier-dev/protocol/providers/model-selection';
import { SessionActiveModelSelectionSchema } from '@happier-dev/protocol/providers/selection/v2';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { buildSystemSessionMetadataV1 } from '@happier-dev/protocol/sessions/control/contract';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import { createDeferred } from '@/dev/testkit';
import { createAccountKvHttpFixture } from '@/dev/testkit/fixtures/accountKvHttpFixture';
import { createArtifactStoreBoundary, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { encodeBase64StoredJsonContentEnvelope } from '@/sync/encryption/base64StoredJsonContent';
import { VOICE_TRANSCRIPT_MEMORY_KEY } from '@/voice/persistence/voiceTranscriptMemory';
import { ACP_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { AcpBackendDefinitionV1Schema } from '@happier-dev/protocol/acp/catalog/settingsV1';
import { resetAcpCatalogSnapshotsForTests } from '@/sync/store/settings/acpCatalogSnapshot';
import { buildSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { buildCommittedLaunchMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE } from '@/dev/testkit/fixtures/executionRunCapabilitiesDescribe';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';

// Synthetic daemon ACKs only; the client, Run operations and installable owners stay real.
const start = vi.fn(async (_request: ExecutionRunEnsureOrStartRequest) => ({ ok: true as const, runId: 'voice-agent-1', created: true }));
const rpcTargets: Array<{ sessionId: string; method: string }> = [];
const resumedSessions: string[] = [];
const ensuredRuns: Array<{ sessionId: string; runId: string; resume?: boolean }> = [];
const startedSessions: string[] = [];
const messageRequests: string[] = [];
let beforeMessageResponse: (() => Promise<void>) | undefined;
let beforeTranscriptMemoryResponse: (() => Promise<void>) | undefined;
let rejectSessionMetadataPatch = false;
let corruptCarrierEnvelope = false;
let corruptAfterRunList = false;
let corruptedCarrierReads = 0;
let encryptionCurrentnessReads = 0;
let artifactBoundary = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
let refusedStartCode: string | null = null;
let refusedEnsureCode: string | null = null;
let readyStartReceipt: ExecutionRunStartResponse['voiceReady'];
const transcriptMemory = createAccountKvHttpFixture();
let rootRunnerPid = 123;
let stallRootRunnerStatus = false;
let rootRunnerStatusEntered = createDeferred<void>();
function admittedStart() {
    const admission = start.mock.calls.at(-1)?.[0].start;
    if (!admission?.backendTarget) throw new Error('Expected the real daemon start admission with a backend target');
    return Object.assign({}, admission, { backendTarget: admission.backendTarget });
}
function admittedPolicy() {
    return ExecutionRunVoiceAgentIntentInputV1Schema.parse(admittedStart().intentInput).voicePolicy;
}
const sessionExecutionRunList = vi.fn(async (_sessionId: string, _params?: any): Promise<SessionExecutionRunListResult> => ({ runs: [] }));
const sessionExecutionRunGet = vi.fn(async (_sessionId: string, _params?: any): Promise<SessionExecutionRunGetResult> => ({
    ok: false as const,
    error: 'Execution run not found',
    errorCode: 'execution_run_not_found',
}));
const sessionExecutionRunStop = vi.fn(async (_sessionId: string, _params?: any) => ({ ok: true }));
let state: any = {
    settings: {
        voice: {
            providerId: 'local_conversation',
            providers: {
                local_conversation: { schemaVersion: 1, config: {
                    agent: {
                        agentSource: 'session',
                        chatModelSource: 'custom',
                        chatModelId: 'default',
                        commitModelSource: 'chat',
                        commitModelId: 'default',
                        transcript: { persistenceMode: 'ephemeral', epoch: 0 },
                    },
                    networkTimeoutMs: 15_000,
                } },
            },
        },
    },
    sessions: {
        s1: {
            id: 's1',
            active: true,
            presence: 'online',
            modelMode: 'default',
            metadata: {
                flavor: 'codex',
                profileId: 'raw-profile',
            },
        },
    },
    sessionListRowsByServerId: {
        'server-a': {
            s1: {
                id: 's1',
                active: true,
                presence: 'online',
                modelMode: 'default',
                metadata: {
                    flavor: 'codex',
                    profileId: 'cached-profile',
                },
            },
        },
    },
    ordinarySessionListMembershipByServerId: { 'server-a': ['s1'] },
    sessionListIndexByServerId: {
        'server-a': [
            {
                type: 'session',
                sessionId: 's1',
                serverId: 'server-a',
                serverName: 'Server A',
            },
        ],
    },
    concurrentSessionListCacheByServerId: {},
    machines: {},
    machineListByServerId: {},
    sessionMessages: {},
};
let sessionHttp: ReturnType<typeof createSessionMetadataHttpBoundary>;
const initialState = structuredClone(state);
let actionBoundaries: Awaited<ReturnType<typeof createExternalActionAccountHttpBoundary>>[] = [];
const admittedRunInvocations = new Map<string, ExternalActionRequesterInvocationBaseV1>();

/** The Home and the App's own Session both say end-to-end encrypted, with a key nobody here can open. */
function corruptCarrier() {
    corruptCarrierEnvelope = true;
    const { sessions } = storage.getState();
    storage.setState({ sessions: { ...sessions, s1: { ...sessions.s1, encryptionMode: 'e2ee' } } });
}

// Greeting, cancellation and Provider-choice contracts do not depend on an
// Account Profile. Keep the three Profile-owner contracts' exact fixtures below.
function omitIncidentalProfile() {
    const current = storage.getState();
    const serverId = current.profileScope!.serverId;
    const session = current.sessions.s1;
    const row = current.sessionListRowsByServerId[serverId].s1;
    const metadata = readVoiceSessionOwnerMetadataFromState(current, { serverId, sessionId: 's1' });
    if (!metadata) throw new Error('Target Session metadata missing');
    storage.setState({ sessions: { ...current.sessions,
        s1: createSessionFixture({ ...session, metadataLayoutVersion: 0, ownerMetadataView: undefined,
            metadata: { ...metadata, profileId: undefined } }),
    }, sessionListRowsByServerId: { ...current.sessionListRowsByServerId,
        [serverId]: { ...current.sessionListRowsByServerId[serverId],
            s1: createSessionFixture({ ...row, metadataLayoutVersion: 0, ownerMetadataView: undefined,
                metadata: { ...metadata, profileId: undefined } }),
        },
    } });
    state = storage.getState();
    sessionHttp.replaceSession('s1');
}

vi.mock('socket.io-client', async (importOriginal) => (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary(socket => {
    vi.mocked(socket.connect).mockImplementation(() => {
        socket.connected = true;
        for (const listener of socket.listeners('connect')) listener();
        return socket;
    });
    socket.emitWithAck = vi.fn<typeof socket.emitWithAck>(async (event, envelope) => {
        if (event !== 'rpc-call') throw new Error(`Unexpected Socket ACK: ${event}`);
        const request = envelope as { method: string; params: unknown };
        const separator = request.method.indexOf(':');
        const sessionId = request.method.slice(0, separator);
        const method = request.method.slice(separator + 1);
        rpcTargets.push({ sessionId, method });
        let result: unknown;
        if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE)
            return { ok: false, error: 'not found', errorCode: 'RPC_METHOD_NOT_FOUND' };
        if (method === RPC_METHODS.SPAWN_HAPPY_SESSION || method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE) {
            const params = request.params as { sessionId: string };
            resumedSessions.push(params.sessionId);
            return { ok: true, result: { type: 'success', sessionId: params.sessionId } };
        }
        if (method === RPC_METHODS.CAPABILITIES_DESCRIBE) result = EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE;
        else if (method === RPC_METHODS.DAEMON_SESSION_RUNNER_STATUS_V2_GET) {
            rootRunnerStatusEntered.resolve();
            if (stallRootRunnerStatus) return await new Promise(() => {});
            const params = request.params as { sessionId: string };
            result = createSessionRunnerRuntimeStatusFixture({ sessionId: params.sessionId, machineId: sessionId, pid: rootRunnerPid, wrapperPid: 122 });
        } else if (method === SESSION_RPC_METHODS.EXECUTION_RUN_LIST) {
            result = await sessionExecutionRunList(sessionId, request.params);
            if (corruptAfterRunList) corruptCarrier();
        }
        else if (method === SESSION_RPC_METHODS.EXECUTION_RUN_GET) result = await sessionExecutionRunGet(sessionId, request.params);
        else if (method === SESSION_RPC_METHODS.EXECUTION_RUN_STOP) result = await sessionExecutionRunStop(sessionId, request.params);
        else if (method === SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START || method === SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START_PROVIDER_SAFE_V1) {
            result = await start(ExecutionRunEnsureOrStartRequestSchema.parse(request.params));
        } else throw new Error(`Unexpected daemon method: ${method}`);
        return { ok: true, result };
    });
});
await loadSyncSingletonForTests();
const { DaemonVoiceAgentClient } = await import('./daemonVoiceAgentClient');
const { buildAgentUniverseBackendTargetKey } = await import('@/agents/catalog/agentUniverse');


describe('initializeVoiceAgentHandle', () => {
    let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>>;
    let sessionServerId: string;
    let unsubscribeStorage: (() => void) | undefined;
    beforeAll(async () => {
        await loadSyncSingletonForTests();
    }, 60_000);
    afterEach(async () => {
        unsubscribeStorage?.();
        await connection?.dispose();
        vi.restoreAllMocks();
    });
    beforeEach(async () => {
        refusedStartCode = null;
        refusedEnsureCode = null;
        corruptCarrierEnvelope = false;
        corruptAfterRunList = false;
        corruptedCarrierReads = 0;
        encryptionCurrentnessReads = 0;
        artifactBoundary = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        beforeMessageResponse = undefined;
        beforeTranscriptMemoryResponse = undefined;
        rejectSessionMetadataPatch = false;
        state = structuredClone(initialState);
        actionBoundaries = [];
        resetAcpCatalogSnapshotsForTests();
        transcriptMemory.reset();
        const previousServerId = state.profileScope?.serverId ?? 'server-a';
        sessionHttp = createSessionMetadataHttpBoundary(() => Object.fromEntries(
            Object.entries(storage.getState().sessions).map(([id, session]) => [id, createSessionFixture({ ...session, id,
                metadata: readVoiceSessionOwnerMetadataFromState(storage.getState(), id) ?? null,
            })]),
        ));
        connection = await restoreServerAccountForTest({
            serverUrl: 'https://voice-initialize.example.test',
            serverIdentityId: 'srv_voice_initialize',
            credentials: { token: createAccountTokenForTests('account-a', { currentAccount: true }) },
            credentialScope: 'restored-home',
            // Session HTTP is a genuine boundary. Retained-run adoption writes
            // its pointer through the real metadata tuple owner, not a stub.
            request: createSessionReadBatchFetchBoundary(async (url, init) => {
                for (const boundary of actionBoundaries) {
                    const response = await boundary.handle(new URL(String(url)), init);
                    if (response) return response;
                }
                if (new URL(String(url)).pathname === '/v1/kv/bulk') {
                    await beforeTranscriptMemoryResponse?.();
                }
                const memoryResponse = await transcriptMemory.handleFetch(url, init);
                if (memoryResponse) return memoryResponse;
                const path = new URL(String(url)).pathname;
                const respond = (body: unknown) => Response.json(body);
                if (path === '/health') return respond({ status: 'ok' });
                if (path === '/v2/cursor') return respond({ cursor: 0, changesFloor: 0 });
                if (path === '/v1/features' || path === '/v1/features/authenticated') return respond(FeaturesResponseSchema.parse({ features: { voice: { enabled: true } }, capabilities: {} }));
                if (path === '/v1/account/encryption') return respond({ mode: 'plain', updatedAt: 0 });
                if (path === '/v1/account/profile') return respond(AccountProfileSchema.parse({ id: 'account-a' }));
                if (path === '/v2/account/settings') return respond({ content: { t: 'plain', v: state.settings }, version: 1 });
                if (path === ACP_CATALOG_ROWS_ROUTE_V1) return respond({ status: 'present', revision: 1,
                    content: { t: 'plain', v: { v: 1, definitions: [AcpBackendDefinitionV1Schema.parse({
                        id: 'qa-c-exact-args', name: 'qa-c-exact-args', title: 'QA configured ACP',
                        launch: { kind: 'command', command: 'opencode', args: ['acp'] }, createdAt: 1, updatedAt: 1,
                    })] } } });
                if (path === '/v1/machines') return respond([createPlainMachineRowFixture({ id: 'machine-1', accountId: 'account-a' })]);
                if (path === '/v1/machines/read-batch' && init?.method === 'POST') return createMachineReadBatchResponseFixture(init.body,
                    id => id === 'machine-1' ? createPlainMachineRowFixture({ id, accountId: 'account-a' }) : null);
                if (path === '/v1/machines/machine-1') return respond({ machine: createPlainMachineRowFixture({ id: 'machine-1', accountId: 'account-a' }) });
                if (path.endsWith('/messages')) {
                    messageRequests.push(path);
                    await beforeMessageResponse?.();
                    return respond({ messages: [], hasMore: false });
                }
                if (path === '/v1/account/encryption/currentness') {
                    encryptionCurrentnessReads += 1;
                    return respond(createPlainAccountEncryptionCurrentnessFixture());
                }
                if (path.startsWith('/v1/artifacts')) {
                    const artifactResponse = await artifactBoundary.handle(path, init);
                    if (artifactResponse) return artifactResponse;
                }
                if (rejectSessionMetadataPatch && init?.method === 'PATCH' && path.startsWith('/v2/sessions/')) {
                    return Response.json({ error: 'Failed to update session' }, { status: 500 });
                }
                const sessionResponse = sessionHttp.handle(url, init);
                if (sessionResponse && corruptCarrierEnvelope && path === '/v2/sessions/s1') {
                    const body = await sessionResponse.json();
                    body.session.encryptionMode = 'e2ee';
                    body.session.dataEncryptionKey = Buffer.alloc(81).toString('base64');
                    corruptedCarrierReads++;
                    return Response.json(body);
                }
                if (sessionResponse) return sessionResponse;
                return new Response('{}', { status: 404 });
            }),
        });
        await settleInitialHomeReadsForTest();
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const account = await captureLazyActionAccountContext(connection.serverId);
        const fixtureScope = account.accountLifetime.scope;
        const serverId = fixtureScope.serverId;
        sessionServerId = serverId;
        try {
            if (!account.serverIdentityId) throw new Error('Expected the restored Action Home identity');
            const serverIdentityId = account.serverIdentityId;
            actionBoundaries = await Promise.all((['execution.run.start', 'execution.run.ensure', 'execution.run.get', 'execution.run.list'] as const).map(actionId =>
                createExternalActionAccountHttpBoundary({ serverUrl: account.endpointUrl,
                    serverIdentityId, accountId: account.accountId,
                    machineId: 'machine-1', actionId, tokenEpoch: 0,
                    failure: result => {
                        if (!result || typeof result !== 'object') return null;
                        if ('refusedStartCode' in result && typeof result.refusedStartCode === 'string') {
                            return { errorCode: result.refusedStartCode, error: result.refusedStartCode,
                                details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' } }, effectAttempted: false };
                        }
                        if ('errorCode' in result && typeof result.errorCode === 'string'
                            && 'error' in result && typeof result.error === 'string') {
                            return { errorCode: result.errorCode, error: result.error,
                                failureCause: 'failureCause' in result ? result.failureCause : undefined, effectAttempted: false };
                        }
                        return null;
                    },
                    execute: async (input, context) => {
                        if (!input || typeof input !== 'object' || Array.isArray(input) || !('sessionId' in input)) throw new Error('Expected a Run Action request');
                        if (actionId === 'execution.run.get' || actionId === 'execution.run.list') {
                            if (typeof input.sessionId !== 'string') throw new Error('Expected the Run history Session');
                            const { sessionId, ...request } = input;
                            const read = actionId === 'execution.run.get' ? sessionExecutionRunGet : sessionExecutionRunList;
                            return await read(sessionId, request);
                        }
                        if (actionId === 'execution.run.ensure') {
                            if (!('runId' in input) || typeof input.sessionId !== 'string' || typeof input.runId !== 'string') {
                                throw new Error('Expected an exact retained Run identity');
                            }
                            ensuredRuns.push({ sessionId: input.sessionId, runId: input.runId,
                                ...('resume' in input && typeof input.resume === 'boolean' ? { resume: input.resume } : {}) });
                            if (refusedEnsureCode) {
                                const errorCode = refusedEnsureCode;
                                refusedEnsureCode = null;
                                return { ok: false, errorCode, error: 'Resume already in progress' };
                            }
                            return ExecutionRunEnsureResponseSchema.parse({ ok: true, actionInvocation: admittedRunInvocations.get(input.runId) });
                        }
                        const { sessionId: _sessionId, ...runInput } = input;
                        if (typeof _sessionId !== 'string') throw new Error('Expected the Run history Session');
                        startedSessions.push(_sessionId);
                        if (refusedStartCode) { const code = refusedStartCode; refusedStartCode = null; return { refusedStartCode: code }; }
                        const response = await start(ExecutionRunEnsureOrStartRequestSchema.parse({ start: runInput }));
                        const { caller, surface, authority } = context.invocation;
                        const actionInvocation = ExternalActionRequesterInvocationBaseV1Schema.parse({ caller, surface, authority });
                        admittedRunInvocations.set(response.runId, actionInvocation);
                        return { runId: response.runId, callId: 'voice-call-1', sidechainId: 'voice-sidechain-1', actionInvocation,
                            ...(readyStartReceipt ? { voiceReady: readyStartReceipt } : {}) };
                    },
                })));
        } finally { account.dispose(); }
        const normalizeSessions = (sessions: Record<string, Parameters<typeof createSessionFixture>[0]>) =>
            Object.fromEntries(Object.entries(sessions).map(([id, session]) => [id,
                createSessionFixture({ ...session, id, serverId: serverId }),
            ]));
        storage.setState({
            ...state,
            settings: settingsParse({ experiments: true,
                featureToggles: { voice: true, 'voice.agent': true, 'execution.runs': true }, ...state.settings }),
            profileScope: fixtureScope,
            settingsScope: fixtureScope,
            sessions: normalizeSessions(state.sessions),
            sessionListRowsByServerId: { [serverId]: normalizeSessions(state.sessionListRowsByServerId[previousServerId]) },
            ordinarySessionListMembershipByServerId: { [serverId]: ['s1'] },
            sessionListIndexByServerId: { [serverId]: [{ type: 'session', sessionId: 's1', serverId: serverId, serverName: 'Voice' }] },
        });
        state = storage.getState();
        state.sessions.s1.active = true;
        state.sessions.s1.presence = 'online';
        state.sessions.s1.encryptionMode = 'plain';
        start.mockClear();
        ensuredRuns.length = 0;
        admittedRunInvocations.clear();
        startedSessions.length = 0;
        rootRunnerPid = 123;
        stallRootRunnerStatus = false;
        rootRunnerStatusEntered = createDeferred<void>();
        rpcTargets.length = 0;
        resumedSessions.length = 0;
        sessionExecutionRunList.mockClear();
        sessionExecutionRunGet.mockClear();
        sessionExecutionRunStop.mockClear();
        state.sessions.s1.metadataLayoutVersion = 0;
        delete state.sessions.s1.ownerMetadataView;
        // One Session, one Agent: the Home, the App's Session and its list row agree on Codex.
        state.sessions.s1.metadata = {
            flavor: 'codex',
            machineId: 'machine-1',
            path: '/workspace',
            profileId: 'raw-profile',
            agentRuntimeCapabilitiesV1: {
                localControl: { supported: true },
            },
        };
        state.sessionListRowsByServerId[serverId].s1.metadataLayoutVersion = 0;
        state.sessionListRowsByServerId[serverId].s1.active = true;
        state.sessionListRowsByServerId[serverId].s1.presence = 'online';
        delete state.sessionListRowsByServerId[serverId].s1.ownerMetadataView;
        state.sessionListRowsByServerId[serverId].s1.metadata = {
            flavor: 'codex',
            machineId: 'machine-1',
            path: '/workspace',
            profileId: 'cached-profile',
            agentRuntimeCapabilitiesV1: {
                localControl: { supported: true },
            },
        };
        sessionHttp.replaceSession('s1');
        // Account restoration can have started discovery before fixture data
        // was published. Refresh through the real feature HTTP reader.
        const { flushActivityUpdates } = await import('@/sync/engine/socket/socket');
        unsubscribeStorage = storage.subscribe(current => {
            const session = current.sessions.s1;
            const row = current.sessionListRowsByServerId[serverId]?.s1;
            if (session?.active !== true || (session.presence === 'online' && row?.presence === 'online')) return;
            const activeAt = Math.max(Date.now(), (session.activeAt ?? 0) + 1, (row?.activeAt ?? 0) + 1);
            flushActivityUpdates({ updates: new Map([['s1', { type: 'activity', id: 's1', active: true, activeAt, thinking: false }]]),
                applySessions: current.applySessions, sourceServerId: serverId });
        });
        const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        await getServerFeaturesSnapshot({ serverId: serverId, force: true });
        messageRequests.length = 0;
    });

    it.each(['RPC_METHOD_NOT_AVAILABLE', 'target_unavailable', 'execution_run_target_unavailable', 'execution_run_not_found'])('lazily resumes the exact active carrier after %s', async code => {
        omitIncidentalProfile();
        refusedStartCode = code;
        const { initializeVoiceAgentHandle } = await import('./initializeVoiceAgentHandle');
        await initializeVoiceAgentHandle({ sessionId: 's1',
            getDaemonVoiceAgentClient: scope => new DaemonVoiceAgentClient(scope),
            setDeferredTargetSessionContext: () => {} });
        expect(start).toHaveBeenCalledTimes(1);
        expect(rpcTargets.filter(target => target.method === RPC_METHODS.SPAWN_HAPPY_SESSION
            || target.method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE)).toHaveLength(1);
        expect(startedSessions).toEqual(['s1', 's1']);
    });

    it('hydrates the coding target transcript once before fresh daemon admission', async () => {
        omitIncidentalProfile();
        const { initializeVoiceAgentHandle } = await import('./initializeVoiceAgentHandle');
        const entered = createDeferred<void>();
        const release = createDeferred<void>();
        beforeMessageResponse = async () => { entered.resolve(); await release.promise; };
        const initializing = initializeVoiceAgentHandle({ sessionId: 's1',
            getDaemonVoiceAgentClient: scope => new DaemonVoiceAgentClient(scope),
            setDeferredTargetSessionContext: () => {} });
        await entered.promise;
        try { expect(start).not.toHaveBeenCalled(); }
        finally { release.resolve(); }
        await initializing;
        expect(messageRequests.filter(path => path.includes('/s1/'))).toHaveLength(1);
        expect(admittedStart().intent).toBe('voice_agent');
    });

    it('hydrates target context while the independent transcript epoch read is pending', async () => {
        omitIncidentalProfile();
        const { initializeVoiceAgentHandle } = await import('./initializeVoiceAgentHandle');
        const entered = createDeferred<void>();
        const release = createDeferred<void>();
        beforeTranscriptMemoryResponse = async () => { entered.resolve(); await release.promise; };
        const initializing = initializeVoiceAgentHandle({ sessionId: 's1',
            getDaemonVoiceAgentClient: scope => new DaemonVoiceAgentClient(scope),
            setDeferredTargetSessionContext: () => {} });
        try {
            await entered.promise;
            await vi.waitFor(() => expect(messageRequests.filter(path => path.includes('/s1/'))).toHaveLength(1));
            expect(start).not.toHaveBeenCalled();
        } finally {
            release.resolve();
            await initializing;
        }
        expect(admittedStart().transcript).toEqual({ persistenceMode: 'persistent', epoch: 0 });
    });

    it('preserves transcript read failure precedence over target and runtime refusals', async () => {
        omitIncidentalProfile();
        const current = storage.getState();
        storage.setState({ settings: { ...current.settings,
            featureToggles: { ...current.settings.featureToggles, 'voice.agent': false } },
            sessions: { ...current.sessions, s1: { ...current.sessions.s1, active: false } },
            sessionListRowsByServerId: { ...current.sessionListRowsByServerId,
                [sessionServerId]: { ...current.sessionListRowsByServerId[sessionServerId],
                    s1: { ...current.sessionListRowsByServerId[sessionServerId].s1, active: false } } } });
        sessionHttp.replaceSession('s1');
        beforeTranscriptMemoryResponse = async () => { throw new Error('epoch-unavailable'); };
        const { initializeVoiceAgentHandle } = await import('./initializeVoiceAgentHandle');
        await expect(initializeVoiceAgentHandle({ sessionId: 's1',
            getDaemonVoiceAgentClient: scope => new DaemonVoiceAgentClient(scope),
            setDeferredTargetSessionContext: () => {} })).rejects.toThrow('epoch-unavailable');
        expect(start).not.toHaveBeenCalled();
    });

    it.each(['list', 'get'] as const)('refuses an unopenable scoped carrier envelope during Run %s and presents decryption repair', async phase => {
        omitIncidentalProfile();
        if (phase === 'list') corruptCarrier();
        corruptAfterRunList = phase === 'get';
        const { initializeVoiceAgentHandle } = await import('./initializeVoiceAgentHandle');
        const failure: unknown = await initializeVoiceAgentHandle({ sessionId: 's1',
            getDaemonVoiceAgentClient: scope => new DaemonVoiceAgentClient(scope),
            setDeferredTargetSessionContext: () => {} }).then(() => null, error => error);
        expect(corruptedCarrierReads).toBeGreaterThan(0);
        expect(failure).toMatchObject({ rpcErrorCode: 'scoped_session_encryption_unavailable' });
        if (phase === 'list') expect(start).not.toHaveBeenCalled();
        expect(presentVoiceAgentFailure(failure).failureMessage).toBe(t('session.sharing.failedToDecrypt'));
    });

    it.each([true, false])('presents a retained failed Run with model repair only when the issue supplies it (%s)', async known => {
        omitIncidentalProfile();
        const code = 'agent_startup_model_reconciliation_failed';
        const runtimeIssueV1 = {
            v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error', occurredAt: 1, code,
            failureCause: { phase: 'client_start', failureReason: 'model_selection_required', code },
        };
        const run = ExecutionRunPublicStateSchema.parse({
            runId: 'voice-agent-1', callId: 'call', sidechainId: 'sidechain', intent: 'voice_agent',
            backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'read-only',
            retentionPolicy: 'ephemeral', runClass: 'long_lived', ioMode: 'streaming', status: 'failed', startedAtMs: 1,
            error: known ? { code, runtimeIssueV1 } : { code: 'execution_run_failed', message: 'PRIVATE_RUN_BODY' },
        });
        sessionExecutionRunGet.mockResolvedValueOnce({ run });
        const { initializeVoiceAgentHandle } = await import('./initializeVoiceAgentHandle');
        const failure: unknown = await initializeVoiceAgentHandle({ sessionId: 's1',
            getDaemonVoiceAgentClient: scope => new DaemonVoiceAgentClient(scope),
            setDeferredTargetSessionContext: () => {} }).then(() => null, error => error);
        expect(failure).toMatchObject({ rpcErrorCode: run.error?.code });
        expect(presentVoiceAgentFailure(failure).failureMessage).toBe(known
            ? t('session.startFailure.modelSelectionRequired') : t('settingsVoice.local.machineErrors.provider_error'));
    });

    it('presents the Provider’s recovery and diagnostic when an acknowledged Voice Run failed to start', async () => {
        omitIncidentalProfile();
        const failureCause = { phase: 'provider.broker', errorClass: 'Error', errorCode: 'ENOTFOUND', httpStatus: null } as const;
        const providerError = createProviderErrorV1('provider_endpoint_unavailable', { connectionId: 'pconn_work', failureCause });
        const run = ExecutionRunPublicStateSchema.parse({
            runId: 'voice-agent-1', callId: 'call', sidechainId: 'sidechain', intent: 'voice_agent',
            backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'read-only',
            retentionPolicy: 'ephemeral', runClass: 'long_lived', ioMode: 'streaming', status: 'failed', startedAtMs: 1,
            error: { code: providerError.code, providerError, failureCause },
        });
        sessionExecutionRunGet.mockResolvedValueOnce({ run });
        const { initializeVoiceAgentHandle } = await import('./initializeVoiceAgentHandle');
        const failure: unknown = await initializeVoiceAgentHandle({ sessionId: 's1',
            getDaemonVoiceAgentClient: scope => new DaemonVoiceAgentClient(scope),
            setDeferredTargetSessionContext: () => {} }).then(() => null, error => error);
        expect(failure).toMatchObject({ rpcErrorCode: providerError.code, failureCause });
        expect(presentVoiceAgentFailure(failure)).toMatchObject({
            failureMessage: t('settingsProviders.errors.hostNotFoundDescription'), providerError,
        });
    });

    it('drops a Claude custom model when following a Codex Session at daemon admission', async () => {
        omitIncidentalProfile();
        const current = storage.getState();
        const voice = voiceSettingsParse(current.settings.voice);
        const local = readLocalConversationSettingsFromAccountSettings(current.settings);
        storage.setState({ settings: { ...current.settings, voice: { ...voice, providers: { ...voice.providers,
            local_conversation: { schemaVersion: 1, config: { ...local, agent: { ...local.agent,
                agentSource: 'session', chatModelSource: 'custom', chatModelId: 'claude-haiku-4-5',
                commitModelSource: 'chat', permissionIntent: 'read-only',
            } } },
        } } } });
        const { initializeVoiceAgentHandle } = await import('./initializeVoiceAgentHandle');
        await initializeVoiceAgentHandle({ sessionId: 's1',
            getDaemonVoiceAgentClient: scope => new DaemonVoiceAgentClient(scope),
            setDeferredTargetSessionContext: () => {} });
        expect(buildBackendTargetKeyV2(admittedStart().backendTarget)).toBe(buildAgentUniverseBackendTargetKey('codex'));
        expect(admittedStart().chatModelId).toBeUndefined();
        expect(admittedStart().modelSelection).toBeNull();
        expect(admittedStart().commitModelId).toBe(getAgentModelConfig('codex')?.defaultMode);
    });

    it('uses the Home default Agent when a global carrier retains Session-source settings', async () => {
        const { voiceSessionBindingStore } = await import('@/voice/binding/voiceConversationBindingStore');
        const { VOICE_AGENT_GLOBAL_SESSION_ID } = await import('@/voice/agent/voiceAgentGlobalSessionId');
        const { rememberLastUsedBackendSelection } = await import('@/sync/domains/state/newSessionTargetUiState');
        const carrierId = 'home-default-carrier';
        const current = storage.getState();
        rememberLastUsedBackendSelection(current.settingsScope, { lastUsedBackendTarget: null, lastUsedAgent: 'codex' });
        storage.setState({ ...current, sessions: { ...current.sessions,
            [carrierId]: createSessionFixture({ id: carrierId, serverId: sessionServerId, active: true,
                presence: 'online', encryptionMode: 'plain', metadata: {
                    host: 'tester.local', machineId: 'machine-1', path: '/voice', flavor: 'claude',
                    ...buildSystemSessionMetadataV1({ key: 'voice_conversation', hidden: true }),
                    voiceConversationScopeV1: { v: 1, kind: 'voice_home' },
                } }),
        } });
        voiceSessionBindingStore.getState().bind({ adapterId: 'local_conversation',
            controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID, conversationSessionId: carrierId,
            conversationSessionAddress: { serverId: sessionServerId, sessionId: carrierId },
            targetSessionAddress: null,
            lifetime: 'runtime_attempt', transcriptMode: 'synthetic', updatedAt: 1 });
        try {
            const { initializeVoiceAgentHandle } = await import('./initializeVoiceAgentHandle');
            await initializeVoiceAgentHandle({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
                getDaemonVoiceAgentClient: scope => new DaemonVoiceAgentClient(scope),
                setDeferredTargetSessionContext: vi.fn() });
            expect(buildBackendTargetKeyV2(admittedStart().backendTarget)).toBe(buildAgentUniverseBackendTargetKey('codex'));
        } finally {
            voiceSessionBindingStore.getState().unbind(carrierId);
        }
    });

    it.each([false, true])('uses the Home default Agent with fresh carrier=%s', async newlyCreated => {
        const { voiceSessionBindingStore } = await import('@/voice/binding/voiceConversationBindingStore');
        const { VOICE_AGENT_GLOBAL_SESSION_ID } = await import('@/voice/agent/voiceAgentGlobalSessionId');
        const { rememberLastUsedBackendSelection } = await import('@/sync/domains/state/newSessionTargetUiState');
        const { createVoiceExecutionTransport } = await import('@/voice/runtime/execution/VoiceExecutionTransport');
        const carrierId = 'home-default-carrier-preflight';
        const current = storage.getState();
        rememberLastUsedBackendSelection(current.settingsScope, { lastUsedBackendTarget: null, lastUsedAgent: 'codex' });
        storage.setState({ ...current, sessions: { ...current.sessions,
            [carrierId]: createSessionFixture({ id: carrierId, serverId: sessionServerId, active: true,
                presence: 'online', encryptionMode: 'plain', metadata: {
                    host: 'tester.local', machineId: 'machine-1', path: '/voice', flavor: 'claude',
                    ...buildSystemSessionMetadataV1({ key: 'voice_conversation', hidden: true }),
                    voiceConversationScopeV1: { v: 1, kind: 'voice_home' },
                } }),
        } });
        voiceSessionBindingStore.getState().bind({ adapterId: 'local_conversation',
            controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID, conversationSessionId: carrierId,
            conversationSessionAddress: { serverId: sessionServerId, sessionId: carrierId },
            targetSessionAddress: null,
            lifetime: 'runtime_attempt', transcriptMode: 'synthetic', updatedAt: 1 });
        Object.assign(voiceSessionBindingStore.getState().getByControlSessionId(VOICE_AGENT_GLOBAL_SESSION_ID)!,
            { carrierPreparation: { newlyCreated, hydratedInCurrentAttempt: true } });
        const { sync } = await import('@/sync/sync');
        const hydrate = vi.spyOn(sync, 'ensureSessionVisibleForMessageRoute');
        try {
            const transport = createVoiceExecutionTransport();
            await transport.prepareAgentSelection(VOICE_AGENT_GLOBAL_SESSION_ID, new AbortController().signal);
            await transport.ensureRunning(VOICE_AGENT_GLOBAL_SESSION_ID);
            expect(buildBackendTargetKeyV2(admittedStart().backendTarget)).toBe(buildAgentUniverseBackendTargetKey('codex'));
            expect(sessionExecutionRunList).toHaveBeenCalledTimes(newlyCreated ? 0 : 1);
            expect(hydrate.mock.calls.filter(([id, options]) => id === carrierId && options?.forceRefresh === true)).toHaveLength(0);
        } finally {
            voiceSessionBindingStore.getState().unbind(carrierId);
        }
    });

    it.each([
        { source: 'binding', read: 'get failure' },
        { source: 'list', read: 'get failure' },
        { source: 'list', read: 'list failure' },
        { source: 'binding', read: 'list failure after ephemeral' },
        { source: 'binding', read: 'wake after GET' },
        { source: 'binding', read: 'wake after LIST' },
        { source: 'binding', read: 'turn acquisition failure' },
        { source: 'binding', read: 'ensure refusal' },
        { source: 'binding', read: 'provider state missing' },
        { source: 'binding', read: 'provider state missing with replay disabled' },
        { source: 'binding', read: 'read failure after ensure' },
        { source: 'binding', read: 'ephemeral' },
        { source: 'binding', read: 'missing' },
        { source: 'list', read: 'missing' },
        { source: 'binding', read: 'Forget with unloaded history' },
        { source: 'binding', read: 'Forget with a failed clearing write' },
        { source: 'binding', read: 'Forget with Remember off' },
        { source: 'binding', read: 'reopen without Forget' },
    ] as const)('settles Voice start for $source and $read', async ({ source, read }) => {
        const { voiceSessionBindingStore } = await import('@/voice/binding/voiceConversationBindingStore');
        const { VOICE_AGENT_GLOBAL_SESSION_ID } = await import('./voiceAgentGlobalSessionId');
        const { rememberLastUsedBackendSelection } = await import('@/sync/domains/state/newSessionTargetUiState');
        const { initializeVoiceAgentHandle } = await import('./initializeVoiceAgentHandle');
        const carrierId = 'retained-voice-carrier';
        const current = storage.getState();
        const scope = current.settingsScope;
        if (!scope) throw new Error('Expected the restored Account settings scope');
        const voice = voiceSettingsParse(current.settings.voice);
        const local = readLocalConversationSettingsFromAccountSettings(current.settings);
        rememberLastUsedBackendSelection(scope, { lastUsedBackendTarget: null, lastUsedAgent: 'codex' });
        storage.setState({
            settings: settingsParse({ ...current.settings, ...normalizeVoiceSettingsLocalDelta({ voice: { ...voice,
                ...(read === 'turn acquisition failure' ? { executionMachine: { mode: 'fixed', machineId: 'machine-1' } } : {}),
                providers: {
                ...voice.providers, local_conversation: { schemaVersion: 1, config: { ...local, agent: {
                    ...local.agent, resumabilityMode: 'provider_resume',
                    providerResume: { fallbackToReplay: read !== 'provider state missing with replay disabled' },
                    transcript: { persistenceMode: read === 'read failure after ensure' || read === 'Forget with Remember off' ? 'ephemeral' : 'persistent' },
                } } },
            } } }, current.settings) }),
            sessions: { ...current.sessions, [carrierId]: createSessionFixture({ id: carrierId, serverId: sessionServerId,
                active: true, presence: 'online', encryptionMode: 'plain', metadata: {
                    host: 'tester.local', machineId: 'machine-1', path: '/voice', flavor: 'codex',
                    ...buildSystemSessionMetadataV1({ key: 'voice_conversation', hidden: true }),
                    voiceConversationScopeV1: { v: 1, kind: 'voice_home' },
                    agentRuntimeFacetsV1: { v: 1, transcriptSource: { supported: true, followLeaseSupported: true } },
                } }) },
        });
        voiceSessionBindingStore.getState().bind({ adapterId: 'local_conversation',
            controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID, conversationSessionId: carrierId,
            conversationSessionAddress: { serverId: sessionServerId, sessionId: carrierId }, targetSessionAddress: null,
            lifetime: 'runtime_attempt', transcriptMode: 'synthetic', updatedAt: 1 });
        const initialize = () => initializeVoiceAgentHandle({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
            getDaemonVoiceAgentClient: scope => new DaemonVoiceAgentClient(scope), setDeferredTargetSessionContext: () => {} });
        const readBinding = () => parseVoiceAgentRunMetadataV1(
            readVoiceSessionOwnerMetadataFromState(storage.getState(), carrierId)?.voiceAgentRunV1,
        ) ?? undefined;
        const readFailure = { ok: false, errorCode: 'upstream_error', error: 'Read unavailable',
            failureCause: { phase: 'execution.run.rpc', errorClass: 'RpcError', errorCode: 'upstream_error', httpStatus: null } } as const;
        const missing = { ok: false, error: 'Execution run not found', errorCode: 'execution_run_not_found' } as const;
        const resumeBackendTarget = readBackendTargetRefV2({ kind: 'builtInAgent', agentId: 'codex' });
        const initialReadyReceipt: NonNullable<ExecutionRunStartResponse['voiceReady']> = {
            resumeHandle: read.startsWith('Forget') || read === 'reopen without Forget'
                ? { kind: 'provider_session.v1', backendTarget: resumeBackendTarget, providerSessionId: 'previous-conversation' }
                : null,
            voicePolicy: { assistantLanguage: 'fr', welcome: { enabled: false, mode: 'on_first_turn' } },
        };
        readyStartReceipt = initialReadyReceipt;
        try {
            const initial = source === 'binding' ? await initialize()
                : await new DaemonVoiceAgentClient(scope).start({
                    sessionId: carrierId, agentSource: 'agent', agentId: 'codex', chatModelId: 'default', commitModelId: 'default',
                    permissionIntent: 'read-only', idleTtlSeconds: 300, initialContext: '',
                    transcript: { persistenceMode: 'persistent', epoch: 0 },
                });
            const admitted = admittedStart();
            const run = ExecutionRunPublicStateSchema.parse({
                ...admitted, backendTarget: convertBackendTargetRefV2ToV1(readBackendTargetRefV2(admitted.backendTarget)),
                runId: initial.voiceAgentId, callId: 'call', sidechainId: 'sidechain',
                status: 'running', startedAtMs: 1, voicePolicy: initialReadyReceipt.voicePolicy,
            });
            const ephemeralRun = { ...run, transcript: { persistenceMode: 'ephemeral', epoch: 0 } } as const;
            const binding = readBinding();
            expect(binding?.runId).toBe(source === 'binding' ? run.runId : undefined);
            start.mockClear();
            startedSessions.length = 0;
            sessionExecutionRunGet.mockClear();
            sessionHttp.writes.length = 0;

            sessionExecutionRunList.mockResolvedValue({ runs: [run] });
            sessionExecutionRunGet.mockResolvedValue({ run });
            const hostFailure = { ...readFailure, errorCode: 'RPC_METHOD_NOT_AVAILABLE',
                failureCause: { ...readFailure.failureCause, errorCode: 'RPC_METHOD_NOT_AVAILABLE' } } as const;
            if (read.startsWith('Forget') || read === 'reopen without Forget') {
                const { resetGlobalVoiceAgentPersistence } = await import('./resetGlobalVoiceAgentPersistence');
                const forgetting = read !== 'reopen without Forget';
                const unloaded = read === 'Forget with unloaded history' || read === 'Forget with Remember off';
                const oldRun = { ...run, resumeHandle: initialReadyReceipt.resumeHandle ?? undefined,
                    status: unloaded ? 'running' as const : 'succeeded' as const };
                sessionExecutionRunList.mockResolvedValue({ runs: unloaded ? [
                    oldRun,
                    { ...oldRun, runId: 'other-intent', intent: 'review', transcript: undefined },
                    { ...oldRun, runId: 'newer-period', transcript: { persistenceMode: 'persistent', epoch: 2 } },
                ] : [] });
                sessionExecutionRunGet.mockResolvedValue({ run: oldRun });
                if (unloaded) {
                    voiceSessionBindingStore.getState().unbind(carrierId);
                    const sessions = { ...storage.getState().sessions };
                    delete sessions[carrierId];
                    storage.setState({ sessions });
                    expect(readBinding()).toBeUndefined();
                }
                if (forgetting) {
                    rejectSessionMetadataPatch = read === 'Forget with a failed clearing write';
                    try {
                        await resetGlobalVoiceAgentPersistence();
                    } finally {
                        rejectSessionMetadataPatch = false;
                    }
                    if (!unloaded) {
                        expect(sessionExecutionRunStop).toHaveBeenCalledWith(carrierId, { runId: run.runId });
                        expect(readBinding()).toEqual(binding);
                    }
                    readyStartReceipt = { ...initialReadyReceipt,
                        resumeHandle: { kind: 'provider_session.v1', backendTarget: resumeBackendTarget, providerSessionId: 'next-conversation' } };
                    start.mockResolvedValueOnce({ ok: true, runId: 'voice-after-forget', created: true });
                }
                const reopened = await initialize();
                expect(reopened.rpcSessionId).toBe(carrierId);
                if (forgetting) {
                    if (unloaded) {
                        expect(sessionExecutionRunStop).toHaveBeenCalledExactlyOnceWith(carrierId, { runId: run.runId });
                        expect(sessionExecutionRunStop.mock.invocationCallOrder[0]).toBeLessThan(start.mock.invocationCallOrder[0]);
                    }
                    expect(ensuredRuns).toEqual([]);
                    expect(reopened.voiceAgentId).toBe('voice-after-forget');
                    expect(admittedStart().resumeHandle).toBeUndefined();
                    expect(ExecutionRunTranscriptSchema.parse(admittedStart().transcript).epoch).toBe(1);
                    expect(readBinding()).toMatchObject({ runId: reopened.voiceAgentId, transcriptEpoch: 1,
                        resumeHandle: { providerSessionId: 'next-conversation' } });
                } else {
                    expect(reopened.voiceAgentId).toBe(run.runId);
                    expect(ensuredRuns).toEqual([{ sessionId: carrierId, runId: run.runId, resume: true }]);
                    expect(startedSessions).toEqual([]);
                }
            } else if (read === 'wake after GET' || read === 'wake after LIST') {
                let unavailableReads = 0;
                const runnerUnavailable = () => {
                    if (resumedSessions.includes(carrierId)) return false;
                    unavailableReads += 1;
                    return true;
                };
                if (read === 'wake after GET') {
                    sessionExecutionRunGet.mockImplementation(async () => runnerUnavailable() ? hostFailure : { run });
                } else {
                    sessionExecutionRunList.mockImplementation(async () => runnerUnavailable() ? hostFailure : { runs: [run] });
                }
                expect((await initialize()).voiceAgentId).toBe(run.runId);
                expect(unavailableReads).toBe(2); // Live Session RPC, then the retained Machine Action.
                expect(resumedSessions).toEqual([carrierId]);
                expect(sessionExecutionRunStop).not.toHaveBeenCalled();
                expect(sessionHttp.writes).toEqual([]);
                expect(readBinding()).toEqual(binding);
                expect(startedSessions).toEqual([]);
                expect(ensuredRuns).toEqual([{ sessionId: carrierId, runId: run.runId, resume: true }]);
            } else if (read === 'turn acquisition failure') {
                const { createVoiceExecutionTransport } = await import('@/voice/runtime/execution/VoiceExecutionTransport');
                const transport = createVoiceExecutionTransport();
                await transport.prepareAgentSelection(VOICE_AGENT_GLOBAL_SESSION_ID, new AbortController().signal);
                sessionExecutionRunGet.mockResolvedValue(hostFailure);
                const failure: unknown = await transport.sendTurn(VOICE_AGENT_GLOBAL_SESSION_ID, 'hello').then(() => null, error => error);
                expect.soft(failure).toMatchObject({ rpcErrorCode: hostFailure.errorCode,
                    cause: { failureCause: hostFailure.failureCause } });
                expect.soft(sessionExecutionRunStop).not.toHaveBeenCalled();
                expect.soft(sessionHttp.writes).toEqual([]);
                expect.soft(readBinding()).toEqual(binding);
                expect.soft(startedSessions).toEqual([]);
                expect.soft(ensuredRuns).toEqual([]);
                sessionExecutionRunGet.mockResolvedValue({ run });
                await transport.ensureRunning(VOICE_AGENT_GLOBAL_SESSION_ID);
                expect(transport.readVoiceAgentHandle(VOICE_AGENT_GLOBAL_SESSION_ID)?.voiceAgentId).toBe(run.runId);
                expect(ensuredRuns).toEqual([{ sessionId: carrierId, runId: run.runId, resume: true }]);
            } else if (read === 'provider state missing' || read === 'provider state missing with replay disabled') {
                refusedEnsureCode = 'AGENT_RESUME_PROVIDER_STATE_MISSING';
                if (read === 'provider state missing') {
                    start.mockResolvedValueOnce({ ok: true, runId: 'replayed-voice-run', created: true });
                    expect((await initialize()).voiceAgentId).toBe('replayed-voice-run');
                    expect(startedSessions).toEqual([carrierId]);
                    expect(admittedStart()).toMatchObject({
                        replay: { kind: 'voice_session.v1', previousSessionId: carrierId, transcriptEpoch: 0 },
                    });
                    expect(admittedStart().resumeHandle).toBeUndefined();
                    expect(readBinding()?.runId).toBe('replayed-voice-run');
                } else {
                    await expect(initialize()).rejects.toMatchObject({ rpcErrorCode: 'AGENT_RESUME_PROVIDER_STATE_MISSING' });
                    expect(startedSessions).toEqual([]);
                    expect(readBinding()).toEqual(binding);
                }
                expect(ensuredRuns).toEqual([{ sessionId: carrierId, runId: run.runId, resume: true }]);
                expect(sessionExecutionRunStop).not.toHaveBeenCalled();
            } else if (read === 'ensure refusal' || read === 'read failure after ensure') {
                if (read === 'ensure refusal') refusedEnsureCode = 'execution_run_not_allowed';
                else {
                    sessionExecutionRunList.mockResolvedValue({ runs: [] });
                    sessionExecutionRunGet.mockResolvedValueOnce(readFailure);
                }
                const failure: unknown = await initialize().then(() => null, error => error);
                expect.soft(failure).toMatchObject(read === 'ensure refusal'
                    ? { rpcErrorCode: 'execution_run_not_allowed' }
                    : { rpcErrorCode: readFailure.errorCode, failureCause: readFailure.failureCause });
                expect.soft(sessionExecutionRunStop).not.toHaveBeenCalled();
                expect.soft(sessionHttp.writes).toEqual([]);
                expect.soft(readBinding()).toEqual(binding);
                expect.soft(startedSessions).toEqual([]);
                const ensured = { sessionId: carrierId, runId: run.runId,
                    ...(read === 'ensure refusal' ? { resume: true } : {}) };
                expect(ensuredRuns).toEqual([ensured]);
                expect((await initialize()).voiceAgentId).toBe(run.runId);
                expect(startedSessions).toEqual([]);
                expect(ensuredRuns).toEqual([ensured, ensured]);
            } else if (read === 'get failure' || read === 'list failure' || read === 'list failure after ephemeral') {
                if (read === 'list failure after ephemeral') sessionExecutionRunGet.mockResolvedValueOnce({ run: ephemeralRun });
                if (read === 'get failure') sessionExecutionRunGet.mockResolvedValueOnce(readFailure);
                else sessionExecutionRunList.mockResolvedValueOnce(readFailure);
                const failure: unknown = await initialize().then(() => null, error => error);
                expect.soft(failure).toMatchObject({ rpcErrorCode: readFailure.errorCode, failureCause: readFailure.failureCause });
                expect.soft(sessionExecutionRunStop).not.toHaveBeenCalled();
                expect.soft(sessionHttp.writes).toEqual([]);
                expect.soft(readBinding()).toEqual(binding);
                expect.soft(startedSessions).toEqual([]);
                expect.soft(ensuredRuns).toEqual([]);
                if (failure) expect(presentVoiceAgentFailure(failure)).toMatchObject({
                    failureKind: 'service_temporarily_unavailable',
                    recovery: { action: 'retry' },
                });

                expect((await initialize()).voiceAgentId).toBe(run.runId);
                expect(startedSessions).toEqual([]);
                expect(ensuredRuns).toEqual([{ sessionId: carrierId, runId: run.runId, resume: true }]);
                expect(sessionExecutionRunStop).not.toHaveBeenCalled();
                expect(readBinding()?.runId).toBe(run.runId);
            } else {
                if (read === 'ephemeral') {
                    sessionExecutionRunList.mockResolvedValue({ runs: [ephemeralRun] });
                    sessionExecutionRunGet.mockResolvedValue({ run: ephemeralRun });
                    sessionExecutionRunStop.mockImplementationOnce(async () => {
                        sessionExecutionRunList.mockResolvedValue({ runs: [] });
                        return { ok: true };
                    });
                } else {
                    if (source === 'binding') sessionExecutionRunList.mockResolvedValue({ runs: [] });
                    sessionExecutionRunGet.mockResolvedValue(missing);
                }
                start.mockResolvedValueOnce({ ok: true, runId: 'replacement-voice-run', created: true });
                expect((await initialize()).voiceAgentId).toBe('replacement-voice-run');
                expect(startedSessions).toEqual([carrierId]);
                expect(ensuredRuns).toEqual([]);
                expect(sessionExecutionRunStop.mock.calls).toEqual(read === 'ephemeral' ? [[carrierId, { runId: run.runId }]] : []);
                expect(readBinding()?.runId).toBe('replacement-voice-run');
            }
        } finally {
            start.mockReset();
            sessionExecutionRunList.mockReset().mockResolvedValue({ runs: [] });
            sessionExecutionRunGet.mockReset().mockResolvedValue(missing);
            readyStartReceipt = undefined;
            voiceSessionBindingStore.getState().unbind(carrierId);
        }
    });

    it.each(['unset', 'saved Off in v0.2', 'saved Off in v0.3'] as const)(
        'starts a new Run in the previous Local Voice conversation with Remember %s',
        async preference => {
            const { voiceSessionBindingStore } = await import('@/voice/binding/voiceConversationBindingStore');
            const { readLastVoiceConversationAddress } = await import('@/voice/binding/resolveVoiceConversationSelection');
            const { VOICE_AGENT_GLOBAL_SESSION_ID } = await import('./voiceAgentGlobalSessionId');
            const { createVoiceExecutionTransport } = await import('@/voice/runtime/execution/VoiceExecutionTransport');
            const { clearVoiceAgentMachineSwitch, setVoiceAgentMachineSwitch } = await import('./voiceAgentRecoveryReplayState');
            const carrierId = 'previous-local-voice-conversation';
            const current = storage.getState();
            const config = {
                conversationMode: 'agent',
                ...(preference === 'unset' ? {} : { agent: { transcript: { persistenceMode: 'ephemeral' } } }),
            };
            const serializedVoiceSettings = preference === 'saved Off in v0.2'
                ? { voice: { providerId: 'local_conversation', adapters: { local_conversation: config } }, voiceSettingsV1: undefined }
                : { voice: undefined, voiceSettingsV1: {
                    providerId: 'local_conversation',
                    providers: { local_conversation: { schemaVersion: 1, config } },
                } };
            storage.setState({
                settings: settingsParse({ ...current.settings, ...serializedVoiceSettings }),
                sessions: { ...current.sessions, [carrierId]: createSessionFixture({
                    id: carrierId, serverId: sessionServerId, active: true, presence: 'online', encryptionMode: 'plain',
                    metadata: {
                        host: 'tester.local', machineId: 'machine-1', path: '/voice', flavor: 'codex',
                        ...buildSystemSessionMetadataV1({ key: 'voice_conversation', hidden: true }),
                        voiceConversationScopeV1: { v: 1, kind: 'voice_home' },
                    },
                }) },
            });
            const transport = createVoiceExecutionTransport();
            const open = async (newlyCreated = false) => {
                const address = readLastVoiceConversationAddress();
                if (!address) throw new Error('Expected a previous Voice conversation');
                expect(address).toEqual({ serverId: sessionServerId, sessionId: carrierId });
                voiceSessionBindingStore.getState().bind({
                    adapterId: 'local_conversation', controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
                    conversationSessionId: carrierId, conversationSessionAddress: address,
                    targetSessionAddress: null, lifetime: 'runtime_attempt', transcriptMode: 'synthetic', updatedAt: 1,
                });
                if (newlyCreated) Object.assign(voiceSessionBindingStore.getState().getByControlSessionId(VOICE_AGENT_GLOBAL_SESSION_ID)!,
                    { carrierPreparation: { newlyCreated, hydratedInCurrentAttempt: true } });
                await transport.prepareAgentSelection(VOICE_AGENT_GLOBAL_SESSION_ID, new AbortController().signal);
                await transport.ensureRunning(VOICE_AGENT_GLOBAL_SESSION_ID);
                return transport.readVoiceAgentHandle(VOICE_AGENT_GLOBAL_SESSION_ID);
            };
            try {
                expect(await open(true)).toMatchObject({ rpcSessionId: carrierId, voiceAgentId: 'voice-agent-1' });
                // The conversation made for this call has no earlier words to read back.
                expect(admittedStart().replay).toBeUndefined();
                await transport.stop(VOICE_AGENT_GLOBAL_SESSION_ID);
                expect(sessionExecutionRunStop).toHaveBeenCalledWith(carrierId, { runId: 'voice-agent-1' });

                start.mockResolvedValueOnce({ ok: true, runId: 'next-voice-agent', created: true });
                expect(await open()).toMatchObject({ rpcSessionId: carrierId, voiceAgentId: 'next-voice-agent' });
                expect(admittedStart().replay).toEqual(preference === 'unset' ? {
                    kind: 'voice_session.v1', previousSessionId: carrierId, transcriptEpoch: 0,
                    strategy: 'recent_messages', recentMessagesCount: 16,
                } : undefined);

                // Moving to another computer opens a new conversation that continues the one named by the move.
                await transport.stop(VOICE_AGENT_GLOBAL_SESSION_ID);
                setVoiceAgentMachineSwitch(VOICE_AGENT_GLOBAL_SESSION_ID,
                    { machineName: 'Studio', replaySourceConversationSessionId: 'conversation-on-the-old-computer' });
                start.mockResolvedValueOnce({ ok: true, runId: 'moved-voice-agent', created: true });
                await open(true);
                expect(admittedStart().replay).toEqual(preference === 'unset'
                    ? expect.objectContaining({ previousSessionId: 'conversation-on-the-old-computer' }) : undefined);
            } finally {
                clearVoiceAgentMachineSwitch(VOICE_AGENT_GLOBAL_SESSION_ID);
                voiceSessionBindingStore.getState().unbind(carrierId);
                storage.setState({ sessions: current.sessions, settings: current.settings });
            }
        },
    );

    it('opens the newly bound global carrier after the previous call leaves a retained Run', async () => {
        const { voiceSessionBindingStore } = await import('@/voice/binding/voiceConversationBindingStore');
        const { readLastVoiceConversationAddress } = await import('@/voice/binding/resolveVoiceConversationSelection');
        const { VOICE_AGENT_GLOBAL_SESSION_ID } = await import('@/voice/agent/voiceAgentGlobalSessionId');
        const { createVoiceExecutionTransport } = await import('@/voice/runtime/execution/VoiceExecutionTransport');
        const carrierIds = ['retained-after-failure', 'new-voice-conversation'];
        const current = storage.getState();
        storage.setState({ sessions: { ...current.sessions, ...Object.fromEntries(carrierIds.map((id, index) => [id,
            createSessionFixture({ id, serverId: sessionServerId, createdAt: 200 - index, active: true, presence: 'online', encryptionMode: 'plain', metadata: {
                host: 'tester.local', machineId: 'machine-1', path: '/voice', flavor: 'claude',
                ...buildSystemSessionMetadataV1({ key: 'voice_conversation', hidden: true }),
                voiceConversationScopeV1: { v: 1, kind: 'voice_home' },
            } }),
        ])) } });
        const bind = (conversationSessionId: string, updatedAt: number) => voiceSessionBindingStore.getState().bind({
            adapterId: 'local_conversation', controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID, conversationSessionId,
            conversationSessionAddress: { serverId: sessionServerId, sessionId: conversationSessionId },
            targetSessionAddress: null, lifetime: 'runtime_attempt', transcriptMode: 'synthetic', updatedAt,
        });
        const transport = createVoiceExecutionTransport();
        try {
            bind(carrierIds[0], 1);
            await transport.prepareAgentSelection(VOICE_AGENT_GLOBAL_SESSION_ID, new AbortController().signal);
            await transport.ensureRunning(VOICE_AGENT_GLOBAL_SESSION_ID);
            expect(transport.readVoiceAgentHandle(VOICE_AGENT_GLOBAL_SESSION_ID)?.rpcSessionId).toBe(carrierIds[0]);

            // The call fault releases capture while retaining the native Run for recovery.
            bind(carrierIds[1], 2);
            expect(readLastVoiceConversationAddress()?.sessionId).toBe(carrierIds[0]);
            await transport.prepareAgentSelection(VOICE_AGENT_GLOBAL_SESSION_ID, new AbortController().signal);
            await transport.ensureRunning(VOICE_AGENT_GLOBAL_SESSION_ID);
            expect(transport.readVoiceAgentHandle(VOICE_AGENT_GLOBAL_SESSION_ID)?.rpcSessionId).toBe(carrierIds[1]);
        } finally {
            for (const id of carrierIds) voiceSessionBindingStore.getState().unbind(id);
        }
    });

    it('takes the transcript epoch from Account memory when starting a different carrier', async () => {
        omitIncidentalProfile();
        await transcriptMemory.handleFetch('https://voice-initialize.example.test/v1/kv', { method: 'POST',
            body: JSON.stringify({ mutations: [{ key: VOICE_TRANSCRIPT_MEMORY_KEY, version: -1,
                value: encodeBase64StoredJsonContentEnvelope({ t: 'plain', v: { v: 1, epoch: 7, futureField: true } }),
            }] }),
        });
        const { initializeVoiceAgentHandle } = await import('./initializeVoiceAgentHandle');
        await initializeVoiceAgentHandle({ sessionId: 's1', getDaemonVoiceAgentClient: scope => new DaemonVoiceAgentClient(scope),
            setDeferredTargetSessionContext: () => {} });
        expect(admittedStart().transcript)
            .toEqual({ persistenceMode: 'persistent', epoch: 7 });
    });

    it('prefers visible lookup session metadata when deriving daemon startup models and profile data', async () => {
        expect(readLocalConversationSettingsFromAccountSettings(storage.getState().settings).agent.transcript.persistenceMode).toBe('ephemeral');
        const { initializeVoiceAgentHandle } = await import('./initializeVoiceAgentHandle');

        const handle = await initializeVoiceAgentHandle({
            sessionId: 's1',
            getDaemonVoiceAgentClient: scope => new DaemonVoiceAgentClient(scope),
            setDeferredTargetSessionContext: vi.fn(),
        });

        expect(handle.backend).toBe('daemon');
        expect(handle.rpcSessionId).toBe('s1');
        expect(handle.agentBackendId).toBe('codex');
        expect(buildBackendTargetKeyV2(admittedStart().backendTarget)).toBe(buildAgentUniverseBackendTargetKey('codex'));
        expect(admittedStart()).toMatchObject({
                launchProfileId: 'cached-profile',
                modelSelection: null,
                commitModelId: getAgentModelConfig('codex')?.defaultMode,
                transcript: { persistenceMode: 'persistent', epoch: 0 },
                retentionPolicy: 'resumable',
            });
        expect(admittedStart().chatModelId).toBeUndefined();
    });

    it.each(['current', 'missing', 'stale', 'cancelled', 'team', 'team_stale', 'custom_team', 'connected', 'connected_stale'])('starts on a hidden carrier with the bound root Agent, model and Launch Profile only when applied model is known (%s)', async applied => {
        const { voiceSessionBindingStore } = await import('@/voice/binding/voiceConversationBindingStore');
        const { VOICE_AGENT_GLOBAL_SESSION_ID } = await import('@/voice/agent/voiceAgentGlobalSessionId');
        const carrierId = 'hidden-selection-carrier';
        const current = storage.getState();
        const previousSettings = current.settings;
        const previousRoot = current.sessions.s1;
        if (!previousRoot.metadata) throw new Error('The coding root requires owner metadata');
        const localSettings = readLocalConversationSettingsFromAccountSettings(previousSettings);
        if (applied === 'stale' || applied.endsWith('_stale')) rootRunnerPid = 124;
        const connectedAccountSelection = applied.startsWith('connected') ? {
            source: 'connected_account',
            agentTargetKey: buildAgentUniverseBackendTargetKey('claude'),
            modelId: 'claude-haiku-4-5',
            endpointTemplateId: 'messages',
            purpose: { consumer: { pluginId: 'acme.gateway', localId: 'gateway' }, purpose: 'inference' },
        } : null;
        const targetAddress = { serverId: sessionServerId, sessionId: 's1' };
        const rootMetadata = { ...previousRoot.metadata, flavor: 'claude', profileId: 'root-launch-profile',
            modelOverrideV1: { v: 1 as const, modelId: 'pending-unapplied-model', updatedAt: 20 },
            machineId: 'machine-1',
            connectedServices: {
                v: 2 as const,
                bindingsByServiceId: {
                    'happier.agent.claude/claude-subscription': {
                        source: 'connected' as const,
                        selection: 'profile' as const,
                        profileId: 'root-claude-profile',
                    },
                },
            },
            sessionModelsV1: { v: 1 as const, agentId: 'claude', updatedAt: 30, currentModelId: 'claude-haiku-4-5',
                availableModels: [{ id: 'claude-haiku-4-5', name: 'Haiku' }],
                ...(applied !== 'missing' ? { activeSelectionV1: SessionActiveModelSelectionSchema.parse({
                    v: applied.startsWith('team') || connectedAccountSelection ? 2 : 1, source: 'runtime_apply',
                    selection: { agentTargetKey: buildAgentUniverseBackendTargetKey('claude'), providerConnectionId: null, modelId: 'claude-haiku-4-5' },
                    runner: { pid: 123, processStartTimeMs: 1000 },
                    ...(connectedAccountSelection ? { connectedAccountSelection } : {}),
                    ...(applied.startsWith('team') ? { teamCredentialModel: {
                        kind: 'team_credential_provider_model', resourceId: 'team-resource', teamId: 'team-1',
                        expectedResourceRevision: 0, deliveryMode: 'brokered',
                        agentTargetKey: buildAgentUniverseBackendTargetKey('claude'), modelId: 'claude-haiku-4-5',
                    } } : {}),
                }) } : {}),
            },
            sessionAppliedModelV1: SessionAppliedModelV1Schema.parse({ v: 1, provider: 'claude', modelId: 'last-accepted-model', updatedAt: 10,
                selection: { agentTargetKey: buildAgentUniverseBackendTargetKey('claude'),
                    providerConnectionId: null, modelId: 'last-accepted-model' } }) };
        storage.setState({ sessions: { ...current.sessions,
            s1: createSessionFixture({ ...previousRoot, metadataLayoutVersion: 1,
                metadata: { path: previousRoot.metadata.path, host: previousRoot.metadata.host,
                    summary: { text: 'Coding root', updatedAt: 1 } }, ownerMetadataView: rootMetadata }),
            [carrierId]: createSessionFixture({ id: carrierId, serverId: sessionServerId, active: true,
                presence: 'online', encryptionMode: 'plain', metadata: { ...rootMetadata,
                    flavor: 'unknown-agent', profileId: 'carrier-is-not-a-profile', modelOverrideV1: undefined, machineId: 'machine-1' } }),
        },
        settings: { ...previousSettings, voice: voiceSettingsParse({ ...previousSettings.voice,
            providers: { ...previousSettings.voice.providers, local_conversation: { schemaVersion: 1, config: {
                ...localSettings, agent: {
                    ...localSettings.agent,
                    agentSource: 'session', chatModelSource: 'session', commitModelSource: 'session',
                    ...(applied === 'custom_team' ? { chatModelSource: 'custom', commitModelSource: 'chat',
                        chatModelId: 'claude-haiku-4-5', chatModelSelection: {
                            kind: 'team_credential_provider_model', resourceId: 'team-resource', teamId: 'team-1',
                            expectedResourceRevision: 0, deliveryMode: 'brokered',
                            agentTargetKey: buildAgentUniverseBackendTargetKey('claude'), modelId: 'claude-haiku-4-5',
                        } } : {}),
                },
            } } },
        }) } });
        storage.getState().applyMachines([createAnsweredMachineFixture({ id: 'machine-1', storageMode: 'plain', activeAt: Date.now() })]);
        voiceSessionBindingStore.getState().bind({ adapterId: 'local_conversation',
            controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID, conversationSessionId: carrierId,
            conversationSessionAddress: { serverId: sessionServerId, sessionId: carrierId },
            lifetime: 'runtime_attempt', transcriptMode: 'synthetic', targetSessionAddress: targetAddress, updatedAt: 1 });
        try {
            const { initializeVoiceAgentHandle } = await import('./initializeVoiceAgentHandle');
            const lifetime = new AbortController();
            stallRootRunnerStatus = applied === 'cancelled';
            const initializing = initializeVoiceAgentHandle({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
                signal: lifetime.signal,
                getDaemonVoiceAgentClient: scope => new DaemonVoiceAgentClient(scope),
                setDeferredTargetSessionContext: vi.fn() });
            if (applied === 'cancelled') {
                let outcome = 'pending';
                const settled = initializing.then(() => { outcome = 'resolved'; }, () => { outcome = 'cancelled'; });
                await rootRunnerStatusEntered.promise;
                expect(rpcTargets.some(request => request.method === RPC_METHODS.DAEMON_SESSION_RUNNER_STATUS_V2_GET)).toBe(true);
                lifetime.abort();
                await settled;
                expect(outcome).toBe('cancelled');
                expect(start).not.toHaveBeenCalled();
                return;
            }
            if (applied !== 'current' && applied !== 'team' && applied !== 'custom_team' && applied !== 'connected') {
                await expect(initializing).rejects.toMatchObject({ code: 'VOICE_AGENT_SELECTION_UNAVAILABLE' });
                expect(start).not.toHaveBeenCalled();
                return;
            }
            const handle = await initializing;
            expect(handle.rpcSessionId).toBe(carrierId);
            expect(handle.agentBackendId).toBe('claude');
            if (applied === 'team' || applied === 'custom_team') {
                const team = { kind: 'team_credential_provider_model', resourceId: 'team-resource', teamId: 'team-1',
                    expectedResourceRevision: 0, deliveryMode: 'brokered',
                    agentTargetKey: buildAgentUniverseBackendTargetKey('claude'), modelId: 'claude-haiku-4-5' };
                expect(admittedStart().teamCredentialModel).toEqual(team);
                expect(admittedStart().modelSelection).toBeUndefined();
                expect(ExecutionRunVoiceAgentIntentInputV1Schema.parse(admittedStart().intentInput).commitTeamCredentialModel).toEqual(team);
                return;
            }
            expect(admittedStart()).toMatchObject({ launchProfileId: 'root-launch-profile',
                modelSelection: connectedAccountSelection ?? { agentTargetKey: buildAgentUniverseBackendTargetKey('claude'),
                    providerConnectionId: null, modelId: 'claude-haiku-4-5' },
                connectedServices: {
                    v: 2,
                    bindingsByServiceId: {
                        'happier.agent.claude/claude-subscription': {
                            source: 'connected', selection: 'profile', profileId: 'root-claude-profile',
                        },
                    },
                } });
            expect(ExecutionRunVoiceAgentIntentInputV1Schema.parse(admittedStart().intentInput).commitModelSelection)
                .toMatchObject(connectedAccountSelection ?? { modelId: 'claude-haiku-4-5' });
        } finally {
            stallRootRunnerStatus = false;
            voiceSessionBindingStore.getState().unbind(carrierId);
            const sessions: typeof current.sessions = { ...storage.getState().sessions, s1: previousRoot };
            delete sessions[carrierId];
            storage.setState({ sessions, settings: previousSettings });
            state = storage.getState();
        }
    });

    it.each(['connected', 'native', 'ordinary', 'other_agent', 'configured', 'configured_native', 'stale_configured'] as const)(
        'R41 preserves the fixed Agent carrier credential choice only for its exact Voice target (%s)', async scenario => {
        const { voiceSessionBindingStore } = await import('@/voice/binding/voiceConversationBindingStore');
        const { VOICE_AGENT_GLOBAL_SESSION_ID } = await import('@/voice/agent/voiceAgentGlobalSessionId');
        const carrierId = 'fixed-credential-carrier';
        const current = storage.getState();
        const previousSettings = current.settings;
        const local = readLocalConversationSettingsFromAccountSettings(previousSettings);
        const connectedServices: ConnectedServiceBindingsV2 = { v: 2, bindingsByServiceId: scenario === 'native' ? {} : {
            'happier.agent.claude/claude-subscription': {
                source: 'connected' as const, selection: 'profile' as const, profileId: 'carrier-account',
            },
        } };
        storage.setState({ sessions: { ...current.sessions,
            [carrierId]: createSessionFixture({ id: carrierId, serverId: sessionServerId, active: true,
                presence: 'online', encryptionMode: 'plain', metadata: {
                    machineId: 'machine-1', path: '/voice', host: 'voice.test', flavor: scenario === 'other_agent' ? 'codex' : 'claude',
                    connectedServices,
                    ...(scenario === 'ordinary' ? {} : buildSystemSessionMetadataV1({ key: 'voice_conversation', hidden: true })),
                } }),
        }, settings: { ...previousSettings, voice: voiceSettingsParse({ ...previousSettings.voice,
            providers: { ...previousSettings.voice.providers, local_conversation: { schemaVersion: 1, config: {
                ...local, agent: { ...local.agent, agentSource: 'agent', agentId: 'claude',
                    ...(scenario === 'configured' ? { connectedServices: { v: 2, bindingsByServiceId: {
                        'happier.agent.claude/claude-subscription': { source: 'connected', selection: 'group', groupId: 'voice-pool' },
                    } } } : {}),
                    ...(scenario === 'configured_native' ? { connectedServices: null } : {}),
                    ...(scenario === 'stale_configured' ? { connectedServices: { v: 2, bindingsByServiceId: {
                        'happier.agent.codex/openai-codex': { source: 'team_resource', resourceId: 'codex-account', deliveryMode: 'brokered' },
                    } } } : {}),
                    chatModelSource: 'custom', chatModelId: 'claude-haiku-4-5' },
            } } },
        }) } });
        voiceSessionBindingStore.getState().bind({ adapterId: 'local_conversation',
            controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID, conversationSessionId: carrierId,
            conversationSessionAddress: { serverId: sessionServerId, sessionId: carrierId },
            lifetime: 'runtime_attempt', transcriptMode: 'synthetic',
            targetSessionAddress: { serverId: sessionServerId, sessionId: 's1' }, updatedAt: 1 });
        try {
            const { initializeVoiceAgentHandle } = await import('./initializeVoiceAgentHandle');
            const handle = await initializeVoiceAgentHandle({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
                getDaemonVoiceAgentClient: scope => new DaemonVoiceAgentClient(scope),
                setDeferredTargetSessionContext: vi.fn() });
            expect(handle.rpcSessionId).toBe(carrierId);
            if (scenario === 'configured') {
                expect(admittedStart().connectedServices).toEqual({ v: 2, bindingsByServiceId: {
                    'happier.agent.claude/claude-subscription': { source: 'connected', selection: 'group', groupId: 'voice-pool' },
                } });
            } else if (scenario === 'configured_native') {
                expect(admittedStart().connectedServices).toEqual({ v: 2, bindingsByServiceId: {} });
            } else if (scenario === 'connected' || scenario === 'native') {
                expect(admittedStart().connectedServices).toEqual(connectedServices);
            } else {
                expect(admittedStart().connectedServices).toBeUndefined();
            }
        } finally {
            voiceSessionBindingStore.getState().unbind(carrierId);
            const sessions = { ...storage.getState().sessions };
            delete sessions[carrierId];
            const rows = { ...storage.getState().sessionListRowsByServerId[sessionServerId] };
            delete rows[carrierId];
            storage.setState({ sessions, settings: previousSettings,
                sessionListRowsByServerId: { ...storage.getState().sessionListRowsByServerId, [sessionServerId]: rows } });
            state = storage.getState();
        }
    });

    it.each([true, false])('admits the general greeting for a Session call (share summary: %s)', async shareSessionSummary => {
        omitIncidentalProfile();
        const previousSettings = state.settings;
        state.settings = {
            ...previousSettings,
            voice: { ...previousSettings.voice, assistantLanguage: 'en',
                privacy: { ...previousSettings.voice.privacy, shareSessionSummary },
                welcome: { enabled: true, mode: 'immediate', templateId: null } },
        };
        storage.setState({ settings: state.settings });
        const { readSessionDisplayTitle } = await import('@/utils/sessions/sessionDisplayTitle');
        const targetName = readSessionDisplayTitle({ serverId: sessionServerId, sessionId: 's1' });
        expect(targetName).toBeTruthy();
        try {
            const { initializeVoiceAgentHandle } = await import('./initializeVoiceAgentHandle');
            const handle = await initializeVoiceAgentHandle({
                sessionId: 's1',
                getDaemonVoiceAgentClient: scope => new DaemonVoiceAgentClient(scope),
                setDeferredTargetSessionContext: vi.fn(),
            });
            const { resolveVoiceWelcomeText } = await import('./voiceWelcomeText');
            const generalGreeting = resolveVoiceWelcomeText('en');
            expect(generalGreeting).toBeTruthy();
            expect(handle.voicePolicy?.welcome?.text).toBe(generalGreeting);
            expect(admittedPolicy()?.welcome?.text).toBe(generalGreeting);
        } finally {
            storage.setState({ settings: previousSettings });
            state = storage.getState();
        }
    });

    it('shares one action account context across transcript epoch and selected welcome Doc reads during initialization', async () => {
        omitIncidentalProfile();
        const welcomeText = 'Custom welcome from prompt doc.';
        artifactBoundary.replaceStoredRow(createPlainArtifactHttpFixture({
            id: 'welcome-doc-shared',
            ownerAccountId: 'account-a',
            access: 'owner',
            isDecrypted: true,
            title: 'Welcome',
            rawHeader: { v: 1, kind: 'prompt_doc.v2', title: 'Welcome' },
            body: JSON.stringify({ v: 1, markdown: welcomeText, createdAtMs: 1, updatedAtMs: 1 }),
            headerVersion: 1,
            bodyVersion: 1,
            seq: 1,
            createdAt: 1,
            updatedAt: 1,
        }, 'account-a'));
        const previousSettings = state.settings;
        state.settings = {
            ...previousSettings,
            voice: {
                ...previousSettings.voice,
                assistantLanguage: 'en',
                welcome: { enabled: true, mode: 'immediate', templateId: 'welcome-doc-shared' },
            },
        };
        storage.setState({ settings: state.settings });
        const actionAccountContext = await import('@/sync/ops/actions/actionAccountContext');
        const originalCapture = actionAccountContext.captureLazyActionAccountContext;
        const capturedContexts: Array<{ requestPaths: string[]; fetchedArtifactIds: string[] }> = [];
        let disposeCount = 0;
        const captureSpy = vi.spyOn(actionAccountContext, 'captureLazyActionAccountContext').mockImplementation(async (...args) => {
            const account = await originalCapture(...args);
            const originalRequest = account.request;
            const originalReadArtifactContent = account.readArtifactContent;
            const originalDispose = account.dispose;
            const record = { requestPaths: [] as string[], fetchedArtifactIds: [] as string[] };
            capturedContexts.push(record);
            return {
                ...account,
                request: ((path: string, init?: RequestInit, ...rest: unknown[]) => {
                    record.requestPaths.push(path);
                    return (originalRequest as (...callArgs: unknown[]) => unknown)(path, init, ...rest);
                }) as typeof account.request,
                readArtifactContent: ((artifactId: string, ...rest: unknown[]) => {
                    record.fetchedArtifactIds.push(artifactId);
                    return (originalReadArtifactContent as (...callArgs: unknown[]) => unknown)(artifactId, ...rest);
                }) as typeof account.readArtifactContent,
                dispose: () => {
                    disposeCount += 1;
                    originalDispose();
                },
            };
        });
        encryptionCurrentnessReads = 0;
        try {
            const { initializeVoiceAgentHandle } = await import('./initializeVoiceAgentHandle');
            const handle = await initializeVoiceAgentHandle({
                sessionId: 's1',
                getDaemonVoiceAgentClient: scope => new DaemonVoiceAgentClient(scope),
                setDeferredTargetSessionContext: vi.fn(),
            });
            expect(handle.voicePolicy?.welcome?.text).toBe(welcomeText);
            expect(admittedPolicy()?.welcome?.text).toBe(welcomeText);
            const kvContexts = capturedContexts.filter(ctx => ctx.requestPaths.includes('/v1/kv/bulk'));
            const artifactContexts = capturedContexts.filter(ctx => ctx.fetchedArtifactIds.includes('welcome-doc-shared'));
            expect(kvContexts).toHaveLength(1);
            expect(artifactContexts).toHaveLength(1);
            expect(kvContexts[0]).toBe(artifactContexts[0]);
            expect(disposeCount).toBe(captureSpy.mock.calls.length);
        } finally {
            captureSpy.mockRestore();
            storage.setState({ settings: previousSettings });
            state = storage.getState();
        }
    });

    it('retires a started run when its admitted target binding changes during the daemon await', async () => {
        omitIncidentalProfile();
        const { voiceSessionBindingStore } = await import('@/voice/binding/voiceConversationBindingStore');
        voiceSessionBindingStore.getState().bind({ adapterId: 'local_conversation', controlSessionId: 's1',
            conversationSessionId: 's1', conversationSessionAddress: { serverId: sessionServerId, sessionId: 's1' },
            lifetime: 'runtime_attempt', transcriptMode: 'synthetic',
            targetSessionAddress: { serverId: sessionServerId, sessionId: 's1' }, updatedAt: 1 });
        const stop = vi.fn(async (_request: unknown) => ({ ok: true }));
        sessionExecutionRunStop.mockImplementationOnce(async (_sessionId, request) => stop(request));
        start.mockImplementationOnce(async () => {
            voiceSessionBindingStore.getState().unbind('s1');
            return { ok: true as const, runId: 'voice-agent-1', created: true };
        });
        try {
            const { initializeVoiceAgentHandle } = await import('./initializeVoiceAgentHandle');
            await expect(initializeVoiceAgentHandle({ sessionId: 's1',
                getDaemonVoiceAgentClient: scope => new DaemonVoiceAgentClient(scope),
                setDeferredTargetSessionContext: vi.fn() })).rejects.toThrow('voice_agent_binding_changed');
            expect(stop).toHaveBeenCalledWith({ runId: 'voice-agent-1' });
        } finally {
            voiceSessionBindingStore.getState().unbind('s1');
            start.mockReset().mockResolvedValue({ ok: true, runId: 'voice-agent-1', created: true });
        }
    });

    it('cancels the retired initializer cleanup wait when its caller leaves', async () => {
        omitIncidentalProfile();
        const { voiceSessionBindingStore } = await import('@/voice/binding/voiceConversationBindingStore');
        voiceSessionBindingStore.getState().bind({ adapterId: 'local_conversation', controlSessionId: 's1',
            conversationSessionId: 's1', conversationSessionAddress: { serverId: sessionServerId, sessionId: 's1' },
            lifetime: 'runtime_attempt', transcriptMode: 'synthetic',
            targetSessionAddress: { serverId: sessionServerId, sessionId: 's1' }, updatedAt: 1 });
        let entered!: () => void;
        const entering = new Promise<void>(resolve => { entered = resolve; });
        let release!: () => void;
        const acknowledgement = new Promise<void>(resolve => { release = resolve; });
        sessionExecutionRunStop.mockImplementationOnce(async () => { entered(); await acknowledgement; return { ok: true }; });
        start.mockImplementationOnce(async () => {
            voiceSessionBindingStore.getState().unbind('s1');
            return { ok: true as const, runId: 'voice-agent-1', created: true };
        });
        const caller = new AbortController();
        let settled = false;
        const { initializeVoiceAgentHandle } = await import('./initializeVoiceAgentHandle');
        const initializing = initializeVoiceAgentHandle({ sessionId: 's1', signal: caller.signal,
            getDaemonVoiceAgentClient: scope => new DaemonVoiceAgentClient(scope),
            setDeferredTargetSessionContext: vi.fn() }).catch(error => error).finally(() => { settled = true; });
        try {
            await entering;
            caller.abort();
            expect(await initializing).toMatchObject({ message: 'voice_agent_binding_changed' });
            expect(settled).toBe(true);
        } finally {
            release();
            await initializing;
            voiceSessionBindingStore.getState().unbind('s1');
        }
    });

    it('reconnects with retained greeting bytes without re-reading an unavailable current selection', async () => {
        omitIncidentalProfile();
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const account = await captureLazyActionAccountContext(sessionServerId);
        try {
            await new DaemonVoiceAgentClient(account.accountLifetime.scope).start({
                sessionId: 's1', agentSource: 'agent', agentId: 'codex', chatModelId: 'fast', commitModelId: 'fast',
                permissionIntent: 'read-only', idleTtlSeconds: 300, initialContext: 'ctx',
            });
            start.mockClear();
        } finally { account.dispose(); }
        const previousSettings = state.settings;
        storage.setState({ settings: { ...previousSettings,
            voice: { ...previousSettings.voice, assistantLanguage: 'en',
                welcome: { enabled: true, mode: 'immediate', templateId: 'deleted-after-admission' } },
        } });
        const voicePolicy = { assistantLanguage: 'fr', welcome: { enabled: true, mode: 'on_first_turn', text: '  Retained.\n ' } };
        const retainedAdmission = ExecutionRunPublicStateSchema.safeParse({ runId: 'voice-agent-1', callId: 'call', sidechainId: 'sidechain',
            intent: 'voice_agent', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'read-only',
            retentionPolicy: 'ephemeral', runClass: 'long_lived', ioMode: 'streaming', status: 'running', startedAtMs: 1,
            voicePolicy });
        expect(retainedAdmission.success).toBe(true);
        if (!retainedAdmission.success) throw retainedAdmission.error;
        const run = retainedAdmission.data;
        sessionExecutionRunList.mockResolvedValueOnce({ runs: [run] });
        sessionExecutionRunGet.mockResolvedValueOnce({ run }).mockResolvedValueOnce({ run });
        try {
            const { initializeVoiceAgentHandle } = await import('./initializeVoiceAgentHandle');
            const handle = await initializeVoiceAgentHandle({ sessionId: 's1',
                getDaemonVoiceAgentClient: scope => new DaemonVoiceAgentClient(scope),
                setDeferredTargetSessionContext: vi.fn() });
            expect(handle.voicePolicy).toEqual(voicePolicy);
            expect(handle.actionInvocation).toEqual(admittedRunInvocations.get(run.runId));
            expect(start).not.toHaveBeenCalled();
            expect(ensuredRuns).toEqual([{ sessionId: 's1', runId: run.runId }]);
        } finally {
            sessionExecutionRunList.mockReset().mockResolvedValue({ runs: [] });
            sessionExecutionRunGet.mockReset().mockResolvedValue({ ok: false, error: 'Execution run not found', errorCode: 'execution_run_not_found' });
            storage.setState({ settings: previousSettings });
            state = storage.getState();
        }
    });

    it('uses the fresh Voice start receipt without reading the Run again', async () => {
        omitIncidentalProfile();
        readyStartReceipt = {
            resumeHandle: { kind: 'provider_session.v1', backendTarget: { kind: 'backend', backendId: 'codex' }, providerSessionId: 'fresh-provider-session' },
            voicePolicy: { assistantLanguage: 'fr', welcome: { enabled: false, mode: 'on_first_turn' } },
        };
        try {
            const { initializeVoiceAgentHandle } = await import('./initializeVoiceAgentHandle');
            const handle = await initializeVoiceAgentHandle({ sessionId: 's1',
                getDaemonVoiceAgentClient: scope => new DaemonVoiceAgentClient(scope),
                setDeferredTargetSessionContext: vi.fn() });
            expect(startedSessions).toEqual(['s1']);
            expect.soft(sessionExecutionRunGet).not.toHaveBeenCalled();
            expect(handle.voicePolicy).toEqual(readyStartReceipt.voicePolicy);
            expect(readVoiceSessionOwnerMetadataFromState(storage.getState(), 's1')?.voiceAgentRunV1)
                .toMatchObject({ runId: handle.voiceAgentId, resumeHandle: readyStartReceipt.resumeHandle });
        } finally {
            readyStartReceipt = undefined;
        }
    });

    it.each([false, true])('reads a persisted healthy Run once and persists only a changed resume handle (changed=%s)', async changed => {
        omitIncidentalProfile();
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const account = await captureLazyActionAccountContext(sessionServerId);
        try {
            await new DaemonVoiceAgentClient(account.accountLifetime.scope).start({
                sessionId: 's1', agentSource: 'agent', agentId: 'codex', chatModelId: 'fast', commitModelId: 'fast',
                permissionIntent: 'read-only', idleTtlSeconds: 300, initialContext: 'ctx',
            });
        } finally { account.dispose(); }
        start.mockClear();
        const backendTarget = { kind: 'builtInAgent', agentId: 'codex' } as const;
        const resumeHandle = { kind: 'provider_session.v1', backendTarget: { kind: 'backend', backendId: 'codex' }, providerSessionId: 'provider-old' } as const;
        const runState = await import('./voiceAgentRunState');
        await runState.persistVoiceAgentRunMetadata('s1', { runId: 'voice-agent-1', backendTarget, resumeHandle, transcriptEpoch: 0 });
        // Observe persistence preparation cost without replacing the real writer.
        const persistMetadata = vi.spyOn(runState, 'persistVoiceAgentRunMetadata');
        sessionHttp.writes.length = 0;
        const run = ExecutionRunPublicStateSchema.parse({ runId: 'voice-agent-1', callId: 'call', sidechainId: 'sidechain',
            intent: 'voice_agent', backendTarget, permissionMode: 'read-only',
            retentionPolicy: 'ephemeral', runClass: 'long_lived', ioMode: 'streaming', status: 'running', startedAtMs: 1,
            resumeHandle: { ...resumeHandle, providerSessionId: changed ? 'provider-new' : resumeHandle.providerSessionId },
            voicePolicy: { assistantLanguage: 'fr', welcome: { enabled: false, mode: 'on_first_turn' } } });
        sessionExecutionRunList.mockResolvedValue({ runs: [run] });
        sessionExecutionRunGet.mockResolvedValue({ run });
        try {
            const { initializeVoiceAgentHandle } = await import('./initializeVoiceAgentHandle');
            const handle = await initializeVoiceAgentHandle({ sessionId: 's1',
                getDaemonVoiceAgentClient: scope => new DaemonVoiceAgentClient(scope),
                setDeferredTargetSessionContext: () => {} });
            expect(handle.voicePolicy).toEqual(run.voicePolicy);
            expect(start).not.toHaveBeenCalled();
            expect(ensuredRuns).toEqual([{ sessionId: 's1', runId: run.runId }]);
            expect.soft(sessionExecutionRunGet).toHaveBeenCalledTimes(1);
            expect.soft(persistMetadata).toHaveBeenCalledTimes(changed ? 1 : 0);
            expect.soft(sessionHttp.writes).toEqual(changed ? ['s1'] : []);
            expect(readVoiceSessionOwnerMetadataFromState(storage.getState(), 's1')?.voiceAgentRunV1)
                .toMatchObject({ runId: run.runId, backendTarget, resumeHandle: run.resumeHandle });
        } finally {
            sessionExecutionRunList.mockReset().mockResolvedValue({ runs: [] });
            sessionExecutionRunGet.mockReset().mockResolvedValue({ ok: false, error: 'Execution run not found', errorCode: 'execution_run_not_found' });
        }
    });

    it.each([
        { bound: false, source: 'session' }, { bound: true, source: 'session' },
        { bound: false, source: 'agent' }, { bound: true, source: 'agent' },
    ] as const)('starts the exact configured ACP definition from $source (bound=$bound)', async ({ bound, source }) => {
        const { voiceSessionBindingStore } = await import('@/voice/binding/voiceConversationBindingStore');
        const { VOICE_AGENT_GLOBAL_SESSION_ID } = await import('@/voice/agent/voiceAgentGlobalSessionId');
        const { initializeVoiceAgentHandle } = await import('./initializeVoiceAgentHandle');
        const previousSettings = storage.getState().settings;
        const carrierId = 'r40-global-configured-acp';
        const local = readLocalConversationSettingsFromAccountSettings(previousSettings);
        storage.setState({ sessions: { ...storage.getState().sessions,
            [carrierId]: createSessionFixture({ id: carrierId, serverId: sessionServerId, active: true,
                presence: 'online', encryptionMode: 'plain', metadataLayoutVersion: 1,
                metadata: { path: '/voice', host: 'voice.test' },
                ownerMetadataView: { machineId: 'machine-1', path: '/voice', host: 'voice.test', flavor: 'custom-acp',
                    acpConfiguredBackendV1: { v: 1, backendId: 'qa-c-exact-args', title: 'QA configured ACP', updatedAt: 1 } },
            }),
        }, settings: { ...previousSettings, voice: voiceSettingsParse({ ...previousSettings.voice,
            providers: { ...previousSettings.voice.providers, local_conversation: { schemaVersion: 1, config: {
                ...local, agent: { ...local.agent, agentSource: source, agentId: source === 'agent' ? 'custom-acp' : 'codex',
                    agentTargetKey: source === 'agent' ? 'agent:happier.agent.custom-acp/custom-acp:definition:qa-c-exact-args' : 'agent:happier.agent.codex/codex', agentIdentity: null,
                    chatModelSource: 'custom', chatModelId: 'gpt-6-luna' },
            } } },
        }) } });
        voiceSessionBindingStore.getState().bind({ adapterId: 'local_conversation', controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
            conversationSessionId: carrierId, conversationSessionAddress: { serverId: sessionServerId, sessionId: carrierId },
            lifetime: 'runtime_attempt', transcriptMode: 'synthetic',
            targetSessionAddress: bound ? { serverId: sessionServerId, sessionId: carrierId } : null, updatedAt: 1 });
        try {
            await expect(initializeVoiceAgentHandle({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
                getDaemonVoiceAgentClient: scope => new DaemonVoiceAgentClient(scope),
                setDeferredTargetSessionContext: vi.fn() })).resolves.toMatchObject({ rpcSessionId: carrierId });
            expect(admittedStart()).toMatchObject({ backendTarget: { kind: 'backend', backendId: 'qa-c-exact-args',
                configuredBackendId: 'qa-c-exact-args', sourceKind: 'configured' },
                modelSelection: { agentTargetKey: 'agent:happier.agent.custom-acp/custom-acp:definition:qa-c-exact-args',
                    providerConnectionId: null, modelId: 'gpt-6-luna' } });
        } finally {
            voiceSessionBindingStore.getState().unbind(carrierId);
            const sessions = { ...storage.getState().sessions };
            delete sessions[carrierId];
            storage.setState({ sessions, settings: previousSettings });
            state = storage.getState();
        }
    });

    it.each([true, false])('keeps hidden history separate from the bound/global persona (bound=%s)', async bound => {
        const { voiceSessionBindingStore } = await import('@/voice/binding/voiceConversationBindingStore');
        const { VOICE_AGENT_GLOBAL_SESSION_ID } = await import('@/voice/agent/voiceAgentGlobalSessionId');
        const previousSettings = state.settings;
        const history = 'hidden-welcome-history';
        const targetAddress = { serverId: sessionServerId, sessionId: 's1' };
        storage.setState({ sessions: { ...storage.getState().sessions,
            [history]: { ...state.sessions.s1, id: history, serverId: sessionServerId,
                metadata: { ...state.sessions.s1.metadata, profileId: 'history-is-not-a-persona' } },
        }, settings: { ...previousSettings, voice: { ...previousSettings.voice, assistantLanguage: 'en',
            welcome: { enabled: true, mode: 'immediate', templateId: null } } } });
        voiceSessionBindingStore.getState().bind({ adapterId: 'local_conversation', controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
            conversationSessionId: history, conversationSessionAddress: { serverId: sessionServerId, sessionId: history },
            lifetime: 'runtime_attempt', transcriptMode: 'synthetic', targetSessionAddress: bound ? targetAddress : null, updatedAt: 1 });
        try {
            const { initializeVoiceAgentHandle } = await import('./initializeVoiceAgentHandle');
            await initializeVoiceAgentHandle({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
                getDaemonVoiceAgentClient: scope => new DaemonVoiceAgentClient(scope),
                setDeferredTargetSessionContext: vi.fn() });
            expect(startedSessions.at(-1)).toBe(history);
            expect(admittedStart().launchProfileId).toBe(bound ? 'cached-profile' : undefined);
            expect(admittedStart().profileId).toBeUndefined();
            expect(admittedStart().profileSourceCustody).toBeUndefined();
            const { resolveVoiceWelcomeText } = await import('./voiceWelcomeText');
            expect(admittedPolicy()?.welcome?.text).toBe(resolveVoiceWelcomeText('en'));
        } finally {
            voiceSessionBindingStore.getState().unbind(history);
            const sessions = { ...storage.getState().sessions };
            delete sessions[history];
            storage.setState({ sessions, settings: previousSettings });
            state = storage.getState();
        }
    });

    it('uses hydrated layout-1 owner facts with the current list-selected session model', async () => {
        const { initializeVoiceAgentHandle } = await import('./initializeVoiceAgentHandle');
        state = storage.getState();
        const previousSettings = state.settings;
        const previousSession = state.sessions.s1;
        const rows = state.sessionListRowsByServerId[state.profileScope.serverId];
        const previousRow = rows.s1;
        try {
            state.settings = {
                ...previousSettings,
                voice: {
                    ...previousSettings.voice,
                    providers: {
                        ...previousSettings.voice.providers,
                        local_conversation: { schemaVersion: 1, config: {
                            ...previousSettings.voice.providers.local_conversation.config,
                            agent: {
                                ...previousSettings.voice.providers.local_conversation.config.agent,
                                agentSource: 'agent', agentId: 'claude',
                                chatModelSource: 'session', commitModelSource: 'session',
                            },
                        } },
                    },
                },
            };
            state.sessions.s1 = {
                ...previousSession, metadataLayoutVersion: 1, modelMode: 'stale-session-model',
                metadata: { summaryText: 'Shared presentation' },
                ownerMetadataView: previousSession.metadata,
            };
            rows.s1 = {
                ...previousRow, metadataLayoutVersion: 1, modelMode: 'current-session-model',
                metadata: { summaryText: 'Current shared presentation' }, ownerMetadataView: null,
            };
            // Publish fixture replacement through the real store: Sync may have
            // replaced its root while the asynchronous module import settled.
            storage.setState({
                settings: state.settings,
                sessions: state.sessions,
                sessionListRowsByServerId: state.sessionListRowsByServerId,
            });
            await initializeVoiceAgentHandle({
                sessionId: 's1',
                getDaemonVoiceAgentClient: scope => new DaemonVoiceAgentClient(scope),
                setDeferredTargetSessionContext: vi.fn(),
            });
            expect(buildBackendTargetKeyV2(admittedStart().backendTarget)).toBe(buildAgentUniverseBackendTargetKey('claude'));
            expect(admittedStart()).toMatchObject({ launchProfileId: 'raw-profile' });
            expect(admittedStart().chatModelId).toBeUndefined();
            expect(admittedStart().commitModelId).toBeUndefined();
        } finally {
            state.settings = previousSettings;
            state.sessions.s1 = previousSession;
            rows.s1 = previousRow;
            storage.setState({
                settings: previousSettings,
                sessions: state.sessions,
                sessionListRowsByServerId: state.sessionListRowsByServerId,
            });
            state = storage.getState();
        }
    });

    it('consumes the Session Agent admitted before capture without re-deciding it at first Send', async () => {
        state.sessions.s1.metadata = { machineId: 'machine-1', path: '/workspace' };
        state.sessionListRowsByServerId[state.profileScope.serverId].s1.metadata = { machineId: 'machine-1', path: '/workspace' };
        const { initializeVoiceAgentHandle } = await import('./initializeVoiceAgentHandle');
        await initializeVoiceAgentHandle({ sessionId: 's1',
            admittedSessionAgentTarget: { kind: 'builtInAgent', agentId: 'codex' },
            getDaemonVoiceAgentClient: scope => new DaemonVoiceAgentClient(scope),
            setDeferredTargetSessionContext: vi.fn(),
        });
        expect(admittedStart()).toMatchObject({ backendTarget: { kind: 'backend', backendId: 'codex' } });
    });

    it.each(['opencode', 'claude', 'pi', 'muse'])('admits %s before Local Voice capture through the existing Action transport', async (flavor) => {
        const previousSession = state.sessions.s1;
        const rows = state.sessionListRowsByServerId[state.profileScope.serverId];
        const previousRow = rows.s1;
        try {
            const metadata = { ...previousSession.metadata, flavor };
            state.sessions.s1 = createSessionFixture({ ...previousSession, metadata, metadataLayoutVersion: 0, ownerMetadataView: undefined });
            rows.s1 = createSessionFixture({ ...previousRow, metadata, metadataLayoutVersion: 0, ownerMetadataView: undefined });
            storage.setState({ sessions: state.sessions, sessionListRowsByServerId: state.sessionListRowsByServerId });
            const { createVoiceExecutionTransport } = await import('@/voice/runtime/execution/VoiceExecutionTransport');
            const transport = createVoiceExecutionTransport();
            await expect(transport.prepareAgentSelection('s1', new AbortController().signal)).resolves.toBeUndefined();
            expect(start).not.toHaveBeenCalled();
            await transport.ensureRunning('s1');
            expect(admittedStart()).toMatchObject({ backendTarget: { kind: 'backend', backendId: flavor } });
            await transport.stop('s1');
        } finally {
            state.sessions.s1 = previousSession;
            rows.s1 = previousRow;
            storage.setState({ sessions: state.sessions, sessionListRowsByServerId: state.sessionListRowsByServerId });
        }
    });

    it('admits a Session-following configured ACP root from producer metadata before capture', async () => {
        const { voiceSessionBindingStore } = await import('@/voice/binding/voiceConversationBindingStore');
        const { VOICE_AGENT_GLOBAL_SESSION_ID } = await import('@/voice/agent/voiceAgentGlobalSessionId');
        const current = storage.getState();
        const carrierId = 'configured-acp-root-carrier';
        const ownerMetadata = { path: '/workspace', host: 'tester.local', ...buildCommittedLaunchMetadata({ options: {
            sessionCreationCorrespondence: buildSessionCreationCorrespondence({
                identity: { callerCreationNamespace: 'user', creationKey: 'configured-acp-root' },
                recipe: { execution: { machineId: 'machine-1', directory: { kind: 'path', path: '/workspace' } },
                    organization: { folderId: null, tagIds: [] },
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' },
                        definitionId: 'qa-c-exact-args' } },
            }),
            runtimeDescriptorV1: { v: 1, agentId: 'custom-acp', agent: { definitionId: 'qa-c-exact-args' } },
        }, directory: '/workspace' }),
            sessionModelsV1: { v: 1 as const, agentId: 'custom-acp', updatedAt: 1, currentModelId: 'opencode/big-pickle',
                availableModels: [{ id: 'opencode/big-pickle', name: 'Big Pickle' }],
                activeSelectionV1: SessionActiveModelSelectionSchema.parse({ v: 1, source: 'runtime_apply',
                    selection: { agentTargetKey: 'agent:happier.agent.custom-acp/custom-acp:definition:qa-c-exact-args',
                        providerConnectionId: null, modelId: 'opencode/big-pickle' },
                    runner: { pid: 123, processStartTimeMs: 1000 } }),
            },
        };
        const local = readLocalConversationSettingsFromAccountSettings(current.settings);
        storage.setState({ sessions: { ...current.sessions,
            s1: createSessionFixture({ ...current.sessions.s1, metadataLayoutVersion: 1,
                metadata: { path: '/workspace', host: 'tester.local', v: 1, agentPresentation: { agentId: 'custom-acp' } }, ownerMetadataView: ownerMetadata }),
            [carrierId]: createSessionFixture({ id: carrierId, serverId: sessionServerId, active: true,
                presence: 'online', encryptionMode: 'plain', metadata: { host: 'tester.local', flavor: 'codex', machineId: 'machine-1',
                    path: '/voice', ...buildSystemSessionMetadataV1({ key: 'voice_conversation', hidden: true }) } }),
        }, settings: { ...current.settings, voice: voiceSettingsParse({ ...current.settings.voice,
            providers: { ...current.settings.voice.providers, local_conversation: { schemaVersion: 1, config: {
                ...local, agent: { ...local.agent, agentSource: 'session', chatModelSource: 'session', commitModelSource: 'session' },
            } } },
        }) } });
        voiceSessionBindingStore.getState().bind({ adapterId: 'local_conversation',
            controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID, conversationSessionId: carrierId,
            conversationSessionAddress: { serverId: sessionServerId, sessionId: carrierId },
            targetSessionAddress: { serverId: sessionServerId, sessionId: 's1' },
            lifetime: 'runtime_attempt', transcriptMode: 'synthetic', updatedAt: 1 });
        const { createVoiceExecutionTransport } = await import('@/voice/runtime/execution/VoiceExecutionTransport');
        const transport = createVoiceExecutionTransport();
        try {
            await expect(transport.prepareAgentSelection(VOICE_AGENT_GLOBAL_SESSION_ID, new AbortController().signal)).resolves.toBeUndefined();
            expect(start).not.toHaveBeenCalled();
            await transport.ensureRunning(VOICE_AGENT_GLOBAL_SESSION_ID);
            expect(admittedStart()).toMatchObject({ backendTarget: { kind: 'backend', backendId: 'qa-c-exact-args',
                configuredBackendId: 'qa-c-exact-args', sourceKind: 'configured' },
                modelSelection: { agentTargetKey: 'agent:happier.agent.custom-acp/custom-acp:definition:qa-c-exact-args',
                    providerConnectionId: null, modelId: 'opencode/big-pickle' } });
            await transport.stop(VOICE_AGENT_GLOBAL_SESSION_ID);
        } finally {
            voiceSessionBindingStore.getState().unbind(carrierId);
            storage.setState({ sessions: current.sessions, settings: current.settings });
            state = storage.getState();
        }
    });

    it('admits a supported fixed Agent before capture', async () => {
        const previousSettings = state.settings;
        try {
            const voice = state.settings.voice;
            const local = voice.providers.local_conversation;
            state.settings = settingsParse({ ...state.settings, ...normalizeVoiceSettingsLocalDelta({ voice: { ...voice, providers: {
                ...voice.providers, local_conversation: { ...local, config: { ...local.config,
                    agent: { ...local.config.agent, agentSource: 'agent', agentId: 'claude' },
                } },
            } } }, state.settings) });
            storage.setState({ settings: state.settings });
            const { createVoiceExecutionTransport } = await import('@/voice/runtime/execution/VoiceExecutionTransport');
            const transport = createVoiceExecutionTransport();
            await transport.prepareAgentSelection('s1', new AbortController().signal);
            await transport.ensureRunning('s1');
            // The Session itself runs Codex, so only the fixed choice can produce Claude.
            expect(admittedStart()).toMatchObject({ backendTarget: { kind: 'backend', backendId: 'claude' } });
            await transport.stop('s1');
        } finally {
            state.settings = previousSettings;
            storage.setState({ settings: previousSettings });
        }
    });

    it('admits the bound coding Session Agent once for Start and delayed Send', async () => {
        const { createVoiceExecutionTransport } = await import('@/voice/runtime/execution/VoiceExecutionTransport');
        const transport = createVoiceExecutionTransport();
        await transport.prepareAgentSelection('s1', new AbortController().signal);
        state.sessions.s1.metadata = { machineId: 'machine-1', path: '/workspace' };
        state.sessionListRowsByServerId[state.profileScope.serverId].s1.metadata = { machineId: 'machine-1', path: '/workspace' };
        await transport.prepareAgentSelection('s1', new AbortController().signal);
        await transport.ensureRunning('s1');
        expect(admittedStart()).toMatchObject({ backendTarget: { kind: 'backend', backendId: 'codex' } });
        await transport.stop('s1');
    });

    it('refuses a retained unreadable coding root at capture preparation despite a healthy carrier', async () => {
        const { voiceSessionBindingStore } = await import('@/voice/binding/voiceConversationBindingStore');
        const { VOICE_AGENT_GLOBAL_SESSION_ID } = await import('@/voice/agent/voiceAgentGlobalSessionId');
        voiceSessionBindingStore.getState().bind({ adapterId: 'local_conversation',
            controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID, conversationSessionId: 's1',
            conversationSessionAddress: { serverId: sessionServerId, sessionId: 's1' },
            lifetime: 'runtime_attempt', transcriptMode: 'synthetic',
            targetSessionAddress: { serverId: sessionServerId, sessionId: 'missing-coding-root' }, updatedAt: 1 });
        try {
            const { createVoiceExecutionTransport } = await import('@/voice/runtime/execution/VoiceExecutionTransport');
            const transport = createVoiceExecutionTransport();
            await expect(transport.prepareAgentSelection(VOICE_AGENT_GLOBAL_SESSION_ID, new AbortController().signal))
                .rejects.toMatchObject({ code: 'VOICE_AGENT_SELECTION_UNAVAILABLE', message: 'voice_agent_selection_unavailable' });
            expect(start).not.toHaveBeenCalled();
        } finally {
            voiceSessionBindingStore.getState().unbind('s1');
        }
    });

    it.each<[string, () => void]>([
        ['visible session metadata', () => {
            state.sessions.s1.metadataLayoutVersion = 1;
            state.sessions.s1.ownerMetadataView = null;
            state.sessionListRowsByServerId[state.profileScope.serverId].s1.metadataLayoutVersion = 1;
            state.sessionListRowsByServerId[state.profileScope.serverId].s1.ownerMetadataView = null;
        }],
        ['cached session metadata', () => {
            state.sessions.s1.metadata = null;
            state.sessionListRowsByServerId[state.profileScope.serverId].s1.metadataLayoutVersion = 1;
            state.sessionListRowsByServerId[state.profileScope.serverId].s1.ownerMetadataView = null;
        }],
    ])('fails closed without RPC when the %s Agent is unreadable', async (_case, arrange) => {
        arrange();
        sessionHttp.replaceSession('s1');
        const getDaemonVoiceAgentClient = vi.fn((scope: ServerAccountScope) => new DaemonVoiceAgentClient(scope));
        const { initializeVoiceAgentHandle } = await import('./initializeVoiceAgentHandle');

        await expect(initializeVoiceAgentHandle({
            sessionId: 's1',
            getDaemonVoiceAgentClient,
            setDeferredTargetSessionContext: vi.fn(),
        })).rejects.toMatchObject({
            message: 'voice_agent_selection_unavailable',
            code: 'VOICE_AGENT_SELECTION_UNAVAILABLE',
        });

        expect(getDaemonVoiceAgentClient).not.toHaveBeenCalled();
        expect(start).not.toHaveBeenCalled();
    });

    it('does not begin optional installables while run start is pending', async () => {
        const installables = await import('./ensureVoiceAgentInstallablesBackground');
        const observed = vi.spyOn(installables, 'ensureVoiceAgentInstallablesBackground');
        const entered = createDeferred<void>();
        const release = createDeferred<void>();
        start.mockImplementationOnce(async () => {
            entered.resolve();
            await release.promise;
            return { ok: true as const, runId: 'voice-agent-1', created: true };
        });
        const { initializeVoiceAgentHandle } = await import('./initializeVoiceAgentHandle');
        const pending = initializeVoiceAgentHandle({ sessionId: 's1',
            getDaemonVoiceAgentClient: scope => new DaemonVoiceAgentClient(scope), setDeferredTargetSessionContext: vi.fn() });
        await entered.promise;
        const duringStart = observed.mock.calls.length;
        release.resolve();
        await pending;
        const afterStart = observed.mock.calls.length;
        observed.mockRestore();
        expect(duringStart).toBe(0);
        expect(afterStart).toBe(1);
    });

    it('starts a cold prewarmed agent without a discarded bootstrap turn', async () => {
        state.settings.voice.providers.local_conversation.config.agent.prewarmOnConnect = true;
        const { initializeVoiceAgentHandle } = await import('./initializeVoiceAgentHandle');
        await initializeVoiceAgentHandle({ sessionId: 's1',
            getDaemonVoiceAgentClient: scope => new DaemonVoiceAgentClient(scope),
            setDeferredTargetSessionContext: vi.fn() });
        expect(admittedStart().bootstrapMode).toBe('none');
    });

    it('routes migrated OpenAI-compatible Chat through the daemon with exact Provider selections', async () => {
        omitIncidentalProfile();
        const { initializeVoiceAgentHandle } = await import('./initializeVoiceAgentHandle');
        const originalAgent = state.settings.voice.providers.local_conversation.config.agent;
        state.settings.voice.providers.local_conversation.config.agent = {
            ...originalAgent,
            agentSource: 'agent',
            agentId: 'opencode',
            providerChat: {
                status: 'configured',
                chat: {
                    agentTargetKey: 'agent:happier.agent.opencode/opencode',
                    providerConnectionId: 'voice-openai-compatible-chat',
                    modelId: 'chat-model',
                },
                commit: {
                    agentTargetKey: 'agent:happier.agent.opencode/opencode',
                    providerConnectionId: 'voice-openai-compatible-chat',
                    modelId: 'commit-model',
                },
            },
        };

        try {
            const handle = await initializeVoiceAgentHandle({
                sessionId: 's1',
                getDaemonVoiceAgentClient: scope => new DaemonVoiceAgentClient(scope),
                setDeferredTargetSessionContext: vi.fn(),
            });

            expect(handle.backend).toBe('daemon');
            expect(admittedStart()).not.toHaveProperty('bootstrapTimeoutMs');
            expect(buildBackendTargetKeyV2(admittedStart().backendTarget)).toBe(buildAgentUniverseBackendTargetKey('opencode'));
            expect(admittedStart()).toMatchObject({
                chatModelId: 'chat-model',
                commitModelId: 'commit-model',
                modelSelection: expect.objectContaining({ providerConnectionId: 'voice-openai-compatible-chat' }),
                intentInput: { commitModelSelection: expect.objectContaining({ providerConnectionId: 'voice-openai-compatible-chat' }) },
            });
            expect(admittedStart()).not.toHaveProperty('sessionConfigOptionOverrides');
        } finally {
            state.settings.voice.providers.local_conversation.config.agent = originalAgent;
        }
    });

    it('requires explicit Provider import before starting with retained OpenAI-compatible settings', async () => {
        const { settingsParse } = await import('@/sync/domains/settings/settings');
        const { initializeVoiceAgentHandle } = await import('./initializeVoiceAgentHandle');
        const originalSettings = state.settings;
        const legacySecret = {
            id: 'voice:openai_compat:chat_api_key',
            name: 'Voice: openai_compat',
            kind: 'apiKey' as const,
            encryptedValue: { _isSecretValue: true as const, value: 'sk-existing' },
            createdAt: 0,
            updatedAt: 0,
        };
        state.settings = settingsParse({
            secrets: [legacySecret],
            voice: {
                providerId: 'local_conversation',
                adapters: {
                    local_conversation: {
                        conversationMode: 'agent',
                        agent: {
                            backend: 'openai_compat',
                            agentSource: 'agent',
                            agentId: 'opencode',
                            permissionPolicy: 'read_only',
                            openaiCompat: {
                                chatBaseUrl: 'http://127.0.0.1:11434/v1',
                                chatApiKey: legacySecret.encryptedValue,
                                chatModel: 'qwen-chat',
                                commitModel: 'qwen-commit',
                                temperature: 0.25,
                            },
                        },
                    },
                },
            },
        });

        // Publish the parsed Account settings through the real store. Async
        // Account restoration may have replaced the previously captured root.
        storage.setState({ settings: state.settings });

        try {
            await expect(initializeVoiceAgentHandle({
                sessionId: 's1',
                getDaemonVoiceAgentClient: scope => new DaemonVoiceAgentClient(scope),
                setDeferredTargetSessionContext: vi.fn(),
            })).rejects.toMatchObject({
                code: 'VOICE_AGENT_PROVIDER_CHAT_MIGRATION_REQUIRED',
            });
            expect(start).not.toHaveBeenCalled();
            expect(storage.getState().settings).toBe(state.settings);
        } finally {
            state.settings = originalSettings;
            storage.setState({ settings: originalSettings });
        }
    });

    it.each([
        ['different', 'agent:happier.agent.codex/codex'],
        ['malformed', 'not-a-target-key'],
    ])('fails closed when the configured commit target is %s', async (_case, commitTargetKey) => {
        const { initializeVoiceAgentHandle } = await import('./initializeVoiceAgentHandle');
        const originalAgent = state.settings.voice.providers.local_conversation.config.agent;
        state.settings.voice.providers.local_conversation.config.agent = {
            ...originalAgent,
            agentSource: 'agent',
            agentId: 'opencode',
            providerChat: {
                status: 'configured',
                chat: {
                    agentTargetKey: 'agent:happier.agent.opencode/opencode',
                    providerConnectionId: 'voice-openai-compatible-chat',
                    modelId: 'chat-model',
                },
                commit: {
                    agentTargetKey: commitTargetKey,
                    providerConnectionId: 'voice-openai-compatible-chat',
                    modelId: 'commit-model',
                },
            },
        };

        try {
            await expect(initializeVoiceAgentHandle({
                sessionId: 's1',
                getDaemonVoiceAgentClient: scope => new DaemonVoiceAgentClient(scope),
                setDeferredTargetSessionContext: vi.fn(),
            })).rejects.toMatchObject({ code: 'VOICE_AGENT_PROVIDER_SELECTION_MISMATCH' });
            expect(start).not.toHaveBeenCalled();
        } finally {
            state.settings.voice.providers.local_conversation.config.agent = originalAgent;
        }
    });
});
