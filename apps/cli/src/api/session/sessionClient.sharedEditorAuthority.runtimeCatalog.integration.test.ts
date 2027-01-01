import { socketRpcCodec } from '@happier-dev/sync-client';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createAccountScopedCryptoMaterialSnapshotV1, convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol';
import { readSessionWorkStatePrimaryGoalV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStatePrimary';
import { readSessionWorkStateV1FromMetadata } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';
import { resolveSessionRpcContent } from '@/session/transport/rpc/sessionRpc';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import type { StoredCredentials } from '@/persistence';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createTestApiSessionClient } from '@/testkit/backends/createTestApiSessionClient';
import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMockSession, createPlainSessionFixture, createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createApiSessionSocketStub, createSessionRuntimeActivityHomeStub, createSessionTranscriptHomeStub } from '@/testkit/backends/apiSessionSocketHarness';
import { AgentStateRequestStore } from '@/agent/permissions/agentStateRequestStore';
import { decodeBase64, decrypt, encodeBase64, encrypt } from '../encryption';
import { SessionMetadataTuplePatchV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { SessionTeamCredentialBindingMetadataPatchV1Schema } from '@happier-dev/protocol/teams/credentials/sessionBindingV1';
import { SessionModelSelectionV2Schema, sessionModelSelectionV2TeamBindingIntent } from '@happier-dev/protocol/providers/selection/v2';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { createModelIntentMetadataCasCandidate } from '@happier-dev/agents/session/state/metadataWriters';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { buildCommittedLaunchMetadata } from '@/agent/runtime/createSessionMetadata';
import { applyStartupMetadataUpdateToSession, buildModelOverride } from '@/agent/runtime/startupMetadataUpdate';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { readSessionModelSelectionV2FromMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import type { RuntimeTurnOperations } from '@happier-dev/agent-session-host/runtimeTurnOperations';
import type { TerminalHostHandle } from '@happier-dev/agents';
import { HOST_SESSION_RUNTIME_PLAN_KIND, type HostSessionRuntimePlan } from '@/agent/runtime/session/loop/plan';
import { withHostSessionRuntimeIdentityPublication } from '@/agent/runtime/identity/publication/withHostSession';
import { publishNativeAgentTerminalHostBinding } from '@/agent/runtime/session/terminal/terminalHostBinding';
import { createNativeAgentSessionWorkStateService } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionWorkState';
import { buildTerminalMetadataFromHostHandle } from '@/terminal/runtime/terminalMetadata';

const {
    mockIo,
    readStoredCredentialsMock,
    fetchSessionByIdCompatMock,
    patchSessionMetadataEnvelopeTupleMock,
    unreachablePublisherHome,
    fetchUnreachablePublisherHome,
} = vi.hoisted(() => ({
    mockIo: vi.fn(),
    readStoredCredentialsMock: vi.fn(),
    fetchSessionByIdCompatMock: vi.fn(),
    patchSessionMetadataEnvelopeTupleMock: vi.fn(),
    unreachablePublisherHome: 'https://unreachable-publisher.example.test',
    fetchUnreachablePublisherHome: vi.fn<typeof fetch>(),
}));

vi.mock('socket.io-client', () => ({ io: mockIo }));
vi.mock('@/api/connection/createLoopbackReadinessProbe', () => ({
    createLoopbackReadinessProbe: () => async () => ({ status: 'ready' as const }),
}));
vi.mock('@/utils/proxy/resolveHomeTransportForUrl', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/utils/proxy/resolveHomeTransportForUrl')>();
    return {
        ...actual,
        createHomeConnectionObservationFetch(recheckManaged: boolean): typeof fetch {
            const observe = actual.createHomeConnectionObservationFetch(recheckManaged);
            return (input, init) => {
                const url = input instanceof Request ? input.url : String(input);
                return new URL(url).origin === unreachablePublisherHome
                    ? fetchUnreachablePublisherHome(url, init)
                    : observe(input, init);
            };
        },
    };
});
vi.mock('@/persistence', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/persistence')>()),
    readStoredCredentials: readStoredCredentialsMock,
}));
vi.mock('@/session/transport/http/sessionsHttp', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/session/transport/http/sessionsHttp')>()),
    fetchSessionByIdCompat: fetchSessionByIdCompatMock,
    patchSessionMetadataEnvelopeTuple: patchSessionMetadataEnvelopeTupleMock,
}));

import { createInitialHostRuntimeActivityMutation } from '@/agent/runtime/session/activity/createHostRuntimeActivityProjection';
import { createSessionScopedSocketConnection } from './sockets';
import { ApiSessionClient } from './sessionClient';
import { logger } from '@/ui/logger';

const SESSION_KEY = new Uint8Array(32).fill(9);

function sharedMetadataCiphertext(summaryText: string): string {
    return encodeBase64(encrypt(SESSION_KEY, 'legacy', {
        v: 1,
        summary: { text: summaryText, updatedAt: 1 },
    }));
}

function createLayout1Session() {
    return createMockSession({
        id: 'sess-runner',
        encryptionMode: 'e2ee',
        encryptionKey: SESSION_KEY,
        encryptionVariant: 'legacy',
        metadataLayoutVersion: 1,
        metadata: { v: 1, summary: { text: 'Before', updatedAt: 1 } },
        metadataVersion: 4,
        agentState: null,
        agentStateVersion: 2,
    });
}

