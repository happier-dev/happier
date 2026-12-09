import { Server } from 'socket.io';
import nacl from 'tweetnacl';
import { expect, it, vi } from 'vitest';

import { EXTERNAL_SESSION_TRANSCRIPT_READ_AFTER_ACTION_ID as actionId, SESSION_RUNTIME_REFRESH_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createExternalActionDaemonDispatchResponseV1, ExternalActionExecutionAuthorizationV1Schema,
    prepareExternalActionResponseEnvelopeV1, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
    EXTERNAL_ACTION_RESOLVED_TARGET_HEADER, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, bindExternalActionExecutionAuthorizationHttpPathV1,
    bindExternalActionExecutionAuthorizationVerifyHttpPathV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { encodeExternalActionResolvedTargetV1,
    signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { plainPrivateLabel } from '@/testkit/privateLabelFixture';
import { AUTH_TOKEN_KIND_AUTHORITIES } from '@happier-dev/protocol/auth/authToken';

import { createExternalActionDaemonDispatcher } from '@/app/api/socket/externalActionDispatcher';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { verifyCurrentExternalActionPrincipal } from '@/app/auth/externalActionExecutionAuthorization';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { inTx } from '@/storage/inTx';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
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

it('admits a signed Session restart for its current writer on the committed installation only', async () => {
    const harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-session-restart-placement-', initAuth: true,
        env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    registerExternalActionRoutes(app);
    try {
        const [installer, alice, bob] = await Promise.all(Array.from({ length: 3 }, () =>
            db.account.create({ data: { encryptionMode: 'plain' } })));
        const createMachine = async (accountIds: readonly string[]) => {
            const keys = nacl.sign.keyPair();
            const installationId = crypto.randomUUID();
            const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: installer.id,
                metadata: encodePlainMachineStoredContent({ host: 'restart-test', platform: 'linux', happyCliVersion: 'test',
                    homeDir: '/home/restart-test', happyHomeDir: '/home/restart-test/.happier' }),
                dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                installationId, installationPublicKey: keys.publicKey, active: true, lastActiveAt: new Date(),
                operationProtocolCapabilitiesRevision: 1,
                operationProtocolCapabilities: { requesterExecutionIsolation: { protocolVersions: [1] } },
            } });
            for (const accountId of accountIds) expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
                actorAccountId: installer.id, machineId: machine.id, principal: { kind: 'account', accountId }, level: 'view',
            }))).toMatchObject({ kind: 'saved' });
            return { id: machine.id, installationId, privateKey: keys.secretKey };
        };
        const hosting = await createMachine([alice.id, bob.id]);
        const different = await createMachine([bob.id]);
        const session = await db.session.create({ data: { accountId: alice.id, tag: crypto.randomUUID(),
            encryptionMode: 'plain', metadata: '{}', active: true } });
        await db.accessKey.create({ data: { accountId: alice.id, sessionId: session.id,
            machineId: hosting.id, data: 'opaque-session-key' } });
        await db.session.update({ where: { id: session.id }, data: { runtimeMachineTarget: {
            homeId: await getOrCreateServerIdentityId(), accountId: alice.id, sessionId: session.id,
            machineId: hosting.id, installationId: hosting.installationId,
        } } });
        const grant = await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: session.id,
            createdByAccountId: alice.id, accountId: bob.id, accessLevel: 'edit', canApprovePermissions: false } });
        const token = await auth.createToken(bob.id, undefined,
            { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const actionId = SESSION_RUNTIME_REFRESH_ACTION_ID_V1;
        const issue = (machine: typeof hosting, bearer: string, requestId: string) =>
            app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
                headers: { authorization: `Bearer ${bearer}` }, payload: { v: 1, machineId: machine.id,
                    envelope: { v: 1, requestId, target: { kind: 'machine', machineId: machine.id },
                        input: { sessionId: session.id, machineId: machine.id, mode: 'force_current_cli' } },
                } });
        const verify = async (machine: typeof hosting, privateKey = machine.privateKey) => {
            const requestId = crypto.randomUUID();
            const issued = await issue(machine, token, requestId);
            expect(issued.statusCode, issued.body).toBe(200);
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(issued.json());
            expect(authorization.binding).toMatchObject({ accountId: bob.id, custodianAccountId: installer.id });
            const path = bindExternalActionExecutionAuthorizationVerifyHttpPathV1(actionId);
            const target = { kind: 'session' as const, sessionId: session.id };
            const body = { v: 1, admittedMachineRole: authorization.binding.admittedMachineRole };
            const headers = {
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                    authorizationToken: authorization.token, effectActionId: actionId, target, requestId,
                    installationId: machine.installationId, method: 'POST', path, body, privateKey,
                }),
            };
            return app.inject({ method: 'POST', url: path, headers, payload: body });
        };
        const accepted = await verify(hosting);
        expect(accepted.statusCode, accepted.body).toBe(200);
        const wrongSigner = await verify(hosting, different.privateKey);
        expect(wrongSigner.statusCode, wrongSigner.body).toBe(401);
        expect(wrongSigner.json()).toMatchObject({ authorizationRefusal: 'machine_signature' });
        const pat = await auth.createApiToken({ accountId: bob.id, tokenId: crypto.randomUUID(),
            label: plainPrivateLabel('Refresh regression') });
        const unattended = await issue(hosting, pat.token, crypto.randomUUID());
        expect(unattended.statusCode, unattended.body).toBe(409);
        expect(unattended.json()).toMatchObject({ failureCause: { errorCode: 'unsupported_operation' } });
        const wrongHost = await verify(different);
        expect(wrongHost.statusCode, wrongHost.body).toBe(401);
        expect(wrongHost.json()).toMatchObject({ authorizationRefusal: 'original_target' });

        await db.sessionGrant.update({ where: { principalKind: 'account', id: grant.id }, data: { accessLevel: 'view' } });
        const readOnly = await verify(hosting);
        expect(readOnly.statusCode, readOnly.body).toBe(401);
        expect(readOnly.json()).toMatchObject({ authorizationRefusal: 'original_target' });
    } finally {
        await app.close();
        await harness.close();
    }
}, 120_000);
