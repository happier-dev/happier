import axios from 'axios';
import { expect, it, vi } from 'vitest';
import {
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

it('delivers Send now to a kept Run while earlier steering stays uncertain', async () => {
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => ({
        status: 200, data: url.includes('/v1/access-keys/') ? { accessKey: 'test-access-key' } : {},
    }));
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
        features: {}, capabilities: { session: { pendingInput: { protocolVersion: 3 },
            runtimeActivity: { protocolVersion: 2 }, publisherAuthority: { protocolVersion: 1 } } },
    }), { status: 200, headers: { 'content-type': 'application/json' } })));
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
