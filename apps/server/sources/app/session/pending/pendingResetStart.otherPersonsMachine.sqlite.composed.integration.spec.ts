import { randomBytes, randomUUID } from 'node:crypto';
import type { Socket } from 'socket.io';
import tweetnacl from 'tweetnacl';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { sealProviderAccountUsageSnapshot } from '@happier-dev/protocol/connect/accountUsage';
import { admitAccountWritePolicy, deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { createSessionOwnerMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { SESSION_PENDING_RESET_START_RELEASE_EVENT_V1, type PendingResetStartBindingV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';

import { createSessionMachineAccessKeyInTx } from '@/app/accessKeys/sessionMachineAccessKeyMutations';
import { accountRoutes } from '@/app/api/routes/account/accountRoutes';
import { createUsageSnapshot } from '@/app/api/routes/connect/providerAccountUsageTestkit';
import { registerQualifiedConnectedAccountCredentialRoutesV4 } from '@/app/api/routes/connect/qualifiedConnectedAccounts/registerQualifiedConnectedAccountCredentialRoutesV4';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { sessionPendingRoutes } from '@/app/api/routes/session/pendingRoutes';
import { registerSessionListingRoutes } from '@/app/api/routes/session/registerSessionListingRoutes';
import { VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY } from '@/app/api/socket/machineSocketInstallationProof';
import { machineUpdateHandler } from '@/app/api/socket/machineUpdateHandler';
import { createFakeSocket, getSocketHandler } from '@/app/api/testkit/socketHarness';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { runWithServerHttpBaseUrl } from '../../../../../cli/src/api/client/serverHttpBaseUrl';
import { encodeBase64, encrypt } from '../../../../../cli/src/api/encryption';
import { createPendingResetStartRecoveryPorts } from '../../../../../cli/src/daemon/connectedServices/usageLimitRecovery/createPendingResetStartRecoveryPorts';
import { UsageLimitRecoveryScheduler } from '../../../../../cli/src/daemon/connectedServices/usageLimitRecovery/UsageLimitRecoveryScheduler';
import type { RequesterSessionRuntimeContext } from '../../../../../cli/src/daemon/sessionEncryption/requesterSessionCredentials';
import { createCliActionDeps } from '../../../../../cli/src/session/actions/createCliActionDeps';
import { enqueuePendingMessage, materializeNextPendingMessage, resolveAcceptedPendingDelivery, updatePendingRequestedAction } from './pendingMessageService';

describe("Send at reset in an encrypted Account's Session on another person's computer", () => {
    let harness: LightSqliteHarness;
    let app: ReturnType<typeof createAuthenticatedTestApp>;
    let origin: string;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-reset-other-machine-', initAuth: true, initEncrypt: true,
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_CONNECTED_SERVICES__ENABLED: '1',
                HAPPIER_FEATURE_CONNECTED_SERVICES_QUOTAS__ENABLED: '1' } });
        app = createAuthenticatedTestApp({ authentication: 'real' });
        for (const register of [featuresRoutes, accountRoutes, registerQualifiedConnectedAccountCredentialRoutesV4, machinesRoutes,
            sessionPendingRoutes, registerSessionListingRoutes]) register(app);
        origin = await app.listen({ host: '127.0.0.1', port: 0 });
    }, 300_000);
    afterEach(() => { vi.restoreAllMocks(); });
    afterAll(async () => { try { await app?.close(); } finally { await harness?.close(); } });

    async function createMachine(accountId: string) {
        return db.machine.create({ data: { id: randomUUID(), accountId, installationId: randomUUID(),
            metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] }, sessionPendingResetStart: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1 } });
    }

    it('sends the held message once after the reset, also when the computer restarted while waiting', async () => {
        const start = Date.now();
        let now = start;
        vi.spyOn(Date, 'now').mockImplementation(() => now);
        const resetAtMs = start + 60_000;

        // The person's own encrypted Account, and a friend whose computer they may use.
        const encryption = { type: 'legacy' as const, secret: new Uint8Array(randomBytes(32)) };
        const guest = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding(
            tweetnacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(encryption.secret)).publicKey) } });
        const friend = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const guestToken = await createAccountTokenForTests(guest.id, { kind: 'account', authority: 'present_user' });
        const friendToken = await createAccountTokenForTests(friend.id, { kind: 'account', authority: 'present_user' });
        const machine = await createMachine(friend.id);
        await db.machineGrant.create({ data: { principalKind: 'account', machineId: machine.id, accountId: guest.id, accessLevel: 'view', createdByAccountId: friend.id } });
        const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });
        const ownerMetadata = createSessionOwnerMetadataV1({ metadata: { machineId: machine.id } });
        if (!ownerMetadata.ok) throw new Error(ownerMetadata.error);
        const session = await db.session.create({ data: { accountId: guest.id, tag: randomUUID(), encryptionMode: 'e2ee', active: false,
            metadata: encodeBase64(encrypt(encryption.secret, 'legacy', { v: 1 })), metadataLayoutVersion: 1, ownerMetadata: JSON.stringify(sealSessionOwnerMetadataEnvelopeV1({
                material: encryption, writePolicy, randomBytes, ownerMetadata: ownerMetadata.ownerMetadata })) } });
        expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: guest.id, sessionId: session.id, machineId: machine.id, data: 'key' }))).toMatchObject({ ok: true });

        // Their usage reading reaches the Home sealed.
        const reading = createUsageSnapshot({ fetchedAt: start - 1_000 });
        const snapshot = { ...reading, meters: reading.meters.map(meter => ({ ...meter, resetsAt: resetAtMs, windowDurationMs: 18_000_000 })) };
        const source = { bindingKind: 'account' as const, ref: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'work' } };
        const post = async (path: string, body: unknown) => {
            const response = await fetch(origin + path, { method: 'POST', body: JSON.stringify(body),
                headers: { authorization: `Bearer ${guestToken}`, 'content-type': 'application/json' } });
            const text = await response.text();
            expect(response.status, text).toBe(200);
            return JSON.parse(text);
        };
        const { credentialRevision, configurationRevision } = await post('/v4/connect/qualified/credential', { ref: source.ref, authenticationModeId: 'oauth',
            expectedCredentialRevision: null, content: { t: 'encrypted', c: 'opaque' },
            metadata: { scopes: [], providerIdentity: { accountId: snapshot.recordKey.accountSubjectId } } });
        await post('/v4/connect/qualified/provider-account-usage', { source, expectedCredentialRevision: credentialRevision,
            expectedConfigurationRevision: configurationRevision ?? null, recordId: snapshot.recordId, recordKey: snapshot.recordKey,
            payloadMode: 'sealed_account_scoped_v1', status: 'ok', fetchedAt: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs,
            sealedPayload: sealProviderAccountUsageSnapshot({ writePolicy, snapshot, material: encryption, randomBytes }) });
        const witness = await db.providerAccountUsageHistory.findFirstOrThrow({ where: { accountId: guest.id } });
        const reset = { source, recordId: snapshot.recordId, meterId: snapshot.meters[0]!.meterId,
            witness: { id: witness.id, observedAtMs: witness.observedAt.getTime() } };

        const localId = randomUUID();
        expect(await enqueuePendingMessage({ actorUserId: guest.id, authentication: createPresentUserSessionAccessAuthentication(), sessionId: session.id,
            localId, messageRole: 'user', targetMachineId: machine.id, requestedAction: { v: 1, kind: 'enqueue' }, content: { t: 'encrypted', c: 'opaque' } })).toMatchObject({ ok: true });

        // A request that leaves the time out is refused at once: that computer could never send the message.
        const withoutTime = { actorUserId: guest.id, authentication: createPresentUserSessionAccessAuthentication(), sessionId: session.id,
            requestedAction: { v: 1, kind: 'reset_start', reset } } as const;
        expect(await updatePendingRequestedAction({ ...withoutTime, localId })).toEqual({ ok: false, error: 'reset-start-unsupported' });
        expect(await enqueuePendingMessage({ ...withoutTime, localId: randomUUID(), messageRole: 'user', targetMachineId: machine.id,
            content: { t: 'encrypted', c: 'opaque' } })).toMatchObject({ ok: false, admissionRejectionCode: 'session_input_target_update_required' });
        expect(await db.sessionPendingMessage.findMany({ where: { sessionId: session.id }, select: { localId: true, requestedAction: true } }))
            .toEqual([{ localId, requestedAction: { v: 1, kind: 'enqueue' } }]);

        // The press.
        const pressed = await runWithServerHttpBaseUrl(origin, () => createCliActionDeps({ token: guestToken, credentials: { token: guestToken, encryption },
            sessionId: session.id, mode: 'plain', ctx: null }).sessionPendingResetStartSet!({ sessionId: session.id, localId, reset,
            context: { surface: 'cli', authority: 'present_user' } }));
        expect(pressed).toMatchObject({ didUpdate: true, requestedAction: { kind: 'reset_start', reset: { ...reset, resetAtMs } } });

        const publisher = { accountId: guest.id, sessionId: session.id, machineId: machine.id };
        const registration = await createSessionPublisherPresence().registerPublisher({ socket: createFakeSocket() as unknown as Socket,
            binding: publisher, completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        if (registration.status !== 'registered') throw new Error('Publisher not registered');
        const publisherAuthority = { ...publisher, committedFence: registration.committedFence };
        const take = () => materializeNextPendingMessage({ actorUserId: guest.id, sessionId: session.id, deliveryState: 'provider',
            foregroundState: 'ready', deliveryTiming: 'after_foreground_ready', publisherAuthority });
        expect(await take()).toMatchObject({ ok: true, didMaterialize: false, deferredReason: 'waiting_for_quota_reset' });

        // The friend's computer: its own socket, the guest's sign-in, never the guest's key.
        const socket = Object.assign(createFakeSocket({ data: { clientType: 'machine-scoped', machineId: machine.id, authAuthority: 'present_user',
            [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: machine.installationId } }), { handshake: { auth: { token: friendToken } } });
        machineUpdateHandler(friend.id, socket as unknown as Socket, { operationSocketBatchLimits: { ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 } } });
        const answers: unknown[] = [];
        const errors: unknown[] = [];
        const guestContext = { isCurrent: async () => true, bootstrap: { credentials: { token: guestToken, encryption: null }, serverHttpBaseUrl: origin,
            getBoundSessionId: () => session.id, attribution: { machineId: machine.id, accountId: guest.id } } } as unknown as RequesterSessionRuntimeContext;
        const startComputer = () => new UsageLimitRecoveryScheduler({ nowMs: () => Date.now(), pendingResetStarts: createPendingResetStartRecoveryPorts({
            credentials: { token: friendToken, encryption: null }, machineId: machine.id, isCurrent: () => true, onError: error => { errors.push(error); },
            resolveRequesterSessionRuntimeContext: async () => guestContext, releaseRequesterSessionRuntimeContext: async () => {},
            release: async (demand: { sessionId: string; localId: string; reset: PendingResetStartBindingV1 }) => {
                await getSocketHandler(socket, SESSION_PENDING_RESET_START_RELEASE_EVENT_V1)({ v: 1, sessionId: demand.sessionId, localId: demand.localId, reset: demand.reset },
                    (answer: unknown) => { answers.push(answer); });
            } }) });
        const beforeRestart = startComputer();
        await beforeRestart.reconcilePendingResetStarts(session.id);
        beforeRestart.dispose();
        expect(answers).toEqual([]);
        expect(await take()).toMatchObject({ didMaterialize: false });

        const afterRestart = startComputer();
        try {
            await afterRestart.reconcilePendingResetStarts(session.id);
            expect(answers).toEqual([]);
            now = resetAtMs;
            await afterRestart.reconcilePendingResetStarts(session.id);
            expect(answers).toEqual([{ v: 1, ok: true, didUpdate: true }]);
            expect(await take()).toMatchObject({ ok: true, didMaterialize: true, message: { localId, providerAction: 'send' } });
            expect(await resolveAcceptedPendingDelivery({ actorUserId: guest.id, sessionId: session.id, localId, publisherAuthority })).toMatchObject({ ok: true, didResolve: true });
            await afterRestart.reconcilePendingResetStarts(session.id);
            expect(answers).toHaveLength(1);
            expect(await take()).toMatchObject({ didMaterialize: false });
            expect(await db.sessionMessage.count({ where: { sessionId: session.id, localId } })).toBe(1);
        } finally { afterRestart.dispose(); }
        expect(errors).toEqual([]);
    });
});
