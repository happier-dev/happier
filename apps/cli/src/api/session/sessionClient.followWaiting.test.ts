import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { createSocketTransportAdapter } from '@happier-dev/sync-client';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { SESSION_FOLLOW_OBSERVE_PENDING_EVENT_V1 } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { buildTrustedHostSessionInputAdmissionV1, settleSessionInputRequestV1, withSessionInputAuthority } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import {
    SESSION_PENDING_EXECUTION_RUN_BLOCK_EVENT_V2,
    SessionPendingExecutionRunBlockRequestV2Schema,
} from '@happier-dev/protocol/sessions/messages/sessionPendingExecutionRunMachineAdmissionV2';
import { SESSION_PENDING_ADMISSION_SETTLEMENT_EVENT_V1 } from '@happier-dev/protocol/sessions/messages/sessionPendingAdmissionSettlementV1';
import { createAccountEncryptionCurrentnessFixture, createMockSession, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createApiSessionSocketStub, createSessionRuntimeActivityHomeStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createInitialHostRuntimeActivityMutation } from '@/agent/runtime/session/activity/createHostRuntimeActivityProjection';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createPermissionModeQueueState } from '@/agent/runtime/createPermissionModeQueueState';
import { createSessionProviderInputConsumer } from '@/agent/runtime/session/input/sessionProviderInputConsumer';
import { createSessionProviderInputConsumerSessionAdapter } from '@/agent/runtime/waitForNextPermissionModeMessage';
import type { PermissionModeQueuedPrompt, PermissionModeQueuedPromptMode } from '@/agent/runtime/permissions/queuedPrompt';
import { ApiSessionClient } from './sessionClient';

vi.mock('axios');
vi.mock('socket.io-client', () => ({ io: () => createApiSessionSocketStub() }));

afterEach(() => {
    vi.resetAllMocks();
    vi.unstubAllGlobals();
});

