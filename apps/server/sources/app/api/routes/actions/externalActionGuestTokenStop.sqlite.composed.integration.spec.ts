import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { decodeBase64 } from 'privacy-kit';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_STOP_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createExternalActionDaemonDispatchResponse, EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1, ExternalActionDaemonDispatchRequestSchema,
    prepareExternalActionResponseEnvelopeV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { API_TOKEN_FULL_GRANT_V1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { StopSessionResult } from '@happier-dev/protocol/sessionStop';
import { auth } from '@/app/auth/auth';
import { createExternalActionDaemonDispatcher, type ExternalActionForwardRpcCall } from '@/app/api/socket/externalActionDispatcher';
import { createSocketRoomDiscoveryHarness } from '@/app/api/testkit/socketHarness';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { putSessionAccessGrantInTx } from '@/app/session/access/sessionAccessGrantService';
import { preparePlainAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { createAuthenticatedTestApp } from '../../testkit/sqliteFastify';
import { registerExternalActionRoutes } from './registerExternalActionRoutes';

const actionId = SESSION_STOP_ACTION_ID_V1;
let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'guest-token-stop-', initAuth: true, initEncrypt: true,
        env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
}, 120_000);
afterAll(async () => { await harness?.close(); });

/** A person's running Session on somebody else's computer and their own API key. The socket to that computer is the boundary. */
async function createRunningGuestSession(accessClass: 'full' | 'restricted' = 'full', stopped: StopSessionResult = { status: 'stopped' }) {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const guest = await db.account.create({ data: { encryptionMode: 'plain' } });
    const machineId = randomUUID();
    await db.machine.create({ data: { id: machineId, accountId: owner.id, accessClass, active: true, lastActiveAt: new Date(),
        installationId: randomUUID(), installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
        metadata: encodePlainMachineStoredContent({ host: 'shared', platform: 'linux', happyCliVersion: 'test',
            homeDir: '/home/shared', happyHomeDir: '/home/shared/.happier' }),
        dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
        operationProtocolCapabilitiesRevision: 1,
        operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] },
            requesterExecutionIsolation: { protocolVersions: [1] } } } });
    expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: owner.id, machineId,
        principal: { kind: 'account', accountId: guest.id }, level: 'view' }))).toMatchObject({ kind: 'saved' });
    const presence = createSessionPublisherPresence();
    // Every runner's socket is found, whoever asks: the Home itself must tell whose Session it is.
    const sockets: object[] = [];
    const run = async (accountId: string) => {
        const session = await db.session.create({ data: { accountId, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        await db.accessKey.create({ data: { accountId, sessionId: session.id, machineId, data: 'plain-fixture' } });
        const socket = { data: {} };
        expect(await presence.registerPublisher({ socket, binding: { accountId, machineId, sessionId: session.id },
            completeActivitySnapshot: { state: 'active', activeCount: 1 } })).toMatchObject({ status: 'registered' });
        sockets.push(socket);
        return session.id;
    };
    const sent: Array<Parameters<ExternalActionForwardRpcCall>[0]> = [];
    const forwardRpc: ExternalActionForwardRpcCall = async request => {
        sent.push(request);
        if (request.method === `${machineId}:${RPC_METHODS.STOP_SESSION}`) return { ok: true, result: stopped,
            ...(stopped.status === 'stopped' ? { transportAcknowledgement: { kind: 'session.stop' as const, status: 'stopped' as const } } : {}) };
        // What that computer answers to an Action that needs the person's sign-in: a key brings none.
        expect(request.method).toBe(`${machineId}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`);
        const packet = ExternalActionDaemonDispatchRequestSchema.parse(request.callParams);
        return { ok: true, result: createExternalActionDaemonDispatchResponse(prepareExternalActionResponseEnvelopeV1({ v: 1,
            actionId: packet.actionId, ...(packet.envelope.requestId ? { requestId: packet.envelope.requestId } : {}),
            execution: { ok: false, errorCode: 'requester_account_context_unavailable', error: 'requester_account_context_unavailable' } })) };
    };
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    registerExternalActionRoutes(app, { dispatch: createExternalActionDaemonDispatcher({ sessionPublisherPresence: presence, forwardRpc,
        io: createSocketRoomDiscoveryHarness(async () => sockets) }) });
    const createKey = async (grant: Partial<ApiTokenGrantV1> = {}) => (await auth.createApiToken({ accountId: guest.id, tokenId: randomUUID(),
        label: await preparePlainAccountApiTokenLabel(guest.id, 'Guest key'), grant: { ...API_TOKEN_FULL_GRANT_V1, ...grant } })).token;
    const stop = (bearer: string, sessionId: string) => app.inject({ method: 'POST', url: `/v1/actions/${actionId}`,
        headers: { authorization: `Bearer ${bearer}` },
        payload: { v: 1, requestId: randomUUID(), target: { kind: 'session', sessionId }, input: { sessionId } } });
    const isActive = async (id: string) => (await db.session.findUniqueOrThrow({ where: { id }, select: { active: true } })).active;
    return { app, owner, guest, machineId, sent, run, createKey, stop, isActive };
}

it.each(['full', 'restricted'] as const)("stops a person's own Session on a %s computer shared with them by their own API key", async accessClass => {
    const j = await createRunningGuestSession(accessClass);
    try {
        const sessionId = await j.run(j.guest.id);
        const key = await j.createKey();
        const answer = await j.stop(key, sessionId);
        expect(answer.json(), answer.body).toMatchObject({ execution: { ok: true, result: { sessionId, stopped: true } } });
        expect(await j.isActive(sessionId)).toBe(false);
        // The computer hears which Session its person stopped, and decides by its own record of who started it.
        expect(j.sent).toHaveLength(1);
        expect(j.sent[0]).toMatchObject({ callParams: { sessionId }, authorization: { kind: 'session.write', sessionId, authority: 'sessionOwner' },
            machineAdmission: { actorAccountId: j.guest.id, custodianAccountId: j.owner.id, machineId: j.machineId } });
        expect(j.sent[0]!.callParams).toEqual({ sessionId });
    } finally { await j.app.close(); }
});

it.each([
    { stopped: { status: 'not_found' }, outcome: { status: 'physical_stop_unconfirmed', reason: 'target_session_not_found' } },
    { stopped: { status: 'incomplete', reason: 'runner_exit_timeout' }, outcome: { status: 'physical_stop_unconfirmed', reason: 'runner_exit_timeout' } },
] as const)('says so when that computer answers $stopped.status', async ({ stopped, outcome }) => {
    const j = await createRunningGuestSession('full', stopped);
    try {
        const sessionId = await j.run(j.guest.id);
        expect((await j.stop(await j.createKey(), sessionId)).json()).toMatchObject({ execution: { ok: true,
            result: { sessionId, stopped: false, stopOutcome: outcome } } });
        expect(await j.isActive(sessionId)).toBe(true);
    } finally { await j.app.close(); }
});

it.each([
    { name: 'a key without this Action', grant: { actions: { families: [], ids: [SESSION_MESSAGE_SEND_ACTION_ID_V1] } }, code: 'credential_scope_denied' },
    { name: 'a key for another Session', grant: { targets: { sessions: [randomUUID()], machines: [] } }, code: 'credential_scope_denied' },
    { name: 'a key that must ask first', grant: { actionPolicy: { [actionId]: { approvalRequiredSurfaces: ['api'] } } }, code: 'approval_required' },
] as const)('sends nothing to the computer for $name', async ({ grant, code }) => {
    const j = await createRunningGuestSession();
    try {
        const sessionId = await j.run(j.guest.id);
        expect((await j.stop(await j.createKey(structuredClone(grant) as Partial<ApiTokenGrantV1>), sessionId)).body).toContain(code);
        expect(j.sent).toEqual([]);
        expect(await j.isActive(sessionId)).toBe(true);
    } finally { await j.app.close(); }
});

it.each([null, 'view', 'edit', 'admin'] as const)("can't stop the computer owner's Session (shared with this person: %s)", async accessLevel => {
    const j = await createRunningGuestSession();
    try {
        const sessionId = await j.run(j.owner.id);
        if (accessLevel) {
            await makeShareEligibleForTest(j.owner.id, j.guest.id);
            expect(await inTx(tx => putSessionAccessGrantInTx(tx, { actorAccountId: j.owner.id, sessionId,
                subject: { kind: 'account', accountId: j.guest.id }, grant: { accessLevel, canApprovePermissions: accessLevel !== 'view' },
                authentication: { env: process.env, authority: 'present_user', authenticationEvidence: [] } }))).toMatchObject({ ok: true });
        }
        expect((await j.stop(await j.createKey(), sessionId)).json()).toMatchObject({ execution: { ok: false } });
        expect(j.sent).toEqual([]);
        expect(await j.isActive(sessionId)).toBe(true);
    } finally { await j.app.close(); }
});
