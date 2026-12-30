import axios from 'axios';
import { beforeEach, expect, it, vi } from 'vitest';
import {
    SESSION_PENDING_EXECUTION_RUN_ACCEPTED_EVENT_V2,
    SESSION_PENDING_EXECUTION_RUN_BLOCK_EVENT_V2,
    SESSION_PENDING_EXECUTION_RUN_MATERIALIZE_NEXT_EVENT_V2,
    SessionPendingExecutionRunBlockRequestV2Schema,
} from '@happier-dev/protocol/sessions/messages/sessionPendingExecutionRunMachineAdmissionV2';

import { createSessionProviderPendingDrainAdapter } from '@/agent/runtime/session/input/sessionProviderInputConsumer';
import { bindApiSessionSocketPairMock, createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createTestApiSessionClient } from '@/testkit/backends/createTestApiSessionClient';
import { createPlainSessionFixture } from '@/testkit/backends/sessionFixtures';
import { ApiSessionClient } from './sessionClient';

const { mockIo } = vi.hoisted(() => ({ mockIo: vi.fn() }));
vi.mock('socket.io-client', () => ({ io: mockIo }));
vi.mock('@/api/connection/createLoopbackReadinessProbe', async importOriginal => ({
    ...await importOriginal<typeof import('@/api/connection/createLoopbackReadinessProbe')>(),
    createLoopbackReadinessProbe: () => async () => ({ status: 'ready' as const }),
}));

beforeEach(() => {
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => ({
        status: 200, data: url.includes('/v1/access-keys/') ? { accessKey: 'test-access-key' } : {},
    }));
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
        features: {}, capabilities: { session: { pendingInput: { protocolVersion: 3 },
            runtimeActivity: { protocolVersion: 2 }, publisherAuthority: { protocolVersion: 1 } } },
    }), { status: 200, headers: { 'content-type': 'application/json' } })));
});

it('delivers Send now to a kept Run while earlier steering stays uncertain', async () => {
    const recipient = { kind: 'execution_run' as const, runId: 'run-a' };
    const sidechainId = 'chain-a';
    let pending: 'steer' | 'enqueue' | 'send_now' = 'steer';
    let steerBlocked = false;
    const sessionSocket = createApiSessionSocketStub({ connected: false, emitWithAck: (event, payload) => {
        if (event === SESSION_PENDING_EXECUTION_RUN_BLOCK_EVENT_V2) {
            const block = SessionPendingExecutionRunBlockRequestV2Schema.parse(payload);
            steerBlocked = block.localId === 'uncertain-steer' && block.reason === 'delivery_outcome_uncertain';
            return { v: 2, recipient, localId: block.localId, result: {
                ok: true, didUpdate: true, pendingCount: 1, pendingBlockedCount: 1, pendingVersion: 2,
            } };
        }
        if (event !== SESSION_PENDING_EXECUTION_RUN_MATERIALIZE_NEXT_EVENT_V2) return { ok: true };
        const base = { v: 2, ok: true, recipient, sidechainId, authorAccountId: 'author-a', pendingCount: 1,
            pendingBlockedCount: steerBlocked ? 1 : 0, pendingVersion: steerBlocked ? 2 : 1 };
        if (steerBlocked && pending === 'enqueue') {
            return { ...base, didMaterialize: false, deferredReason: 'waiting_for_predecessor',
                deliveryState: { mode: 'provider', unresolved: false } };
        }
        const localId = pending === 'steer' ? 'uncertain-steer' : 'explicit-next';
        return { ...base, didMaterialize: true, didWrite: false, deliveryState: { mode: 'provider', unresolved: true },
            message: { id: null, seq: null, localId, createdAt: 1, updatedAt: 1, inputAdmissionReceipt: null,
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: localId } } },
                requestedAction: { v: 1, kind: pending === 'steer' ? 'steer_if_active' : pending },
                providerAction: pending === 'steer' ? 'steer' : 'send' },
        };
    } });
    bindApiSessionSocketPairMock(mockIo, { sessionSocket, userSocket: createApiSessionSocketStub(), fallbackSocket: sessionSocket });
    const client = createTestApiSessionClient(ApiSessionClient, 'fake-token', createPlainSessionFixture({ id: 'run-delivery-session' }), {
        localMachineId: 'test-machine', durableMutationDeliveryInitiallyActive: false,
    });
    const received: string[] = [];
    const target = client.bindExecutionRunPendingInput({
        recipient, sidechainId, isCurrent: () => true,
        foregroundState: () => pending === 'steer' ? 'active_steerable' : 'ready',
        getMetadataSnapshot: () => client.getMetadataSnapshot(),
        consume: input => {
            if (!input.localId) throw new Error('Expected an identified pending Run input');
            received.push(input.localId);
            return true;
        },
    });
    try {
        await vi.waitFor(() => expect(Reflect.get(client, 'sessionSyncPendingInputServerContractResult')).toMatchObject({
            pendingInputProtocolVersion: 3,
        }));
        const drain = createSessionProviderPendingDrainAdapter(target);
        await expect(drain.drainPending()).resolves.toMatchObject({ materialized: 1 });
        await target.observeProviderInputSettlement({ kind: 'effect_may_have_occurred', localId: 'uncertain-steer',
            userMessageSeq: null, issue: { code: 'input_delivery_unconfirmed', severity: 'error' } });
        expect(steerBlocked).toBe(true);
        pending = 'enqueue';
        await expect(drain.drainPending()).resolves.toMatchObject({ materialized: 0 });
        expect(received).toEqual(['uncertain-steer']);
        pending = 'send_now';
        await expect(drain.drainPending()).resolves.toMatchObject({ materialized: 1 });
        expect(received).toEqual(['uncertain-steer', 'explicit-next']);
        expect(client.hasPendingProviderInput('uncertain-steer')).toBe(true);
    } finally {
        target.dispose();
        await client.close();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    }
});