it.each([
    { deliveries: ['next_turn', 'next_turn', 'next_turn'], personWaiting: false, expected: 'settled' },
    { deliveries: ['next_turn'], personWaiting: true, expected: 'active' },
    { deliveries: ['wake'], personWaiting: false, expected: 'active' },
] as const)('reports $expected for $deliveries with a person waiting: $personWaiting', async ({ deliveries, personWaiting, expected }) => {
    const sessionId = 'c111111111111111111111111';
    const sourceSessionId = 'c222222222222222222222222';
    const serverUrl = 'https://follow.example.test';
    const localMachineId = 'follow-machine';
    const reports = deliveries.map((delivery, i) => {
        const followDeliveryV1 = { v: 1, delivery, event: { kind: 'update_posted' },
            original: { sourceSessionId, sourceMessage: { seq: i + 1, localId: 'report-' + i } } } as const;
        const request = { ...buildTrustedHostSessionInputAdmissionV1('agent').request, followDeliveryV1 };
        const inputAdmissionReceipt = { v: 1 as const, issuer: 'authenticatedMachine' as const, followDeliveryV1,
            admittedTarget: { homeId: 'follow-home', accountId: 'owner', sessionId, machineId: localMachineId, installationId: 'installation' } };
        const authority = settleSessionInputRequestV1({ request, inputAdmissionReceipt, currentSessionPermissionCeiling: 'default' });
        return { id: null, seq: null, localId: 'follow-' + i, providerAction: 'send', messageRole: 'user',
            inputAdmissionReceipt, createdAt: 1, updatedAt: i + 2, deliveryState: { mode: 'provider', unresolved: true },
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Follow report ' + i },
                meta: withSessionInputAuthority({}, authority) } } };
    });
    const quietIds = reports.filter(row => row.inputAdmissionReceipt.followDeliveryV1.delivery === 'next_turn').map(row => row.localId);
    const pendingCount = reports.length + Number(personWaiting);
    let pendingVersion = 1;
    let claimed = 0;
    const returnedClaims: string[] = [];
    vi.mocked(axios.post).mockResolvedValue({ status: 200, data: { ok: true, didUpdate: true, pendingCount,
        pendingBlockedCount: quietIds.length, pendingVersion: pendingVersion + 1 } });
    vi.mocked(axios.get).mockImplementation(async url => String(url).endsWith('/v1/account/encryption/currentness')
        ? { status: 200, data: createAccountEncryptionCurrentnessFixture() }
        : new URL(String(url)).pathname === '/v2/sessions/' + sessionId
            ? { status: 200, data: { session: createSessionRecordFixture({ id: sessionId, active: true,
                encryptionMode: 'plain', metadataLayoutVersion: 1, pendingCount, pendingVersion,
                metadata: JSON.stringify({ v: 1, agentPresentation: { agentId: 'codex' } }), share: null,
                ownerMetadata: { t: 'plain', v: { v: 1, workspace: { path: '/repo', machineId: localMachineId } } },
            }) } } : { status: 404, data: {} });
    const activity = createSessionRuntimeActivityHomeStub({ machineId: localMachineId });
    const socket = createApiSessionSocketStub({ connected: true, emitWithAck: (event, payload) => {
        if (event === SESSION_PENDING_ADMISSION_SETTLEMENT_EVENT_V1) {
            return { v: 1, result: { status: 'alreadyAccepted', localId: reports[claimed - 1]?.localId } };
        }
        if (event === SESSION_FOLLOW_OBSERVE_PENDING_EVENT_V1) {
            const report = reports[claimed - 1]!;
            const delivery = report.inputAdmissionReceipt.followDeliveryV1;
            const frontier = { transcriptSeq: delivery.original.sourceMessage.seq, readyEventSeq: 0, agentStateVersion: 0, turn: null };
            return { ok: true, v: 1, sessionId, publisherGeneration: 1, currentSourceSessionIds: [sourceSessionId],
                observations: [{ kind: 'admitted_input', localInputId: report.localId, sourceSessionId,
                    destinationSessionId: sessionId, delivery, delivered: frontier, observed: frontier, effectiveDelivery: delivery.delivery }] };
        }
        if (event === SESSION_PENDING_EXECUTION_RUN_BLOCK_EVENT_V2) {
            const request = SessionPendingExecutionRunBlockRequestV2Schema.parse(payload);
            expect(request).toMatchObject({ reason: 'preparation_pending', recipient: { kind: 'foreground' },
                claimUpdatedAt: reports.find(row => row.localId === request.localId)?.updatedAt });
            returnedClaims.push(request.localId);
            return { v: 2, localId: request.localId, recipient: request.recipient,
                result: { ok: true, didUpdate: true, pendingCount, pendingBlockedCount: 0, pendingVersion: ++pendingVersion } };
        }
        if (event === 'pending-materialize-next') {
            const message = reports[claimed];
            if (message) {
                claimed++;
                return { ok: true, didMaterialize: true, didWrite: false, localId: message.localId,
                    pendingCount, pendingBlockedCount: 0, pendingVersion: ++pendingVersion, message };
            }
            expect(personWaiting).toBe(false);
            expect(payload).toMatchObject({ retainedContext: { localIds: quietIds } });
            return { ok: true, didMaterialize: false, pendingCount, pendingBlockedCount: 0, pendingVersion,
                deliveryState: { mode: 'provider', unresolved: false } };
        }
        return activity.answer(event, payload) ?? { ok: false };
    } });
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(FeaturesResponseSchema.parse({ features: {
        sharing: { pendingQueueV2: { enabled: true } } }, capabilities: { session: {
            runtimeActivity: { protocolVersion: 2 }, pendingInput: { protocolVersion: 5 }, publisherAuthority: { protocolVersion: 1 },
        } } }))));
    const client = new ApiSessionClient('follow-token', createMockSession({ id: sessionId, encryptionMode: 'plain',
        metadata: createTestMetadata(), pendingCount, pendingVersion }), {
        metadataAuthority: { kind: 'shared_editor' }, localMachineId,
        durableMutationDeliveryInitiallyActive: false,
        initialRegisteredSessionStateFieldMutations: [createInitialHostRuntimeActivityMutation({ sessionId,
            agentRuntimeApplicability: 'supported' })],
        transport: { serverId: 'follow-home', serverUrl,
            createSessionSocketTransport: () => ({ socket: socket as never, transport: createSocketTransportAdapter(socket as never) }) },
    });
    try {
        await vi.waitFor(() => expect(socket.getHandler('session')).toBeTypeOf('function'));
        await expect(client.claimCurrentSessionPublisherAuthorityForStartup()).resolves.toEqual({ status: 'claimed' });
        await client.activateDurableMutationDelivery();
        await client.refreshSessionSnapshotFromServerRequired({ reason: 'startup-drain', afterCurrentRead: true });
        const state = createPermissionModeQueueState({ session: client,
            agentTargetKey: 'agent:happier.agent.codex/codex', initialPermissionMode: 'default' });
        try {
            for (const report of reports) {
                await expect(client.materializeNextPendingMessageSafely()).resolves.toMatchObject({ type: 'materialized', localId: report.localId });
            }
            expect(state.messageQueue.getContextOnlyMessages().map(row => row.localId)).toEqual(quietIds);
            expect(state.messageQueue.size()).toBe(deliveries[0] === 'wake' ? 1 : 0);
            if (expected === 'settled') {
                await expect(client.materializeNextPendingMessageSafely()).resolves.toMatchObject({ type: 'no_pending' });
                const pending = client.getPendingQueueState();
                expect(pending).toMatchObject({ known: true, pendingCount, pendingVersion });
                expect(pending.known && client.hasOnlyRetainedPendingContext(pending)).toBe(true);
            }
            if (quietIds.length > 0) {
                await expect(client.readPendingQueueStateForLiveWork()).resolves.toMatchObject({ known: true, pendingCount, pendingVersion });
            }
            const consumer = createSessionProviderInputConsumer<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>({
                messageQueue: state.messageQueue, session: createSessionProviderInputConsumerSessionAdapter(client),
                reconcileWhenEmpty: 'skip',
            });
            await expect.soft(consumer.readLiveWork()).resolves.toMatchObject({ input: expected });
            await expect.soft(consumer.readLiveWork({ forHandover: true })).resolves.toMatchObject({ input: expected });
            if (expected === 'settled') {
                client.retireUndispatchedProviderInput();
                await client.waitForConnectedProviderInputSettlements();
                expect(returnedClaims.sort()).toEqual([...quietIds].sort());
            }
        } finally {
            state.messageQueue.close();
        }
    } finally {
        await client.close();
    }
});
