import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1, SessionPendingEnqueueByMachineResponseV1Schema } from '@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1';
import { decodeBase64 } from 'privacy-kit';
import { db } from '@/storage/db';
import { auth } from '@/app/auth/auth';
import { getOrCreateServerIdentityId, initializeServerIdentityCache } from '@/app/serverIdentity/serverIdentity';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { machineUpdateHandler } from '@/app/api/socket/machineUpdateHandler';
import { sessionPendingRoutes } from './pendingRoutes';
import { registerSessionMessageRoutes } from './registerSessionMessageRoutes';

const CONTENT_PROTOCOL_HEADERS = { 'x-happier-account-stored-content-protocol': '4' } as const;

async function createBoundMachine(params: Readonly<{
    accountId: string;
    driveReach?: unknown;
}>) {
    const token = await auth.createToken(params.accountId, undefined, {
        signIn: 'new',
        kind: 'terminal',
        authority: 'account_automation',
    });
    const verified = await auth.verifyToken(token);
    if (!verified?.signIn?.id) throw new Error('Expected signed-in terminal token');
    const machineId = randomUUID();
    const machine = await db.machine.create({
        data: {
            id: machineId,
            accountId: params.accountId,
            signInId: verified.signIn.id,
            installationId: `inst-${machineId}`,
            installationMlDsa65PublicKey: randomBytes(32),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
            metadata: encodePlainMachineStoredContent({}),
            ...(params.driveReach !== undefined ? { driveReach: params.driveReach as never } : {}),
        },
    });
    return { machine, token };
}

async function createSessionOnMachine(params: Readonly<{
    accountId: string;
    machineId: string;
}>) {
    const homeId = await getOrCreateServerIdentityId();
    const sessionId = randomUUID();
    const session = await db.session.create({
        data: {
            id: sessionId,
            accountId: params.accountId,
            tag: randomUUID(),
            metadata: '{}',
            encryptionMode: 'plain',
            runtimeMachineTarget: {
                homeId,
                accountId: params.accountId,
                sessionId,
                machineId: params.machineId,
                installationId: `inst-${params.machineId}`,
            },
        },
    });
    await db.accessKey.create({
        data: {
            accountId: params.accountId,
            machineId: params.machineId,
            sessionId: session.id,
            data: 'access-key-fixture',
        },
    });
    return session;
}