describe('ApiSessionClient shared-editor metadata authority', () => {
    const clients = new Set<ApiSessionClient>();

    beforeEach(() => {
        mockIo.mockReset();
        readStoredCredentialsMock.mockReset();
        fetchSessionByIdCompatMock.mockReset();
        patchSessionMetadataEnvelopeTupleMock.mockReset();
        // An unrelated Account signed in on the endpoint machine must never be
        // discovered by a restricted runtime composition.
        readStoredCredentialsMock.mockResolvedValue({
            token: 'unrelated-account-token',
            encryption: { type: 'legacy', secret: new Uint8Array(32).fill(2) },
        });
        mockIo.mockImplementation(() => createApiSessionSocketStub({ connected: true }));
    });

    afterEach(async () => {
        await Promise.allSettled([...clients].map((client) => client.close()));
        clients.clear();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    function createSharedEditorClient() {
        const client = createTestApiSessionClient(ApiSessionClient, 'runtime-token', createLayout1Session(), {
            metadataAuthority: { kind: 'shared_editor' },
            getAccountEncryptionCurrentness: async () => {
                throw new Error('shared editors must not read Account encryption currentness');
            },
        });
        clients.add(client);
        return client;
    }

    it('backs off after immediate Home failures while a publisher read waits', async () => {
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        const controller = new AbortController();
        const spin = new Error('Publisher read spun without waiting for the Home');
        let connectionReads = 0;
        mockIo.mockImplementation(() => {
            const socket = createApiSessionSocketStub({ connected: true });
            let connected = socket.connected;
            Object.defineProperty(socket, 'connected', {
                get() {
                    if (++connectionReads > 200 && !controller.signal.aborted) controller.abort(spin);
                    return connected;
                },
                set(value: boolean) { connected = value; },
            });
            return socket;
        });
        fetchUnreachablePublisherHome.mockReset().mockRejectedValue(
            new TypeError('Fixture Home cannot be reached', { cause: { code: 'ENOTFOUND' } }),
        );
        const credentials = { token: 'owner-token', encryption: null };
        const serverUrl = unreachablePublisherHome;
        const client = new ApiSessionClient(credentials.token, createPlainSessionFixture({ id: 'sess-publisher-offline' }), {
            localMachineId: 'machine-1',
            metadataAuthority: { kind: 'owner', credentials },
            transport: { serverId: 'unreachable-publisher-home', serverUrl,
                createSessionSocketTransport: ({ sessionId, machineId }) =>
                    createSessionScopedSocketConnection({ token: credentials.token, serverUrl, sessionId, machineId }) },
        });
        const firstRetry = Promise.withResolvers<number>();
        const secondRetry = Promise.withResolvers<number>();
        let scheduledRetries = 0;
        const stop = client.subscribeToSessionConnectionState(state => {
            if (state.phase === 'offline' && 'nextRetryAt' in state && typeof state.nextRetryAt === 'number') {
                const waiting = [firstRetry, secondRetry][scheduledRetries++];
                waiting?.resolve(state.nextRetryAt);
            }
        });
        const pending = client.readCurrentPublisherPreconditionForStartup(controller.signal);
        const earlySettlement = pending.then(() => { throw new Error('Publisher read settled without the Home'); });
        try {
            const retryAt = await Promise.race([firstRetry.promise, earlySettlement]);
            expect(fetchUnreachablePublisherHome).toHaveBeenCalledTimes(2);
            expect(mockIo).toHaveBeenCalledTimes(1);
            const delay = retryAt - Date.now();
            expect(delay).toBeGreaterThan(0);
            await vi.advanceTimersByTimeAsync(delay - 1);
            expect(fetchUnreachablePublisherHome).toHaveBeenCalledTimes(2);
            await vi.advanceTimersByTimeAsync(1);
            expect(await Promise.race([secondRetry.promise, earlySettlement])).toBeGreaterThan(Date.now());
            expect(fetchUnreachablePublisherHome).toHaveBeenCalledTimes(4);
            expect(mockIo).toHaveBeenCalledTimes(2);
        } finally {
            controller.abort();
            stop();
            vi.useRealTimers();
            await client.close();
            await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
        }
    });

    it('contracts an existing Home Team witness through the actual current-publisher client with V1 intent', async () => {
        const credentials = { token: 'owner-token', encryption: null };
        const selection = { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'same-model' } as const;
        const metadata = createTestMetadata({ flavor: 'codex', modelSelectionIntentV1: { v: 1 as const, updatedAt: 10, selection } });
        const session = createPlainSessionFixture({ id: 'session-team-witness', metadataLayoutVersion: 1,
            metadataVersion: 4, agentStateVersion: 2, metadata });
        const fields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), credentials, accountEncryptionMode: 'plain',
            metadata, agentState: null, storedContentMode: 'plain' });
        const acceptedTeamCredentialBinding = sessionModelSelectionV2TeamBindingIntent(SessionModelSelectionV2Schema.parse({
            v: 2, updatedAt: 10, ref: { source: 'team_resource', teamId: 'team-1', resourceId: 'resource-1',
                expectedResourceRevision: 7, deliveryMode: 'brokered', agentTargetKey: selection.agentTargetKey, modelId: selection.modelId },
        }));
        fetchSessionByIdCompatMock.mockResolvedValue({ ...session, metadata: fields.sharedMetadata.ciphertext,
            ownerMetadata: fields.ownerMetadata, agentState: null, dataEncryptionKey: null, acceptedTeamCredentialBinding });
        patchSessionMetadataEnvelopeTupleMock.mockResolvedValue({ success: true, metadataLayoutVersion: 1,
            sharedMetadata: { version: 5 }, agentState: { version: 3 } });
        const home = createSessionRuntimeActivityHomeStub({ machineId: 'machine-1' });
        const transcript = createSessionTranscriptHomeStub();
        mockIo.mockImplementation(() => createApiSessionSocketStub({
            emitWithAck: (event, payload) => home.answer(event, payload) ?? transcript.answer(event, payload) ?? { result: 'success' } }));
        const features = FeaturesResponseSchema.parse({
            features: { sharing: { pendingQueueV2: { enabled: true } } },
            capabilities: { session: { runtimeActivity: { protocolVersion: 2 },
                pendingInput: { protocolVersion: 3 }, publisherAuthority: { protocolVersion: 1 } } },
        });
        const serverUrl = 'https://shared-editor.example.test';
        vi.stubGlobal('fetch', vi.fn(async () => Response.json(features)));
        const client = new ApiSessionClient(credentials.token, session, {
            localMachineId: 'machine-1',
            initialRegisteredSessionStateFieldMutations: [createInitialHostRuntimeActivityMutation({
                sessionId: session.id, agentRuntimeApplicability: 'supported',
            })],
            transport: { serverId: 'shared-editor-home', serverUrl,
                createSessionSocketTransport: ({ sessionId, machineId }) =>
                    createSessionScopedSocketConnection({ token: credentials.token, serverUrl, sessionId, machineId }) },
            metadataAuthority: { kind: 'owner', credentials },
            getAccountEncryptionCurrentness: async () => createAccountEncryptionCurrentnessFixture(),
            getServerFeaturesSnapshot: () => ({ status: 'ready', features }),
        });
        clients.add(client);
        const candidate = createModelIntentMetadataCasCandidate({ selection, nowMs: () => 20 });
        await client.updateMetadataAsCurrentPublisher(candidate.update);
        const patch = patchSessionMetadataEnvelopeTupleMock.mock.calls.at(-1)?.[0].patch;
        expect(patch).toMatchObject({ mode: 'owner_team_credential_binding',
            publisherPrecondition: { machineId: 'machine-1', publisherGeneration: '1' },
            teamCredentialBindings: [{ v: 1, slot: { kind: 'provider_model' }, resourceId: null }] });
        expect(() => SessionTeamCredentialBindingMetadataPatchV1Schema.parse(patch)).not.toThrow();
    });

    it.each(['unchanged', 'cleared', 'replaced', 'revision_changed'] as const)(
        'qualifies captured Team startup with the actual client current binding after CAS (%s)', async kind => {
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            if (url.endsWith('/v1/account/encryption/currentness')) {
                return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
            }
            throw new Error(`Unexpected HTTP request in Team startup fixture: ${url}`);
        });
        const credentials = { token: 'owner-token', encryption: null };
        const binding = { v: 1 as const, slot: { kind: 'provider_model' as const }, teamId: 'team-1',
            resourceId: 'resource-1', expectedResourceRevision: 7, deliveryMode: 'brokered' as const };
        const modelSelection = { v: 1 as const, updatedAt: 10, ref: {
            agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'same-model',
        } };
        const { teamId: _teamId, ...launchBinding } = binding;
        const metadata = createTestMetadata(buildCommittedLaunchMetadata({ directory: '/repo', options: {
            modelSelection, teamCredentialBindings: [launchBinding],
        } }));
        const session = createPlainSessionFixture({ id: 'session-team-startup-cas', metadataLayoutVersion: 1,
            metadataVersion: 4, agentStateVersion: 2, metadata });
        const fields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), credentials, accountEncryptionMode: 'plain',
            metadata, agentState: null, storedContentMode: 'plain' });
        const rawSession = { ...session, metadata: fields.sharedMetadata.ciphertext,
            ownerMetadata: fields.ownerMetadata, agentState: null, dataEncryptionKey: null,
            acceptedTeamCredentialBinding: binding };
        fetchSessionByIdCompatMock.mockResolvedValueOnce(rawSession).mockResolvedValue({
            ...rawSession, metadataVersion: 5, agentStateVersion: 3,
            acceptedTeamCredentialBinding: kind === 'cleared' ? null
                : kind === 'replaced' ? { ...binding, resourceId: 'resource-2' }
                : kind === 'revision_changed' ? { ...binding, expectedResourceRevision: 8 } : binding,
        });
        patchSessionMetadataEnvelopeTupleMock.mockResolvedValueOnce({ success: false,
            error: 'session_metadata_version_conflict', metadataLayoutVersion: 1,
            sharedMetadata: { version: 5 }, agentState: { version: 3 } })
            .mockResolvedValue({ success: true, metadataLayoutVersion: 1,
                sharedMetadata: { version: 6 }, agentState: { version: 4 } });
        const client = createTestApiSessionClient(ApiSessionClient, credentials.token, session, {
            metadataAuthority: { kind: 'owner', credentials },
            getAccountEncryptionCurrentness: async () => createAccountEncryptionCurrentnessFixture(),
        });
        clients.add(client);
        await applyStartupMetadataUpdateToSession({ session: client, next: createTestMetadata({ flavor: 'codex', hostPid: 42 }),
            nowMs: 20, permissionModeOverride: null, modelOverride: buildModelOverride({ modelSelection }),
            capturedTeamCredentialBinding: binding, mode: 'attach' });
        const patches = patchSessionMetadataEnvelopeTupleMock.mock.calls.map(([request]) => request.patch);
        expect(patches).toHaveLength(2);
        expect(patches[0].ownerMetadata).toMatchObject({ t: 'plain', v: { runtime: {
            modelSelectionIntentV2: { updatedAt: 10, ref: { source: 'team_resource', resourceId: 'resource-1', teamId: 'team-1' } },
        } } });
        if (kind === 'unchanged' || kind === 'revision_changed') {
            expect(readSessionModelSelectionV2FromMetadata(client.getMetadataSnapshot())).toMatchObject({
                updatedAt: 10, ref: { source: 'team_resource', resourceId: 'resource-1', teamId: 'team-1',
                    expectedResourceRevision: kind === 'revision_changed' ? 8 : 7 },
            });
            expect(client.getMetadataSnapshot()).not.toHaveProperty('modelSelectionIntentV1');
        } else {
            expect(client.getMetadataSnapshot()?.modelSelectionIntentV1).toEqual({ v: 1, updatedAt: 10, selection: modelSelection.ref });
            expect(client.getMetadataSnapshot()).not.toHaveProperty('modelSelectionIntentV2');
        }
        // Representation repair neither restores a cleared binding nor replaces
        // another accepted resource. No extra read is introduced by the repair.
        expect(patches.every(patch => patch.teamCredentialBindings === undefined)).toBe(true);
        expect(fetchSessionByIdCompatMock).toHaveBeenCalledTimes(2);
    });

    it.each(['plain', 'e2ee'] as const)('reopens other-device conditions and concurrent native Goal facts during an active turn (%s)', async mode => {
        const credentials: StoredCredentials = { token: 'owner-token',
            encryption: mode === 'plain' ? null : { type: 'legacy', secret: SESSION_KEY } };
        const metadata = createTestMetadata({ machineId: 'goal-machine' });
        const session = mode === 'plain'
            ? createPlainSessionFixture({ id: 'live-goal', metadata, metadataLayoutVersion: 1 })
            : createMockSession({ id: 'live-goal', metadata, metadataLayoutVersion: 1, encryptionMode: mode,
                encryptionKey: SESSION_KEY, encryptionVariant: 'legacy' });
        const tuple = buildSessionMetadataEnvelopeFields({
            writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }), credentials, accountEncryptionMode: mode,
            metadata, agentState: null, ...(mode === 'plain' ? { storedContentMode: mode }
                : { storedContentMode: mode, encryptionKey: SESSION_KEY, encryptionVariant: 'legacy' }),
        });
        const row = createSessionRecordFixture({ id: session.id, active: true, encryptionMode: mode, metadataLayoutVersion: 1,
            metadata: tuple.sharedMetadata.ciphertext, metadataVersion: session.metadataVersion, ownerMetadata: tuple.ownerMetadata,
            agentState: tuple.agentState, agentStateVersion: session.agentStateVersion, share: null });
        const material = mode === 'e2ee' ? createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: mode,
            material: { type: 'legacy', secret: SESSION_KEY } }) : null;
        const currentness = createAccountEncryptionCurrentnessFixture({ mode, contentKeyFingerprint: material
            ? convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint) : null });
        fetchSessionByIdCompatMock.mockImplementation(async () => ({ ...row }));
        let releaseCommit: () => void = () => undefined;
        let observeNextCommit: (() => void) | undefined;
        patchSessionMetadataEnvelopeTupleMock.mockImplementation(async ({ patch: raw }) => {
            const patch = SessionMetadataTuplePatchV1Schema.parse(raw);
            if (patch.mode !== 'owner') throw new Error('Expected owner tuple patch');
            if (observeNextCommit) {
                const entered = observeNextCommit;
                observeNextCommit = undefined;
                await new Promise<void>(release => { releaseCommit = release; entered(); });
            }
            expect(patch.sharedMetadata.expectedVersion).toBe(row.metadataVersion);
            row.metadata = patch.sharedMetadata.ciphertext;
            row.ownerMetadata = patch.ownerMetadata;
            row.metadataVersion += 1;
            if (patch.agentState) {
                row.agentState = patch.agentState.ciphertext;
                row.agentStateVersion = (row.agentStateVersion ?? 0) + 1;
            }
            return { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: row.metadataVersion },
                agentState: { version: row.agentStateVersion } };
        });
        const home = createSessionRuntimeActivityHomeStub({ machineId: 'goal-machine' });
        const transcript = createSessionTranscriptHomeStub();
        mockIo.mockImplementation(() => createApiSessionSocketStub({
            emitWithAck: (event, payload) => home.answer(event, payload) ?? transcript.answer(event, payload) ?? { result: 'success' },
        }));
        const features = FeaturesResponseSchema.parse({ features: {},
            capabilities: { session: { runtimeActivity: { protocolVersion: 2 },
                pendingInput: { protocolVersion: 3 }, publisherAuthority: { protocolVersion: 1 } } } });
        vi.stubGlobal('fetch', vi.fn(async () => Response.json(features)));
        const serverUrl = 'https://shared-editor.example.test';
        const client = new ApiSessionClient(credentials.token, session, {
            localMachineId: 'goal-machine', metadataAuthority: { kind: 'owner', credentials },
            transport: { serverId: 'shared-editor-home', serverUrl,
                createSessionSocketTransport: ({ sessionId, machineId }) =>
                    createSessionScopedSocketConnection({ token: credentials.token, serverUrl, sessionId, machineId }) },
            getAccountEncryptionCurrentness: async () => currentness,
            getServerFeaturesSnapshot: () => ({ status: 'ready', features }),
            initialRegisteredSessionStateFieldMutations: [createInitialHostRuntimeActivityMutation({
                sessionId: session.id, agentRuntimeApplicability: 'supported',
            })],
        });
        clients.add(client);
        await client.updateRuntimeActivityProjection({ runtimeActivityState: 'active', runtimeActivityActiveCount: 1 });

        const publisher = createNativeAgentSessionWorkStateService({
            session: client, pluginId: 'acme.agent', contributionId: 'runtime', agentId: 'runtime', occurrenceId: 'occurrence-1',
            declarations: [{ id: 'goals', itemKinds: ['goal'] }], isCurrent: () => true,
        }).publisher('goals');
        const nativeGoal = { localId: 'goal-1', kind: 'goal', origin: 'vendor', status: 'active',
            title: 'Private objective', updatedAtMs: 1, tokensUsed: 2, timeUsedSeconds: 1 } as const;
        expect(await publisher.publish({ sourceSequence: 1, observedAtMs: 1, items: [nativeGoal] })).toMatchObject({ status: 'applied' });
        const reopen = () => readSessionWorkStatePrimaryGoalV1(readSessionWorkStateV1FromMetadata(
            tryDecryptSessionOwnerMetadataView({ credentials, rawSession: { ...row }, accountEncryptionMode: mode,
                recipientEnvelopeReadiness: currentness.recipientEnvelopeReadiness })));
        const before = reopen();
        expect(before).toMatchObject({ revision: expect.any(String), status: 'active', tokensUsed: 2 });
        const conditions = [{ id: 'check', name: 'Private condition', kind: 'qualitative', words: 'The service returns a successful response.',
            mustStay: false, proof: 'person' }] as const;
        const content = mode === 'plain' ? resolveSessionRpcContent({ mode })
            : resolveSessionRpcContent({ mode, ctx: { encryptionKey: SESSION_KEY, encryptionVariant: 'legacy' } });
        const method = `${session.id}:${SESSION_RPC_METHODS.SESSION_GOAL_SET_CONDITIONS}`;
        const callId = 'ab'.repeat(16);
        const params = await socketRpcCodec.encodeParams(content, { conditions, expectedRevision: before?.revision }, { method, callId });
        const providerCommit = new Promise<void>(entered => { observeNextCommit = entered; });
        const providerUpdate = publisher.publish({ sourceSequence: 2, observedAtMs: 2,
            items: [{ ...nativeGoal, status: 'paused', updatedAtMs: 2, tokensUsed: 82, timeUsedSeconds: 21 }] });
        // Wait at the Home write boundary so the Goal RPC is sent during the provider commit.
        await Promise.race([providerCommit, providerUpdate.then(() => { throw new Error('Provider did not commit'); })]);
        const conditionEdit = client.rpcHandlerManager.handleRequest({
            method, params, callerAuthority: 'present_user',
        }, undefined, 'authenticated_home_socket');
        releaseCommit();
        const [published, receipt] = await Promise.all([providerUpdate, conditionEdit]);
        expect(published).toMatchObject({ status: 'applied' });
        const result = await socketRpcCodec.decodeResult(content, { ok: true, result: receipt }, callId);
        expect(result).toMatchObject({ workState: { items: [{ conditions }] } });
        expect(reopen()).toMatchObject({ title: 'Private objective', conditions, status: 'paused', tokensUsed: 82,
            timeUsedSeconds: 21, revision: expect.any(String) });
        expect(reopen()?.revision).not.toBe(before?.revision);
        const revision = reopen()?.revision;
        const answer = { conditionId: conditions[0].id, revision, answer: 'yes' };
        const authorization = { kind: 'session.write', sessionId: session.id } as const;
        async function sendAnswer(callerAuthority: 'present_user' | 'account_automation', stamp: string | undefined, index: string) {
            const callId = index.repeat(32);
            const params = await socketRpcCodec.encodeParams(content, { conditionAnswer: answer }, { method, callId });
            const receipt = await client.rpcHandlerManager.handleRequest({ method, params, callerAuthority, authorization,
                ...(stamp ? { actingAccountId: stamp } : {}) }, undefined, 'authenticated_home_socket');
            return await socketRpcCodec.decodeResult(content, { ok: true, result: receipt }, callId);
        }
        expect(await sendAnswer('present_user', 'answering-account', 'a')).toMatchObject({ workState: { items: expect.any(Array) } });
        expect(reopen()?.conditionAnswers).toMatchObject([{ conditionId: conditions[0].id, revision, verdict: 'met',
            person: { accountId: 'answering-account', answeredAt: expect.any(Number), answer: 'yes' } }]);
        const saved = reopen();
        expect(await sendAnswer('account_automation', 'answering-account', 'b')).toMatchObject({ errorCode: 'goal_person_answer_requires_present_person' });
        expect(await sendAnswer('account_automation', undefined, 'd')).toMatchObject({ errorCode: 'goal_person_answer_requires_present_person' });
        expect(await sendAnswer('present_user', undefined, 'e')).toMatchObject({ errorCode: 'goal_person_answer_requires_present_person' });
        expect(reopen()).toEqual(saved);
        const editId = 'c'.repeat(32);
        const edited = [{ ...conditions[0], words: 'Both services return 200.' }];
        const editParams = await socketRpcCodec.encodeParams(content, { conditions: edited, expectedRevision: revision }, { method, callId: editId });
        const editReceipt = await client.rpcHandlerManager.handleRequest({ method, params: editParams,
            callerAuthority: 'present_user', authorization }, undefined, 'authenticated_home_socket');
        expect(await socketRpcCodec.decodeResult(content, { ok: true, result: editReceipt }, editId))
            .toMatchObject({ workState: { items: expect.any(Array) } });
        const reopened = reopen();
        expect(reopened?.conditionAnswers ?? []).toEqual([]);
        expect(reopened).toMatchObject({ conditions: edited, conditionHistory: [
            { answer: { conditionId: conditions[0].id, revision, person: {
                accountId: 'answering-account', answeredAt: expect.any(Number), answer: 'yes',
            } } },
        ] });
        expect(await sendAnswer('present_user', 'answering-account', 'f')).toMatchObject({ errorCode: 'goal_revision_conflict' });
        if (mode === 'e2ee') expect(JSON.stringify(row)).not.toContain('answering-account');

        const plainSource = {
            kind: 'command', input: { command: 'report fixture' }, report: { kind: 'reading' },
        } as const;
        const measure = { id: 'report', name: 'Report', kind: 'measure', unit: 's',
            comparator: 'lt', target: '2', precision: 1, mustStay: false, proof: 'self',
            measure: 'p95', subject: 'checkout', source: plainSource } as const;
        const savedSource = { ...plainSource,
            input: { ...plainSource.input, env: { FIXTURE_VALUE: 'happier:shared-secret:v1:fixture' } } };
        async function sendSourceEdit(condition: Omit<typeof measure, 'target' | 'source'> & { target: string; source: unknown }, index: string, owner = false) {
            const callId = index.repeat(32);
            const params = await socketRpcCodec.encodeParams(content, { conditions: [condition], expectedRevision: reopen()?.revision },
                { method, callId });
            const receipt = await client.rpcHandlerManager.handleRequest({
                method, params, callerAuthority: 'present_user', actingAccountId: owner ? 'fixture-owner' : 'fixture-editor',
                authorization: owner ? { ...authorization, authority: 'sessionOwner' } : authorization,
            }, undefined, 'authenticated_home_socket');
            return socketRpcCodec.decodeResult(content, { ok: true, result: receipt }, callId);
        }

        const scriptSource = { kind: 'project_script', input: { workspace: { serverId: 'home', workspaceId: 'other', machineId: 'other-machine', rootPath: '/work' },
            selection: { kind: 'named', name: 'measure' } }, report: { kind: 'reading' } } as const;
        const readingSource = { kind: 'reading', binding: { action: { pluginId: 'fixture.metrics', localId: 'latency' }, inputs: {},
            rangeInput: 'period', granularity: 'hour', measure: 'p95', unit: 's', subject: 'checkout' }, range: { from: 0, to: 1 } } as const;
        const sources = [plainSource, savedSource, scriptSource, readingSource];
        const beforeSources = reopen();
        for (const [index, source] of sources.entries()) {
            expect(await sendSourceEdit({ ...measure, source }, String(index + 1))).toMatchObject({ errorCode: 'permission_denied' });
            expect(reopen()).toEqual(beforeSources);
        }
        // The owner saves each of them, and somebody else's change around a kept one still works.
        for (const [index, source] of sources.entries()) {
            const saved = { ...measure, source };
            expect(await sendSourceEdit(saved, (index * 2 + 5).toString(16), true)).toMatchObject({ workState: { items: expect.any(Array) } });
            expect(await sendSourceEdit({ ...saved, target: '3' }, (index * 2 + 6).toString(16))).toMatchObject({ workState: { items: expect.any(Array) } });
            expect(reopen()?.conditions).toEqual([{ ...saved, target: '3' }]);
        }
    });

    it('publishes cold layout-1 pending requests and their settlement through the owner tuple', async () => {
        const session = createPlainSessionFixture({
            id: 'session-cold-layout-1',
            metadataLayoutVersion: 1,
            metadataVersion: 4,
            agentStateVersion: 2,
        });
        let rawSession = {
            ...session,
            metadata: JSON.stringify({ v: 1 }),
            ownerMetadata: { t: 'plain' as const, v: { v: 1 as const } },
            agentState: null as string | null,
            dataEncryptionKey: null,
        };
        fetchSessionByIdCompatMock.mockImplementation(async () => rawSession);
        // HTTP persistence is the boundary; tuple preparation and request classification remain real.
        patchSessionMetadataEnvelopeTupleMock.mockImplementation(async ({ patch }) => {
            patch = SessionMetadataTuplePatchV1Schema.parse(patch);
            rawSession = {
                ...rawSession,
                metadata: patch.sharedMetadata.ciphertext,
                metadataVersion: patch.sharedMetadata.expectedVersion + 1,
                ownerMetadata: patch.ownerMetadata,
                agentState: patch.agentState.ciphertext,
                agentStateVersion: patch.agentState.expectedVersion + 1,
            };
            return {
                success: true,
                metadataLayoutVersion: 1,
                sharedMetadata: { version: rawSession.metadataVersion },
                agentState: { version: rawSession.agentStateVersion },
            };
        });
        const client = createTestApiSessionClient(ApiSessionClient, 'owner-token', session, {
            metadataAuthority: { kind: 'owner', credentials: { token: 'owner-token', encryption: null } },
            getAccountEncryptionCurrentness: async () => createAccountEncryptionCurrentnessFixture(),
        });
        clients.add(client);

        await client.updateAgentState((state) => ({
            ...state,
            requests: {
                permission: { tool: 'Write', kind: 'permission', arguments: {}, createdAt: 100 },
                question: { tool: 'AskUserQuestion', kind: 'user_action', arguments: {}, createdAt: 250, turnId: 'turn-question' },
            },
        }));
        expect(patchSessionMetadataEnvelopeTupleMock.mock.calls.at(-1)?.[0].patch).toMatchObject({
            mode: 'owner',
            activitySummaryV1: {
                pendingPermissionRequestCount: 1,
                pendingUserActionRequestCount: 1,
                pendingRequestNewestCreatedAt: 250,
                newUserActionRequiredOccurrences: [{ requestId: 'question', sourceTurnId: 'turn-question', requestKind: 'user_action',
                    occurredAt: 250, followEvent: { kind: 'needs_you', type: 'decision' } }],
            },
        });

        await client.updateAgentState((state) => ({ ...state, requests: {} }));
        expect(patchSessionMetadataEnvelopeTupleMock.mock.calls.at(-1)?.[0].patch).toMatchObject({
            mode: 'owner',
            activitySummaryV1: {
                pendingPermissionRequestCount: 0,
                pendingUserActionRequestCount: 0,
                pendingRequestNewestCreatedAt: null,
            },
        });
    });

    it('retires recovered Action confirmations at owner Session startup without a new Action', async () => {
        const debug = vi.spyOn(logger, 'debug');
        const session = createPlainSessionFixture({
            id: 'session-recovered-action',
            agentState: { requests: {
                action: { tool: 'Happier Action confirmation', arguments: {}, createdAt: 1, source: 'happier_action' },
                native: { tool: 'Bash', arguments: {}, createdAt: 1, source: 'native_tool' },
            }, completedRequests: {} },
        });
        const persistedState = JSON.stringify(session.agentState);
        const persistedVersion = session.agentStateVersion;
        fetchSessionByIdCompatMock.mockImplementation(async () => ({
            ...session, metadataLayoutVersion: 0, metadata: JSON.stringify(session.metadata),
            ownerMetadata: null, agentState: persistedState, agentStateVersion: persistedVersion,
            dataEncryptionKey: null,
        }));
        // Owner writes upgrade the legacy tuple through the HTTP tuple boundary.
        // The real tuple owner applies the successful response to the client.
        patchSessionMetadataEnvelopeTupleMock.mockResolvedValue({
            success: true, metadataLayoutVersion: 1,
            sharedMetadata: { version: 1 }, agentState: { version: 1 },
        });
        const client = createTestApiSessionClient(ApiSessionClient, 'owner-token', session, {
            metadataAuthority: { kind: 'owner', credentials: { token: 'owner-token', encryption: null } },
            getAccountEncryptionCurrentness: async () => createAccountEncryptionCurrentnessFixture(),
        });
        clients.add(client);
        client.bindAgentStateRequestStore(new AgentStateRequestStore({ session: client, logPrefix: '[recovered-action-test]' }));
        await vi.waitFor(() => expect({
            actionStatus: client.getAgentStateSnapshot()?.completedRequests?.action?.status,
            errors: debug.mock.calls.filter(([message]) => String(message).includes('Failed to retire recovered')),
        }).toMatchObject({ actionStatus: 'canceled', errors: [] }));
        expect(client.getAgentStateSnapshot()?.requests?.action).toBeUndefined();
        expect(client.getAgentStateSnapshot()?.requests?.native).toBeDefined();
    });

    it('writes shared metadata through the shared-editor tuple with the supplied runtime token', async () => {
        fetchSessionByIdCompatMock.mockResolvedValue({
            metadataLayoutVersion: 1,
            metadata: sharedMetadataCiphertext('Before'),
            metadataVersion: 4,
            agentState: null,
            agentStateVersion: 2,
            encryptionMode: 'e2ee',
            dataEncryptionKey: null,
        });
        patchSessionMetadataEnvelopeTupleMock.mockResolvedValue({
            success: true,
            metadataLayoutVersion: 1,
            sharedMetadata: { version: 5 },
        });
        const client = createSharedEditorClient();

        await client.updateMetadata((metadata) => ({
            ...metadata,
            summary: { text: 'After', updatedAt: 2 },
        }) as never);

        expect(patchSessionMetadataEnvelopeTupleMock).toHaveBeenCalledTimes(1);
        const [request] = patchSessionMetadataEnvelopeTupleMock.mock.calls[0];
        expect(request.token).toBe('runtime-token');
        expect(request.patch).toMatchObject({
            mode: 'shared_editor',
            metadataLayoutVersion: 1,
            sharedMetadata: { expectedVersion: 4 },
        });
        expect(request.patch.ownerMetadata).toBeUndefined();
        expect(request.patch.agentState).toBeUndefined();
        expect(client.getMetadataSnapshot()).toMatchObject({
            summary: { text: 'After', updatedAt: 2 },
        });
        expect(readStoredCredentialsMock).not.toHaveBeenCalled();
    });

    it('announces a foreign shared change picked up by a shared-editor write', async () => {
        const before = {
            metadataLayoutVersion: 1,
            metadata: sharedMetadataCiphertext('Before'),
            metadataVersion: 4,
            agentState: null,
            agentStateVersion: 2,
            encryptionMode: 'e2ee',
            dataEncryptionKey: null,
        };
        fetchSessionByIdCompatMock.mockResolvedValueOnce(before).mockResolvedValue({
            ...before,
            metadata: encodeBase64(encrypt(SESSION_KEY, 'legacy', {
                v: 1, summary: { text: 'Before', updatedAt: 1 },
                modelChoiceByOwner: true,
            })),
            metadataVersion: 5,
        });
        patchSessionMetadataEnvelopeTupleMock.mockResolvedValueOnce({
            code: 'session_metadata_version_conflict', metadataLayoutVersion: 1, sharedMetadata: { version: 5 },
        }).mockResolvedValue({
            success: true, metadataLayoutVersion: 1, sharedMetadata: { version: 6 },
        });
        const client = createSharedEditorClient();
        const announcements: unknown[] = [];
        client.on('metadata-updated', () => announcements.push(client.getMetadataSnapshot()));

        await client.updateMetadata(metadata => ({ ...metadata, summary: { text: 'After', updatedAt: 3 } }));

        expect(announcements).toEqual([expect.objectContaining({
            modelChoiceByOwner: true, summary: { text: 'After', updatedAt: 3 },
        })]);
    });

    it('refuses an owner-only field without reaching the server', async () => {
        fetchSessionByIdCompatMock.mockResolvedValue({
            metadataLayoutVersion: 1,
            metadata: sharedMetadataCiphertext('Before'),
            metadataVersion: 4,
            agentState: null,
            agentStateVersion: 2,
            encryptionMode: 'e2ee',
            dataEncryptionKey: null,
        });
        const client = createSharedEditorClient();

        await expect(client.updateMetadata((metadata) => ({
            ...metadata,
            path: '/owner/only',
        }) as never)).rejects.toMatchObject({
            code: 'metadata_privacy_upgrade_required',
        });
        expect(patchSessionMetadataEnvelopeTupleMock).not.toHaveBeenCalled();
    });

    describe('an Agent opening in a Session whose person is not signed in here', () => {
        beforeEach(() => {
            fetchSessionByIdCompatMock.mockResolvedValue({
                metadataLayoutVersion: 1, metadata: sharedMetadataCiphertext('Before'), metadataVersion: 4,
                agentState: null, agentStateVersion: 2, encryptionMode: 'e2ee', dataEncryptionKey: null,
            });
        });

        it('opens with its own resume details kept in this process', async () => {
            const session = createSharedEditorClient();
            const runtimeDescriptorV1 = { v: 1, agentId: 'claude', agent: { backendMode: 'native', configDir: '/tmp/claude' } } as const;
            const operations: RuntimeTurnOperations = {
                beginTurnLifecycle: vi.fn(),
                sendTurnPrompt: vi.fn(async () => undefined),
                steerInFlightTurn: vi.fn(async () => undefined),
                waitForTurnCompletion: vi.fn(async () => undefined),
                subscribeRuntimeEvents: vi.fn(() => () => undefined),
                cancelTurn: vi.fn(async () => undefined),
                readSessionIdentity: vi.fn(() => ({ sessionId: null })),
                updateSessionRuntimeConfig: vi.fn(async () => undefined),
                resetOrDisposeRuntime: vi.fn(async () => undefined),
            };
            const plan = withHostSessionRuntimeIdentityPublication({
                plan: { kind: HOST_SESSION_RUNTIME_PLAN_KIND, agentId: 'claude', opts: {},
                    config: { createSessionRuntime: async () => ({ operations, runtimeDescriptorV1 }) },
                } as unknown as HostSessionRuntimePlan,
                identity: { runtimeDescriptor: null, runtimeCapabilities: null, runtimeFacets: null },
            });

            const created = await plan.config.createSessionRuntime!({ session } as never);

            expect(created.runtimeDescriptorV1).toEqual(runtimeDescriptorV1);
            expect(patchSessionMetadataEnvelopeTupleMock).not.toHaveBeenCalled();
        });

        it('binds its terminal and tells the daemon, without asking it to save the binding', async () => {
            const session = createSharedEditorClient();
            const handle: TerminalHostHandle = { kind: 'pty', sessionName: 'guest-terminal', attachMetadata: {
                attachStrategy: 'terminal_host', topology: 'exclusive', locality: 'same_machine',
                maxClients: null, requiresLocalAttachmentInfo: true, liveProbe: 'required' } };
            // Both callbacks are the runner→daemon process boundary; the daemon can't seal for this person either.
            const reportSessionMetadataToDaemon = vi.fn(async (_input: { metadata: Record<string, unknown> }) => undefined);
            const publishOwnerRuntimeFacts = vi.fn(async () => { throw new Error('agent_runtime_daemon_service_owner_runtime_publication_failed'); });

            await publishNativeAgentTerminalHostBinding({ session, handle, agentId: 'claude',
                reportSessionMetadataToDaemon, publishOwnerRuntimeFacts });

            expect(reportSessionMetadataToDaemon.mock.calls.map(([input]) => input.metadata.terminal))
                .toEqual([buildTerminalMetadataFromHostHandle(handle)]);
            expect(patchSessionMetadataEnvelopeTupleMock).not.toHaveBeenCalled();
        });

        it("takes the Agent's todos without trying to save them", async () => {
            const publishOwnerRuntimeFacts = vi.fn(async () => { throw new Error('agent_runtime_daemon_service_owner_runtime_publication_failed'); });
            const publisher = createNativeAgentSessionWorkStateService({
                session: createSharedEditorClient(), pluginId: 'acme.agent', contributionId: 'runtime', agentId: 'runtime', occurrenceId: 'occurrence-1',
                declarations: [{ id: 'todos', itemKinds: ['todo'] }], isCurrent: () => true,
                readOwnerRuntimeFactsPublisher: () => publishOwnerRuntimeFacts,
            }).publisher('todos');

            expect(await publisher.publish({ sourceSequence: 1, observedAtMs: 5, items: [{
                localId: 'todo-1', kind: 'todo', origin: 'vendor', status: 'active', title: 'Write the migration', updatedAtMs: 5,
            }] })).toMatchObject({ status: 'applied' });
            expect(publishOwnerRuntimeFacts).not.toHaveBeenCalled();
            expect(patchSessionMetadataEnvelopeTupleMock).not.toHaveBeenCalled();
        });
    });

    it('fails owner-only operations before any effect', async () => {
        const client = createSharedEditorClient();

        await expect(client.updateAgentState((state) => ({ ...state, thinking: true } as never)))
            .rejects.toMatchObject({ code: 'session_owner_authority_required' });
        await expect(client.updateMetadataAsCurrentPublisher((metadata) => metadata))
            .rejects.toMatchObject({ code: 'session_owner_authority_required' });

        expect(fetchSessionByIdCompatMock).not.toHaveBeenCalled();
        expect(patchSessionMetadataEnvelopeTupleMock).not.toHaveBeenCalled();
        expect(readStoredCredentialsMock).not.toHaveBeenCalled();
    });

    it('refreshes the Session snapshot from the shared projection only', async () => {
        fetchSessionByIdCompatMock.mockResolvedValue({
            metadataLayoutVersion: 1,
            metadata: sharedMetadataCiphertext('Server side'),
            metadataVersion: 9,
            ownerMetadata: { t: 'plain', v: { v: 1, workspace: { path: '/owner/only' } } },
            agentState: null,
            agentStateVersion: 2,
            encryptionMode: 'e2ee',
            dataEncryptionKey: null,
        });
        const client = createSharedEditorClient();

        await expect((client as never as {
            syncSessionSnapshotFromServer: (opts: { reason: string }) => Promise<boolean>;
        }).syncSessionSnapshotFromServer({ reason: 'waitForMetadataUpdate' })).resolves.toBe(true);

        expect(client.getMetadataSnapshot()).toMatchObject({
            summary: { text: 'Server side', updatedAt: 1 },
        });
        expect((client.getMetadataSnapshot() as Record<string, unknown>).path).toBeUndefined();
        expect(readStoredCredentialsMock).not.toHaveBeenCalled();
    });

    it('never opens the Account-wide user-scoped socket', () => {
        createSharedEditorClient();

        const clientTypes = mockIo.mock.calls.map(
            ([, options]) => (options as { auth?: { clientType?: string } } | undefined)?.auth?.clientType,
        );
        expect(clientTypes).not.toContain('user-scoped');
    });

    it('publishes restricted Action confirmation only in Session-DEK shared metadata', async () => {
        let persisted = {
            metadataLayoutVersion: 1,
            metadata: sharedMetadataCiphertext('Before'),
            metadataVersion: 4,
            agentState: null,
            agentStateVersion: 2,
            encryptionMode: 'e2ee',
            dataEncryptionKey: null,
        };
        fetchSessionByIdCompatMock.mockImplementation(async () => persisted);
        patchSessionMetadataEnvelopeTupleMock.mockImplementation(async ({ patch }) => {
            const validated = SessionMetadataTuplePatchV1Schema.parse(patch);
            if (validated.mode !== 'shared_editor') throw new Error('Expected a shared editor metadata patch');
            expect(validated.sharedMetadata.expectedVersion).toBe(persisted.metadataVersion);
            persisted = {
                ...persisted,
                metadata: validated.sharedMetadata.ciphertext,
                metadataVersion: persisted.metadataVersion + 1,
            };
            return {
                success: true,
                metadataLayoutVersion: 1,
                sharedMetadata: { version: persisted.metadataVersion },
            };
        });
        const client = createTestApiSessionClient(ApiSessionClient, 'runtime-token', createLayout1Session(), {
            metadataAuthority: { kind: 'shared_editor' },
            runtimePrincipalAccountId: 'account-runner',
        });
        clients.add(client);
        const store = new AgentStateRequestStore({ session: client, logPrefix: '[runner-confirmation-test]' });
        client.bindAgentStateRequestStore(store);
        const lifetime = new AbortController();

        const confirmation = client.confirmSessionAction({
            actionId: 'session.activity.get',
            input: { sessionId: 'sess-runner' },
            preview: { sessionId: 'sess-runner' },
            context: {
                surface: 'agent',
                authority: 'account_automation',
                defaultSessionId: 'sess-runner',
                sessionInputSource: {
                    sourceSessionId: 'sess-runner',
                    sourceTurnId: 'turn-1',
                    via: 'action',
                },
            },
            sessionId: 'sess-runner',
        }, {
            turnId: 'turn-1',
            lifetimeSignal: lifetime.signal,
            isCurrent: () => true,
        });
        await vi.waitFor(() => expect(patchSessionMetadataEnvelopeTupleMock).toHaveBeenCalled());
        const [request] = patchSessionMetadataEnvelopeTupleMock.mock.calls[0];
        expect(request.patch).toMatchObject({
            mode: 'shared_editor',
            metadataLayoutVersion: 1,
        });
        expect(request.patch.agentState).toBeUndefined();
        expect(request.patch.sharedMetadata.ciphertext).toEqual(expect.any(String));
        expect(decrypt(
            SESSION_KEY,
            'legacy',
            decodeBase64(request.patch.sharedMetadata.ciphertext),
        )).toHaveProperty('actionConfirmationsV1.requests');
        const actionState = (client.getMetadataSnapshot() as Record<string, unknown>)
            .actionConfirmationsV1 as { requests: Record<string, { turnId: string; createdAt: number }> };
        const requestId = Object.keys(actionState.requests)[0];
        if (!requestId) throw new Error('Expected one Action confirmation request');
        await expect(client.respondToSessionActionConfirmation({
            id: requestId,
            turnId: 'turn-other',
            approved: true,
            decision: 'approved',
        }, {
            kind: 'accountUser',
            accountId: 'authorized-approver',
            relationship: 'sharedApprover',
        })).resolves.toBe('invalid');
        const requestCreatedAt = actionState.requests[requestId]!.createdAt;
        const response = { id: requestId, turnId: 'turn-1', approved: true, decision: 'approved', requestCreatedAt };
        const actor = { kind: 'accountUser', accountId: 'authorized-approver', relationship: 'sharedApprover' } as const;
        await expect(client.respondToSessionActionConfirmation({ ...response, requestCreatedAt: requestCreatedAt + 1 }, actor))
            .resolves.toBe('not_found');
        await expect(client.respondToSessionActionConfirmation(response, actor)).resolves.toBe('resolved');
        await expect(confirmation).resolves.toMatchObject({ decision: 'approve' });
        await expect(client.respondToSessionActionConfirmation(response, actor)).resolves.toBe('not_found');
        await expect(client.respondToSessionActionConfirmation({ ...response, requestCreatedAt: requestCreatedAt + 1 }, actor))
            .resolves.toBe('not_found');
        const completed = ((client.getMetadataSnapshot() as Record<string, unknown>)
            .actionConfirmationsV1 as { completedRequests: Record<string, Record<string, unknown>> })
            .completedRequests[requestId];
        expect(completed).toMatchObject({
            status: 'approved',
            permissionDecisionActorV1: {
                accountId: 'authorized-approver',
                relationship: 'sharedApprover',
            },
        });
        expect(readStoredCredentialsMock).not.toHaveBeenCalled();
    });

    it('opens the Account-wide user-scoped socket on demand under owner authority', async () => {
        const client = createTestApiSessionClient(ApiSessionClient, 'owner-token', createLayout1Session(), {
            metadataAuthority: {
                kind: 'owner',
                credentials: { token: 'owner-token', encryption: null },
            },
        });
        clients.add(client);

        client.onUserMessage(() => {});
        await vi.waitFor(() => {
            const clientTypes = mockIo.mock.calls.map(([, options]) => options?.auth?.clientType);
            expect(clientTypes).toContain('user-scoped');
        });
    });
});
