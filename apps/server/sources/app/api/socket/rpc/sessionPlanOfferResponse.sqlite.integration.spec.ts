import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Server, type Socket } from 'socket.io';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
    buildAccountStoredContentCompatibilitySocketAuthV1,
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
} from '@happier-dev/protocol';
import { RPC_ERROR_CODES, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';

import { evaluateAccountStoredContentSocketCompatibility } from '@/app/clientCompatibility/accountStoredContentCompatibility';
import { getAccountSessionSocketRoom } from '@/app/api/socketRooms';
import { createAuthenticatedFakeSocket, triggerSocketHandler } from '@/app/api/testkit/socketHarness';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { db } from '@/storage/db';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { resolveSessionScopedSocketBinding } from '../sessionScopedBinding';
import { registerSocketRoomDiscovery } from '../socketRoomDiscovery';
import { registerSocketRpcHandlers } from './registerSocketRpcHandlers';
import { buildRpcMethodRoom } from './rpcMethodRoom';

const accountStoredContentCompatibility = evaluateAccountStoredContentSocketCompatibility(
    buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
).evaluation;

let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-plan-offer-answer-', initAuth: true });
}, 180_000);
afterAll(async () => { await harness?.close(); });

it.each(['ready', 'restoring', 'missing'] as const)('forwards a plan answer with the admitted authority (%s method)', async readiness => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const colleague = await db.account.create({ data: { encryptionMode: 'plain' } });
    const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: '{}' } });
    const session = await db.session.create({ data: {
        accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}',
    } });
    await db.accessKey.create({ data: {
        accountId: owner.id, machineId: machine.id, sessionId: session.id, data: 'opaque-session-key',
    } });
    const grant = await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: session.id,
        createdByAccountId: owner.id, accountId: colleague.id, accessLevel: 'edit' } });
    const admitted = await resolveSessionScopedSocketBinding({ userId: owner.id, machineId: machine.id, sessionId: session.id });
    if (!admitted.ok) throw new Error('Expected the Session publisher to be admitted');

    // Replace Socket.IO delivery while using the real access resolver and Server RPC routing.
    const emitWithAck = vi.fn(async (_event: string, _request: unknown) => ({ delivered: true }));
    const target = createAuthenticatedFakeSocket({ id: randomUUID(), data: { clientType: 'session-scoped',
        userId: owner.id, accountStoredContentCompatibility, sessionScopedBinding: admitted.binding },
        timeout: () => ({ emitWithAck }) });
    const io = new Server();
    io.sockets.sockets.set(target.id, target as unknown as Socket);
    io.sockets.adapter.rooms.set(getAccountSessionSocketRoom(owner.id, session.id), new Set([target.id]));
    const method = `${session.id}:${SESSION_RPC_METHODS.SESSION_PLAN_OFFER_RESPOND_V1}`;
    const room = buildRpcMethodRoom({ userId: owner.id, method });
    registerSocketRoomDiscovery(io);
    const registerTarget = () => io.sockets.adapter.addAll(target.id, new Set([room]));
    if (readiness === 'ready') registerTarget();
    const presence = createSessionPublisherPresence();
    expect(await presence.registerPublisher({ socket: target,
        binding: { accountId: owner.id, machineId: machine.id, sessionId: session.id },
        completeActivitySnapshot: { state: 'unknown', activeCount: 0 } })).toMatchObject({ status: 'registered' });
    const lookup = vi.spyOn(io, 'in');
    const call = async (accountId: string, authority: 'present_user' | 'account_automation' = 'present_user') => {
        const credential = authority === 'present_user' ? { kind: 'account', authority } as const
            : { kind: 'terminal', authority } as const;
        const token = await createAccountTokenForTests(accountId, credential);
        const caller = Object.assign(createAuthenticatedFakeSocket({ id: randomUUID(), data: {
            clientType: 'user-scoped', authTokenKind: credential.kind, authAuthority: authority, accountStoredContentCompatibility,
        } }), { handshake: { auth: { token } } });
        registerSocketRpcHandlers({ userId: accountId, socket: caller as unknown as Socket, io, sessionPublisherPresence: presence });
        const callback = vi.fn();
        emitWithAck.mockClear();
        const response = triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, {
            method, params: 'sealed-plan-answer', timeoutMs: null, requestId: randomUUID(),
        }, callback);
        if (readiness === 'restoring' && !io.sockets.adapter.rooms.has(room)) {
            // Observe the actual RPC lookup before registering the handler, after the
            // old method-discovery grace has elapsed. The only wakeup is the room join.
            try {
                await vi.waitFor(() => expect(lookup).toHaveBeenCalledWith(room), { interval: 1 });
                await delay(50);
                expect(callback).not.toHaveBeenCalled();
            } finally {
                registerTarget();
                await response;
            }
        }
        try {
            if (readiness === 'missing') {
                await vi.waitFor(() => expect(callback).toHaveBeenCalledOnce(), { timeout: 1_000 });
            }
        } finally {
            if (readiness === 'missing') await triggerSocketHandler(caller, 'disconnect');
            await response;
        }
        expect(callback).toHaveBeenCalledOnce();
        return callback.mock.calls[0]![0];
    };
    if (readiness === 'restoring') vi.stubEnv('HAPPIER_RPC_METHOD_AVAILABILITY_GRACE_MS', '1');
    if (readiness === 'missing') vi.stubEnv('HAPPIER_RPC_FORWARD_TIMEOUT_MS', '100');
    try {
        if (readiness === 'missing') {
            expect(await call(owner.id)).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE });
            expect(emitWithAck).not.toHaveBeenCalled();
            return;
        }

        expect(await call(colleague.id)).toMatchObject({ ok: true, result: { delivered: true } });
        expect(emitWithAck.mock.calls[0]?.[1]).toHaveProperty('actingAccountId', colleague.id);
        expect(emitWithAck.mock.calls[0]?.[1]).toHaveProperty('timeoutMs', null);
        expect(emitWithAck.mock.calls[0]?.[1]).toHaveProperty('authorization', { kind: 'session.write', sessionId: session.id });

        expect(await call(owner.id)).toMatchObject({ ok: true, result: { delivered: true } });
        expect(emitWithAck.mock.calls[0]?.[1]).toHaveProperty('authorization', {
            kind: 'session.write', sessionId: session.id, authority: 'sessionOwner',
        });

        await db.sessionGrant.update({ where: { id: grant.id }, data: { canApprovePermissions: true } });
        expect(await call(colleague.id)).toMatchObject({ ok: true, result: { delivered: true } });
        expect(emitWithAck.mock.calls[0]?.[1]).toHaveProperty('authorization', {
            kind: 'session.write', sessionId: session.id, approveRuntimePermissions: true,
        });

        expect(await call(colleague.id, 'account_automation')).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
        expect(emitWithAck).not.toHaveBeenCalled();
        await db.sessionGrant.update({ where: { id: grant.id }, data: { accessLevel: 'view', canApprovePermissions: false } });
        expect(await call(colleague.id)).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
        expect(emitWithAck).not.toHaveBeenCalled();
    } finally {
        vi.unstubAllEnvs();
        io.sockets.sockets.clear();
    }
});
