import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { SESSION_DETAIL_RUNTIME_SNAPSHOT_PROJECTION } from '@happier-dev/protocol/sessions/control/contract';
import { SessionInputAdmissionReceiptV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { SESSION_PENDING_EXECUTION_RUN_MATERIALIZE_NEXT_EVENT_V2 } from '@happier-dev/protocol/sessions/messages/sessionPendingExecutionRunMachineAdmissionV2';
import { SESSION_TRANSCRIPT_OBSERVATION_CAPABILITY_EVENT_V1 } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';
import { UpdateContainerSchema } from '@happier-dev/protocol/updates';
import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAccountEncryptionCurrentnessFixture, createMockSession, createPlainSessionFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { encodeBase64, encrypt } from '@/api/encryption';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { createApiSessionSocketStub, createSessionRuntimeActivityHomeStub, createSessionTranscriptHomeStub, resolveApiSessionSocketDefaultAck } from '@/testkit/backends/apiSessionSocketHarness';
import { SESSION_PENDING_ADMISSION_SETTLEMENT_EVENT_V1, SessionPendingAdmissionSettlementRequestV1Schema } from '@happier-dev/protocol/sessions/messages/sessionPendingAdmissionSettlementV1';
import { createSocketTransportAdapter } from '@happier-dev/sync-client';
import { createExecutionRunPendingInputConsumer } from '@/agent/runtime/bridges/executionRun/pending/executionRunPendingInputConsumer';
import { createRetainedPendingHome } from '@/agent/runtime/bridges/executionRun/testkit/retainedPendingHome';
import { createDeferred } from '@/testkit/async/deferred';
import { enqueuePendingExecutionRunMessageViaHttp } from './pendingQueueV2Transport';
import { createSessionScopedSocket, createSessionScopedSocketConnection } from './sockets';
import { ApiSessionClient } from './sessionClient';
import { publishServerHttpRuntimeOrigin, resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import type { StoredCredentials } from '@/persistence';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { createInitialHostRuntimeActivityMutation } from '@/agent/runtime/session/activity/createHostRuntimeActivityProjection';
import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { combinePermissionModeQueuedPrompts, type PermissionModeQueuedPrompt, type PermissionModeQueuedPromptMode } from '@/agent/runtime/permissions/queuedPrompt';
import { registerPermissionModeMessageQueueBinding } from '@/agent/runtime/permissions/bindModeQueue';
import { runPermissionModePromptLoop } from '@/agent/runtime/runPermissionModePromptLoop';
import { MessageBuffer } from '@/ui/ink/messageBuffer';
import { createSessionProviderInputConsumerSessionAdapter, waitForNextPermissionModeMessage } from '@/agent/runtime/waitForNextPermissionModeMessage';
import { createSessionProviderInputConsumer } from '@/agent/runtime/session/input/sessionProviderInputConsumer';
import { fetchSessionSnapshotUpdateFromServer } from './snapshotSync';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import * as sessionEncryptionContext from '@/session/transport/encryption/sessionEncryptionContext';

const { mockIo, readStoredCredentials } = vi.hoisted(() => ({
    mockIo: vi.fn(),
    readStoredCredentials: vi.fn(),
}));

vi.mock('socket.io-client', () => ({ io: mockIo }));
vi.mock('axios');
// Credential persistence is an OS boundary. A scoped client must never read it.
vi.mock('@/persistence', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/persistence')>(),
    readStoredCredentials,
}));