describe('Session input & Pending queue Machine drive reach (SQLite integration)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-session-input-drive-reach-',
            initAuth: true,
            initEncrypt: false,
            initFiles: false,
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' },
        });
        await initializeServerIdentityCache();
    }, 180_000);

    afterAll(async () => {
        await harness?.close();
    });

    it('refuses CLI sign-in bound to m1 (own_machine) from enqueuing Pending input into a Session on m2, while admitting same-Machine and unbound app sign-in', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const { machine: m1, token: m1CliToken } = await createBoundMachine({
            accountId: owner.id,
            driveReach: { kind: 'own_machine' },
        });
        const { machine: m2 } = await createBoundMachine({ accountId: owner.id });
        const appToken = await auth.createToken(owner.id, undefined, {
            signIn: 'new',
            kind: 'account',
            authority: 'present_user',
        });
        const sessionOnM1 = await createSessionOnMachine({ accountId: owner.id, machineId: m1.id });
        const sessionOnM2 = await createSessionOnMachine({ accountId: owner.id, machineId: m2.id });

        await withAuthenticatedTestApp(
            app => {
                sessionPendingRoutes(app);
                registerSessionMessageRoutes(app);
            },
            async app => {
                // (a) m1 (own_machine) CLI -> m2 Pending enqueue MUST be refused 403 machine_reach_denied.
                const refusedPending = await app.inject({
                    method: 'POST',
                    url: `/v2/sessions/${sessionOnM2.id}/pending`,
                    headers: { authorization: `Bearer ${m1CliToken}`, ...CONTENT_PROTOCOL_HEADERS },
                    payload: {
                        localId: randomUUID(),
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'blocked cross-machine cli' } } },
                        messageRole: 'user',
                    },
                });
                expect(refusedPending.statusCode, refusedPending.body).toBe(403);
                expect(refusedPending.json()).toEqual({
                    error: 'machine_reach_denied',
                    details: { rule: { kind: 'own_machine' } },
                });
                expect(await db.sessionPendingMessage.count({ where: { sessionId: sessionOnM2.id } })).toBe(0);

                // (c1) m1 (own_machine) CLI -> m1 (same Machine) Pending enqueue MUST succeed.
                const sameMachinePending = await app.inject({
                    method: 'POST',
                    url: `/v2/sessions/${sessionOnM1.id}/pending`,
                    headers: { authorization: `Bearer ${m1CliToken}`, ...CONTENT_PROTOCOL_HEADERS },
                    payload: {
                        localId: randomUUID(),
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'same machine ok' } } },
                        messageRole: 'user',
                    },
                });
                expect(sameMachinePending.statusCode, sameMachinePending.body).toBe(200);

                // (c2) Unbound app sign-in -> m2 Pending enqueue MUST succeed.
                const appPending = await app.inject({
                    method: 'POST',
                    url: `/v2/sessions/${sessionOnM2.id}/pending`,
                    headers: { authorization: `Bearer ${appToken}`, ...CONTENT_PROTOCOL_HEADERS },
                    payload: {
                        localId: randomUUID(),
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'unbound app ok' } } },
                        messageRole: 'user',
                    },
                });
                expect(appPending.statusCode, appPending.body).toBe(200);

                // (c3) m1 set to `any` reach -> m2 Pending enqueue MUST succeed.
                await db.machine.update({ where: { id: m1.id }, data: { driveReach: { kind: 'any' } as never } });
                const anyReachPending = await app.inject({
                    method: 'POST',
                    url: `/v2/sessions/${sessionOnM2.id}/pending`,
                    headers: { authorization: `Bearer ${m1CliToken}`, ...CONTENT_PROTOCOL_HEADERS },
                    payload: {
                        localId: randomUUID(),
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'any reach ok' } } },
                        messageRole: 'user',
                    },
                });
                expect(anyReachPending.statusCode, anyReachPending.body).toBe(200);
                await db.machine.update({ where: { id: m1.id }, data: { accessClass: 'restricted' } });
                const pending = () => app.inject({
                    method: 'POST', url: `/v2/sessions/${sessionOnM2.id}/pending`,
                    headers: { authorization: `Bearer ${m1CliToken}`, ...CONTENT_PROTOCOL_HEADERS },
                    payload: { localId: randomUUID(), messageRole: 'user',
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'class-capped input' } } } },
                });
                const restrictedOriginPending = await pending();
                expect(restrictedOriginPending.statusCode).toBe(403);
                expect(restrictedOriginPending.json()).toMatchObject({ error: 'machine_reach_denied' });
                await db.machine.update({ where: { id: m2.id }, data: { accessClass: 'restricted' } });
                expect((await pending()).statusCode).toBe(200);
            },
            { authentication: 'real' },
        );
    });

    it('lets a terminal sign-in on an unregistered computer message and steer its person\'s Sessions until a limit exists', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const { machine } = await createBoundMachine({ accountId: owner.id });
        const { machine: other } = await createBoundMachine({ accountId: owner.id });
        const session = await createSessionOnMachine({ accountId: owner.id, machineId: machine.id });
        const token = await auth.createToken(owner.id, undefined, {
            signIn: 'new', kind: 'terminal', authority: 'account_automation',
        });
        await withAuthenticatedTestApp(
            app => {
                sessionPendingRoutes(app);
                registerSessionMessageRoutes(app);
            },
            async app => {
                const post = (path: 'messages' | 'pending', body: Record<string, unknown> = {}) => app.inject({
                    method: 'POST', url: `/v2/sessions/${session.id}/${path}`,
                    headers: { authorization: `Bearer ${token}`, ...CONTENT_PROTOCOL_HEADERS },
                    payload: { localId: randomUUID(), messageRole: 'user',
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'from a new computer' } } }, ...body },
                });
                const sendAll = async () => [
                    await post('messages'), await post('pending'),
                    await post('pending', { requestedAction: { v: 1, kind: 'steer_now' } }),
                ];
                for (const response of await sendAll()) expect(response.statusCode, response.body).toBe(200);

                const refusal = { error: 'machine_reach_denied',
                    details: { rule: { kind: 'machines', machineIds: [] }, unregisteredComputer: true } };
                const setAccountRule = (machineDriveReach: unknown) => db.account.update({
                    where: { id: owner.id }, data: { machineDriveReach: machineDriveReach as never } });
                // One Restricted computer may be the one this sign-in is on, whichever computer it reaches for.
                await db.machine.update({ where: { id: other.id }, data: { accessClass: 'restricted' } });
                for (const response of await sendAll()) {
                    expect(response.statusCode, response.body).toBe(403);
                    expect(response.json()).toEqual(refusal);
                }
                await db.machine.update({ where: { id: other.id }, data: { accessClass: 'full',
                    driveReach: { kind: 'own_machine' } as never } });
                expect((await post('messages')).json()).toEqual(refusal);
                await db.machine.update({ where: { id: other.id }, data: { driveReach: { kind: 'any' } as never } });
                await setAccountRule({ kind: 'own_machine' });
                expect((await post('messages')).json()).toEqual(refusal);
                // Choosing Any machine in the App limits nobody.
                await setAccountRule({ kind: 'any' });
                for (const response of await sendAll()) expect(response.statusCode, response.body).toBe(200);

                await db.accountSignIn.deleteMany({ where: { id: (await auth.verifyToken(token))!.signIn!.id } });
                for (const response of await sendAll()) expect(response.statusCode, response.body).toBe(401);
            },
            { authentication: 'real' },
        );
    });

    it('refuses Agent signed external-action execution (sessionActionOrigin on m1 own_machine) from Pending enqueue & Message send into m2, while admitting same-Machine and unbound-app signed execution', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const { machine: m1 } = await createBoundMachine({
            accountId: owner.id,
            driveReach: { kind: 'own_machine' },
        });
        const { machine: m2 } = await createBoundMachine({ accountId: owner.id });
        const sessionOnM1 = await createSessionOnMachine({ accountId: owner.id, machineId: m1.id });
        const sessionOnM2 = await createSessionOnMachine({ accountId: owner.id, machineId: m2.id });

        await withAuthenticatedTestApp(
            app => {
                app.addHook('preHandler', async request => {
                    const mode = request.headers['x-test-external-action-mode'];
                    if (mode === 'agent-m1') {
                        request.externalActionExecutionAuthorized = true;
                        request.externalActionInputConstraints = { models: null, permissionModes: null };
                        request.externalActionExecutionAuthorizationBinding = {
                            sessionActionOrigin: { caller: { sessionId: sessionOnM1.id } },
                            sessionActionSource: { machineId: m1.id, installationId: `inst-${m1.id}` },
                        } as never;
                    } else if (mode === 'unbound-app') {
                        request.externalActionExecutionAuthorized = true;
                        request.externalActionInputConstraints = { models: null, permissionModes: null };
                        request.externalActionExecutionAuthorizationBinding = {
                            machineId: m1.id,
                        } as never;
                    }
                });
                sessionPendingRoutes(app);
                registerSessionMessageRoutes(app);
            },
            async app => {
                const agentHeaders = {
                    'x-test-user-id': owner.id,
                    'x-test-auth-token-kind': 'account',
                    'x-test-external-action-mode': 'agent-m1',
                    ...CONTENT_PROTOCOL_HEADERS,
                };

                // (b1) Agent on m1 (own_machine) -> m2 Pending enqueue MUST be refused 403 machine_reach_denied.
                const refusedAgentPending = await app.inject({
                    method: 'POST',
                    url: `/v2/sessions/${sessionOnM2.id}/pending`,
                    headers: agentHeaders,
                    payload: {
                        localId: randomUUID(),
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'agent pending blocked' } } },
                        messageRole: 'user',
                    },
                });
                expect(refusedAgentPending.statusCode, refusedAgentPending.body).toBe(403);
                expect(refusedAgentPending.json()).toEqual({
                    error: 'machine_reach_denied',
                    details: { rule: { kind: 'own_machine' } },
                });
                expect(await db.sessionPendingMessage.count({ where: { sessionId: sessionOnM2.id } })).toBe(0);

                // (b2) Agent on m1 (own_machine) -> m2 Message send MUST be refused 403 machine_reach_denied.
                const refusedAgentMessage = await app.inject({
                    method: 'POST',
                    url: `/v2/sessions/${sessionOnM2.id}/messages`,
                    headers: agentHeaders,
                    payload: {
                        localId: randomUUID(),
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'agent message blocked' } } },
                        messageRole: 'user',
                    },
                });
                expect(refusedAgentMessage.statusCode, refusedAgentMessage.body).toBe(403);
                expect(refusedAgentMessage.json()).toEqual({
                    error: 'machine_reach_denied',
                    details: { rule: { kind: 'own_machine' } },
                });
                expect(await db.sessionMessage.count({ where: { sessionId: sessionOnM2.id } })).toBe(0);

                // (c4) Agent on m1 (own_machine) -> m1 (same Machine) Pending enqueue & Message send MUST succeed.
                const sameMachineAgentPending = await app.inject({
                    method: 'POST',
                    url: `/v2/sessions/${sessionOnM1.id}/pending`,
                    headers: agentHeaders,
                    payload: {
                        localId: randomUUID(),
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'agent same machine pending ok' } } },
                        messageRole: 'user',
                    },
                });
                expect(sameMachineAgentPending.statusCode, sameMachineAgentPending.body).toBe(200);

                const sameMachineAgentMessage = await app.inject({
                    method: 'POST',
                    url: `/v2/sessions/${sessionOnM1.id}/messages`,
                    headers: agentHeaders,
                    payload: {
                        localId: randomUUID(),
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'agent same machine msg ok' } } },
                        messageRole: 'user',
                    },
                });
                expect(sameMachineAgentMessage.statusCode, sameMachineAgentMessage.body).toBe(200);

                // (c5) Signed external action without sessionActionOrigin (unbound app root) -> m2 MUST succeed.
                const unboundAppActionHeaders = {
                    'x-test-user-id': owner.id,
                    'x-test-auth-token-kind': 'account',
                    'x-test-external-action-mode': 'unbound-app',
                    ...CONTENT_PROTOCOL_HEADERS,
                };
                const unboundAppActionPending = await app.inject({
                    method: 'POST',
                    url: `/v2/sessions/${sessionOnM2.id}/pending`,
                    headers: unboundAppActionHeaders,
                    payload: {
                        localId: randomUUID(),
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'unbound app action ok' } } },
                        messageRole: 'user',
                    },
                });
                expect(unboundAppActionPending.statusCode, unboundAppActionPending.body).toBe(200);
            },
            { authentication: 'fixture' },
        );
    });

    it('refuses Machine socket pending enqueue from m1 (own_machine) into a Session on m2', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const { machine: m1 } = await createBoundMachine({
            accountId: owner.id,
            driveReach: { kind: 'own_machine' },
        });
        const { machine: m2 } = await createBoundMachine({ accountId: owner.id });
        const sessionOnM2 = await createSessionOnMachine({ accountId: owner.id, machineId: m2.id });

        const handlers = new Map<string, (...args: unknown[]) => unknown>();
        const fakeSocket = {
            id: 'sock-m1',
            connected: true,
            data: {
                clientType: 'machine-scoped',
                machineId: m1.id,
                authMachineId: m1.id,
                authTokenKind: 'terminal',
                authAuthority: 'account_automation',
            },
            handshake: { auth: { machineId: m1.id } },
            nsp: { server: { to: () => ({ emit: () => {} }) } },
            on: (event: string, handler: (...args: unknown[]) => unknown) => {
                handlers.set(event, handler);
            },
        };
        machineUpdateHandler(owner.id, fakeSocket as never, {
            operationSocketBatchLimits: { ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 } } });

        const enqueueHandler = handlers.get(SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1);
        expect(enqueueHandler).toBeTypeOf('function');

        let ack: unknown;
        await enqueueHandler!(
            {
                v: 1,
                sessionId: sessionOnM2.id,
                targetMachineId: m2.id,
                localId: randomUUID(),
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'blocked machine socket' } } },
                requestedAction: { v: 1, kind: 'enqueue' },
            },
            (response: unknown) => { ack = response; },
        );
        const parsed = SessionPendingEnqueueByMachineResponseV1Schema.parse(ack);
        expect(parsed.result).toMatchObject({
            status: 'rejected',
            code: 'session_input_unauthorized',
            failureCause: {
                phase: 'session.input.machine_drive_reach',
                errorCode: 'machine_reach_denied',
                httpStatus: 403,
            },
            // The reach owner's typed rule reaches the sender unchanged (#1060 QA9 4b).
            details: { rule: { kind: 'own_machine' } },
        });
        expect(await db.sessionPendingMessage.count({ where: { sessionId: sessionOnM2.id } })).toBe(0);
    });

    it('refuses CLI sign-in bound to m1 (own_machine) from enqueuing template-onboarding into a Session on m2, while admitting same-Machine template-onboarding', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const { machine: m1, token: m1CliToken } = await createBoundMachine({
            accountId: owner.id,
            driveReach: { kind: 'own_machine' },
        });
        const { machine: m2 } = await createBoundMachine({ accountId: owner.id });
        const sessionOnM1 = await createSessionOnMachine({ accountId: owner.id, machineId: m1.id });
        const sessionOnM2 = await createSessionOnMachine({ accountId: owner.id, machineId: m2.id });

        await withAuthenticatedTestApp(
            app => {
                sessionPendingRoutes(app);
            },
            async app => {
                // H1: m1 (own_machine) CLI -> m2 template-onboarding MUST be refused 403 machine_reach_denied.
                const refusedOnboarding = await app.inject({
                    method: 'POST',
                    url: `/v2/sessions/${sessionOnM2.id}/pending/template-onboarding`,
                    headers: { authorization: `Bearer ${m1CliToken}`, ...CONTENT_PROTOCOL_HEADERS },
                    payload: {
                        request: {
                            v: 1,
                            sessionId: sessionOnM2.id,
                            targetMachineId: m2.id,
                            localId: randomUUID(),
                            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'blocked cross-machine onboarding' } } },
                            requestedAction: { v: 1, kind: 'enqueue' },
                        },
                    },
                });
                expect(refusedOnboarding.statusCode, refusedOnboarding.body).toBe(403);
                expect(refusedOnboarding.json()).toEqual({
                    error: 'machine_reach_denied',
                    details: { rule: { kind: 'own_machine' } },
                });
                expect(await db.sessionPendingMessage.count({ where: { sessionId: sessionOnM2.id } })).toBe(0);

                // Same-Machine template-onboarding (m1 -> m1) MUST succeed.
                const sameMachineOnboarding = await app.inject({
                    method: 'POST',
                    url: `/v2/sessions/${sessionOnM1.id}/pending/template-onboarding`,
                    headers: { authorization: `Bearer ${m1CliToken}`, ...CONTENT_PROTOCOL_HEADERS },
                    payload: {
                        request: {
                            v: 1,
                            sessionId: sessionOnM1.id,
                            targetMachineId: m1.id,
                            localId: randomUUID(),
                            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'same machine onboarding ok' } } },
                            requestedAction: { v: 1, kind: 'enqueue' },
                        },
                    },
                });
                expect(sameMachineOnboarding.statusCode, sameMachineOnboarding.body).toBe(200);
            },
            { authentication: 'real' },
        );
    });

    it('refuses CLI sign-in bound to m1 (own_machine) on a cold Session (runtimeMachineTarget null) even with spoofed external_handoff targetMachineId', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const { machine: m1, token: m1CliToken } = await createBoundMachine({
            accountId: owner.id,
            driveReach: { kind: 'own_machine' },
        });
        const coldSession = await db.session.create({
            data: {
                id: randomUUID(),
                accountId: owner.id,
                tag: randomUUID(),
                metadata: '{}',
                encryptionMode: 'plain',
            },
        });

        await withAuthenticatedTestApp(
            app => {
                sessionPendingRoutes(app);
            },
            async app => {
                // M1: cold Session + external_handoff + spoofed targetMachineId: m1 MUST fail closed 403 machine_reach_denied.
                const spoofedHandoff = await app.inject({
                    method: 'POST',
                    url: `/v2/sessions/${coldSession.id}/pending`,
                    headers: { authorization: `Bearer ${m1CliToken}`, ...CONTENT_PROTOCOL_HEADERS },
                    payload: {
                        localId: randomUUID(),
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'spoofed external handoff' } } },
                        messageRole: 'user',
                        deliveryMode: 'external_handoff',
                        targetMachineId: m1.id,
                    },
                });
                expect(spoofedHandoff.statusCode, spoofedHandoff.body).toBe(403);
                expect(spoofedHandoff.json()).toEqual({
                    error: 'machine_reach_denied',
                    details: { rule: { kind: 'own_machine' } },
                });
                expect(await db.sessionPendingMessage.count({ where: { sessionId: coldSession.id } })).toBe(0);

                // M1: cold Session with no target MUST fail closed 403 machine_reach_denied.
                const coldNoTarget = await app.inject({
                    method: 'POST',
                    url: `/v2/sessions/${coldSession.id}/pending`,
                    headers: { authorization: `Bearer ${m1CliToken}`, ...CONTENT_PROTOCOL_HEADERS },
                    payload: {
                        localId: randomUUID(),
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'cold session no target' } } },
                        messageRole: 'user',
                    },
                });
                expect(coldNoTarget.statusCode, coldNoTarget.body).toBe(403);
                expect(coldNoTarget.json()).toEqual({
                    error: 'machine_reach_denied',
                    details: { rule: { kind: 'own_machine' } },
                });
                expect(await db.sessionPendingMessage.count({ where: { sessionId: coldSession.id } })).toBe(0);
            },
            { authentication: 'real' },
        );
    });
});