it('does not send a Run input twice when its reoffered claim arrives after provider settlement', async () => {
    const recipient = { kind: 'execution_run' as const, runId: 'run-a' };
    const sidechainId = 'chain-a';
    const localId = 'replacement';
    const makeMessage = (id: string) => ({
        id: null, seq: null, localId: id, createdAt: 1, updatedAt: 1, inputAdmissionReceipt: null,
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: id } } },
        requestedAction: { v: 1, kind: 'send_now' }, providerAction: 'interrupt_and_send',
    });
    const reoffered = Promise.withResolvers<void>();
    const releaseClaim = Promise.withResolvers<void>();
    let claims = 0;
    const sessionSocket = createApiSessionSocketStub({ emitWithAck: async event => {
        if (event === SESSION_PENDING_EXECUTION_RUN_ACCEPTED_EVENT_V2) {
            const { inputAdmissionReceipt: _receipt, ...message } = makeMessage(localId);
            return { v: 2, recipient, sidechainId, result: {
                ok: true, didResolve: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 2,
                message: { ...message, id: 'committed-replacement', seq: 1 },
            } };
        }
        if (event !== SESSION_PENDING_EXECUTION_RUN_MATERIALIZE_NEXT_EVENT_V2) return { ok: true };
        claims += 1;
        const message = makeMessage(claims > 2 ? 'next-replacement' : localId);
        if (claims === 2) {
            reoffered.resolve();
            await releaseClaim.promise;
        }
        return { v: 2, ok: true, didMaterialize: true, didWrite: false, recipient, sidechainId,
            authorAccountId: 'author-a', pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 1,
            deliveryState: { mode: 'provider', unresolved: true }, message,
        };
    } });
    bindApiSessionSocketPairMock(mockIo, { sessionSocket, userSocket: createApiSessionSocketStub(), fallbackSocket: sessionSocket });
    const client = createTestApiSessionClient(ApiSessionClient, 'fake-token', createPlainSessionFixture({ id: 'run-delivery-session' }), {
        localMachineId: 'test-machine', durableMutationDeliveryInitiallyActive: false,
    });
    const received: string[] = [];
    const target = client.bindExecutionRunPendingInput({
        recipient, sidechainId, isCurrent: () => true, foregroundState: () => 'active_steerable',
        getMetadataSnapshot: () => client.getMetadataSnapshot(),
        consume: input => {
            if (!input.localId) throw new Error('Expected an identified pending Run input');
            received.push(input.localId);
            return true;
        },
    });
    try {
        const materialize = target.materializeNextPendingMessageSafely;
        if (!materialize) throw new Error('Expected the Run to expose pending materialization');
        await vi.waitFor(() => expect(Reflect.get(client, 'sessionSyncPendingInputServerContractResult')).toMatchObject({
            pendingInputProtocolVersion: 3,
        }));
        await client.activateDurableMutationDelivery();
        await expect(materialize()).resolves.toMatchObject({ type: 'materialized', localId });
        const lateClaim = materialize();
        await reoffered.promise;
        await target.observeProviderInputSettlement({ kind: 'accepted', localId, userMessageSeq: null });
        expect(client.getCommittedUserMessageSeq(localId)).toBe(1);
        releaseClaim.resolve();
        await lateClaim;
        expect(received).toEqual([localId]);
        await expect(materialize()).resolves.toMatchObject({
            type: 'materialized', localId: 'next-replacement',
        });
        expect(received).toEqual([localId, 'next-replacement']);
    } finally {
        releaseClaim.resolve();
        target.dispose();
        await client.close();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    }
});
