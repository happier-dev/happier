import { randomUUID } from 'node:crypto';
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

it('forwards a plan answer with the authority admitted for the acting Account', async () => {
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
    io.sockets.adapter.rooms.set(buildRpcMethodRoom({ userId: owner.id, method }), new Set([target.id]));
    const presence = createSessionPublisherPresence();
    expect(await presence.registerPublisher({ socket: target,
        binding: { accountId: owner.id, machineId: machine.id, sessionId: session.id },
        completeActivitySnapshot: { state: 'unknown', activeCount: 0 } })).toMatchObject({ status: 'registered' });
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
        await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, { method, params: 'sealed-plan-answer' }, callback);
        expect(callback).toHaveBeenCalledOnce();
        return callback.mock.calls[0]![0];
    };
    try {
        expect(await call(colleague.id)).toMatchObject({ ok: true, result: { delivered: true } });
        expect(emitWithAck.mock.calls[0]?.[1]).toHaveProperty('actingAccountId', colleague.id);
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
        io.sockets.sockets.clear();
    }
});