describe('ApiSessionClient injected transport', () => {
    let client: ApiSessionClient | undefined;
    beforeEach(() => {
        vi.mocked(axios.get).mockReset().mockResolvedValue({ status: 404, data: {} });
        vi.mocked(axios.post).mockReset();
        readStoredCredentials.mockReset().mockResolvedValue(null);
        mockIo.mockReset().mockImplementation(() => createApiSessionSocketStub());
        vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })));
    });
    afterEach(async () => {
        await client?.close();
        vi.useRealTimers();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it.each(['snapshot', 'push'] as const)('delivers Pending from startup %s without a daemon wake', async source => {
        const sessionId = 'startup-pending-session';
        const fields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), credentials: { token: 'startup-token', encryption: null },
            accountEncryptionMode: 'plain', metadata: createTestMetadata(), agentState: null, storedContentMode: 'plain' });
        const activity = createSessionRuntimeActivityHomeStub({ machineId: 'startup-machine' });
        const socket = createApiSessionSocketStub({ connected: true, emitWithAck: (event, payload) => {
            if (event === 'pending-materialize-next') return {
                ok: true, didMaterialize: true, didWrite: false, localId: 'startup-pending-input',
                pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 2,
                message: { id: null, seq: null, localId: 'startup-pending-input', providerAction: 'send', messageRole: 'user',
                    inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine' },
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'retained pending input' } } },
                    createdAt: 1, updatedAt: 1, deliveryState: { mode: 'provider', unresolved: true } },
            };
            if (event === SESSION_PENDING_ADMISSION_SETTLEMENT_EVENT_V1) {
                const { localId } = SessionPendingAdmissionSettlementRequestV1Schema.parse(payload);
                return { v: 1, result: { status: 'accepted', localId } };
            }
            return activity.answer(event, payload) ?? { ok: false };
        } });
        const features = FeaturesResponseSchema.parse({ features: { sharing: { pendingQueueV2: { enabled: true } } },
            capabilities: { session: { runtimeActivity: { protocolVersion: 2 }, pendingInput: { protocolVersion: 3 },
                publisherAuthority: { protocolVersion: 1 } } } });
        vi.stubGlobal('fetch', vi.fn(async () => Response.json(features)));
        vi.mocked(axios.get).mockImplementation(async url => String(url).includes(`/v2/sessions/${sessionId}`)
            ? { status: 200, data: { session: createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain',
                metadataLayoutVersion: 1, metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata,
                agentState: fields.agentState, share: null,
                pendingCount: source === 'snapshot' ? 1 : 0, pendingBlockedCount: 0, pendingVersion: 1 }) } }
            : String(url).includes(`/v1/sessions/${sessionId}/messages`)
                ? { status: 200, data: { messages: [] } }
                : { status: 404, data: {} });
        client = new ApiSessionClient('startup-token', createMockSession({ id: sessionId, encryptionMode: 'plain',
            metadataLayoutVersion: 1, metadata: { v: 1 }, pendingCount: 0, pendingVersion: 0 }), {
            metadataAuthority: { kind: 'shared_editor' }, localMachineId: 'startup-machine',
            durableMutationDeliveryInitiallyActive: false,
            initialRegisteredSessionStateFieldMutations: [createInitialHostRuntimeActivityMutation({ sessionId,
                agentRuntimeApplicability: 'supported' })],
            transport: { serverId: 'startup-pending-home', serverUrl: 'https://startup-pending.example.test',
                createSessionSocketTransport: () => ({ socket: socket as never, transport: createSocketTransportAdapter(socket as never) }) },
        });
        await vi.waitFor(() => expect(socket.getHandler('session')).toBeTypeOf('function'));
        await expect(client.claimCurrentSessionPublisherAuthorityForStartup()).resolves.toEqual({ status: 'claimed' });
        await client.refreshSessionSnapshotFromServerRequired({ reason: 'startup-drain' });
        expect(client.getPendingQueueState()).toMatchObject({ pendingCount: source === 'snapshot' ? 1 : 0, pendingVersion: 1 });
        await client.activateDurableMutationDelivery();
        const queue = new MessageQueue2<string>(() => 'startup');
        client.onUserMessage(message => { queue.pushImmediate(message.content.text, 'startup'); return true; });
        const consumer = createSessionProviderInputConsumer({ messageQueue: queue,
            session: createSessionProviderInputConsumerSessionAdapter(client), reconcileWhenEmpty: 'skip', refreshBeforeQueuedBatch: false });
        const lifetime = new AbortController();
        try {
            if (source === 'push') {
                await vi.waitFor(() => expect(vi.mocked(axios.get).mock.calls.some(([url]) =>
                    new URL(String(url)).pathname === `/v1/sessions/${sessionId}/messages`)).toBe(true));
                await new Promise<void>(resolve => setImmediate(resolve));
                expect(queue.size()).toBe(0);
                socket.trigger('update', { id: 'late-pending', seq: 1, createdAt: 1, body: {
                    t: 'pending-changed', sid: sessionId, pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 2,
                } });
            }
            // No update event or pending-wake RPC is supplied. The first input
            // pass must consume the canonical snapshot before it waits for a wake.
            await expect(consumer.waitForNextInput({ abortSignal: lifetime.signal }))
                .resolves.toMatchObject({ message: 'retained pending input', mode: 'startup' });
        } finally { lifetime.abort(); }
    });

    it.each(['before claim', 'before acknowledgement', 'during input admission', 'while the Agent is opening',
        'after open before native dispatch'] as const)(
        'returns only undispatched Pending custody when the runner retires %s', async timing => {
            const sessionId = 'retiring-publisher';
            const localId = 'queued-during-answer';
            const machineId = 'retiring-machine';
            const metadata = createTestMetadata({ machineId });
            const fields = buildSessionMetadataEnvelopeFields({
                writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
                credentials: { token: 'retiring-token', encryption: null },
                accountEncryptionMode: 'plain', metadata, agentState: null, storedContentMode: 'plain',
            });
            const claimEntered = createDeferred<void>();
            const releaseClaim = createDeferred<void>();
            const admissionEntered = createDeferred<void>();
            const releaseAdmission = createDeferred<void>();
            const activity = createSessionRuntimeActivityHomeStub({ machineId });
            const socket = createApiSessionSocketStub({ connected: true, emitWithAck: async (event, payload) => {
                if (event === 'pending-materialize-next') {
                    claimEntered.resolve();
                    if (timing === 'before acknowledgement') await releaseClaim.promise;
                    return { ok: true, didMaterialize: true, didWrite: false, localId,
                        pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 2,
                        message: { id: null, seq: null, localId, providerAction: 'send', messageRole: 'user',
                            inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine' },
                            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Follow up' } } },
                            createdAt: 1, updatedAt: 1, deliveryState: { mode: 'provider', unresolved: true } },
                    };
                }
                if (event === SESSION_PENDING_ADMISSION_SETTLEMENT_EVENT_V1) {
                    const admission = SessionPendingAdmissionSettlementRequestV1Schema.parse(payload);
                    admissionEntered.resolve();
                    if (timing === 'during input admission') await releaseAdmission.promise;
                    return { v: 1, result: { status: 'accepted', localId: admission.localId } };
                }
                return activity.answer(event, payload) ?? { ok: false };
            } });
            const features = FeaturesResponseSchema.parse({ features: { sharing: { pendingQueueV2: { enabled: true } } },
                capabilities: { session: { runtimeActivity: { protocolVersion: 2 }, pendingInput: { protocolVersion: 5 },
                    publisherAuthority: { protocolVersion: 1 } } } });
            vi.stubGlobal('fetch', async () => Response.json(features));
            vi.mocked(axios.get).mockImplementation(async url => {
                const path = new URL(String(url)).pathname;
                if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: createSessionRecordFixture({
                    id: sessionId, encryptionMode: 'plain', metadataLayoutVersion: 1, metadata: fields.sharedMetadata.ciphertext,
                    ownerMetadata: fields.ownerMetadata, agentState: fields.agentState, share: null,
                    pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 1,
                }) } };
                if (path === `/v1/sessions/${sessionId}/messages`) return { status: 200, data: { messages: [] } };
                return { status: 404, data: {} };
            });
            const replyToRetirement = createDeferred<void>();
            const retirementStarted = createDeferred<void>();
            const duringPreparation = timing === 'while the Agent is opening' || timing === 'after open before native dispatch';
            vi.mocked(axios.post).mockImplementation(async (url, body) => {
                if (duringPreparation && String(url).endsWith('/block')
                    && typeof body === 'object' && body !== null && 'reason' in body && body.reason === 'host_retired_before_dispatch') {
                    retirementStarted.resolve();
                    await replyToRetirement.promise;
                }
                return { status: 200, data: { ok: true, didUpdate: true, pendingCount: 1, pendingBlockedCount: 1, pendingVersion: 3 } };
            });
            const runner = client = new ApiSessionClient('retiring-token', createMockSession({ id: sessionId, encryptionMode: 'plain',
                metadata, pendingCount: 1, pendingVersion: 1 }), {
                metadataAuthority: { kind: 'shared_editor' }, localMachineId: machineId,
                durableMutationDeliveryInitiallyActive: false,
                initialRegisteredSessionStateFieldMutations: [createInitialHostRuntimeActivityMutation({ sessionId,
                    agentRuntimeApplicability: 'supported' })],
                transport: { serverId: 'retiring-home', serverUrl: 'https://retiring-home.example.test',
                    createSessionSocketTransport: () => ({ socket: socket as never, transport: createSocketTransportAdapter(socket as never) }) },
            });
            const deliver = vi.fn(() => true);
            if (!duringPreparation) runner.onUserMessage(deliver);
            await vi.waitFor(() => expect(socket.getHandler('session')).toBeTypeOf('function'));
            await expect(runner.claimCurrentSessionPublisherAuthorityForStartup()).resolves.toEqual({ status: 'claimed' });
            await runner.refreshSessionSnapshotFromServerRequired({ reason: 'startup-drain' });
            await runner.activateDurableMutationDelivery();

            const preparationStarted = createDeferred<void>();
            const releasePreparation = createDeferred<void>();
            const abort = new AbortController();
            const sendTurnPrompt = vi.fn(async () => {});
            const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(JSON.stringify,
                { batcher: combinePermissionModeQueuedPrompts });
            const pausePreparation = async () => {
                preparationStarted.resolve();
                await releasePreparation.promise;
                abort.signal.throwIfAborted();
            };
            let exiting = false;
            let loop: Promise<void> | undefined;
            if (duringPreparation) {
                registerPermissionModeMessageQueueBinding({ session: runner, queue,
                    getCurrentPermissionMode: () => 'default', setCurrentPermissionMode() {} });
                loop = runPermissionModePromptLoop({
                    providerName: 'Test', agentMessageType: 'codex', explicitPermissionMode: undefined,
                    session: runner, messageQueue: queue, permissionHandler: { setPermissionMode() {}, reset() {} },
                    runtime: {
                        beginTurnLifecycle() {}, sendTurnPrompt, steerInFlightTurn: async () => {}, waitForTurnCompletion: async () => {},
                        subscribeRuntimeEvents: () => () => {}, respondToPermission: async () => ({ delivered: true as const }), cancelTurn: async () => {},
                        readSessionIdentity: () => ({ sessionId: 'native-session' }), updateSessionRuntimeConfig: async () => {},
                        resetOrDisposeRuntime: async () => {},
                        ...(timing === 'after open before native dispatch' ? { prepareHostContext: async () => {
                            await pausePreparation();
                            return null;
                        } } : {}),
                    },
                    ...(timing === 'while the Agent is opening' ? { onAfterStart: pausePreparation } : {}),
                    createOverrideSynchronizer: () => ({ syncFromMetadata() {}, flushPendingAfterStart: async () => {} }),
                    messageBuffer: new MessageBuffer(), shouldExit: () => exiting, getAbortSignal: () => abort.signal,
                    keepAlive() { if (abort.signal.aborted) exiting = true; },
                    setThinking() {}, sendReady() {}, currentPermissionModeUpdatedAt: 0,
                    setCurrentPermissionMode() {}, setCurrentPermissionModeUpdatedAt() {}, formatPromptErrorMessage: String,
                    registerProviderAcceptedEffect() {},
                });
            }

            if (timing === 'before claim') runner.retireUndispatchedProviderInput();
            const claim = duringPreparation ? Promise.resolve() : runner.materializeNextPendingMessageSafely();
            try {
                if (timing === 'before acknowledgement') await claimEntered.promise;
                if (timing === 'during input admission') await admissionEntered.promise;
                if (duringPreparation) {
                    await preparationStarted.promise;
                    expect(runner.hasPendingProviderInput(localId)).toBe(true);
                }
                runner.retireUndispatchedProviderInput();
                if (duringPreparation) {
                    await retirementStarted.promise;
                    abort.abort();
                    releasePreparation.resolve();
                    await loop;
                    replyToRetirement.resolve();
                }
                const closed = runner.close();
                releaseClaim.resolve();
                releaseAdmission.resolve();
                await Promise.all([claim, closed]);
                expect(deliver).not.toHaveBeenCalled();
                expect(sendTurnPrompt).not.toHaveBeenCalled();
                const blocks = vi.mocked(axios.post).mock.calls.filter(([url]) => String(url).endsWith('/block'));
                expect(blocks.map(([url, body]) => [new URL(String(url)).pathname, body])).toEqual(timing === 'before claim' ? [] : [
                    [`/v2/sessions/${sessionId}/pending/${localId}/delivery/block`,
                        expect.objectContaining({ reason: 'host_retired_before_dispatch' })],
                ]);
                if (timing === 'before claim') {
                    expect(socket.emitWithAck.mock.calls.some(([event]) => event === 'pending-materialize-next')).toBe(false);
                }
            } finally {
                exiting = true;
                abort.abort();
                releasePreparation.resolve();
                replyToRetirement.resolve();
                releaseClaim.resolve();
                releaseAdmission.resolve();
                queue.close();
                await Promise.all([claim, loop]);
            }
        },
    );

    it.each([
        { providerAction: 'steer', canClaimNext: true, sentAgain: false },
        { providerAction: 'send', canClaimNext: false, sentAgain: false },
        { providerAction: 'steer', canClaimNext: true, sentAgain: true },
    ] as const)('carries real $providerAction claim custody to the next Pending gate (refused and sent again: $sentAgain)', async ({ providerAction, canClaimNext, sentAgain }) => {
        const sessionId = 'pending-custody-session';
        const machineId = 'pending-custody-machine';
        const localId = 'first-pending-input';
        const metadata = createTestMetadata({ machineId });
        const agentState = { capabilities: { inFlightSteerAvailable: true } };
        const latestTurnStatus = providerAction === 'steer' ? 'in_progress' as const : null;
        const fields = buildSessionMetadataEnvelopeFields({
            writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
            credentials: { token: 'custody-token', encryption: null },
            accountEncryptionMode: 'plain', metadata, agentState, storedContentMode: 'plain',
        });
        const activity = createSessionRuntimeActivityHomeStub({ machineId });
        const claimRequests: unknown[] = [];
        const socket = createApiSessionSocketStub({
            connected: true,
            emitWithAck: (event, payload) => {
                if (event === SESSION_PENDING_ADMISSION_SETTLEMENT_EVENT_V1) {
                    const admission = SessionPendingAdmissionSettlementRequestV1Schema.parse(payload);
                    expect(admission).toMatchObject({ sessionId, localId, decision: { kind: 'admit' } });
                    return { v: 1, result: { status: 'accepted', localId: admission.localId } };
                }
                if (event !== 'pending-materialize-next') return activity.answer(event, payload) ?? { ok: false };
                claimRequests.push(payload);
                if (claimRequests.length > 1 && !sentAgain) return {
                    ok: true, didMaterialize: false, pendingCount: 2, pendingBlockedCount: 0, pendingVersion: 2,
                };
                return { ok: true, didMaterialize: true, didWrite: false, localId,
                    pendingCount: 2, pendingBlockedCount: 0, pendingVersion: 2,
                    message: { id: null, seq: null, localId, providerAction, messageRole: 'user',
                        inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine' },
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'held input' } } },
                        createdAt: 1, updatedAt: 1, deliveryState: { mode: 'provider', unresolved: true },
                    },
                };
            },
        });
        const features = FeaturesResponseSchema.parse({ features: { sharing: { pendingQueueV2: { enabled: true } } },
            capabilities: { session: { runtimeActivity: { protocolVersion: 2 }, pendingInput: { protocolVersion: 5 },
                publisherAuthority: { protocolVersion: 1 } } } });
        vi.stubGlobal('fetch', async () => Response.json(features));
        vi.mocked(axios.get).mockImplementation(async url => {
            const path = new URL(String(url)).pathname;
            if (path === `/v2/sessions/${sessionId}/pending`) return { status: 200, data: { pendingVersion: 2,
                pending: [{ localId, status: 'queued', deliveryStatus: sentAgain
                    ? { status: 'blocked', reason: 'provider_unavailable_before_acceptance' } : { status: 'queued' } }] } };
            if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: createSessionRecordFixture({
                id: sessionId, encryptionMode: 'plain', metadataLayoutVersion: 1, metadata: fields.sharedMetadata.ciphertext,
                ownerMetadata: fields.ownerMetadata, agentState: fields.agentState, share: null,
                latestTurnStatus, pendingCount: 2, pendingBlockedCount: 0, pendingVersion: 1,
            }) } };
            if (path === `/v1/sessions/${sessionId}/messages`) return { status: 200, data: { messages: [] } };
            return { status: 404, data: {} };
        });
        client = new ApiSessionClient('custody-token', createMockSession({ id: sessionId, encryptionMode: 'plain',
            metadata, agentState, latestTurnStatus, pendingCount: 2, pendingVersion: 1 }), {
            metadataAuthority: { kind: 'shared_editor' }, localMachineId: machineId,
            durableMutationDeliveryInitiallyActive: false,
            initialRegisteredSessionStateFieldMutations: [createInitialHostRuntimeActivityMutation({ sessionId,
                agentRuntimeApplicability: 'supported' })],
            transport: { serverId: 'custody-home', serverUrl: 'https://custody.example.test',
                createSessionSocketTransport: () => ({ socket: socket as never, transport: createSocketTransportAdapter(socket as never) }) },
        });
        await vi.waitFor(() => expect(socket.getHandler('session')).toBeTypeOf('function'));
        await expect(client.claimCurrentSessionPublisherAuthorityForStartup()).resolves.toEqual({ status: 'claimed' });
        await client.refreshSessionSnapshotFromServerRequired({ reason: 'startup-drain' });
        await client.activateDurableMutationDelivery();

        await expect(client.materializeNextPendingMessageSafely()).resolves.toMatchObject({ type: 'materialized', localId });
        expect(claimRequests[0]).toMatchObject({ foregroundState: providerAction === 'steer' ? 'active_steerable' : 'ready' });
        expect(client.hasPendingProviderInput(localId)).toBe(true);
        if (sentAgain) {
            // The Agent refuses it for now. A person sends it again before this computer has read that it is queued.
            vi.mocked(axios.post).mockResolvedValue({ status: 200, data: { ok: true, didUpdate: true,
                pendingCount: 2, pendingBlockedCount: 1, pendingVersion: 2 } });
            await client.observeProviderInputSettlement({ kind: 'rejected_before_effect', localId, userMessageSeq: null,
                reason: 'provider_unavailable_before_acceptance', retryable: true,
                diagnostic: { code: 'provider_unavailable_before_acceptance', severity: 'error' } });
            await vi.waitFor(() => expect(axios.post).toHaveBeenCalledWith(expect.stringContaining('/block'), expect.anything(), expect.anything()));
        }
        await expect(client.reconcilePendingProviderInputCustodyBeforeMaterialization({ beforeClaim: true })).resolves.toBe(canClaimNext);
        if (canClaimNext) {
            const next = await client.materializeNextPendingMessageSafely();
            if (sentAgain) expect(next).toMatchObject({ type: 'materialized', localId });
            expect(claimRequests[1]).toMatchObject({ custodyLocalIds: [localId] });
        } else {
            expect(claimRequests).toHaveLength(1);
        }
    });

    it.each(['exact Session', 'another Session'] as const)('reads protected startup Pending only under exact Session custody (%s)', async scope => {
        const sessionId = 'startup-protected-session';
        const token = 'startup-protected-token';
        const machineId = 'startup-machine';
        const serverId = 'startup-home';
        const serverUrl = 'https://startup-home.example.test';
        const encryptionKey = new Uint8Array(32).fill(17);
        const encryption = { type: 'dataKey' as const, publicKey: new Uint8Array(32).fill(1), machineKey: new Uint8Array(32).fill(2) };
        const credentials: StoredCredentials = { token, encryption, requesterSessionCredentialScope: {
            serverId, serverHttpBaseUrl: serverUrl, requesterSession: {
                sessionId: scope === 'exact Session' ? sessionId : 'different-protected-session',
                attribution: { accountId: 'startup-account', serverId, machineId, installationId: 'startup-installation' },
            },
        } };
        const fields = buildSessionMetadataEnvelopeFields({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
            credentials: { token, encryption: { ...encryption, contentRoot: new Uint8Array(32).fill(3) } },
            accountEncryptionMode: 'e2ee', metadata: createTestMetadata({ path: '/private-owner-workspace' }), agentState: null,
            storedContentMode: 'e2ee', encryptionKey, encryptionVariant: 'dataKey',
        });
        vi.mocked(axios.get).mockImplementation(async url => String(url).includes(`/v2/sessions/${sessionId}`)
            ? { status: 200, data: { session: createSessionRecordFixture({ id: sessionId, encryptionMode: 'e2ee',
                metadataLayoutVersion: 1, metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata,
                agentState: null, share: null, pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 1 }) } }
            : { status: 404, data: {} });
        const socket = createApiSessionSocketStub();
        const getAccountEncryptionCurrentness = vi.fn(async () => createAccountEncryptionCurrentnessFixture({ mode: 'e2ee' }));
        client = new ApiSessionClient(token, createMockSession({ id: sessionId, encryptionMode: 'e2ee', encryptionKey,
            encryptionVariant: 'dataKey', metadataLayoutVersion: 1, metadata: { v: 1 }, pendingCount: 0, pendingVersion: 0,
        }), {
            metadataAuthority: { kind: 'owner', credentials }, localMachineId: machineId, getAccountEncryptionCurrentness,
            durableMutationDeliveryInitiallyActive: false,
            transport: { serverId, serverUrl,
                createSessionSocketTransport: () => ({ socket: socket as never, transport: createSocketTransportAdapter(socket as never) }) },
        });

        const refresh = client.refreshSessionSnapshotFromServerRequired({ reason: 'startup-drain' });
        if (scope === 'another Session') {
            await expect(refresh).rejects.toMatchObject({ code: 'metadata_privacy_upgrade_required' });
            expect(client.getPendingQueueState()).toMatchObject({ pendingCount: 0 });
            return;
        }
        await refresh;
        expect(client.getPendingQueueState()).toMatchObject({ pendingCount: 1, pendingVersion: 1 });
        expect(client.getMetadataSnapshot()?.path).toBeUndefined();
        expect(getAccountEncryptionCurrentness).not.toHaveBeenCalled();
        expect(readStoredCredentials).not.toHaveBeenCalled();
    });

    it.each(['before', 'after'] as const)('keeps the limits of its start for a Session whose settings only their owner can open (%s the first refresh)', async when => {
        const sessionId = 'confined-guest-session';
        const token = 'confined-guest-token';
        const limits = { allowedTools: ['Read'], unlistedTools: 'deny' as const, nativeSandbox: 'on' as const, approvalProfileId: 'builtin:apply-safe',
            work: { sessionRolesV1: { roleId: 'reviewer', overrides: {}, sessionRoles: {}, notes: '' } } };
        const metadata = createTestMetadata({ startedBy: 'daemon', ...limits });
        const fields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), credentials: { token, encryption: null },
            accountEncryptionMode: 'plain', metadata, agentState: null, storedContentMode: 'plain' });
        const socket = createApiSessionSocketStub();
        vi.mocked(axios.get).mockImplementation(async url => new URL(String(url)).pathname === `/v2/sessions/${sessionId}`
            ? { status: 200, data: { session: createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', metadataLayoutVersion: 1,
                metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata, agentState: fields.agentState, share: null, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 1 }) } }
            : { status: 404, data: {} });
        client = new ApiSessionClient(token, createMockSession({ id: sessionId, encryptionMode: 'plain', metadata, metadataLayoutVersion: 1, pendingCount: 0, pendingVersion: 0 }), {
            metadataAuthority: { kind: 'shared_editor' }, localMachineId: 'confined-guest-machine', durableMutationDeliveryInitiallyActive: false,
            transport: { serverId: 'confined-guest-home', serverUrl: 'https://confined-guest.example.test',
                createSessionSocketTransport: () => ({ socket: socket as never, transport: createSocketTransportAdapter(socket as never) }) },
        });
        const permissions = new ProviderEnforcedPermissionHandler(client, { logPrefix: '[Test]' });
        permissions.setPermissionMode('yolo');
        if (when === 'after') await client.refreshSessionSnapshotFromServerRequired({ reason: 'startup-drain' });
        expect(permissions.getImmediateDecision('listed', 'Read', {})).toMatchObject({ decision: 'approved' });
        expect(permissions.getImmediateDecision('unlisted', 'WebFetch', { url: 'https://example.test' })).toMatchObject({ decision: 'denied', reasonCode: 'unlisted_tool_denied' });
        expect(client.getMetadataSnapshot()).toMatchObject(limits);
        // The owner's other settings stay closed.
        if (when === 'after') expect(client.getMetadataSnapshot()).not.toHaveProperty('path');
    });

    it('does not refetch an empty Pending queue already observed on the live Session socket', async () => {
        const sessionId = 'pending-drain';
        const token = 'pending-drain-token';
        const metadata = createTestMetadata({ startedBy: 'daemon' });
        const fields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), credentials: { token, encryption: null },
            accountEncryptionMode: 'plain', metadata, agentState: null, storedContentMode: 'plain' });
        const socket = createApiSessionSocketStub();
        const features = FeaturesResponseSchema.parse({ features: { sharing: { pendingQueueV2: { enabled: true } } },
            capabilities: { session: { runtimeActivity: { protocolVersion: 2 }, pendingInput: { protocolVersion: 3 },
                publisherAuthority: { protocolVersion: 1 } } } });
        vi.stubGlobal('fetch', vi.fn(async () => Response.json(features)));
        vi.mocked(axios.get).mockImplementation(async url => {
            const path = new URL(String(url)).pathname;
            if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: createSessionRecordFixture({
                id: sessionId, encryptionMode: 'plain', metadataLayoutVersion: 1, metadata: fields.sharedMetadata.ciphertext,
                ownerMetadata: fields.ownerMetadata, agentState: fields.agentState, share: null, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 1,
            }) } };
            return path === `/v1/sessions/${sessionId}/messages`
                ? { status: 200, data: { messages: [] } }
                : { status: 404, data: {} };
        });
        client = new ApiSessionClient(token, createMockSession({ id: sessionId, encryptionMode: 'plain', metadata,
            metadataLayoutVersion: 1, pendingCount: 0, pendingVersion: 0 }), {
            metadataAuthority: { kind: 'shared_editor' }, localMachineId: 'pending-drain-machine',
            durableMutationDeliveryInitiallyActive: false,
            transport: { serverId: 'pending-drain-home', serverUrl: 'https://pending-drain.example.test',
                createSessionSocketTransport: () => ({ socket: socket as never, transport: createSocketTransportAdapter(socket as never) }) },
        });
        const session = client;
        await vi.waitFor(() => expect(socket.getHandler('update')).toBeTypeOf('function'));
        await vi.waitFor(() => expect(session.getEphemeralStreamConnectionEpoch()).toBeGreaterThan(0));
        await session.refreshSessionSnapshotFromServerRequired({ reason: 'startup-drain', afterCurrentRead: true });
        expect(session.getPendingQueueState()).toMatchObject({ known: true, pendingCount: 0, pendingVersion: 1 });
        expect(session.getCurrentPendingQueueStateForLiveWork()).toMatchObject({ known: true, pendingCount: 0, pendingVersion: 1 });
        const snapshotReads = () => vi.mocked(axios.get).mock.calls.filter(([url]) =>
            new URL(String(url)).pathname === `/v2/sessions/${sessionId}`).length;
        const readsBeforeDrain = snapshotReads();
        const consumer = createSessionProviderInputConsumer({
            messageQueue: new MessageQueue2<string>(() => 'startup'),
            session: createSessionProviderInputConsumerSessionAdapter(session),
        });
        await expect(consumer.drainPending({ reason: 'permission-mode-eager-start' })).resolves.toEqual({
            materialized: 0, stoppedReason: 'materialization_blocked',
        });
        expect(snapshotReads(), 'the uninterrupted Session socket already keeps Pending current').toBe(readsBeforeDrain);
    });

    async function startExecutionRunPendingTest({ accountAvailable = true, holdReconnectContract = false } = {}) {
        const sessionId = 'c123456789012345678901234';
        const serverId = 'run-pending-idle-home';
        const machineId = 'run-pending-idle-machine';
        const serverUrl = 'https://run-pending-idle.example.test';
        const credentials = { token: 'run-pending-idle-token', encryption: null };
        const metadata = createTestMetadata({ machineId });
        const recipient = { kind: 'execution_run' as const, runId: 'run-idle' };
        const sidechainId = 'run-idle-sidechain';
        const localId = 'run-idle-queued-input';
        const sessionSockets: ReturnType<typeof createApiSessionSocketStub>[] = [];
        const accountSocket = createApiSessionSocketStub();
        if (!accountAvailable) accountSocket.connect.mockReturnValue(accountSocket);
        const transcript = createSessionTranscriptHomeStub();
        const reconnectContractProbe = vi.fn();
        const releaseReconnectContract = createDeferred();
        const requests: { socketId: string; localId: string | null }[] = [];
        const deliveredPushes: number[] = [];
        let pendingVersion = 0;
        const home = createRetainedPendingHome({
            sessionId, authorAccountId: 'account-1',
            inputAdmissionReceipt: SessionInputAdmissionReceiptV1Schema.parse({ v: 1,
                issuer: 'authenticatedAccount', actorAccountId: 'account-1', sessionRelationship: 'owner',
                admittedTarget: { homeId: serverId, accountId: 'account-1', sessionId, machineId, installationId: 'run-idle-installation' },
            }),
            onMaterialize: request => expect(request).toMatchObject({ recipient, sidechainId }),
            onEnqueued: (runId, version) => {
                pendingVersion = version;
                const socket = sessionSockets.find(socket => socket.connected);
                if (!socket) return;
                // The exact HTTP enqueue publishes the owner frame with the Run recipient and
                // queued Run IDs. It advances the Session revision without adding main input.
                socket.trigger('update', UpdateContainerSchema.parse({
                    id: 'target-pending-changed', seq: 1, createdAt: 1,
                    body: { t: 'pending-changed', sid: sessionId, sessionId,
                        recipient: { kind: 'execution_run', runId }, pendingExecutionRunIds: [runId],
                        pendingCount: 0, pendingBlockedCount: 0, pendingVersion,
                        changedByAccountId: 'account-1', meaningfulActivityAt: 1, pendingActivationAuthorization: null },
                }));
                deliveredPushes.push(pendingVersion);
            },
            commit: input => ({ ...input, id: 'run-idle-committed-message', seq: 1, createdAt: 1, updatedAt: 1 }),
        });
        const features = FeaturesResponseSchema.parse({ features: {}, capabilities: {
            serverIdentity: { serverIdentityId: serverId },
            session: { pendingInput: { protocolVersion: 3 }, runtimeActivity: { protocolVersion: 2 },
                publisherAuthority: { protocolVersion: 1 } },
        } });
        vi.stubGlobal('fetch', async () => Response.json(features));
        const currentnessPath = '/v1/account/encryption/currentness';
        const sessionPath = `/v2/sessions/${sessionId}`;
        const snapshotReads: string[] = [];
        const networkTurn = () => new Promise<void>(resolve => setImmediate(resolve));
        vi.mocked(axios.get).mockImplementation(async (url, options) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/auth/ping') {
                expect(options?.headers).toMatchObject({ Authorization: `Bearer ${credentials.token}` });
                return { status: 200, data: { ok: true } };
            }
            if (path === currentnessPath || path === sessionPath) {
                snapshotReads.push(path);
                // The HTTP boundary yields so an erroneous request cycle cannot starve the test.
                await networkTurn();
            }
            if (path === currentnessPath) return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
            if (path === sessionPath) return { status: 200, data: { session: createSessionRecordFixture({
                id: sessionId, active: true, encryptionMode: 'plain', metadata: JSON.stringify(metadata),
                metadataVersion: 1, pendingCount: 0, pendingBlockedCount: 0, pendingVersion,
                ...(home.readPending(recipient.runId) ? { pendingExecutionRunIds: [recipient.runId] } : {}),
            }) } };
            if (path === '/v1/account/profile' && accountAvailable) return { status: 200, data: { id: 'account-1' } };
            if (path === '/v2/changes') return { status: 200, data: { changes: [], nextCursor: 0 } };
            if (path === `/v1/sessions/${sessionId}/messages`) return { status: 200, data: { messages: [] } };
            return { status: 404, data: {} };
        });
        const enqueuePath = `${sessionPath}/execution-runs/${recipient.runId}/pending`;
        vi.mocked(axios.post).mockImplementation(async (url, body) =>
            new URL(String(url)).pathname === enqueuePath
                ? { status: 200, data: home.enqueue(recipient.runId, body) }
                : { status: 404, data: {} });
        const enqueue = () => runWithServerHttpBaseUrl(serverUrl, () => enqueuePendingExecutionRunMessageViaHttp({
            token: credentials.token, sessionId, recipient, executionAuthority: 'present_user',
            body: { v: 1, localId, targetMachineId: machineId, content: { t: 'plain', v: {
                role: 'user', content: { type: 'text', text: 'Input for the retained Run' },
            } } },
        }));
        const connected = vi.fn();
        const session = client = new ApiSessionClient(credentials.token, createPlainSessionFixture({
            id: sessionId, metadata, metadataVersion: 1,
        }), {
            localMachineId: machineId, metadataAuthority: { kind: 'owner', credentials }, durableMutationDeliveryInitiallyActive: false,
            onSessionFollowInvalidated: connected,
            transport: { serverId, serverUrl, createSessionSocketTransport: () => {
                const socket = createApiSessionSocketStub({ id: `session-${sessionSockets.length + 1}`,
                    emitWithAck: (event, payload, source) => {
                        if (holdReconnectContract && source.id !== 'session-1' && event === SESSION_TRANSCRIPT_OBSERVATION_CAPABILITY_EVENT_V1) {
                            reconnectContractProbe();
                            return releaseReconnectContract.promise.then(() => transcript.answer(event, payload));
                        }
                        if (event === SESSION_PENDING_EXECUTION_RUN_MATERIALIZE_NEXT_EVENT_V2) {
                            requests.push({ socketId: source.id, localId: home.readPending(recipient.runId)?.localId ?? null });
                        }
                        return home.answer(event, payload) ?? transcript.answer(event, payload)
                            ?? resolveApiSessionSocketDefaultAck(event, payload);
                    },
                });
                sessionSockets.push(socket);
                return { socket: socket as never, transport: createSocketTransportAdapter(socket) };
            }, createAccountUpdatesSocket: () => accountSocket as never },
        });
        await vi.waitFor(() => expect(connected).toHaveBeenCalledTimes(1));
        await session.refreshSessionSnapshotFromServerRequired({ reason: 'startup-drain' });
        expect(session.getPendingQueueState()).toMatchObject({ known: true, pendingCount: 0, pendingVersion: 0 });
        snapshotReads.length = 0;
        const waits: Promise<boolean>[] = [];
        const wakeResults: boolean[] = [];
        const deliver = vi.fn(async () => ({ status: 'admitted' as const }));
        const consumer = createExecutionRunPendingInputConsumer({
            recipient, sidechainId, isCurrent: () => true,
            bindPendingInput: binding => {
                const port = session.bindExecutionRunPendingInput(binding);
                return { ...port, waitForMetadataUpdate: signal => {
                    const wait = port.waitForMetadataUpdate(signal);
                    waits.push(wait);
                    void wait.then(changed => wakeResults.push(changed));
                    return wait;
                } };
            },
            getMetadataSnapshot: () => session.getMetadataSnapshot(),
            readRuntimeActivity: () => ({ turnInFlight: false, supportsSteer: false }),
            delivery: { deliver },
        });
        return { session, consumer, accountSocket, sessionSockets, connected, requests, deliveredPushes, waits,
            wakeResults, deliver, snapshotReads, currentnessPath, sessionPath, localId, enqueue, networkTurn,
            reconnectContractProbe, releaseReconnectContract };
    }

    it('parks empty Execution Run Pending until the owner socket push, without Account demand', async () => {
        const run = await startExecutionRunPendingTest();
        try {
            await vi.waitFor(() => expect(run.requests.length).toBeGreaterThan(0));
            await run.networkTurn();
            expect({ requests: run.requests, reads: run.snapshotReads, arms: run.waits.length, wakes: run.wakeResults,
                accountOpens: run.accountSocket.connect.mock.calls.length }).toEqual({
                requests: [{ socketId: 'session-1', localId: null }], reads: [], arms: 1, wakes: [], accountOpens: 0,
            });

            await run.session.refreshSessionSnapshotFromServerRequired({ reason: 'explicit-drain' });
            await run.networkTurn();
            expect(run.snapshotReads).toEqual([run.currentnessPath, run.sessionPath]);
            expect(run.requests).toHaveLength(1);
            expect(run.waits).toHaveLength(1);
            expect(run.wakeResults).toEqual([]);

            await expect(run.enqueue()).resolves.toMatchObject({ didWrite: true });
            await vi.waitFor(() => expect(run.deliver).toHaveBeenCalledWith(
                expect.objectContaining({ localId: run.localId }), expect.any(AbortSignal),
            ));
            expect(run.deliveredPushes).toEqual([1]);
            expect(run.session.getPendingQueueState()).toMatchObject({ known: true, pendingCount: 0, pendingVersion: 1 });
            expect(run.requests).toEqual([{ socketId: 'session-1', localId: null }, { socketId: 'session-1', localId: run.localId }]);
            expect(run.deliver).toHaveBeenCalledTimes(1);
        } finally {
            await run.consumer.dispose();
        }
    });

    it('reads saved Execution Run Pending once when the replacement Session contract becomes usable', async () => {
        // An unavailable Account connection cannot recover this exact Session target.
        const run = await startExecutionRunPendingTest({ accountAvailable: false, holdReconnectContract: true });
        try {
            await vi.waitFor(() => expect(run.requests).toEqual([{ socketId: 'session-1', localId: null }]));
            const [initialSocket] = run.sessionSockets;
            initialSocket.connected = false;
            initialSocket.trigger('disconnect', 'transport close');
            await expect(run.enqueue()).resolves.toMatchObject({ didWrite: true });
            expect(run.deliveredPushes).toEqual([]);
            await vi.waitFor(() => expect(run.reconnectContractProbe, 'replacement Session contract probe').toHaveBeenCalledTimes(1));
            expect(run.requests).toEqual([{ socketId: 'session-1', localId: null }]);
            expect(run.deliver).not.toHaveBeenCalled();
            run.releaseReconnectContract.resolve();
            await vi.waitFor(() => expect(run.connected).toHaveBeenCalledTimes(2));
            await vi.waitFor(() => expect(run.deliver).toHaveBeenCalledWith(
                expect.objectContaining({ localId: run.localId }), expect.any(AbortSignal),
            ));
            await run.networkTurn();
            expect(run.requests).toEqual([{ socketId: 'session-1', localId: null }, { socketId: 'session-2', localId: run.localId }]);
            expect(run.deliver).toHaveBeenCalledTimes(1);
            expect(run.snapshotReads).toEqual([]);
            expect(run.accountSocket.connect).not.toHaveBeenCalled();
        } finally {
            run.releaseReconnectContract.resolve();
            await run.consumer.dispose();
        }
    });

    it.each(['Run', 'Session'] as const)('settles an exact Pending wait when its %s retires', async subject => {
        const run = await startExecutionRunPendingTest({ accountAvailable: false });
        try {
            await vi.waitFor(() => expect(run.requests).toEqual([{ socketId: 'session-1', localId: null }]));
            const [parked] = run.waits;
            expect(parked).toBeDefined();
            expect(run.wakeResults).toEqual([]);
            if (subject === 'Run') {
                await run.consumer.dispose();
                // A new Pending write still reaches the live Session, but its old Run lease has retired.
                await expect(run.enqueue()).resolves.toMatchObject({ didWrite: true });
                expect(run.deliveredPushes).toEqual([1]);
                expect(run.session.getPendingQueueState()).toMatchObject({ known: true, pendingCount: 0, pendingVersion: 1 });
            } else {
                await run.session.close();
            }
            await expect(parked).resolves.toBe(false);
            await run.networkTurn();
            expect(run.requests).toHaveLength(1);
            expect(run.deliver).not.toHaveBeenCalled();
        } finally {
            await run.consumer.dispose();
        }
    });

    it('delivers a late committed prompt by push after an empty startup catch-up', async () => {
        const sessionId = 'late-startup-input';
        const activity = createSessionRuntimeActivityHomeStub({ machineId: 'late-input-machine' });
        const socket = createApiSessionSocketStub({ connected: true,
            emitWithAck: (event, payload) => activity.answer(event, payload) ?? { ok: false } });
        const features = FeaturesResponseSchema.parse({ features: { sharing: { pendingQueueV2: { enabled: true } } },
            capabilities: { session: { runtimeActivity: { protocolVersion: 2 }, pendingInput: { protocolVersion: 3 },
                publisherAuthority: { protocolVersion: 1 } } } });
        vi.stubGlobal('fetch', vi.fn(async () => Response.json(features)));
        const emptyCatchUp = new Promise<void>(resolve => {
            vi.mocked(axios.get).mockImplementation(async url => {
                if (new URL(String(url)).pathname === `/v1/sessions/${sessionId}/messages`) {
                    resolve();
                    return { status: 200, data: { messages: [] } };
                }
                return { status: 404, data: {} };
            });
        });
        client = new ApiSessionClient('late-input-token', createMockSession({ id: sessionId, encryptionMode: 'plain',
            metadata: createTestMetadata({ startedBy: 'daemon' }) }), {
            metadataAuthority: { kind: 'shared_editor' }, localMachineId: 'late-input-machine',
            durableMutationDeliveryInitiallyActive: false,
            initialRegisteredSessionStateFieldMutations: [createInitialHostRuntimeActivityMutation({ sessionId,
                agentRuntimeApplicability: 'supported' })],
            transport: { serverId: 'late-input-home', serverUrl: 'https://late-input.example.test',
                createSessionSocketTransport: () => ({ socket: socket as never, transport: createSocketTransportAdapter(socket as never) }) },
        });
        await vi.waitFor(() => expect(socket.getHandler('update')).toBeTypeOf('function'));
        const delivered: string[] = [];
        // Committed transcript originals are observations; provider input is
        // claimed separately through Pending rather than replayed from history.
        client.on('user-message', message => { delivered.push(message.content.text); });
        client.onUserMessage(() => true);
        await emptyCatchUp;
        await vi.waitFor(() => expect(client?.getServerIdentityId()).not.toBeUndefined());
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(delivered).toEqual([]);
        const readsBeforePush = vi.mocked(axios.get).mock.calls.length;
        socket.trigger('update', { id: 'late-update', seq: 1, createdAt: 1, body: {
            t: 'new-message', sid: sessionId, delivery: 'full', message: {
                id: 'late-message', seq: 1, localId: 'late-prompt', createdAt: 1,
                messageRole: 'user', inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine' },
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Late committed prompt' } } },
            },
        } });
        await vi.waitFor(() => expect(delivered).toEqual(['Late committed prompt']));
        expect(vi.mocked(axios.get).mock.calls.length).toBe(readsBeforePush);
    });

    it.each(['owner', 'shared_editor'] as const)('keeps an idle input waiter parked across unchanged layout-one snapshot reads (%s)', async authority => {
        const token = 'idle-owner-token';
        const credentials = { token, encryption: null };
        const metadata = createTestMetadata({ path: '/idle', host: 'idle-host' });
        const fields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), credentials, accountEncryptionMode: 'plain',
            metadata, agentState: null, storedContentMode: 'plain' });
        const raw = createSessionRecordFixture({ id: 'idle-session', encryptionMode: 'plain',
            metadataLayoutVersion: 1, metadataVersion: 7, agentStateVersion: 4,
            metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata, agentState: fields.agentState, share: null });
        const reads: string[] = [];
        vi.mocked(axios.get).mockImplementation(async url => {
            const path = new URL(String(url)).pathname;
            reads.push(path);
            if (path === '/v1/account/encryption/currentness') return { status: 200,
                data: createAccountEncryptionCurrentnessFixture({ mode: 'plain', version: 1, settingsVersion: 7 }) };
            if (path === '/v2/sessions/idle-session') return { status: 200, data: { session: raw } };
            return { status: 404, data: {} };
        });
        // The real producer must cross the real strict tuple reader before exercising its wake carrier.
        await fetchSessionSnapshotUpdateFromServer({ reason: 'session-query', token, sessionId: 'idle-session', credentials,
            accountEncryptionCurrentness: createAccountEncryptionCurrentnessFixture({ mode: 'plain', version: 1, settingsVersion: 7 }),
            mode: 'plain', ctx: null, currentMetadataLayoutVersion: 1, currentMetadataVersion: 7,
            currentAgentStateVersion: 4, currentMetadata: metadata, currentAgentState: null });
        client = new ApiSessionClient(token, createMockSession({ id: 'idle-session', encryptionMode: 'plain',
            metadataLayoutVersion: 1, metadata, metadataVersion: 7, ownerMetadata: null,
            agentState: null, agentStateVersion: 4 }), {
            metadataAuthority: authority === 'owner' ? { kind: 'owner', credentials } : { kind: 'shared_editor' },
            transport: { serverId: 'idle-home', serverUrl: 'https://idle-home.test',
                createSessionSocketTransport: () => {
                    const socket = createApiSessionSocketStub();
                    return { socket: socket as never, transport: createSocketTransportAdapter(socket as never) };
                } },
        });
        await client.refreshSessionSnapshotFromServerRequired({ reason: 'explicit-drain' });
        const session = client;
        const abort = new AbortController();
        const queue = new MessageQueue2<string>(() => 'idle');
        let reResolutions = 0;
        const waiting = waitForNextPermissionModeMessage({ messageQueue: queue, session,
            abortSignal: abort.signal, onMetadataUpdate: async () => {
                reResolutions += 1;
                await session.refreshSessionSnapshotFromServerRequired({ reason: 'primaryTurnRuntimeState' });
            } });
        try {
            await new Promise<void>(resolve => setImmediate(resolve));
            reads.length = 0;
            const sharedOpen = vi.spyOn(sessionEncryptionContext, 'decryptStoredSessionPayload');
            const ownerOpen = vi.spyOn(sessionEncryptionContext, 'tryOpenSessionOwnerMetadata');
            const startedAt = Date.now();
            vi.useFakeTimers({ toFake: ['Date'] });
            for (let second = 0; second < 25; second += 1) {
                vi.setSystemTime(startedAt + (second + 1) * 1_000);
                await session.refreshSessionSnapshotFromServerRequired({ reason: 'explicit-drain' });
                await new Promise<void>(resolve => setImmediate(resolve));
            }
            expect({ reResolutions, currentness: reads.filter(path => path === '/v1/account/encryption/currentness').length,
                sessions: reads.filter(path => path === '/v2/sessions/idle-session').length }).toEqual({
                reResolutions: 0, currentness: authority === 'owner' ? 25 : 0, sessions: 25,
            });
            if (authority === 'owner') {
                expect(sharedOpen).not.toHaveBeenCalled();
                expect(ownerOpen).not.toHaveBeenCalled();
            }
            raw.metadataVersion += 1;
            await session.refreshSessionSnapshotFromServerRequired({ reason: 'explicit-drain' });
            await vi.waitFor(() => expect(reResolutions).toBe(1));
            await new Promise<void>(resolve => setImmediate(resolve));
            const repaired = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), credentials, accountEncryptionMode: 'plain',
                metadata: { ...metadata, summary: { text: 'Repaired authoritative content', updatedAt: 2 } },
                agentState: null, storedContentMode: 'plain' });
            raw.metadata = repaired.sharedMetadata.ciphertext;
            raw.ownerMetadata = repaired.ownerMetadata;
            const repairWake = session.waitForMetadataUpdate(abort.signal);
            await session.refreshSessionSnapshotFromServerRequired({ reason: 'explicit-drain' });
            expect(session.getMetadataSnapshot()?.summary?.text).toBe('Repaired authoritative content');
            await expect(repairWake).resolves.toBe(true);
        } finally {
            abort.abort();
            await waiting;
        }
    });

    it('renews established startup presence before native runtime readiness and retires renewal on close', async () => {
        const home = createSessionRuntimeActivityHomeStub({ machineId: 'startup-machine' });
        const socket = createApiSessionSocketStub({ connected: true,
            emitWithAck: (event, payload) => home.answer(event, payload) ?? { ok: false } });
        const features = FeaturesResponseSchema.parse({ features: { sharing: { pendingQueueV2: { enabled: true } } },
            capabilities: { session: { runtimeActivity: { protocolVersion: 2 }, pendingInput: { protocolVersion: 3 },
                publisherAuthority: { protocolVersion: 1 } } } });
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(features), { status: 200,
            headers: { 'content-type': 'application/json' } })));
        client = new ApiSessionClient('startup-token', createMockSession({ id: 'startup-session', encryptionMode: 'plain' }), {
            metadataAuthority: { kind: 'shared_editor' },
            localMachineId: 'startup-machine',
            durableMutationDeliveryInitiallyActive: false,
            initialRegisteredSessionStateFieldMutations: [createInitialHostRuntimeActivityMutation({
                sessionId: 'startup-session', agentRuntimeApplicability: 'supported' })],
            transport: { serverId: 'startup-home', serverUrl: 'https://startup-home.example.test',
                createSessionSocketTransport: () => ({ socket: socket as never, transport: createSocketTransportAdapter(socket as never) }) },
        });
        await vi.waitFor(() => expect(socket.getHandler('session')).toBeTypeOf('function'));
        vi.useFakeTimers();
        const observations: number[] = [];
        const observe = (event: string) => {
            if (event === 'session-alive') observations.push(Date.now());
        };
        socket.emit.mockImplementation(observe);
        socket.volatile.emit.mockImplementation(observe);
        await expect(client.claimCurrentSessionPublisherAuthorityForStartup()).resolves.toEqual({ status: 'claimed' });
        await vi.advanceTimersByTimeAsync(11 * 60_000);
        expect(observations.length).toBeGreaterThan(1);
        expect(Date.now() - observations.at(-1)!).toBeLessThanOrEqual(configuration.sessionKeepAliveIdleMs);
        // Clock corrections cannot retire a live publisher's renewal.
        vi.setSystemTime(Date.now() - configuration.sessionKeepAliveIdleMs * 2);
        await vi.advanceTimersByTimeAsync(configuration.sessionKeepAliveIdleMs);
        expect(observations.at(-1)).toBe(Date.now());
        client.keepAlive(true, 'remote');
        const thinkingStartedAt = Date.now();
        await vi.advanceTimersByTimeAsync(configuration.sessionKeepAliveThinkingMs);
        expect(observations.at(-1)).toBe(thinkingStartedAt + configuration.sessionKeepAliveThinkingMs);
        client.keepAlive(false, 'local');
        const settledAt = Date.now();
        await vi.advanceTimersByTimeAsync(configuration.sessionKeepAliveIdleMs);
        expect(observations.at(-1)).toBe(settledAt + configuration.sessionKeepAliveIdleMs);
        await client.close();
        const before = [...observations];
        await vi.advanceTimersByTimeAsync(configuration.sessionKeepAliveIdleMs * 2);
        expect(observations).toEqual(before);
    });

    it('reads an E2EE shared-editor follow snapshot without Account lookup or owner-state disclosure', async () => {
        const token = 'shared-runtime-token';
        const encryptionKey = new Uint8Array(32).fill(17);
        const sharedMetadata = { v: 1 as const, summary: { text: 'Recipient-safe summary', updatedAt: 1 },
            publicAgentState: { completedRequests: { done: { tool: 'Bash', createdAt: 1, completedAt: 2, status: 'approved' as const } } } };
        const privateTuple = buildSessionMetadataEnvelopeFields({
            writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
            credentials: { token, encryption: null }, accountEncryptionMode: 'plain',
            metadata: { path: '/private-owner-path', host: 'owner-host' },
            agentState: { requests: { secret: { tool: 'Bash', arguments: { command: 'private-owner-command' }, createdAt: 1 } } },
            storedContentMode: 'e2ee', encryptionKey, encryptionVariant: 'dataKey',
        });
        vi.mocked(axios.get).mockImplementation(async (url) => String(url).includes('/v2/sessions/')
            ? { status: 200, data: { session: createSessionRecordFixture({ id: 'shared-session', encryptionMode: 'e2ee',
                metadataLayoutVersion: 1, metadataVersion: 7, share: null,
                metadata: encodeBase64(encrypt(encryptionKey, 'dataKey', sharedMetadata)),
                ownerMetadata: privateTuple.ownerMetadata, agentState: privateTuple.agentState, agentStateVersion: 9,
            }) } }
            : { status: 404, data: {} });
        const getAccountEncryptionCurrentness = vi.fn(async () => {
            throw new Error('Shared editors must not read Account currentness');
        });
        client = new ApiSessionClient(token, createMockSession({ id: 'shared-session', encryptionMode: 'e2ee',
            encryptionKey, encryptionVariant: 'dataKey', metadataLayoutVersion: 1,
            metadata: { v: 1 }, metadataVersion: 1, agentState: null,
        }), {
            metadataAuthority: { kind: 'shared_editor' },
            getAccountEncryptionCurrentness,
            transport: {
                serverId: 'shared-editor-home',
                serverUrl: 'https://shared-home.example.test',
                createSessionSocketTransport: ({ sessionId, machineId }) => createSessionScopedSocketConnection({
                    token, sessionId, machineId, serverUrl: 'https://shared-home.example.test',
                }),
            },
        });

        const result = await client.readOpenedSessionStateSnapshot({ agentStateVersion: -1, sharedMetadataVersion: -1 });

        expect(result).toEqual({ agentState: null, sharedMetadata: { version: 7, value: sharedMetadata } });
        expect(JSON.stringify(result)).not.toContain('private-owner');
        expect(getAccountEncryptionCurrentness).not.toHaveBeenCalled();
        expect(readStoredCredentials).not.toHaveBeenCalled();
    });

    it('connects using the supplied exact Session socket without provisioning an AccessKey or opening Account updates', async () => {
        const token = 'scoped-runtime-token';
        const serverUrl = 'https://runner-home.example.test';
        const machineAdmissionTransport = vi.fn(async (request: Parameters<NonNullable<import('./sessionClient').ApiSessionClientOptions['machineAdmissionTransport']>>[0]) => ({
            status: 'accepted' as const, localId: request.localId,
        }));
        client = new ApiSessionClient(token, createMockSession({
            id: 'scoped-session', encryptionMode: 'plain', metadataLayoutVersion: 1,
            metadata: { v: 1 }, agentState: null,
        }), {
            metadataAuthority: { kind: 'shared_editor' },
            localMachineId: 'exact-machine',
            machineAdmissionTransport,
            transport: {
                serverId: 'runner-home',
                serverUrl,
                createSessionSocketTransport: ({ sessionId, machineId }) => {
                    const socket = createSessionScopedSocket({ token, sessionId, machineId, serverUrl });
                    return { socket, transport: createSocketTransportAdapter(socket) };
                },
            },
        });

        await vi.waitFor(() => expect(mockIo).toHaveBeenCalled());
        expect(client.getServerBinding()).toEqual({
            serverId: 'runner-home',
            serverUrl,
        });
        expect(client.getMachineAdmissionTransport()).toBe(machineAdmissionTransport);
        expect(mockIo.mock.calls).toHaveLength(1);
        expect(mockIo.mock.calls[0]).toEqual([
            `${serverUrl}/`,
            expect.objectContaining({ path: '/v1/updates/', auth: expect.objectContaining({
                token, sessionId: 'scoped-session', machineId: 'exact-machine', clientType: 'session-scoped',
            }) }),
        ]);
        expect(vi.mocked(axios.get).mock.calls.some(([url]) => String(url).includes('/access-keys/'))).toBe(false);
        expect(readStoredCredentials).not.toHaveBeenCalled();
    });

    it('delivers only exact destination Session invalidations to the installed Follow wake receiver', async () => {
        const token = 'scoped-runtime-token';
        const serverUrl = 'https://runner-home.example.test';
        const socket = createApiSessionSocketStub();
        const onSessionFollowInvalidated = vi.fn();
        const disposeSessionFollowWakeReceiver = vi.fn();
        const installSessionFollowWakeReceiver = vi.fn(() => disposeSessionFollowWakeReceiver);
        client = new ApiSessionClient(token, createMockSession({
            id: 'destination-session', encryptionMode: 'plain', metadataLayoutVersion: 1,
            metadata: { v: 1 }, agentState: null,
        }), {
            metadataAuthority: { kind: 'shared_editor' },
            localMachineId: 'exact-machine',
            onSessionFollowInvalidated,
            installSessionFollowWakeReceiver,
            transport: {
                serverId: 'runner-home',
                serverUrl,
                createSessionSocketTransport: () => ({
                    socket: socket as never,
                    transport: createSocketTransportAdapter(socket as never),
                }),
            },
        });

        await vi.waitFor(() => expect(socket.getHandler('session')).toBeTypeOf('function'));
        expect(installSessionFollowWakeReceiver).toHaveBeenCalledTimes(1);
        onSessionFollowInvalidated.mockClear();

        socket.trigger('session', {
            id: 'wake-exact',
            createdAt: 1,
            body: { t: 'session-changed', sessionId: 'destination-session' },
        });
        socket.trigger('session', {
            id: 'wake-wrong-session',
            createdAt: 2,
            body: { t: 'session-changed', sessionId: 'other-session' },
        });
        socket.trigger('session', {
            id: 'wake-malformed',
            createdAt: 3,
            body: { t: 'session-changed' },
        });

        expect(onSessionFollowInvalidated).toHaveBeenCalledTimes(1);
        await client.close();
        client = undefined;
        expect(disposeSessionFollowWakeReceiver).toHaveBeenCalledTimes(1);
    });

    it('keeps subsequent Session HTTP reads on the injected Home after the active process Home changes', async () => {
        const token = 'scoped-runtime-token';
        const serverUrl = 'https://runner-home.example.test';
        client = new ApiSessionClient(token, createMockSession({ id: 'scoped-session', encryptionMode: 'plain' }), {
            metadataAuthority: { kind: 'shared_editor' },
            transport: {
                serverId: 'runner-home',
                serverUrl,
                createSessionSocketTransport: ({ sessionId, machineId }) => {
                    const socket = createSessionScopedSocket({ token, sessionId, machineId, serverUrl });
                    return { socket, transport: createSocketTransportAdapter(socket) };
                },
            },
        });
        const release = publishServerHttpRuntimeOrigin('https://unrelated-home.example.test', 'https');
        try {
            await expect(client.readSessionTurnsProjection()).resolves.toBeNull();
            expect(axios.get).toHaveBeenCalledWith(
                `${serverUrl}/v1/sessions/scoped-session/turns`,
                expect.objectContaining({ headers: expect.objectContaining({ Authorization: `Bearer ${token}` }) }),
            );
        } finally {
            release();
        }
    });

    it('keeps worker projection reads local between connection and exact Session invalidations', async () => {
        const token = 'scoped-runtime-token';
        const serverUrl = 'https://runner-home.example.test';
        const snapshotUrl = `${serverUrl}/v2/sessions/worker-session?projection=${SESSION_DETAIL_RUNTIME_SNAPSHOT_PROJECTION}`;
        const socket = createApiSessionSocketStub({ connected: true });
        mockIo.mockImplementation(() => socket);
        const row = createSessionRecordFixture({ id: 'worker-session', encryptionMode: 'plain',
            metadata: '{"v":1}', metadataVersion: 0, metadataLayoutVersion: 1,
            share: { accessLevel: 'edit', canApprovePermissions: false },
            manager: { sessionId: 'lead' }, origin: { kind: 'run_step' },
            agentState: null, agentStateVersion: 0 });
        vi.mocked(axios.get).mockImplementation(async url => String(url) === snapshotUrl
            ? { status: 200, data: { session: row } } : { status: 404, data: {} });
        client = new ApiSessionClient(token, createMockSession({ id: 'worker-session', encryptionMode: 'plain',
            metadataLayoutVersion: 1, manager: { sessionId: 'lead' }, origin: { kind: 'run_step' } }), {
            metadataAuthority: { kind: 'shared_editor' },
            transport: { serverId: 'runner-home', serverUrl,
                createSessionSocketTransport: ({ sessionId, machineId }) => createSessionScopedSocketConnection({ token, sessionId, machineId, serverUrl }),
            },
        });
        const release = publishServerHttpRuntimeOrigin('https://unrelated-home.example.test', 'https');
        try {
            await vi.waitFor(() => expect(socket.getHandler('session')).toBeTypeOf('function'));
            // Connection recovery is itself an invalidation. Settle its snapshot
            // before checking that ordinary prompt reads use the accepted projection.
            await client.refreshSessionSnapshotFromServerRequired({ reason: 'explicit-drain' });
            const leadChange = vi.fn(async (_previous?: string | null) => {});
            const stopObserving = client.subscribeQuestionManagerChanged(leadChange);
            expect(leadChange.mock.calls).toEqual([[undefined]]);
            const reads = vi.mocked(axios.get).mock.calls.length;
            await expect(client.readRolePromptOrganization()).resolves.toEqual({ manager: { sessionId: 'lead' }, origin: { kind: 'run_step' } });
            socket.trigger('session', { id: 'other-relation', createdAt: 1, body: { t: 'session-changed', sessionId: 'another-session' } });
            expect(vi.mocked(axios.get).mock.calls).toHaveLength(reads);
            expect(leadChange.mock.calls).toEqual([[undefined]]);
            row.manager = { sessionId: 'new-lead' };
            socket.trigger('session', { id: 'lead-moved', createdAt: 1, body: { t: 'session-changed', sessionId: 'worker-session' } });
            await expect(client.readRolePromptOrganization()).resolves.toEqual({ manager: { sessionId: 'new-lead' }, origin: { kind: 'run_step' } });
            expect(leadChange.mock.calls).toEqual([[undefined], ['lead']]);

            // Home detaches the relation; how the Session started never changes.
            delete row.manager;
            socket.trigger('session', { id: 'relation-detached', createdAt: 1, body: { t: 'session-changed', sessionId: 'worker-session' } });
            await expect(client.readRolePromptOrganization()).resolves.toEqual({ origin: { kind: 'run_step' } });
            expect(axios.get).toHaveBeenCalledWith(snapshotUrl,
                expect.objectContaining({ headers: expect.objectContaining({ Authorization: `Bearer ${token}` }) }));
            expect(leadChange.mock.calls).toEqual([[undefined], ['lead'], ['new-lead']]);
            stopObserving();
            expect(readStoredCredentials).not.toHaveBeenCalled();
        } finally {
            release();
        }
    });

    it('keeps Follow source reads on the exact Session Home and rejects another Home credential', () => {
        const token = 'destination-home-token';
        const serverUrl = 'https://destination-home.example.test';
        client = new ApiSessionClient(token, createMockSession({ id: 'destination', encryptionMode: 'plain' }), {
            metadataAuthority: { kind: 'shared_editor' },
            transport: {
                serverId: 'destination-home',
                serverUrl,
                createSessionSocketTransport: ({ sessionId, machineId }) => {
                    const socket = createSessionScopedSocket({ token, sessionId, machineId, serverUrl });
                    return { socket, transport: createSocketTransportAdapter(socket) };
                },
            },
        });
        const release = publishServerHttpRuntimeOrigin('https://ambient-home.example.test', 'https');
        const wrongHomeRequest = vi.fn(() => resolveServerHttpBaseUrl());
        try {
            expect(client.runSessionFollowSourceRequest({
                credentials: { token },
                request: () => resolveServerHttpBaseUrl(),
            })).toBe(serverUrl);
            expect(() => client!.runSessionFollowSourceRequest({
                credentials: { token: 'another-home-token' },
                request: wrongHomeRequest,
            })).toThrow('do not belong to the destination Session Home');
            expect(wrongHomeRequest).not.toHaveBeenCalled();
        } finally {
            release();
        }
    });
});
