import { Server } from 'socket.io';
import nacl from 'tweetnacl';
import { expect, it, vi } from 'vitest';

import { EXTERNAL_SESSION_TRANSCRIPT_READ_AFTER_ACTION_ID as actionId } from '@happier-dev/protocol/actions/actionIds';
import { createExternalActionDaemonDispatchResponseV1, ExternalActionExecutionAuthorizationV1Schema,
    prepareExternalActionResponseEnvelopeV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { AUTH_TOKEN_KIND_AUTHORITIES } from '@happier-dev/protocol/auth/authToken';

import { createExternalActionDaemonDispatcher } from '@/app/api/socket/externalActionDispatcher';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { verifyCurrentExternalActionPrincipal } from '@/app/auth/externalActionExecutionAuthorization';
import { db } from '@/storage/db';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { registerExternalActionRoutes } from './registerExternalActionRoutes';

it.each(['account', 'terminal'] as const)('signs the exact cold linked Session for a %s credential and only its owner Machine', async kind => {
    const harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-linked-session-placement-', initAuth: true,
        env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '' } });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    const io = new Server();
    try {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        const token = await auth.createToken(account.id, undefined,
            { signIn: { none: 'readiness' }, kind, authority: AUTH_TOKEN_KIND_AUTHORITIES[kind] });
        const createMachine = (accountId: string) => db.machine.create({ data: {
            id: crypto.randomUUID(), accountId, metadata: encodePlainMachineStoredContent({}),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER), installationId: crypto.randomUUID(),
            installationPublicKey: nacl.sign.keyPair().publicKey, active: true, lastActiveAt: new Date(),
            operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
        } });
        const machine = await createMachine(account.id);
        const otherMachine = await createMachine(other.id);
        const createSession = (accountId: string, currentStorageState: string) => db.session.create({ data: {
            accountId, currentStorageState, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain', active: false,
        } });
        const link = await createSession(account.id, 'machine_only');
        const otherLink = await createSession(other.id, 'machine_only');
        const hosted = await createSession(account.id, 'hosted');
        const publisher = vi.fn(async () => null);
        const received: Array<ReturnType<typeof ExternalActionExecutionAuthorizationV1Schema.parse>> = [];
        registerExternalActionRoutes(app, { dispatch: createExternalActionDaemonDispatcher({
            io, resolveSessionMachine: publisher, forwardRpc: async request => {
                const packet = request.callParams;
                if (!packet || typeof packet !== 'object' || !('executionAuthorization' in packet) || !('envelope' in packet)) {
                    throw new Error('Expected the Home-issued Action authorization');
                }
                const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(packet.executionAuthorization);
                received.push(authorization);
                expect(packet.envelope).toMatchObject({
                    target: { kind: 'session', sessionId: link.id },
                    input: { machineId: machine.id, cursor: 'last-seen' },
                });
                const prepared = prepareExternalActionResponseEnvelopeV1({ v: 1, actionId, requestId: authorization.binding.requestId,
                    execution: { ok: true, result: { ok: true, items: [], nextCursor: 'advanced', truncated: false } } });
                return { ok: true, result: createExternalActionDaemonDispatchResponseV1(prepared) };
            },
        }) });
        const run = (sessionId: string, machineId: string) => app.inject({
            method: 'POST', url: `/v1/actions/${actionId}`, headers: { authorization: `Bearer ${token}` },
            payload: { v: 1, machineId, envelope: { v: 1, requestId: crypto.randomUUID(),
                target: { kind: 'session', sessionId }, input: { machineId, agentId: 'codex', remoteSessionId: 'native-record',
                    source: { kind: 'codexHome', home: 'user' }, cursor: 'last-seen' } } },
        });
        const result = await run(link.id, machine.id);
        expect(result.statusCode, result.body).toBe(200);
        expect(result.json(), result.body).toMatchObject({ execution: { ok: true, result: { nextCursor: 'advanced' } } });
        expect(received).toHaveLength(1);
        expect(received[0]?.binding).toMatchObject({ accountId: account.id, authentication: { kind }, machineId: machine.id,
            installationId: machine.installationId, target: { kind: 'session', sessionId: link.id } });
        expect(publisher).not.toHaveBeenCalled();
        expect((await run(otherLink.id, machine.id)).json()).toMatchObject({ execution: { ok: false } });
        expect((await run(hosted.id, machine.id)).json()).toMatchObject({ execution: { ok: false } });
        expect((await run(link.id, otherMachine.id)).json()).toMatchObject({ execution: { ok: false } });
        expect(received).toHaveLength(1);
        const binding = received[0]!.binding;
        expect(await verifyCurrentExternalActionPrincipal(binding)).toMatchObject({
            accountId: account.id, authentication: { kind }, authority: AUTH_TOKEN_KIND_AUTHORITIES[kind],
        });
        await db.machine.update({ where: { id: machine.id }, data: { revokedAt: new Date() } });
        expect(await verifyCurrentExternalActionPrincipal(binding)).toBeNull();
        await db.machine.update({ where: { id: machine.id }, data: { revokedAt: null } });
        await db.session.update({ where: { id: link.id }, data: { currentStorageState: 'hosted' } });
        expect(await verifyCurrentExternalActionPrincipal(binding)).toBeNull();
    } finally {
        await app.close();
        await harness.close();
    }
}, 120_000);
