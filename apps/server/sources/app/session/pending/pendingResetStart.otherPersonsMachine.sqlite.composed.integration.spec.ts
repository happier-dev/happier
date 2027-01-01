import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Socket } from 'socket.io';
import tweetnacl from 'tweetnacl';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { sealProviderAccountUsageSnapshot } from '@happier-dev/protocol/connect/accountUsage';
import { admitAccountWritePolicy, deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { createSessionOwnerMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { SESSION_PENDING_RESET_START_RELEASE_EVENT_V1, SESSION_PENDING_TIMED_RESET_STARTS_READ_EVENT_V1, TimedPendingResetStartsReadResponseV1Schema } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { deriveRestrictedSpawnSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import {
  EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
  encodeExternalActionResolvedTargetV1,
} from '@happier-dev/protocol/actions';

import { createSessionMachineAccessKeyInTx } from '@/app/accessKeys/sessionMachineAccessKeyMutations';
import { accountRoutes } from '@/app/api/routes/account/accountRoutes';
import { createUsageSnapshot } from '@/app/api/routes/connect/providerAccountUsageTestkit';
import { registerQualifiedConnectedAccountCredentialRoutesV4 } from '@/app/api/routes/connect/qualifiedConnectedAccounts/registerQualifiedConnectedAccountCredentialRoutesV4';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { sessionPendingRoutes } from '@/app/api/routes/session/pendingRoutes';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { registerSessionCreateOrLoadRoute } from '@/app/api/routes/session/registerSessionCreateOrLoadRoute';
import { registerSessionListingRoutes } from '@/app/api/routes/session/registerSessionListingRoutes';
import { VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY } from '@/app/api/socket/machineSocketInstallationProof';
import { machineUpdateHandler } from '@/app/api/socket/machineUpdateHandler';
import { createFakeSocket, getSocketHandler } from '@/app/api/testkit/socketHarness';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';
import { auth } from '@/app/auth/auth';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { runWithServerHttpBaseUrl } from '../../../../../cli/src/api/client/serverHttpBaseUrl';
import { updatePendingQueueV2RequestedAction } from '../../../../../cli/src/api/session/pendingQueueV2Transport';
import { encodeBase64, encrypt } from '../../../../../cli/src/api/encryption';
import { createPendingResetStartRecoveryPorts } from '../../../../../cli/src/daemon/connectedServices/usageLimitRecovery/createPendingResetStartRecoveryPorts';
import { UsageLimitRecoveryScheduler } from '../../../../../cli/src/daemon/connectedServices/usageLimitRecovery/UsageLimitRecoveryScheduler';
import { createCliActionDeps } from '../../../../../cli/src/session/actions/createCliActionDeps';
import { enqueuePendingMessage, materializeNextPendingMessage, resolveAcceptedPendingDelivery, updatePendingRequestedAction } from './pendingMessageService';

describe("Send at reset in a Session on another person's computer", () => {
    let harness: LightSqliteHarness;
    let app: ReturnType<typeof createAuthenticatedTestApp>;
    let origin: string;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-reset-other-machine-', initAuth: true, initEncrypt: true,
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_CONNECTED_SERVICES__ENABLED: '1',
                HAPPIER_FEATURE_CONNECTED_SERVICES_QUOTAS__ENABLED: '1' } });
        app = createAuthenticatedTestApp({ authentication: 'real' });
        for (const register of [featuresRoutes, accountRoutes, registerQualifiedConnectedAccountCredentialRoutesV4, machinesRoutes,
            sessionPendingRoutes, registerSessionListingRoutes, registerSessionCreateOrLoadRoute]) register(app);
        registerExternalActionRoutes(app, { dispatch: async () => { throw new Error('No start is carried out by the Home'); } });
        origin = await app.listen({ host: '127.0.0.1', port: 0 });
    }, 300_000);
    afterEach(() => { vi.restoreAllMocks(); });
    afterAll(async () => { try { await app?.close(); } finally { await harness?.close(); } });

    async function createMachine(accountId: string, more: Readonly<{ installationMlDsa65PublicKey?: Uint8Array<ArrayBuffer>; signInId?: string }> = {}) {
        return db.machine.create({ data: { id: randomUUID(), accountId, installationId: randomUUID(), active: true, lastActiveAt: new Date(), ...more,
            metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] }, requesterExecutionIsolation: { protocolVersions: [1] },
                sessionInputAdmission: { protocolVersions: [1, 2] }, sessionPendingResetStart: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1 } });
    }
    type Machine = Awaited<ReturnType<typeof createMachine>>;

    async function send(token: string, path: string, body: unknown, headers: Record<string, string> = { authorization: `Bearer ${token}` }) {
        const response = await fetch(origin + path, { method: 'POST', body: JSON.stringify(body),
            headers: { ...currentAccountStoredContentCompatibilityHeaders, ...headers, 'content-type': 'application/json' } });
        const text = await response.text();
        expect(response.status, text).toBe(200);
        return JSON.parse(text);
    }

    /** The person's Agent asks for a Session there. Their sign-in stays on their own computer; the friend's gets one signed start. */
    async function startByAgent(guestId: string, friendId: string, machine: Machine, privateKey: Uint8Array) {
        const bearer = await auth.createToken(guestId, undefined, { kind: 'terminal', authority: 'account_automation', signIn: 'new' });
        const { id: signInId } = await db.accountSignIn.findFirstOrThrow({ where: { accountId: guestId }, orderBy: { createdAt: 'desc' } });
        await createMachine(guestId, { signInId, installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey) });
        const actionId = SESSION_SPAWN_NEW_ACTION_ID_V1;
        const answer = await send(bearer, `/v1/actions/${actionId}/execution-authorization`, { v: 1, machineId: machine.id, startsWithoutSignIn: true, envelope: {
            v: 1, requestId: randomUUID(), target: { kind: 'machine', machineId: machine.id }, input: { directory: { kind: 'path', path: '/workspace' },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } } } });
        const signed = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: answer.token, binding: answer.binding });
        expect(signed.binding).toMatchObject({ accountId: guestId, custodianAccountId: friendId, restrictedTarget: true });
        expect(signed.requesterAccountContext).toBeUndefined();
        const ownerMetadata = createSessionOwnerMetadataV1({ metadata: { machineId: machine.id } });
        if (!ownerMetadata.ok) throw new Error(ownerMetadata.error);
        const body = { tag: deriveRestrictedSpawnSessionCreationTagV1(signed.binding), metadataLayoutVersion: 1, sharedMetadata: { ciphertext: JSON.stringify({ v: 1 }) },
            ownerMetadata: { t: 'plain', v: ownerMetadata.ownerMetadata }, dataEncryptionKey: null, encryptionMode: 'plain' };
        const born = await send('', '/v1/sessions', body, { [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: signed.token,
            [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId, [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(signed.binding.target),
            [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: signed.token, effectActionId: actionId,
                target: signed.binding.target, installationId: machine.installationId!, requestId: signed.binding.requestId, method: 'POST', path: '/v1/sessions', body, privateKey }) });
        return db.session.findUniqueOrThrow({ where: { id: born.session.id as string } });
    }

    /** A person who may use a friend's computer, their Session there and one usage window that is used up. */
    async function createHold(mode: 'e2ee' | 'plain', resetAtMs: number, existingInput = true) {
        const encryption = { type: 'legacy' as const, secret: new Uint8Array(randomBytes(32)) };
        const guest = await db.account.create({ data: mode === 'plain' ? { publicKey: randomUUID(), encryptionMode: 'plain' } : { encryptionMode: 'e2ee',
            ...createSignedAccountContentBinding(tweetnacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(encryption.secret)).publicKey) } });
        const friend = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const guestToken = await createAccountTokenForTests(guest.id, { kind: 'account', authority: 'present_user' });
        const friendToken = await createAccountTokenForTests(friend.id, { kind: 'account', authority: 'present_user' });
        const keys = installationKeyPairFixture();
        const machine = await createMachine(friend.id, { installationMlDsa65PublicKey: new Uint8Array(keys.publicKey) });
        await db.machineGrant.create({ data: { principalKind: 'account', machineId: machine.id, accountId: guest.id, accessLevel: 'view', createdByAccountId: friend.id } });
        const writePolicy = admitAccountWritePolicy({ mode, accountScopedWriteV2At: null });
        const createSealedSession = async () => {
            const ownerMetadata = createSessionOwnerMetadataV1({ metadata: { machineId: machine.id } });
            if (!ownerMetadata.ok) throw new Error(ownerMetadata.error);
            return db.session.create({ data: { accountId: guest.id, tag: randomUUID(), encryptionMode: 'e2ee', active: false,
                metadata: encodeBase64(encrypt(encryption.secret, 'legacy', { v: 1 })), metadataLayoutVersion: 1, ownerMetadata: JSON.stringify(sealSessionOwnerMetadataEnvelopeV1({
                    material: encryption, writePolicy, randomBytes, ownerMetadata: ownerMetadata.ownerMetadata })) } });
        };
        const session = mode === 'plain' ? await startByAgent(guest.id, friend.id, machine, keys.secretKey) : await createSealedSession();
        expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: guest.id, sessionId: session.id, machineId: machine.id, data: 'key' }))).toMatchObject({ ok: true });

        const reading = createUsageSnapshot({ fetchedAt: Date.now() - 1_000 });
        const snapshot = { ...reading, meters: reading.meters.map(meter => ({ ...meter, resetsAt: resetAtMs, windowDurationMs: 18_000_000 })) };
        const source = { bindingKind: 'account' as const, ref: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'work' } };
        const { credentialRevision, configurationRevision } = await send(guestToken, '/v4/connect/qualified/credential', { ref: source.ref, authenticationModeId: 'oauth',
            expectedCredentialRevision: null, content: mode === 'plain' ? { t: 'plain', v: { accessToken: 'synthetic' } } : { t: 'encrypted', c: 'opaque' },
            metadata: { scopes: [], providerIdentity: { accountId: snapshot.recordKey.accountSubjectId } } });
        await send(guestToken, '/v4/connect/qualified/provider-account-usage', { source, expectedCredentialRevision: credentialRevision,
            expectedConfigurationRevision: configurationRevision ?? null, recordId: snapshot.recordId, recordKey: snapshot.recordKey,
            status: 'ok', fetchedAt: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs,
            ...(mode === 'plain' ? { payloadMode: 'plain_json_v1', snapshot } : { payloadMode: 'sealed_account_scoped_v1',
                sealedPayload: sealProviderAccountUsageSnapshot({ writePolicy, snapshot, material: encryption, randomBytes }) }) });
        const witness = await db.providerAccountUsageHistory.findFirstOrThrow({ where: { accountId: guest.id } });
        const reset = { source, recordId: snapshot.recordId, meterId: snapshot.meters[0]!.meterId,
            witness: { id: witness.id, observedAtMs: witness.observedAt.getTime() } };
        const localId = randomUUID();
        const content = mode === 'plain' ? { t: 'plain' as const, v: { role: 'user', content: { type: 'text', text: 'go on' } } } : { t: 'encrypted' as const, c: 'opaque' };
        const authentication = createPresentUserSessionAccessAuthentication();
        if (existingInput) {
            expect(await enqueuePendingMessage({ actorUserId: guest.id, authentication, sessionId: session.id,
                localId, messageRole: 'user', targetMachineId: machine.id, requestedAction: { v: 1, kind: 'enqueue' }, content })).toMatchObject({ ok: true });
        }
        const press = () => runWithServerHttpBaseUrl(origin, () => createCliActionDeps({ token: guestToken,
            credentials: { token: guestToken, encryption: mode === 'plain' ? null : encryption },
            sessionId: session.id, mode: 'plain', ctx: null }).sessionPendingResetStartSet!({ sessionId: session.id, localId, reset,
            context: { surface: 'cli', authority: 'present_user' } }));
        const cancel = () => runWithServerHttpBaseUrl(origin, () => createCliActionDeps({ token: guestToken,
            credentials: { token: guestToken, encryption: mode === 'plain' ? null : encryption },
            sessionId: session.id, mode: 'plain', ctx: null }).sessionPendingResetStartCancel!({ sessionId: session.id, localId,
            context: { surface: 'cli', authority: 'present_user' } }));

        /** The friend's computer with its own sign-in only; what it asks and answers goes over its own socket. */
        const errors: unknown[] = [];
        const released: string[] = [];
        const startComputer = (installationId = machine.installationId!, machineId = machine.id) => {
            const socket = Object.assign(createFakeSocket({ data: { clientType: 'machine-scoped', machineId, authAuthority: 'present_user',
                [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: installationId } }), { handshake: { auth: { token: friendToken } } });
            machineUpdateHandler(friend.id, socket as unknown as Socket, { operationSocketBatchLimits: { ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 } } });
            const call = async (event: string, payload: unknown) => {
                let answer: unknown;
                await getSocketHandler(socket, event)(payload, (value: unknown) => { answer = value; });
                return answer;
            };
            const readTimed = async (sessionId?: string) => TimedPendingResetStartsReadResponseV1Schema.parse(
                await call(SESSION_PENDING_TIMED_RESET_STARTS_READ_EVENT_V1, { v: 1, ...(sessionId ? { sessionId } : {}) }));
            const scheduler = new UsageLimitRecoveryScheduler({ nowMs: () => Date.now(), pendingResetStarts: createPendingResetStartRecoveryPorts({
                credentials: { token: friendToken, encryption: null }, machineId, isCurrent: () => true, onError: error => { errors.push(error); },
                readTimed: async sessionId => { const read = await readTimed(sessionId); if (!read.ok) throw new Error(read.reason); return read.starts; },
                release: async request => {
                    const answer = await call(SESSION_PENDING_RESET_START_RELEASE_EVENT_V1, { v: 1, ...request });
                    released.push(JSON.stringify(answer));
                } }) });
            return { scheduler, readTimed, call };
        };
        return { guest, friend, machine, session, reset, localId, content, authentication, guestToken, keys, press, cancel, startComputer, errors, released,
            hold: { sessionId: session.id, localId, resetAtMs }, readRow: () => db.sessionPendingMessage.findUnique({
                where: { sessionId_localId: { sessionId: session.id, localId } }, select: { status: true, requestedAction: true } }) };
    }

    const done = JSON.stringify({ v: 1, ok: true, didUpdate: true });

    it.each([
        { timing: true, automated: false },
        { timing: false, automated: true },
        { timing: true, automated: true },
    ])('queues one new hold from the signed CLI POST (timing=$timing, automated=$automated)', async ({ timing, automated }) => {
        const now = Date.now();
        const fixture = await createHold('plain', now + 60_000, false);
        const { session, localId, content, machine, guestToken, keys, readRow } = fixture;
        const reset = { ...fixture.reset, resetAtMs: fixture.hold.resetAtMs };
        const actionId = 'session.pending.resetStart.set';
        const target = { kind: 'machine' as const, machineId: machine.id };
        const requestId = randomUUID();
        const initialInput = { content, targetMachineId: machine.id,
            ...(timing ? { usageTimingV1: { v: 1 as const, minMs: now, maxMs: now } } : {}) };
        const issued = await send(guestToken, `/v1/actions/${actionId}/execution-authorization`, {
            v: 1, machineId: machine.id, envelope: { v: 1, requestId, target, input: { sessionId: session.id, localId, reset, initialInput } },
        });
        const signed = ExternalActionExecutionAuthorizationV1Schema.parse(issued);
        const requestedAction = { v: 1 as const, kind: 'reset_start' as const, reset };
        const post = () => runWithServerHttpBaseUrl(origin, () => updatePendingQueueV2RequestedAction({
            token: '', sessionId: session.id, localId, requestedAction, initialInput,
            executionAuthority: automated ? 'account_automation' : 'present_user',
            resolveAuthorizationHeaders: ({ method, path, body }) => ({
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: signed.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                    authorizationToken: signed.token, effectActionId: actionId, target, installationId: machine.installationId!,
                    requestId, method, path, body, privateKey: keys.secretKey,
                }),
            }),
        }));
        await expect(post()).resolves.toMatchObject({ didUpdate: true });
        expect(await readRow()).toMatchObject({ status: 'queued', requestedAction: { kind: 'reset_start' } });
        expect(await db.sessionPendingMessage.count({ where: { sessionId: session.id } })).toBe(1);
    });

    it.each([
        { whose: "an encrypted person's", mode: 'e2ee' },
        { whose: "a person's, started there by their Agent without their sign-in", mode: 'plain' },
    ] as const)('sends the held message once after the reset in $whose Session, also when the computer restarted while waiting', async ({ mode }) => {
        let now = Date.now();
        vi.spyOn(Date, 'now').mockImplementation(() => now);
        const resetAtMs = now + 60_000;
        const f = await createHold(mode, resetAtMs);
        const { guest, session, machine, localId, reset } = f;

        // A request that leaves the time out is refused at once: that computer could never send the message.
        const withoutTime = { actorUserId: guest.id, authentication: f.authentication, sessionId: session.id,
            requestedAction: { v: 1, kind: 'reset_start', reset } } as const;
        expect(await updatePendingRequestedAction({ ...withoutTime, localId })).toEqual({ ok: false, error: 'reset-start-unsupported' });
        expect(await enqueuePendingMessage({ ...withoutTime, localId: randomUUID(), messageRole: 'user', targetMachineId: machine.id,
            content: f.content })).toMatchObject({ ok: false, admissionRejectionCode: 'session_input_target_update_required' });
        expect(await f.readRow()).toEqual({ status: 'queued', requestedAction: { v: 1, kind: 'enqueue' } });

        expect(await f.press()).toMatchObject({ didUpdate: true, requestedAction: { kind: 'reset_start', reset: { ...reset, resetAtMs } } });

        const publisher = { accountId: guest.id, sessionId: session.id, machineId: machine.id };
        const registration = await createSessionPublisherPresence().registerPublisher({ socket: createFakeSocket() as unknown as Socket,
            binding: publisher, completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        if (registration.status !== 'registered') throw new Error('Publisher not registered');
        const publisherAuthority = { ...publisher, committedFence: registration.committedFence };
        const take = () => materializeNextPendingMessage({ actorUserId: guest.id, sessionId: session.id, deliveryState: 'provider',
            foregroundState: 'ready', deliveryTiming: 'after_foreground_ready', publisherAuthority });
        expect(await take()).toMatchObject({ ok: true, didMaterialize: false, deferredReason: 'waiting_for_quota_reset' });

        const before = f.startComputer();
        expect(await before.readTimed(session.id)).toEqual({ v: 1, ok: true, starts: [f.hold] });
        await before.scheduler.reconcilePendingResetStarts(session.id, undefined, true);
        before.scheduler.dispose();
        expect(f.released).toEqual([]);

        const { scheduler } = f.startComputer();
        try {
            // What a reconnect asks: no Session has woken it.
            await scheduler.reconcileTimedPendingResetStarts();
            expect(f.released).toEqual([]);
            expect(await take()).toMatchObject({ didMaterialize: false });
            now = resetAtMs;
            await scheduler.reconcilePendingResetStartsForTrackedSessions();
            expect(f.released).toEqual([done]);
            expect(await take()).toMatchObject({ ok: true, didMaterialize: true, message: { localId, providerAction: 'send' } });
            expect(await resolveAcceptedPendingDelivery({ actorUserId: guest.id, sessionId: session.id, localId, publisherAuthority })).toMatchObject({ ok: true, didResolve: true });
            await scheduler.reconcileTimedPendingResetStarts();
            expect(f.released).toHaveLength(1);
            expect(await take()).toMatchObject({ didMaterialize: false });
            expect(await db.sessionMessage.count({ where: { sessionId: session.id, localId } })).toBe(1);
        } finally { scheduler.dispose(); }
        expect(f.errors).toEqual([]);
    });

    it('starts the ended Session for the message when the reset has passed', async () => {
        let now = Date.now();
        vi.spyOn(Date, 'now').mockImplementation(() => now);
        const f = await createHold('plain', now + 60_000);
        await db.session.update({ where: { id: f.session.id }, data: { active: false } });
        await f.press();
        now = f.hold.resetAtMs;
        const { scheduler } = f.startComputer();
        try { await scheduler.reconcileTimedPendingResetStarts(); } finally { scheduler.dispose(); }
        expect(f.released).toEqual([done]);
        expect(await db.session.findUniqueOrThrow({ where: { id: f.session.id }, select: { pendingActivationStatus: true, pendingActivationRequestId: true } }))
            .toEqual({ pendingActivationStatus: 'waiting', pendingActivationRequestId: f.localId });
    });

    it('names a hold only to the installation it was admitted for, and only while the person may use that computer', async () => {
        let now = Date.now();
        vi.spyOn(Date, 'now').mockImplementation(() => now);
        const f = await createHold('plain', now + 60_000);
        await f.press();
        const nothing = { v: 1, ok: true, starts: [] };
        const { readTimed, call, scheduler } = f.startComputer();
        const { scheduler: other, ...otherInstallation } = f.startComputer(randomUUID());
        const otherMachine = await createMachine(f.friend.id);
        const { scheduler: second, ...otherComputer } = f.startComputer(otherMachine.installationId!, otherMachine.id);
        const release = { v: 1, ...f.hold };
        try {
            expect(await readTimed()).toEqual({ v: 1, ok: true, starts: [f.hold] });
            now = f.hold.resetAtMs;
            for (const computer of [otherInstallation, otherComputer]) {
                expect(await computer.readTimed()).toEqual(nothing);
                expect(await computer.readTimed(f.session.id)).toEqual(nothing);
                expect(await computer.call(SESSION_PENDING_RESET_START_RELEASE_EVENT_V1, release)).toMatchObject({ ok: false });
            }
            // Another time is another hold.
            expect(await call(SESSION_PENDING_RESET_START_RELEASE_EVENT_V1, { ...release, resetAtMs: f.hold.resetAtMs - 1 })).toMatchObject({ ok: false, reason: 'action_conflict' });
            await db.machineGrant.deleteMany({ where: { machineId: f.machine.id, accountId: f.guest.id } });
            expect(await readTimed()).toEqual(nothing);
            expect(await call(SESSION_PENDING_RESET_START_RELEASE_EVENT_V1, release)).toMatchObject({ ok: false });
            expect(await f.readRow()).toMatchObject({ status: 'queued', requestedAction: { kind: 'reset_start' } });
        } finally { for (const each of [scheduler, other, second]) each.dispose(); }
    });

    it('sends nothing when the person cancelled the hold after the computer had read it', async () => {
        let now = Date.now();
        vi.spyOn(Date, 'now').mockImplementation(() => now);
        const f = await createHold('plain', now + 60_000);
        await f.press();
        const { scheduler, readTimed } = f.startComputer();
        try {
            await scheduler.reconcileTimedPendingResetStarts();
            await f.cancel();
            now = f.hold.resetAtMs;
            await scheduler.reconcilePendingResetStartsForTrackedSessions();
            expect(f.released).toEqual([]);
            expect(await readTimed()).toEqual({ v: 1, ok: true, starts: [] });
            expect(await db.sessionMessage.count({ where: { sessionId: f.session.id, localId: f.localId } })).toBe(0);
        } finally { scheduler.dispose(); }
        expect(f.errors).toEqual([]);
    });
});
