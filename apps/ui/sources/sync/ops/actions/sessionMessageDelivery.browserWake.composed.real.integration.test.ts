import { deriveMachineInstallationMlDsa65PublicKey } from '@happier-dev/protocol/machines/identity/installationSignature';
import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { computeMachineInstallationKeyFingerprintV1 } from '@happier-dev/protocol/machines/identity/installationKeySchemas';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import tweetnacl from 'tweetnacl';
import { tmpdir } from 'node:os';
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from 'vitest';
import { PENDING_INPUT_PROTOCOL_VERSION_V5 } from '@happier-dev/protocol/clientCompatibility/primitives';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { computeSessionKeyDigestV1, sealSessionOwnerMetadataEnvelopeV1, type SessionOwnerMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { admitAccountWritePolicy, deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { resolveSessionAutoResumeAdmissionV1, writeSessionExplicitStopV1ToMetadata } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { readSessionTitleInMetadata } from '@happier-dev/protocol/sessions/metadata/sessionTitle';

import { sessionPendingRoutes } from '../../../../../server/sources/app/api/routes/session/pendingRoutes';
import { sessionRoutes } from '../../../../../server/sources/app/api/routes/session/sessionRoutes';
import { machinesRoutes } from '../../../../../server/sources/app/api/routes/machines/machinesRoutes';
import { registerAccountEncryptionRoutes } from '../../../../../server/sources/app/api/routes/account/registerAccountEncryptionRoutes';
import { createAuthenticatedTestApp } from '../../../../../server/sources/app/api/testkit/sqliteFastify';
import { db } from '../../../../../server/sources/storage/db';
import { encodeSessionStoredContent } from '../../../../../server/sources/storage/sessionMachineStoredContent';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '../../../../../server/sources/testkit/lightSqliteHarness';
import { createEnrolledE2eeFixtureAccount, createSignedAccountContentBinding } from '../../../../../server/sources/testkit/accountEncryption';
import { encrypt } from '../../../../../cli/src/api/encryption';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '../../../../../cli/src/api/clientCompatibility/cliClientCompatibility';
import { sealOwnResourceDataKey } from '../../../../../cli/src/api/encryption/resourceDataKey';
import { pluginReloadController } from '../../../../../cli/src/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '../../../../../cli/src/plugins/testkit/admittedRuntime';
import { updateSessionMetadataWithRetry } from '../../../../../cli/src/session/metadata/updateSessionMetadataWithRetry';
import { applyStartupMetadataUpdateToSession } from '../../../../../cli/src/agent/runtime/startupMetadataUpdate';
import { applySessionOwnerRuntimeFacts } from '../../../../../cli/src/agent/runtime/identity/metadata/ownerRuntimeFacts';
import { nameSessionAfterFirstMessage } from '../../../../../cli/src/agent/executionRuns/tasks/sessionTitle';
import { requestInactiveSessionResume } from '../../../../../cli/src/session/services/requestInactiveSessionResume';
import { fetchSessionByIdCompat } from '../../../../../cli/src/session/transport/http/sessionsHttp';
import { openSessionForRead } from '../../../../../cli/src/session/transport/encryption/sessionEncryptionContext';
import { runWithServerHttpBaseUrl } from '../../../../../cli/src/api/client/serverHttpBaseUrl';
import * as installationStore from '../../../../../cli/src/daemon/identity/store';
import { activatePendingInactiveSession } from '../../../../../cli/src/daemon/sessions/activatePendingInactiveSession';
import { recoverPendingSessionActivations } from '../../../../../cli/src/daemon/sessions/pendingSessionActivationRecovery';
import { buildSessionMetadataEnvelopeCreateFields } from '../../../../../cli/src/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { createTestMetadata } from '../../../../../cli/src/testkit/backends/sessionMetadata';
import { installAxiosFastifyAdapter } from '../../../../../cli/src/testkit/http/axiosAdapter';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { t } from '@/text';
import { presentSessionActivationFailure } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { buildPendingChangedSessionPatch } from '@/sync/engine/socket/pendingChangedSessionPatch';
import { eventRouter } from '../../../../../server/sources/app/events/eventRouter';
import { storage } from '@/sync/domains/state/storage';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { sessionRename } from '@/sync/ops/sessions';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';

const homeId = 'srv_01234567890123456789012345678901';
let database: LightSqliteHarness;
beforeAll(async () => {
    database = await createLightSqliteHarness({ tempDirPrefix: 'happier-browser-wake-', initAuth: true, initEncrypt: true,
        env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_SERVER_IDENTITY_ID: homeId } });
});
afterAll(async () => { if (database) await database.close(); });

it.each([
    { entry: 'Send now', policy: 'when_available', starts: true },
    { entry: 'composer', policy: 'when_available', starts: true },
    { entry: 'composer after Stop loses the Computer acknowledgement', policy: 'online_only', starts: false },
    { entry: 'lost computer reply', policy: 'when_available', starts: true },
    { entry: 'lost computer reply', policy: 'online_only', starts: false },
    { entry: 'lost computer reply', policy: 'manual', starts: false },
    { entry: 'composer', policy: 'online_only', starts: false },
    { entry: 'pool exhausted', policy: 'when_available', starts: true },
    { entry: 'Machine reload refused', policy: 'when_available', starts: true },
    { entry: 'composer', policy: 'manual', starts: false },
    { entry: 'another sign-in', policy: 'when_available', starts: true },
    { entry: 'late inventory', policy: 'when_available', starts: true },
    { entry: 'missing installation', policy: 'when_available', starts: false },
] as const)('handles $entry with an offline reconnect ($policy)', async ({ entry, policy, starts }) => {
    const refusal = entry === 'pool exhausted'
        ? {
            cause: 'no_eligible_member',
            errorCode: 'SPAWN_VALIDATION_FAILED',
            message: t('connectedServices.diagnostics.title.no_eligible_group_member'),
            detail: t('connectedServices.diagnostics.body.no_eligible_group_member'),
        } as const
        : entry === 'Machine reload refused'
            ? {
                cause: 'SOURCE_RUNTIME_RELOAD_REQUIRED',
                errorCode: 'SPAWN_FAILED',
                message: t('session.startFailure.cause.SOURCE_RUNTIME_RELOAD_REQUIRED'),
                detail: t('workflows.recovery.reloadSourceRuntime'),
            } as const
            : null;
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const firstToken = await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
    const stoppedComposer = entry === 'composer after Stop loses the Computer acknowledgement';
    const loseComputerReply = entry === 'lost computer reply' || stoppedComposer;
    const upgraded = entry === 'late inventory' || entry === 'missing installation';
    const makeInstallation = async () => {
        const installationDir = await mkdtemp(join(tmpdir(), 'happier-plain-wake-'));
        onTestFinished(() => rm(installationDir, { recursive: true, force: true }));
        const installation = await installationStore.readOrCreateInstallationIdentity(join(installationDir, 'installation.json'));
        const readInstallation = vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue(installation);
        onTestFinished(() => readInstallation.mockRestore());
        return installation;
    };
    const installation = upgraded || stoppedComposer ? await makeInstallation() : null;
    const machineMetadata = {
        host: 'browser-wake', platform: 'linux', happyCliVersion: 'test', homeDir: tmpdir(), happyHomeDir: tmpdir(),
    };
    const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, active: loseComputerReply || refusal !== null,
        lastActiveAt: new Date(), installationId: installation?.installationId ?? randomUUID(),
        ...(installation ? { installationMlDsa65PublicKey: deriveMachineInstallationMlDsa65PublicKey(Buffer.from(installation.privateKey, 'base64url')) } : {}),
        metadata: encodePlainMachineStoredContent(machineMetadata), dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
        operationProtocolCapabilitiesRevision: 1, operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2, 3] } } } });
    const initialMetadata = createTestMetadata({ machineId: machine.id, path: tmpdir() });
    const metadata = entry === 'Send now' || entry === 'lost computer reply' || refusal ? initialMetadata : writeSessionExplicitStopV1ToMetadata(initialMetadata,
        { v: 1, cause: 'explicit_stop', requestId: 'stopped-before-send', requestedAtMs: Date.now() - 1 });
    const stored = buildSessionMetadataEnvelopeCreateFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
        credentials: { token: 'unused', encryption: null }, accountEncryptionMode: 'plain', storedContentMode: 'plain', metadata, agentState: null });
    const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', active: false,
        lastActiveAt: new Date(), metadataLayoutVersion: stored.metadataLayoutVersion, metadata: stored.sharedMetadata.ciphertext,
        ownerMetadata: JSON.stringify(stored.ownerMetadata), agentState: stored.agentState } });
    await db.accessKey.create({ data: { accountId: account.id, sessionId: session.id, machineId: machine.id, data: 'test-key' } });
    await db.session.update({ where: { id: session.id }, data: { runtimeMachineTarget: {
        homeId, accountId: account.id, sessionId: session.id, machineId: machine.id, installationId: machine.installationId!,
    } } });
    const secret = upgraded ? randomBytes(32) : null;
    if (secret) {
        const { Encryption } = await import('@/sync/encryption/encryption');
        const encryption = await Encryption.create(secret);
        await db.account.update({ where: { id: account.id }, data: { encryptionMode: 'e2ee',
            ...createSignedAccountContentBinding(encryption.contentDataKey, tweetnacl.sign.keyPair.fromSeed(secret)) } });
        // Account migration reseals private owner metadata. The Session's own content stays plain.
        if (stored.ownerMetadata.t !== 'plain') throw new Error('Expected the pre-switch owner document');
        await db.session.update({ where: { id: session.id }, data: {
            ownerMetadata: JSON.stringify(sealSessionOwnerMetadataEnvelopeV1({
                ownerMetadata: stored.ownerMetadata.v, material: { type: 'legacy', secret }, randomBytes,
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            })),
        } });
        // The current daemon has published its encrypted machine record.
        await db.machine.update({ where: { id: machine.id }, data: { dataEncryptionKey: null,
            metadata: Buffer.from(encrypt(secret, 'legacy', machineMetadata)).toString('base64') } });
    }
    const token = entry === 'another sign-in'
        ? await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user', signIn: 'new' })
        : firstToken;
    const daemonToken = await createAccountTokenForTests(account.id, { kind: 'terminal', authority: 'account_automation' });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    sessionRoutes(app);
    sessionPendingRoutes(app);
    machinesRoutes(app);
    registerAccountEncryptionRoutes(app);
    await app.ready();
    onTestFinished(() => app.close());
    const origin = `https://${account.id}.browser-wake.test`;
    const pendingWrites: Array<{ status: number; error?: string }> = [];
    let computerSends = 0;
    const pendingResumeCommands: unknown[] = [];
    let replayedAtHome = false;
    let machineBoundary: Awaited<ReturnType<typeof import('@/dev/testkit/harness/externalActionAccountHttpBoundary').createExternalActionAccountHttpBoundary>> | undefined;
    if (loseComputerReply) {
        const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { SessionSendMessageInputSchema } = await import('@happier-dev/protocol/actions/actionSpecs');
        const { enqueuePendingMessageByAuthenticatedMachine } = await import('../../../../../server/sources/app/session/pending/pendingMessageService');
        machineBoundary = await createExternalActionAccountHttpBoundary({
            serverUrl: origin, serverIdentityId: homeId, accountId: account.id, tokenEpoch: account.tokenEpoch,
            machineId: machine.id, installationId: machine.installationId!, actionId: 'session.message.send', requesterInvocation: 'optional',
            async execute(raw) {
                const input = SessionSendMessageInputSchema.parse(raw);
                if (!('message' in input) || !input.localId) throw new Error('Expected the App Send');
                const receipt = await enqueuePendingMessageByAuthenticatedMachine({
                    accountId: account.id, sourceMachineId: machine.id, sourceInstallationId: machine.installationId,
                    targetMachineId: machine.id, sessionId: session.id, localId: input.localId,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: input.message } } },
                    requestedAction: input.requestedAction ?? { v: 1, kind: 'enqueue' }, resumeWhenAvailable: true,
                });
                computerSends++;
                expect(receipt).toMatchObject({ status: 'accepted', localId: input.localId });
                await db.machine.update({ where: { id: machine.id }, data: { active: false } });
                return receipt;
            },
        });
    }
    const homes = await serveActionHomes({ homes: [{ key: 'home', serverUrl: origin, serverIdentityId: homeId, accountId: account.id,
        accountMode: upgraded ? 'e2ee' : 'plain', currentAccount: true,
        credentials: secret ? { token, secret: secret.toString('base64url') } : { token }, settings: { sessionInactiveResumePolicy: policy } }], route: async request => {
        if (request.url.pathname === '/v1/features' || request.url.pathname === '/v1/features/authenticated') {
            const features = createRootLayoutFeaturesResponse();
            features.capabilities.session.pendingInput = { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V5 };
            if (upgraded || stoppedComposer) features.capabilities.serverIdentity = { serverIdentityId: homeId };
            return Response.json(features);
        }
        const atMachine = await machineBoundary?.handle(request.url, { method: request.method, headers: request.headers,
            ...(request.body ? { body: JSON.stringify(request.body) } : {}) });
        if (atMachine) {
            if (request.method === 'POST' && request.url.pathname === '/v1/actions/session.message.send') {
                if (stoppedComposer) return new Response(null, { status: 502 });
                return Response.json({ error: 'invalid_request', code: 'action_outcome_unknown',
                    diagnostic: { reason: 'daemon_acknowledgement_lost' } }, { status: 502 });
            }
            return atMachine;
        }
        // The sender closes before its separate metadata update reaches Home. Only the persisted input can release Stop.
        if (request.method === 'PATCH' && request.url.pathname === `/v2/sessions/${session.id}`) return Response.json({}, { status: 503 });
        if (request.method === 'POST' && request.url.pathname === `/v2/sessions/${session.id}/pending`) {
            pendingResumeCommands.push((request.body as { resumeWhenAvailable?: boolean } | undefined)?.resumeWhenAvailable);
        }
        const response = await app.inject({ method: request.method, url: request.url.pathname + request.url.search,
            headers: Object.fromEntries(request.headers), ...(request.body === undefined ? {} : { payload: request.body }) });
        if (!stoppedComposer && loseComputerReply && request.method === 'POST' && request.url.pathname === `/v2/sessions/${session.id}/pending`
            && computerSends === 0) {
            // The computer drops out during the first Send. Home can replay its own admitted request.
            await db.machine.update({ where: { id: machine.id }, data: { active: false } });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ didWrite: true, pending: { localId: 'after-stop' } });
            const headers = Object.fromEntries(request.headers);
            const replay = await app.inject({ method: 'POST', url: request.url.pathname, headers,
                payload: request.body });
            expect(replay.statusCode, replay.body).toBe(200);
            expect(replay.json()).toMatchObject({ didWrite: false, pending: { localId: 'after-stop' } });

            const changed = await app.inject({ method: 'POST', url: request.url.pathname, headers,
                payload: { ...(request.body as object), requestedAction: { v: 1, kind: 'send_now' } } });
            expect(changed.statusCode, changed.body).toBe(400);
            expect(changed.json()).toMatchObject({ code: 'session_input_idempotency_conflict' });
            replayedAtHome = true;
        }
        if ((upgraded || loseComputerReply || refusal) && request.method === 'POST' && request.url.pathname === `/v2/sessions/${session.id}/pending`) {
            pendingWrites.push({ status: response.statusCode,
                ...(response.statusCode >= 400 ? { error: response.json().admissionRejectionCode ?? response.json().code ?? response.json().error } : {}) });
        }
        return new Response(response.body, { status: response.statusCode, headers: { 'Content-Type': 'application/json' } });
    } });
    try {
        const serverId = homes.homes.home!.id;
        const publishInventory = () => publishMachineInventoryForTest({ serverId, accountId: account.id }, [createMachineFixture({ id: machine.id,
            active: loseComputerReply || refusal !== null, activeAt: Date.now(), presenceProtocolVersion: 1,
            ...(upgraded ? { storageMode: 'e2ee' as const } : { storageMode: 'plain' as const, dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER }),
            ...(installation && entry !== 'missing installation' ? { installationId: installation.installationId } : {}),
            ...(entry === 'Send now' || upgraded ? { access: { custodian: { accountId: account.id, displayName: 'Machine owner' },
                role: 'manage', resourceMode: upgraded ? 'e2ee' : 'plain', accessState: 'ready', effectiveAccessClass: 'restricted', sessionStart: 'scoped' } } : {}) })]);
        if (!upgraded) await publishInventory();
        const { sync } = await import('@/sync/sync');
        if (upgraded) {
            const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
            storage.getState().applySessions([createSessionFixture({ id: session.id, serverId, ownerAccountId: account.id,
                encryptionMode: 'plain', metadata, pendingVersion: 0, active: false, activeAt: session.lastActiveAt.getTime() })]);
        }
        if (entry === 'Send now') {
            const queued = await app.inject({ method: 'POST', url: `/v2/sessions/${session.id}/pending`,
                headers: { authorization: `Bearer ${token}`, ...buildCurrentAccountStoredContentCompatibilityHttpHeaders() },
                payload: { localId: 'after-stop', content: { t: 'plain', v: { role: 'user',
                    content: { type: 'text', text: 'Go on' } } }, requestedAction: { v: 1, kind: 'enqueue' }, resumeWhenAvailable: false } });
            expect(queued.statusCode, queued.body).toBe(200);
            const blocked = await app.inject({ method: 'POST', url: `/v2/sessions/${session.id}/pending/after-stop/delivery/block`,
                headers: { authorization: `Bearer ${token}`, ...buildCurrentAccountStoredContentCompatibilityHttpHeaders() },
                payload: { reason: 'session_input_target_unavailable' } });
            expect(blocked.statusCode, blocked.body).toBe(200);
            await sync.ensureSessionVisibleForMessageRoute(session.id, { serverId, forceRefresh: true, hydrateMessages: false });
            // The child cannot start until this one press has finished. The Home's waiting input must survive the gap.
            await expect.soft(sync.sendPendingMessageNow(session.id, {
                localId: 'after-stop', createdAt: queued.json().pending.createdAt, text: 'Go on', rawRecord: {},
            }, { serverId })).resolves.toEqual({ type: 'retry_scheduled' });
            await expect(db.session.findUnique({ where: { id: session.id } })).resolves.toMatchObject({
                pendingActivationStatus: 'waiting', pendingActivationRequestId: 'after-stop', pendingBlockedCount: 0,
            });
        } else if (upgraded) {
            await expect(sync.enqueuePendingMessage(session.id, 'Go on', undefined, undefined, {
                serverId, localId: 'after-stop', resumeWhenAvailable: true,
            })).resolves.toMatchObject({ accepted: false });
            const { findPendingOutboxMessage } = await import('@/sync/domains/state/pendingOutboxPersistence');
            expect(await findPendingOutboxMessage(session.id, 'after-stop', { serverId, accountId: account.id }))
                .toMatchObject({ text: 'Go on' });
            expect(pendingWrites).toEqual([]);
            await publishInventory();
            expect(await sync.retryPendingMessageSend(session.id, 'after-stop', { serverId })).toBe(true);
            expect(pendingWrites).toEqual([{ status: 200 }]);
        } else if (stoppedComposer) {
            const { captureLazyActionAccountContext } = await import('./actionAccountContext');
            const { submitAppSessionComposerMessage } = await import('@/components/sessions/transcript/source/appSessionTranscriptActions');
            const { createSyncBackedSubmitPort } = await import('@/sync/domains/session/input/syncBackedSubmitPort');
            const scope = await captureLazyActionAccountContext(serverId);
            onTestFinished(() => scope.dispose());
            await sync.ensureSessionVisibleForMessageRoute(session.id, { serverId, forceRefresh: true, hydrateMessages: false });
            const visible = storage.getState().sessions[session.id];
            if (!visible) throw new Error('Expected the stopped Session in the App');
            const outcome = await submitAppSessionComposerMessage(createSyncBackedSubmitPort(), {
                sessionId: session.id, session: visible, serverId, accountLifetime: scope.accountLifetime, text: 'Go on',
                localId: 'after-stop', configuredMode: 'server_pending', sessionInactiveResumePolicy: policy,
                callerSurface: 'session_composer', resumeCapabilityOptions: { accountSettings: storage.getState().settings },
            });
            expect(outcome).toMatchObject({ persistence: 'pending', localId: 'after-stop' });
            expect(pendingResumeCommands).toEqual([false]);
            expect(computerSends).toBe(0);
            expect(pendingWrites).toEqual([{ status: 200 }]);
        } else if (loseComputerReply) {
            await sync.ensureSessionVisibleForMessageRoute(session.id, { serverId, forceRefresh: true, hydrateMessages: false });
            const submission = sync.submitMessage(session.id, 'Go on', undefined, undefined, { serverId, localId: 'after-stop' });
            if (policy === 'online_only') {
                await expect(submission).rejects.toMatchObject({ code: 'resume_failed' });
            } else {
                await expect(submission).resolves.toMatchObject({ persistence: 'pending', localId: 'after-stop' });
            }
            if (policy !== 'when_available') expect(pendingResumeCommands).toEqual([false]);
            expect(pendingWrites).toEqual([{ status: 200 }]);
            expect(computerSends).toBe(0);
            expect(replayedAtHome).toBe(true);
            expect((await db.machine.findUniqueOrThrow({ where: { id: machine.id } })).active).toBe(false);
        } else {
            const outcome = await sync.submitMessage(session.id, 'Go on', undefined, undefined, { serverId, localId: 'after-stop' });
            if (refusal) {
                expect(outcome).toMatchObject({ type: 'success', persistence: 'pending', localId: 'after-stop',
                    wake: { attempted: false, state: 'not_needed' } });
                expect(pendingWrites).toEqual([{ status: 200 }]);
            }
        }
    } finally {
        await homes.dispose();
    }
    const restoreTransport = installAxiosFastifyAdapter({ app, origin });
    const publish = refusal ? vi.spyOn(eventRouter, 'emitUpdate') : undefined;
    onTestFinished(() => { publish?.mockRestore(); });
    const resumed: Array<{ sessionId: string | undefined; personMessageAt: number | undefined }> = [];
    try {
        const queued = await db.sessionPendingMessage.findMany({ where: { sessionId: session.id, status: 'queued' },
            select: { localId: true, createdAt: true } });
        expect(queued).toEqual([{ localId: 'after-stop', createdAt: expect.any(Date) }]);
        await db.machine.update({ where: { id: machine.id }, data: { active: true, lastActiveAt: new Date() } });
        // Send now is the person's newest wish: the start counts from when they pressed it.
        const { pendingActivationRequestedAt } = await db.session.findUniqueOrThrow({ where: { id: session.id },
            select: { pendingActivationRequestedAt: true } });
        if (policy !== 'when_available') expect(pendingActivationRequestedAt).toBeNull();
        const personMessageAt = entry === 'Send now' ? pendingActivationRequestedAt!.getTime() : queued[0]!.createdAt.getTime();
        await runWithServerHttpBaseUrl(origin, () => recoverPendingSessionActivations({
            token: daemonToken, warn: (_message, _input, error) => { throw error; },
            activate: async input => {
                const outcome = await activatePendingInactiveSession({ ...input, credentials: { token: daemonToken, encryption: secret ? { type: 'legacy', secret } : null },
                    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: homeId, machineId: machine.id }),
                    machineId: machine.id, spawnSessionForInternalResume: async (options, activation) => {
                        expect(resolveSessionAutoResumeAdmissionV1({ metadata, machineAvailable: true, authorityAvailable: true,
                            personMessageAt: activation?.personMessageAt })).toBe('eligible');
                        resumed.push({ sessionId: options.existingSessionId, personMessageAt: activation?.personMessageAt });
                        if (refusal) return {
                            type: 'error', errorCode: refusal.errorCode, errorMessage: 'Private launch diagnostic',
                            errorDetail: { kind: 'launch_error', code: refusal.cause, message: 'Private launch diagnostic' },
                        };
                        return { type: 'success', sessionId: session.id };
                    },
                });
                if (refusal) {
                    expect(outcome).toMatchObject({ status: 'rejected' });
                    return;
                }
                expect(outcome).toEqual(entry === 'missing installation' ? { status: 'not-needed', reason: 'held' } : { status: 'activated' });
            },
        }));
        expect(resumed).toEqual(starts ? [{ sessionId: session.id, personMessageAt }] : []);
        if (refusal) {
            const published = publish?.mock.calls.map(([event]) => event.payload.body).findLast(body =>
                body.t === 'pending-changed' && body.sid === session.id && body.pendingActivationAuthorization?.status === 'failed');
            if (published?.t !== 'pending-changed') throw new Error('Home did not publish the failed activation');
            const live = buildPendingChangedSessionPatch(published);
            const headers = { authorization: `Bearer ${token}`, ...buildCurrentAccountStoredContentCompatibilityHttpHeaders() };
            const reopened = await app.inject({ method: 'GET', url: `/v2/sessions/${session.id}`, headers });
            expect(reopened.statusCode, reopened.body).toBe(200);
            const pending = await app.inject({ method: 'GET', url: `/v2/sessions/${session.id}/pending`, headers });
            expect(pending.statusCode, pending.body).toBe(200);
            expect(pending.json().pending).toMatchObject([{ localId: 'after-stop', deliveryStatus: { status: 'blocked', reason: 'runtime_config_blocked' },
                deliveryBlockedReason: 'runtime_config_blocked' }]);
            expect(await db.sessionMessage.count({ where: { sessionId: session.id, localId: 'after-stop' } })).toBe(0);
            for (const projected of [live, reopened.json().session]) {
                expect(projected.pendingActivationAuthorization).toMatchObject({ requestId: 'after-stop', status: 'failed' });
                expect.soft(projected.pendingActivationFailureDetails).toEqual({
                    reason: 'spawn-rejected', spawnErrorCode: refusal.errorCode, runtimeReason: refusal.cause,
                });
                expect.soft(presentSessionActivationFailure(projected.pendingActivationFailureDetails)).toMatchObject({
                    message: refusal.message, detail: refusal.detail,
                });
                expect(JSON.stringify(projected.pendingActivationFailureDetails)).not.toContain('Private launch diagnostic');
            }
        }
        if (upgraded || entry === 'Send now' || (loseComputerReply && starts)) {
            const { createSessionPublisherPresence } = await import('../../../../../server/sources/app/presence/sessionPublisherPresence');
            const { materializeNextPendingMessage } = await import('../../../../../server/sources/app/session/pending/materializeNextPendingMessage');
            const { resolveAcceptedPendingDelivery } = await import('../../../../../server/sources/app/session/pending/pendingMessageService');
            const binding = { accountId: account.id, machineId: machine.id, sessionId: session.id };
            const publisher = await createSessionPublisherPresence().registerPublisher({ socket: {}, binding,
                completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
            if (publisher.status !== 'registered') throw new Error('Expected the started runner');
            const publisherAuthority = { ...binding, committedFence: publisher.committedFence };
            const take = () => materializeNextPendingMessage({ actorUserId: account.id, sessionId: session.id, publisherAuthority,
                deliveryTiming: 'after_foreground_ready', deliveryState: 'provider', foregroundState: 'ready' });
            expect(await take()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: 'after-stop' } });
            expect(await resolveAcceptedPendingDelivery({ actorUserId: account.id, sessionId: session.id, localId: 'after-stop',
                publisherAuthority })).toMatchObject({ ok: true });
            expect(await take()).toMatchObject({ ok: true, didMaterialize: false });
            expect(await db.sessionMessage.count({ where: { sessionId: session.id, localId: 'after-stop' } })).toBe(1);
        }
    } finally {
        restoreTransport();
    }
});

it('starts a new encrypted Session under its own key only', async () => {
    const birthAccount = await createEnrolledE2eeFixtureAccount();
    const birthToken = await createAccountTokenForTests(birthAccount.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
    const birthDaemonToken = await createAccountTokenForTests(birthAccount.id, { kind: 'terminal', authority: 'account_automation' });
    const birthCredentials = { token: birthDaemonToken, encryption: birthAccount.cliEncryption };
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    sessionRoutes(app);
    sessionPendingRoutes(app);
    registerAccountEncryptionRoutes(app);
    await app.ready();
    onTestFinished(() => app.close());
    const origin = `https://${birthAccount.id}.new-session-wake.test`;
    onTestFinished(installAxiosFastifyAdapter({ app, origin }));
    const plugin = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
        runtimeOptions: { pluginIds: ['happier.agent.claude'] } });
    onTestFinished(() => plugin.dispose());
    const dir = await mkdtemp(join(tmpdir(), 'happier-new-session-wake-'));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const cwd = join(dir, 'workspace');
    await mkdir(cwd);
    const post = async (url: string, payload: object) => {
        const response = await app.inject({ method: 'POST', url, payload, headers: { authorization: `Bearer ${birthToken}`,
            'x-happier-account-stored-content-protocol': '2' } });
        expect(response.statusCode, response.body).toBe(200);
    };

    await runWithServerHttpBaseUrl(origin, async () => {
        const { accountScopedWriteV2At } = await db.account.findUniqueOrThrow({ where: { id: birthAccount.id } });
        const installation = await installationStore.readOrCreateInstallationIdentity(join(dir, 'installation.json'));
        const readInstallation = vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue(installation);
        onTestFinished(() => readInstallation.mockRestore());
        const machineKey = randomBytes(32);
        const { id: birthMachineId } = await db.machine.create({ data: { id: randomUUID(), accountId: birthAccount.id, active: true,
            lastActiveAt: new Date(), installationId: installation.installationId, metadata: Buffer.from(encrypt(machineKey, 'dataKey', {
                host: 'birth-wake', platform: 'linux', happyCliVersion: 'test', homeDir: dir, happyHomeDir: dir,
            })).toString('base64'), dataEncryptionKey: Buffer.from(sealOwnResourceDataKey(birthCredentials.encryption, 'machine', machineKey), 'base64'),
            operationProtocolCapabilitiesRevision: 1, operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2, 3] } } } });
        async function createSession() {
            const sessionId = randomUUID();
            const key = randomBytes(32);
            const fields = buildSessionMetadataEnvelopeCreateFields({
                credentials: birthCredentials, accountEncryptionMode: 'e2ee', storedContentMode: 'e2ee',
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: accountScopedWriteV2At?.getTime() ?? null }),
                preparedFinalSessionId: sessionId, encryptionKey: key, encryptionVariant: 'dataKey',
                metadata: createTestMetadata({ path: cwd, machineId: birthMachineId, flavor: 'claude', claudeSessionId: randomUUID(),
                    lifecycleState: 'running', permissionMode: 'default' }),
                agentState: null,
            });
            const dataEncryptionKey = sealOwnResourceDataKey(birthCredentials.encryption, 'session', key);
            await post('/v1/sessions', {
                ...fields, preparedFinalSessionId: sessionId, tag: randomUUID(), encryptionMode: 'e2ee',
                dataEncryptionKey,
            });
            await db.accessKey.create({ data: { accountId: birthAccount.id, sessionId, machineId: birthMachineId, data: 'test-key' } });
            await db.session.update({ where: { id: sessionId }, data: { runtimeMachineTarget: { homeId, accountId: birthAccount.id,
                sessionId, machineId: birthMachineId, installationId: installation.installationId } } });
            return { sessionId, key, fields, dataEncryptionKey };
        }

        const original = await createSession();
        const other = await createSession();
        const launchesFromBirth: string[] = [];
        const outcomes: unknown[] = [];
        for (const [session, content] of [[original, other], [other, other]] as const) {
            const { sessionId } = session;
            if (session !== content) {
                await db.session.update({ where: { id: sessionId }, data: encodeSessionStoredContent({ metadata: content.fields.sharedMetadata.ciphertext }) });
                await db.sessionDataKeyEnvelope.updateMany({ where: { sessionId, recipientAccountId: birthAccount.id },
                    data: { encryptedDataKey: new Uint8Array(Buffer.from(content.dataEncryptionKey, 'base64')) } });
            }
            const localId = randomUUID();
            const message = { role: 'user', content: { type: 'text', text: 'Continue the Session' } };
            await post(`/v2/sessions/${sessionId}/pending`, {
                localId, messageRole: 'user', content: { t: 'encrypted', c: Buffer.from(encrypt(content.key, 'dataKey', message)).toString('base64') },
                requestedAction: { v: 1, kind: 'enqueue' }, resumeWhenAvailable: true,
            });
            const waiting = await fetchSessionByIdCompat({ token: birthDaemonToken, sessionId, reason: 'manual-recovery' });
            expect(waiting?.pendingActivationAuthorization?.status).toBe('waiting');
            outcomes.push(await activatePendingInactiveSession({
                credentials: birthCredentials, machineId: birthMachineId, sessionId, requestId: localId, pendingVersion: waiting!.pendingVersion!,
                resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: homeId, machineId: birthMachineId }),
                spawnSessionForInternalResume: async () => {
                    launchesFromBirth.push(sessionId);
                    return { type: 'success', sessionId };
                },
            }));
        }
        expect(launchesFromBirth, JSON.stringify(outcomes)).toEqual([other.sessionId]);
    });
}, 60_000);

it('starts converted 0.2 Sessions from unattended resume and a waiting message', async () => {
    const { Encryption } = await import('@/sync/encryption/encryption');
    const { fetchSessionByIdWithServerScope } = await import('@/sync/runtime/orchestration/serverScopedRpc/fetchSessionByIdWithServerScope');
    const secret = randomBytes(32);
    const encryption = await Encryption.create(secret);
    const account = await db.account.create({ data: { encryptionMode: 'e2ee',
        ...createSignedAccountContentBinding(encryption.contentDataKey, tweetnacl.sign.keyPair.fromSeed(secret)) } });
    const token = await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
    const daemonToken = await createAccountTokenForTests(account.id, { kind: 'terminal', authority: 'account_automation' });
    const uiCredentials = { token, secret: secret.toString('base64url') };
    const credentials = { token: daemonToken, encryption: { type: 'legacy' as const, secret } };
    const machineId = randomUUID();
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    sessionRoutes(app);
    sessionPendingRoutes(app);
    registerAccountEncryptionRoutes(app);
    await app.ready();
    onTestFinished(() => app.close());
    const origin = `https://${account.id}.upgraded-wake.test`;
    onTestFinished(installAxiosFastifyAdapter({ app, origin }));
    const plugin = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
        runtimeOptions: { pluginIds: ['happier.agent.claude'] } });
    onTestFinished(() => plugin.dispose());

    const dir = await mkdtemp(join(tmpdir(), 'happier-upgraded-wake-'));
    const cwd = join(dir, 'workspace');
    const project = join(dir, 'projects', 'upgraded-wake');
    await mkdir(project, { recursive: true });
    await mkdir(cwd);
    vi.stubEnv('CLAUDE_CONFIG_DIR', dir);
    vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', dir);
    onTestFinished(async () => {
        vi.unstubAllEnvs();
        await rm(dir, { recursive: true, force: true });
    });

    const pendingId = 'waiting-before-upgrade';
    async function seedReleasedSession(kind: 'dataKey' | 'legacy', waiting = false) {
        const claudeSessionId = randomUUID();
        const conversation = join(project, `${claudeSessionId}.jsonl`);
        await writeFile(conversation,
            JSON.stringify({ type: 'user', sessionId: claudeSessionId, cwd, message: { role: 'user', content: 'Continue' } }) + '\n');
        const key = kind === 'legacy' ? secret : randomBytes(32);
        const store = (value: object) => Buffer.from(encrypt(key, kind, value)).toString('base64');
        const { id } = await db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), active: false, lastActiveAt: new Date(), encryptionMode: 'e2ee',
            metadataLayoutVersion: 0,
            metadata: store(createTestMetadata({ path: cwd, machineId, flavor: 'claude', claudeSessionId,
                lifecycleState: 'running', permissionMode: 'default' })),
            agentState: store({ controlledByUser: false, requests: {}, completedRequests: {} }),
            ...(kind === 'dataKey' ? { dataKeyEnvelopes: { create: { recipientAccountId: account.id,
                encryptedDataKey: Buffer.from(sealEncryptedDataKeyEnvelopeV1({ dataKey: key, recipientPublicKey: encryption.contentDataKey, suite: 'legacy', purpose: 'session', randomBytes })) } } } : {}),
            ...(waiting ? { pendingCount: 1, pendingVersion: 1, pendingActivationRequestId: pendingId,
                pendingActivationRequestedAt: new Date(), pendingActivationStatus: 'waiting' } : {}),
        } });
        // The released queued row and its stored authorization predate input admission receipts.
        if (waiting) await db.sessionPendingMessage.create({ data: { sessionId: id, localId: pendingId, messageRole: 'user',
            status: 'queued', position: 1, requestedAction: { v: 1, kind: 'enqueue' }, authorAccountId: account.id,
            content: { t: 'encrypted', c: store({ role: 'user', content: { type: 'text', text: 'Continue' },
                meta: { sentFrom: 'web', permissionMode: 'default' } }) } } });
        return { id, conversation, claudeSessionId, store };
    }

    const request = async (path: string, init?: RequestInit) => {
        const method = init?.method === 'PATCH' ? 'PATCH' : init?.method === 'POST' ? 'POST' : 'GET';
        const response = await app.inject({ method, url: path, headers: { authorization: `Bearer ${token}`,
            'x-happier-account-stored-content-protocol': '2', ...(init?.body ? { 'content-type': 'application/json' } : {}) },
            ...(init?.body ? { payload: String(init.body) } : {}) });
        return new Response(response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } });
    };
    const homes = await serveActionHomes({ homes: [{ key: 'home', serverUrl: origin, serverIdentityId: homeId,
        accountId: account.id, accountMode: 'e2ee', currentAccount: true, credentials: uiCredentials }],
        route: async input => request(input.url.pathname + input.url.search,
            { method: input.method, ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }) }) });
    onTestFinished(() => homes.dispose());
    const serverId = homes.homes.home!.id;
    const openInApp = (sessionId: string) => fetchSessionByIdWithServerScope({ sessionId, serverId,
        authority: { scope: { serverId, accountId: account.id }, request, release: async () => {},
            context: { scope: 'scoped', targetServerId: serverId, targetAccountId: account.id, targetServerUrl: origin,
                token, credentials: uiCredentials, encryption, timeoutMs: 30_000 } },
        activeCredentials: uiCredentials, activeEncryption: encryption, sessionDataKeys: new Map(), activeRequest: request,
        applySessions: () => {}, includeTurnsProjection: false, awaitDisplayProjectionMaintenance: true, log: { log: () => {} } });
    const readForDaemon = async (sessionId: string) => {
        const raw = await fetchSessionByIdCompat({ token: daemonToken, sessionId, reason: 'manual-recovery' });
        if (!raw) throw new Error('Daemon could not read the upgraded Session');
        return raw;
    };
    const openForDaemon = (rawSession: Awaited<ReturnType<typeof readForDaemon>>) =>
        openSessionForRead({ credentials, rawSession, accountEncryptionMode: 'e2ee' });
    async function resume(rawSession: Awaited<ReturnType<typeof readForDaemon>>, onLaunch?: NonNullable<Parameters<typeof requestInactiveSessionResume>[0]['spawnSession']>) {
        const { id: sessionId } = rawSession;
        const opened = await openForDaemon(rawSession);
        expect(opened.crypto).not.toBeNull();
        expect(opened.ownerMetadata).not.toBeNull();
        const launches: string[] = [];
        const outcome = await requestInactiveSessionResume({
            credentials, sessionId, rawSession, metadata: opened.ownerMetadata!, requestId: randomUUID(),
            executionAuthority: 'account_automation', unattendedStart: { accountEncryptionMode: 'e2ee' },
            spawnSession: async options => {
                launches.push(sessionId);
                return onLaunch ? onLaunch(options) : { type: 'success', sessionId };
            },
        });
        return { ok: outcome.ok, launches };
    }
    const edit = (rawSession: Awaited<ReturnType<typeof readForDaemon>>) => updateSessionMetadataWithRetry({
        token, credentials: { ...credentials, token }, sessionId: rawSession.id, rawSession,
        updater: metadata => ({ ...metadata, host: 'updated-computer' }),
    });
    const envelopeFor = (key: Uint8Array) => Buffer.from(sealEncryptedDataKeyEnvelopeV1({
        dataKey: key, recipientPublicKey: encryption.contentDataKey, suite: 'legacy', purpose: 'session', randomBytes,
    })).toString('base64');

    const seal = (ownerMetadata: SessionOwnerMetadataV1) => sealSessionOwnerMetadataEnvelopeV1({
        ownerMetadata, material: { type: 'legacy', secret }, randomBytes,
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
    });

    await runWithServerHttpBaseUrl(origin, async () => {
        for (const [kind, converter] of [['dataKey', 'App'], ['legacy', 'App'], ['dataKey', 'CLI']] as const) {
            const { id: sessionId, conversation, claudeSessionId, store } = await seedReleasedSession(kind);
            const before = await readForDaemon(sessionId);
            if (converter === 'App') {
                expect((await openInApp(sessionId)).displayProjectionMaintenance?.status).toBe('satisfied');
            } else {
                await edit(before);
            }
            const converted = await readForDaemon(sessionId);
            expect(converted.metadataLayoutVersion).toBe(1);
            expect(converted.dataEncryptionKey).toBe(before.dataEncryptionKey);
            const convertedOwner = (await openForDaemon(converted)).rawOwnerMetadata;
            expect(convertedOwner?.sessionId).toBe(kind === 'legacy' ? sessionId : undefined);
            if (kind === 'legacy' || converter === 'CLI') {
                expect.soft(await resume(converted)).toEqual({ ok: true, launches: [sessionId] });
            }
            if (kind === 'legacy') {
                // Another Session's key beside this one's sealed metadata starts nothing.
                const otherKey = randomBytes(32);
                expect(await resume({ ...converted, agentState: null,
                    metadata: Buffer.from(encrypt(otherKey, 'dataKey', (await openForDaemon(converted)).metadata)).toString('base64'),
                    dataEncryptionKey: Buffer.from(await encryption.sealOwnResourceDataKey(otherKey, { custody: 'content-root', purpose: 'session' })).toString('base64'),
                })).toEqual({ ok: false, launches: [] });
                // Turning encryption off and on again removes the name. The local conversation still counts.
                const { sessionId: _name, ...unnamed } = convertedOwner!;
                const afterOffAndOn = { ...converted, ownerMetadata: seal(unnamed) };
                expect(await resume(afterOffAndOn)).toEqual({ ok: true, launches: [sessionId] });
                await unlink(conversation);
                expect(await resume(afterOffAndOn)).toEqual({ ok: false, launches: [] });
                continue;
            }
            if (converter === 'CLI') continue;

            const resumedDirectory = join(dir, 'after-first-start');
            const resumedClaudeId = randomUUID();
            const resumedLog = join(project, `${resumedClaudeId}.jsonl`);
            const title = 'Continue in the new conversation';
            expect(await resume(converted, async options => {
                expect(options).toMatchObject({ existingSessionId: sessionId, directory: cwd, resume: claudeSessionId });
                // At the local child boundary, record the child coming up and exiting naturally.
                await db.session.update({ where: { id: sessionId }, data: { active: true } });
                const session = {
                    updateMetadata: async (updater: Parameters<Parameters<typeof applyStartupMetadataUpdateToSession>[0]['session']['updateMetadata']>[0]) => {
                        const rawSession = await readForDaemon(sessionId);
                        await updateSessionMetadataWithRetry({ token, credentials: { ...credentials, token }, sessionId, rawSession,
                            updater: metadata => updater(createTestMetadata(metadata)) });
                    },
                };
                await mkdir(resumedDirectory);
                await applyStartupMetadataUpdateToSession({ session, mode: 'attach', permissionModeOverride: null,
                    attachMetadataIdentityPolicy: 'replace_with_runtime_identity',
                    next: createTestMetadata({ path: resumedDirectory, machineId, flavor: 'claude' }) });
                await session.updateMetadata(metadata => applySessionOwnerRuntimeFacts(metadata, {
                    nativeResumeIdentity: { providerSessionId: resumedClaudeId },
                }));
                await nameSessionAfterFirstMessage({ session, userText: title, startedAt: Date.now() });
                await writeFile(resumedLog, JSON.stringify({ type: 'user', sessionId: resumedClaudeId, cwd: resumedDirectory,
                    message: { role: 'user', content: title } }) + '\n');
                await unlink(conversation);
                await session.updateMetadata(metadata => applySessionOwnerRuntimeFacts(metadata, { lifecycleExit: { stoppedAt: Date.now() } }));
                await db.session.update({ where: { id: sessionId }, data: { active: false } });
                return { type: 'success', sessionId };
            })).toEqual({ ok: true, launches: [sessionId] });
            const raw = await readForDaemon(sessionId);
            const opened = await openForDaemon(raw);
            const owner = opened.rawOwnerMetadata!;
            expect(raw.active).toBe(false);
            expect(opened.ownerMetadata).toMatchObject({ path: resumedDirectory, claudeSessionId: resumedClaudeId, lifecycleState: 'stopped' });
            expect(readSessionTitleInMetadata(opened.ownerMetadata)).toBe(title);
            expect(owner.sessionKeyDigest).toBe(convertedOwner?.sessionKeyDigest);
            expect(owner.sessionKeyDigest).toBeTruthy();
            const localId = 'waiting-after-first-start';
            const queued = await request(`/v2/sessions/${sessionId}/pending`, { method: 'POST', body: JSON.stringify({
                localId, messageRole: 'user', content: { t: 'encrypted', c: store({ role: 'user',
                    content: { type: 'text', text: 'Start a second time' } }) },
                requestedAction: { v: 1, kind: 'enqueue' }, resumeWhenAvailable: true,
            }) });
            expect(queued.status, await queued.text()).toBe(200);
            const waiting = await readForDaemon(sessionId);
            expect(waiting.pendingActivationAuthorization?.status).toBe('waiting');
            const secondLaunches: Array<{ sessionId: string | undefined; directory: string; resume: string | undefined }> = [];
            const second = await activatePendingInactiveSession({ credentials, machineId, sessionId, requestId: localId,
                pendingVersion: waiting.pendingVersion!, spawnSessionForInternalResume: async options => {
                    secondLaunches.push({ sessionId: options.existingSessionId, directory: options.directory, resume: options.resume });
                    return { type: 'success', sessionId };
                } });
            expect(second).toEqual({ status: 'activated' });
            expect(secondLaunches).toEqual([{ sessionId, directory: resumedDirectory, resume: resumedClaudeId }]);

            if (opened.crypto?.mode !== 'e2ee') throw new Error('Expected the Session key');
            const sessionKey = opened.crypto.ctx.encryptionKey;
            const replacementKey = randomBytes(32);
            const { sessionKeyDigest: _omitted, ...earlierLayoutOne } = owner;
            for (const candidate of [
                { ...raw, ownerMetadata: seal({ ...owner, sessionKeyDigest: computeSessionKeyDigestV1(sessionId, replacementKey) }) },
                { ...raw, ownerMetadata: seal({ ...owner, sessionId: randomUUID() }) },
                { ...raw, ownerMetadata: seal({ ...owner,
                    sessionKeyDigest: computeSessionKeyDigestV1(randomUUID(), sessionKey) }) },
                { ...raw, ownerMetadata: seal(earlierLayoutOne) },
                { ...raw, dataEncryptionKey: envelopeFor(replacementKey), agentState: null,
                    metadata: Buffer.from(encrypt(replacementKey, 'dataKey', opened.metadata)).toString('base64') },
            ]) {
                expect(await resume(candidate)).toEqual({ ok: false, launches: [] });
            }
            await unlink(resumedLog);
            expect(await resume(raw)).toEqual({ ok: false, launches: [] });
        }

        // A key the Account made elsewhere never makes a converted Session the Account's own. Only a local conversation starts it.
        for (const envelopeAtConversion of ['own', 'other'] as const) {
            const key = randomBytes(32);
            const seal = (value: object) => Buffer.from(encrypt(key, 'dataKey', value)).toString('base64');
            const own = Buffer.from(await encryption.sealOwnResourceDataKey(key, { custody: 'content-root', purpose: 'session' }));
            const { id } = await db.session.create({ data: {
                accountId: account.id, tag: randomUUID(), active: false, lastActiveAt: new Date(), encryptionMode: 'e2ee', metadataLayoutVersion: 0,
                metadata: seal(createTestMetadata({ path: cwd, machineId, flavor: 'claude', claudeSessionId: randomUUID(),
                    lifecycleState: 'running', permissionMode: 'default' })),
                agentState: seal({ controlledByUser: false, requests: {}, completedRequests: {} }),
                dataKeyEnvelopes: { create: { recipientAccountId: account.id,
                    encryptedDataKey: new Uint8Array(envelopeAtConversion === 'own' ? own : Buffer.from(envelopeFor(key), 'base64')) } },
            } });
            expect(await resume(await readForDaemon(id))).toEqual({ ok: false, launches: [] });
            await openInApp(id);
            const converted = await readForDaemon(id);
            expect(converted.metadataLayoutVersion).toBe(1);
            expect(await resume({ ...converted, dataEncryptionKey: own.toString('base64') })).toEqual({ ok: false, launches: [] });
        }

        const { id: sessionId } = await seedReleasedSession('dataKey', true);
        expect((await openInApp(sessionId)).displayProjectionMaintenance?.status).toBe('deferred');
        expect(await sessionRename(sessionId, 'After upgrade', { serverId })).toMatchObject({ success: true });
        const raw = await readForDaemon(sessionId);
        expect(raw.metadataLayoutVersion).toBe(1);
        expect(raw.pendingActivationAuthorization?.status).toBe('waiting');
        const launches: string[] = [];
        const outcome = await activatePendingInactiveSession({
            credentials, machineId, sessionId, requestId: pendingId, pendingVersion: raw.pendingVersion!,
            spawnSessionForInternalResume: async () => { launches.push(sessionId); return { type: 'success', sessionId }; },
        });
        expect(outcome).toEqual({ status: 'activated' });
        expect(launches).toEqual([sessionId]);
    });
}, 60_000);

it.each([
    { mode: 'plain', registration: 'delayed' },
    { mode: 'e2ee', registration: 'delayed' },
    { mode: 'plain', registration: 'never' },
    { mode: 'plain', registration: 'refused' },
    { mode: 'plain', registration: 'outcome_unknown' },
] as const)('settles the original App Send on a recorded Full replacement ($mode, publisher $registration)', async ({ mode, registration }) => {
    const { Encryption } = await import('@/sync/encryption/encryption');
    const { captureLazyActionAccountContext } = await import('./actionAccountContext');
    const { createSessionMessageDelivery } = await import('./sessionMessageDelivery');
    const { readMachineControlTargetForSessionAuthority } = await import('@/sync/ops/sessionMachineTarget');
    const { runWithServerRequestAuthorityForServerAccountScope } = await import('@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope');
    const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
    const { applyMachineReplacement } = await import('../../../../../server/sources/app/machines/applyMachineReplacement');
    const { createSessionPublisherPresence } = await import('../../../../../server/sources/app/presence/sessionPublisherPresence');
    const { SessionSendMessageInputSchema } = await import('@happier-dev/protocol/actions/actionSpecs');
    const { inTx } = await import('../../../../../server/sources/storage/inTx');
    const secret = randomBytes(32);
    const encryption = mode === 'e2ee' ? await Encryption.create(secret) : null;
    const account = await db.account.create({ data: { encryptionMode: mode,
        ...(encryption ? createSignedAccountContentBinding(encryption.contentDataKey, tweetnacl.sign.keyPair.fromSeed(secret)) : {}) } });
    const token = await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
    const machineMetadata = { host: 'replacement', platform: 'linux', happyCliVersion: 'test', homeDir: tmpdir(), happyHomeDir: tmpdir() };
    const makeMachine = (active: boolean) => db.machine.create({ data: {
        id: randomUUID(), accountId: account.id, active, lastActiveAt: new Date(), installationId: randomUUID(),
        operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2, 3] } },
        operationProtocolCapabilitiesRevision: 1,
        metadata: encryption ? Buffer.from(encrypt(secret, 'legacy', machineMetadata)).toString('base64') : encodePlainMachineStoredContent(machineMetadata),
        ...(encryption ? {} : { dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64') }),
    } });
    const former = await makeMachine(false);
    const successor = await makeMachine(true);
    const metadata = createTestMetadata({ machineId: former.id, path: tmpdir() });
    const session = await db.session.create({ data: {
        accountId: account.id, tag: randomUUID(), encryptionMode: mode, active: false, lastActiveAt: new Date(),
        metadataLayoutVersion: 0,
        metadata: encryption ? Buffer.from(encrypt(secret, 'legacy', metadata)).toString('base64') : JSON.stringify(metadata),
    } });
    await db.session.update({ where: { id: session.id }, data: { runtimeMachineTarget: {
        homeId, accountId: account.id, sessionId: session.id, machineId: former.id, installationId: former.installationId!,
    } } });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    sessionRoutes(app);
    sessionPendingRoutes(app);
    machinesRoutes(app);
    registerAccountEncryptionRoutes(app);
    await app.ready();
    onTestFinished(() => app.close());
    await inTx(tx => applyMachineReplacement({ tx, accountId: account.id, oldMachineId: former.id,
        replacementMachineId: successor.id, reason: 'manual_repair', source: 'manual', actorUserId: account.id }));

    await db.accessKey.create({ data: { accountId: account.id, sessionId: session.id, machineId: successor.id, data: 'runner-binding' } });
    const publisher = createSessionPublisherPresence();
    let observeStoppedRead: (() => void) | undefined;
    const origin = `https://${account.id}.replacement.test`;
    const originalLocalId = randomUUID();
    const effects: string[] = [];
    const boundaryErrors: string[] = [];
    const boundary = await createExternalActionAccountHttpBoundary({
        serverUrl: origin, serverIdentityId: homeId, accountId: account.id, tokenEpoch: account.tokenEpoch,
        machineId: successor.id, installationId: successor.installationId!, actionId: 'session.message.send', requesterInvocation: 'optional',
        ...(encryption ? { encryption } : {}),
        failure: () => registration === 'outcome_unknown'
            ? { errorCode: 'action_outcome_unknown', error: 'action_outcome_unknown' }
            : null,
        async execute(raw) {
            effects.push('input');
            const input = SessionSendMessageInputSchema.parse(raw);
            if (!('message' in input) || !input.localId) throw new Error('Expected the original caller input');
            expect(input).toMatchObject({ sessionId: session.id, localId: originalLocalId, message: 'Continue on the replacement' });
            const message = { role: 'user', content: { type: 'text', text: input.message } };
            const result = await app.inject({ method: 'POST', url: `/v2/sessions/${session.id}/pending`,
                headers: { authorization: `Bearer ${token}`, ...buildCurrentAccountStoredContentCompatibilityHttpHeaders() },
                payload: { localId: input.localId, targetMachineId: successor.id, requestedAction: { v: 1, kind: 'enqueue' },
                    ...(encryption ? { ciphertext: Buffer.from(encrypt(secret, 'legacy', message)).toString('base64') }
                        : { content: { t: 'plain', v: message } }) },
            });
            expect.soft(result.statusCode, result.body).toBe(200);
            return { status: 'accepted', localId: input.localId };
        },
    });
    const homes = await serveActionHomes({ homes: [{ key: 'home', serverUrl: origin, serverIdentityId: homeId, accountId: account.id,
        accountMode: mode, currentAccount: true, credentials: { token, ...(encryption ? { secret: secret.toString('base64url') } : {}) },
    }], route: async request => {
        if (request.url.pathname === '/v1/features' || request.url.pathname === '/v1/features/authenticated') {
            return Response.json(createRootLayoutFeaturesResponse());
        }
        const atMachine = await boundary.handle(request.url, { method: request.method, headers: request.headers,
            ...(request.body ? { body: JSON.stringify(request.body) } : {}) }).catch(error => {
                boundaryErrors.push(error instanceof Error ? error.message : 'Boundary failed');
                throw error;
            });
        if (atMachine) return atMachine;
        const response = await app.inject({ method: request.method, url: request.url.pathname + request.url.search,
            headers: Object.fromEntries(request.headers), ...(request.body === undefined ? {} : { payload: request.body }) });
        return Response.json(response.json(), { status: response.statusCode });
    } });
    try {
        const serverId = homes.homes.home!.id;
        await publishMachineInventoryForTest({ serverId, accountId: account.id }, [
            createMachineFixture({ id: former.id, active: false, replacedByMachineId: successor.id }),
            createMachineFixture({ id: successor.id, active: true, activeAt: Date.now() }),
        ]);
        const scope = await captureLazyActionAccountContext(serverId);
        const cancellation = new AbortController();
        const releaseStoppedRead = createDeferred<void>();
        onTestFinished(() => cancellation.abort());
        try {
            const readSession = (account: typeof scope, sessionId: string, signal?: AbortSignal) =>
                runWithServerRequestAuthorityForServerAccountScope({
                    scope: account.accountLifetime.scope, activeRequest: account.request,
                }, authority => readMachineControlTargetForSessionAuthority({ authority, sessionId, signal }));
            storage.getState().applySessions([{ ...(await readSession(scope, session.id)).session, serverId }]);
            const deliver = createSessionMessageDelivery({
                account: scope, authoredInApp: true, assertExpectedAccount() {},
                async readTarget(account, sessionId, signal) {
                    const opened = await readSession(account, sessionId, signal);
                    if (effects[0] === 'resume' && !opened.session.active) {
                        observeStoppedRead?.();
                        if (registration === 'delayed') await releaseStoppedRead.promise;
                    }
                    return opened;
                },
                async startStoppedSession(_account, { target }) {
                    expect(target?.machineId).toBe(successor.id);
                    effects.push('resume');
                    if (registration === 'refused') return {
                        ok: false as const,
                        errorCode: 'target_unavailable',
                        error: 'target_unavailable',
                        details: { errorDetail: { reason: 'agent_cli_missing' } },
                    };
                    storage.getState().markSessionResuming(session.id);
                    if (registration === 'never') {
                        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
                        storage.getState().armSessionResumingFallback(session.id);
                    }
                    return null;
                },
            });
            const readAfterReady = new Promise<'waiting'>(resolve => { observeStoppedRead = () => resolve('waiting'); });
            const text = 'Continue on the replacement';
            const send = (message: string) => deliver({ sessionId: session.id, serverId, localId: originalLocalId, message,
                signal: cancellation.signal, authoredInput: { localId: originalLocalId, message },
                context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } });
            if (registration === 'refused') {
                await expect(send(text)).resolves.toMatchObject({
                    ok: false,
                    errorCode: 'target_unavailable',
                    details: {
                        errorDetail: { reason: 'agent_cli_missing' },
                        replacementContinuation: {
                            status: 'resume',
                            predecessorMachineId: former.id,
                            machineId: successor.id,
                            installationId: successor.installationId,
                        },
                    },
                });
                expect(effects).toEqual(['resume']);
                expect(boundaryErrors).toEqual([]);
                expect(await db.sessionPendingMessage.count({ where: { sessionId: session.id, localId: originalLocalId } })).toBe(0);
                return;
            }
            if (registration === 'never') {
                const { createExistingSessionComposerDocumentOwner } = await import('@/components/sessions/composer/existingSessionComposerDocumentOwner');
                const { projectComposerDocumentSnapshot } = await import('@/components/sessions/composer/composerSnapshotProjection');
                const { submitComposerSnapshot } = await import('@/components/sessions/composer/composerSubmissionCoordinator');
                const { returnUnarrivedSend } = await import('@/components/sessions/composer/sentMessageCustody');
                const { SESSION_RESUMING_PRESENTATION_TIMEOUT_MS } = await import('@/sync/domains/session/attention/runtimePresentation');
                const ref = { kind: 'session', sessionId: session.id } as const;
                const owner = createExistingSessionComposerDocumentOwner({ scope: scope.accountLifetime.scope, scopeLifetime: scope.accountLifetime, ref });
                owner.replaceDocument({ text, structuredInputMentions: [], composerAttachments: [] });
                const currentness = owner.captureCurrentness();
                const clear = () => owner.clearAccepted(currentness).changed;
                const originalSend = submitComposerSnapshot({
                    snapshot: projectComposerDocumentSnapshot({ owner, attachmentCatalog: { entriesById: null },
                        presentation: { layout: 'wrap', focused: true, editable: true, submittable: true, submitting: false, running: false } }),
                    route: { kind: 'session', ref, async admit(snapshot) {
                        const result = await send(snapshot.text);
                        if (!('ok' in result) || result.ok !== false) return { status: 'accepted' };
                        expect(result.effectAttempted).toBe(false);
                        expect(result.details).toMatchObject({ retryable: true });
                        return { status: 'rejected', reason: { type: 'send_failed', errorCode: result.errorCode,
                            callerSurface: 'session_composer', destination: 'sessionAgent' } };
                    } },
                    submitted: {
                        hold: () => { owner.holdSubmitted(currentness, originalLocalId); },
                        restore: errorCode => returnUnarrivedSend({
                            message: { lifetime: scope.accountLifetime, sessionId: session.id, localId: originalLocalId },
                            started: true, errorCode, clear, restore: () => { owner.restoreSubmitted(currentness); },
                        }),
                    },
                    clearAcceptedSnapshot: clear,
                });
                expect(await Promise.race([readAfterReady, originalSend])).toBe('waiting');
                expect(owner.read().document.text).toBe('');
                expect(storage.getState().sessions[session.id]?.resumingAt).toEqual(expect.any(Number));
                await vi.advanceTimersByTimeAsync(SESSION_RESUMING_PRESENTATION_TIMEOUT_MS);
                vi.useRealTimers();
                expect(storage.getState().sessions[session.id]?.resumingAt).toBeNull();
                let result: Awaited<typeof originalSend> | undefined;
                const settled = originalSend.then(value => { result = value; });
                await Promise.race([settled, vi.waitFor(() => expect(result).toBeDefined())]);
                expect(result).toMatchObject({ status: 'rejected', reason: { errorCode: 'session_input_target_unavailable' } });
                expect(owner.read().document.text).toBe(text);
                expect(effects).toEqual(['resume']);
                expect(await db.sessionPendingMessage.count({ where: { sessionId: session.id, localId: originalLocalId } })).toBe(0);
                return;
            }
            const originalSend = send(text);
            expect.soft(await Promise.race([readAfterReady, originalSend])).toBe('waiting');
            expect.soft(effects).toEqual(['resume']);
            expect(storage.getState().sessions[session.id]?.resumingAt).toEqual(expect.any(Number));
            expect(await publisher.registerPublisher({ socket: {}, binding: { accountId: account.id, machineId: successor.id, sessionId: session.id },
                completeActivitySnapshot: { state: 'idle', activeCount: 0 } })).toMatchObject({ status: 'registered' });
            // Deliver the committed Session and its readiness event before the old read reaches Send.
            const committed = await readSession(scope, session.id);
            expect(committed.session.active).toBe(true);
            expect(committed.session.replacementContinuation).toBeUndefined();
            storage.getState().applySessions([{
                ...committed.session,
                serverId,
                presence: 'online',
                latestReadyEventSeq: 1,
                latestReadyEventAt: Date.now(),
            }]);
            expect(storage.getState().sessions[session.id]?.resumingAt).toBeNull();
            releaseStoppedRead.resolve();
            if (registration === 'outcome_unknown') {
                await expect(originalSend).resolves.toMatchObject({ status: 'alreadyAccepted', localId: originalLocalId });
                expect(await db.sessionPendingMessage.count({ where: { sessionId: session.id, localId: originalLocalId } })).toBe(1);
                return;
            }
            expect.soft(await originalSend).toMatchObject({ status: 'accepted', localId: originalLocalId });
            expect.soft(boundaryErrors).toEqual([]);
            expect.soft(effects).toEqual(['resume', 'input']);
            expect.soft(await db.sessionPendingMessage.count({ where: { sessionId: session.id, localId: originalLocalId } })).toBe(1);
        } finally { vi.useRealTimers(); cancellation.abort(); releaseStoppedRead.resolve(); scope.dispose(); }
    } finally { await homes.dispose(); }
}, 30_000);

it.each([
    { mode: 'plain', opened: 'before', succeeds: false, sendAgain: true },
    { mode: 'plain', opened: 'after', succeeds: false, sendAgain: false },
    { mode: 'e2ee', opened: 'before', succeeds: false, sendAgain: false },
    { mode: 'e2ee', opened: 'after', succeeds: false, sendAgain: false },
    { mode: 'plain', opened: 'after', succeeds: true, sendAgain: false },
    { mode: 'e2ee', opened: 'after', succeeds: true, sendAgain: false },
    { mode: 'plain', opened: 'after', succeeds: true, sendAgain: false, resumeWaiting: true },
    { mode: 'e2ee', opened: 'after', succeeds: true, sendAgain: false, resumeWaiting: true },
    { mode: 'e2ee', opened: 'after', succeeds: true, sendAgain: false, resumeFirst: true },
] as const)('hands the first App Send to the replacement or Continue with history ($mode, opened $opened Rebuild, succeeds $succeeds, Send again $sendAgain, Resume waiting $resumeWaiting, Resume first $resumeFirst)', async scenario => {
    const { mode, opened, succeeds, sendAgain } = scenario;
    const resumeWaiting = 'resumeWaiting' in scenario;
    const resumeFirst = 'resumeFirst' in scenario;
    const { submitAppSessionComposerMessage } = await import('@/components/sessions/transcript/source/appSessionTranscriptActions');
    const { createSyncBackedSubmitPort } = await import('@/sync/domains/session/input/syncBackedSubmitPort');
    const { captureLazyActionAccountContext } = await import('./actionAccountContext');
    const { readMachineControlTargetForSessionAuthority } = await import('@/sync/ops/sessionMachineTarget');
    const { runWithServerRequestAuthorityForServerAccountScope } = await import('@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope');
    const { applyMachineReplacement } = await import('../../../../../server/sources/app/machines/applyMachineReplacement');
    const { inTx } = await import('../../../../../server/sources/storage/inTx');
    const { Server } = await import('socket.io');
    const { startSocket } = await import('../../../../../server/sources/app/api/socket');
    const { EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1 } = await import('@happier-dev/protocol/actions/externalActionApi');
    const { RPC_METHODS } = await import('@happier-dev/protocol/rpc');
    const { resolveResumeFailurePresentation } = await import('@/sync/domains/session/resume/resolveResumeFailurePresentation');
    const { registerExternalActionRpcHandler } = await import('../../../../../cli/src/rpc/handlers/externalAction');
    const { testAccountActionCustody } = await import('../../../../../cli/src/rpc/handlers/externalAction.testkit');
    const { createDaemonExternalActionExecution, createRequesterAccountOperationContext } = await import('../../../../../cli/src/daemon/externalActions/execution');
    const { createDaemonShutdownCancellationDomains } = await import('../../../../../cli/src/daemon/startup/shutdownCancellationDomains');
    const { prepareInstalledRequesterAccountActionContext } = await import('../../../../../cli/src/daemon/sessionEncryption/requesterAccountActionProjection');
    const { projectInstalledAccountEncryption } = await import('../../../../../cli/src/daemon/externalActions/installedAccountEncryption');
    const { createDaemonExternalActionTargetResolver, createDaemonApprovalExecutionOriginCurrentnessFromCredentials } = await import('../../../../../cli/src/daemon/externalActions/daemonExternalActionTargetResolver');
    const { verifyExternalActionExecutionAuthorizationCurrent } = await import('../../../../../cli/src/api/externalActionExecutionAuthorization');
    const { buildChildExitBeforeWebhookFailure } = await import('../../../../../cli/src/daemon/spawn/childStderrDiagnostic');
    const { registerAuthPingRoute } = await import('../../../../../server/sources/app/api/routes/auth/registerAuthPingRoute');
    const { featuresRoutes } = await import('../../../../../server/sources/app/api/routes/features/featuresRoutes');
    const { registerAutomationActionIndexRoutes } = await import('../../../../../server/sources/app/api/routes/automations/registerAutomationActionIndexRoutes');
    const { registerAccountSettingsRoutes } = await import('../../../../../server/sources/app/api/routes/account/registerAccountSettingsRoutes');
    const { registerAccountProfileRoute } = await import('../../../../../server/sources/app/api/routes/account/registerAccountProfileRoute');
    const { registerExternalActionRoutes } = await import('../../../../../server/sources/app/api/routes/actions/registerExternalActionRoutes');
    const { createExternalActionDaemonDispatcher } = await import('../../../../../server/sources/app/api/socket/externalActionDispatcher');

    const { Encryption } = await import('@/sync/encryption/encryption');
    const plugin = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
        runtimeOptions: { pluginIds: ['happier.agent.pi'] } });
    onTestFinished(() => plugin.dispose());
    const secret = randomBytes(32);
    const encryption = mode === 'e2ee' ? await Encryption.create(secret) : null;
    // A computer set up today holds the Account's content keys instead of its recovery secret.
    const cliEncryption = !encryption ? null : resumeFirst
        ? { type: 'dataKey' as const, publicKey: encryption.contentDataKey, machineKey: deriveAccountMachineKeyFromRecoverySecret(secret),
            contentRoot: deriveAccountContentRootV2(secret) }
        : { type: 'legacy' as const, secret };
    const account = await db.account.create({ data: { encryptionMode: mode,
        ...(encryption ? createSignedAccountContentBinding(encryption.contentDataKey, tweetnacl.sign.keyPair.fromSeed(secret)) : {}) } });
    const token = await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
    const machineMetadata = { host: 'rebuild', platform: 'linux', happyCliVersion: 'test', homeDir: tmpdir(), happyHomeDir: tmpdir() };
    const { installationRecipientAnswerFixture } = await import('../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit');
    const createMachine = (active: boolean, installationKey = installationKeyPairFixture(),
        installationId = randomUUID(), recipient?: ReturnType<typeof installationRecipientAnswerFixture>) => db.machine.create({ data: {
        id: randomUUID(), accountId: account.id, active, lastActiveAt: new Date(), installationId,
        ...(recipient ? { installationXWingPublicKey: Buffer.from(recipient.installationXWingPublicKey, 'base64url') } : {}),
        installationMlDsa65PublicKey: installationKey.publicKey, operationProtocolCapabilitiesRevision: 1,
        operationProtocolCapabilities: {
            externalActionExecutionAuthorization: { protocolVersions: [1] },
            sessionInputAdmission: { protocolVersions: [1, 2, 3] },
        },
        metadata: encryption ? Buffer.from(encrypt(secret, 'legacy', machineMetadata)).toString('base64') : encodePlainMachineStoredContent(machineMetadata),
        ...(encryption ? {} : { dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64') }),
    } });
    const former = await createMachine(false);
    const successorKey = installationKeyPairFixture();
    const successorInstallationId = randomUUID();
    const successorRecipient = resumeFirst ? installationRecipientAnswerFixture(successorKey, successorInstallationId) : undefined;
    const successor = await createMachine(!resumeWaiting, successorKey, successorInstallationId, successorRecipient);
    const controller = await createMachine(true);
    const provider = { pluginId: 'fixture.compute', localId: 'vm' };
    const managed = resumeFirst ? null : await db.managedMachine.create({ data: {
        homeId, custodianAccountId: account.id, enrolledMachineId: former.id,
        controllerMachineId: controller.id, controllerInstallationId: controller.installationId,
        admittedActionRequestId: randomUUID(), admittedInput: {}, allocation: 'bound', creationState: 'active',
        launch: { provider, schemaVersion: 1, name: 'Rebuild', choices: {} },
        resource: { contributionRef: provider, schemaVersion: 1, value: {} },
        desired: 'rebuild', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true,
        observation: { observedAt: Date.now(), availability: 'present', power: 'running', storage: 'retained' },
    } });
    const directory = await mkdtemp(join(tmpdir(), 'rebuild-private-'));
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    const sessionId = randomUUID();
    const ownSessionKey = resumeFirst ? randomBytes(32) : undefined;
    const stored = buildSessionMetadataEnvelopeCreateFields({
        credentials: { token, encryption: cliEncryption },
        writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }),
        accountEncryptionMode: mode, preparedFinalSessionId: sessionId,
        ...(mode === 'e2ee' ? { storedContentMode: mode, encryptionKey: ownSessionKey ?? secret, encryptionVariant: ownSessionKey ? 'dataKey' : 'legacy' } : { storedContentMode: mode }),
        metadata: createTestMetadata({ machineId: former.id, path: directory, flavor: 'pi', piSessionId: randomUUID(),
            runtimeDescriptorV1: { v: 1, agentId: 'pi', agent: {} } }),
        agentState: null,
    });
    const daemonToken = await createAccountTokenForTests(account.id, { kind: 'terminal', authority: 'account_automation' });
    const credentials = { token: daemonToken, encryption: cliEncryption };
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    const machineReadsDuringDispatch: Array<{ path: string; status: number }> = [];
    let dispatching = false;
    app.addHook('onResponse', async (request, reply) => {
        if (dispatching && request.method === 'GET' && request.url.startsWith('/v1/machines/')) {
            machineReadsDuringDispatch.push({ path: request.url, status: reply.statusCode });
        }
    });
    sessionRoutes(app);
    sessionPendingRoutes(app);
    machinesRoutes(app);
    registerAccountEncryptionRoutes(app);
    registerAccountSettingsRoutes(app);
    if (resumeFirst) registerAccountProfileRoute(app);
    registerAutomationActionIndexRoutes(app);
    registerAuthPingRoute(app);
    featuresRoutes(app);
    const baseFeatures = createRootLayoutFeaturesResponse();
    baseFeatures.capabilities.session.pendingInput = { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V5 };
    const featurePayload = {
        ...baseFeatures, capabilities: { ...baseFeatures.capabilities, serverIdentity: { serverIdentityId: homeId } },
        ...(resumeFirst ? { features: { ...baseFeatures.features,
            sharing: { ...baseFeatures.features.sharing, session: { ...baseFeatures.features.sharing.session, enabled: true } } } } : {}),
    };
    const closeSocket = startSocket(app);
    const io = new Server();
    type RpcHandler = import('../../../../../cli/src/api/rpc/types').RpcHandler;
    const handlers = new Map<string, RpcHandler>();
    const forwards: string[] = [];
    const forwardRpc: import('../../../../../server/sources/app/api/socket/externalActionDispatcher').ExternalActionForwardRpcCall =
        async ({ callParams, authorization, admittedMachineTarget, machineAdmission }) => {
            forwards.push(admittedMachineTarget.machineId);
            dispatching = true;
            try {
                const result = await runWithServerHttpBaseUrl(origin, () =>
                    handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1)!(callParams, { authorization, machineAdmission }));
                return { ok: true, result };
            } finally {
                dispatching = false;
            }
        };
    registerExternalActionRoutes(app, { dispatch: createExternalActionDaemonDispatcher({ io, forwardRpc }) });
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    onTestFinished(async () => { await closeSocket(); await app.close(); });
    const created = await app.inject({ method: 'POST', url: '/v1/sessions',
        headers: { authorization: `Bearer ${token}`, ...buildCurrentAccountStoredContentCompatibilityHttpHeaders() },
        payload: { ...stored, preparedFinalSessionId: sessionId, tag: randomUUID(), encryptionMode: mode,
            ...(ownSessionKey ? { dataEncryptionKey: Buffer.from(sealEncryptedDataKeyEnvelopeV1({
                purpose: 'session', suite: 'legacy', dataKey: ownSessionKey, recipientPublicKey: encryption!.contentDataKey, randomBytes,
            })).toString('base64') } : {}) },
    });
    expect(created.statusCode, created.body).toBe(200);
    if (resumeFirst) {
        const { createSessionPublisherPresence } = await import('../../../../../server/sources/app/presence/sessionPublisherPresence');
        const publisher = createSessionPublisherPresence();
        const socket = {};
        await db.accessKey.create({ data: { accountId: account.id, sessionId, machineId: former.id, data: 'test-key' } });
        expect(await publisher.registerPublisher({ socket, binding: { accountId: account.id, sessionId, machineId: former.id },
            completeActivitySnapshot: { state: 'idle', activeCount: 0 } })).toMatchObject({ status: 'registered' });
        await publisher.closePublisher({ socket });
    } else {
        await db.session.update({ where: { id: sessionId }, data: { active: false, runtimeMachineTarget: {
            homeId, accountId: account.id, sessionId, machineId: former.id, installationId: former.installationId!,
        } } });
    }
    const homes = await serveActionHomes({ homes: [{ key: 'home', serverUrl: origin, serverIdentityId: homeId, accountId: account.id,
        accountMode: mode, currentAccount: true, settings: { sessionInactiveResumePolicy: 'online_only' },
        credentials: { token, ...(encryption ? { secret: secret.toString('base64url') } : {}) },
    }], route: async request => {
        if (request.url.pathname === '/v1/features' || request.url.pathname === '/v1/features/authenticated') {
            return Response.json(featurePayload);
        }
        const response = await app.inject({ method: request.method, url: request.url.pathname + request.url.search,
            headers: Object.fromEntries(request.headers), ...(request.body === undefined ? {} : { payload: request.body }) });
        return new Response(response.body || null, { status: response.statusCode, headers: { 'content-type': 'application/json' } });
    } });
    onTestFinished(() => homes.dispose());
    const serverId = homes.homes.home!.id;
    const historyCode = 'AGENT_RESUME_PROVIDER_STATE_MISSING';
    const localId = randomUUID();
    const text = 'Continue on the replacement';
    const resumeRequestId = resumeFirst ? randomUUID() : localId;
    let deliverPending: (() => Promise<void>) | undefined;
    const deliverToAgent = vi.fn<(input: { localId: string | null | undefined; text: string }) => void>();
    const { registerMachineSpawnSessionNonceRpcHandlers } = await import('../../../../../cli/src/api/machine/rpcHandlers.spawnSessionNonce');
    let readyNonce: string | undefined;
    const readReadySession = vi.fn(async (nonce: string) => nonce === readyNonce
        ? { status: 'success' as const, sessionId } : { status: 'not_found' as const });
    registerMachineSpawnSessionNonceRpcHandlers({
        rpcHandlerManager: { registerHandler: (method, handler) => { handlers.set(method, handler); } },
        resolveSpawnSessionByNonce: readReadySession,
    });

    async function runReadyReplacement() {
        const { resolveExistingSessionAttachContext } = await import('../../../../../cli/src/daemon/sessionEncryption/resolveExistingSessionAttachContext');
        const attach = await resolveExistingSessionAttachContext({ token: daemonToken, sessionId, credentials, accountEncryptionMode: mode });
        expect(attach).toMatchObject({
            ok: true, attachPayload: { encryptionMode: mode },
            metadata: { machineId: former.id },
            replacementContinuation: { status: 'resume', machineId: successor.id, installationId: successor.installationId },
        });
        if (!attach.ok || !attach.metadata) throw new Error('The replacement could not attach the existing Session');
        const attachPayload = attach.attachPayload;
        const row = await db.session.findUniqueOrThrow({ where: { id: sessionId } });
        expect(row).toMatchObject({ runtimeMachineTarget: { machineId: former.id } });
        await db.accessKey.create({ data: { accountId: account.id, sessionId, machineId: successor.id, data: 'test-key' } });
        const [{ ApiSessionClient }, { createSessionScopedSocketConnection }, { createInitialHostRuntimeActivityMutation }] = await Promise.all([
            import('../../../../../cli/src/api/session/sessionClient'),
            import('../../../../../cli/src/api/session/sockets'),
            import('../../../../../cli/src/agent/runtime/session/activity/createHostRuntimeActivityProjection'),
        ]);
        const client = new ApiSessionClient(daemonToken, {
            id: sessionId, seq: row.seq, metadata: attach.metadata, metadataVersion: row.metadataVersion,
            agentState: null, agentStateVersion: row.agentStateVersion,
            pendingCount: row.pendingCount, pendingBlockedCount: row.pendingBlockedCount, pendingVersion: row.pendingVersion,
            ...(attachPayload.encryptionMode === 'e2ee'
                ? { encryptionMode: 'e2ee', encryptionKey: Buffer.from(attachPayload.encryptionKeyBase64, 'base64'),
                    encryptionVariant: attachPayload.encryptionVariant }
                : { encryptionMode: 'plain' }),
        }, {
            localMachineId: successor.id, durableMutationDeliveryInitiallyActive: false,
            metadataAuthority: { kind: 'owner', credentials },
            initialRegisteredSessionStateFieldMutations: [createInitialHostRuntimeActivityMutation({
                sessionId, agentRuntimeApplicability: 'not_applicable',
            })],
            transport: { serverId, serverUrl: origin,
                createSessionSocketTransport: binding => createSessionScopedSocketConnection({ ...binding, token: daemonToken, serverUrl: origin }),
            },
        });
        onTestFinished(() => client.close());
        expect(await client.claimCurrentSessionPublisherAuthorityForStartup()).toMatchObject({ status: 'claimed' });
        expect(await db.session.findUnique({ where: { id: sessionId }, select: { runtimeMachineTarget: true } }))
            .toMatchObject({ runtimeMachineTarget: { machineId: successor.id, installationId: successor.installationId } });
        if (resumeFirst) {
            // The daemon decides how its runner records the computer; the runner's attach writes it.
            const { resolveReplacedMachineAttachIdentityPolicy } = await import('../../../../../cli/src/session/machineControlLocality');
            const { applyStartupMetadataUpdateToSession } = await import('../../../../../cli/src/agent/runtime/startupMetadataUpdate');
            await applyStartupMetadataUpdateToSession({ session: client, mode: 'attach',
                next: createTestMetadata({ machineId: successor.id, path: directory, flavor: 'pi' }), permissionModeOverride: null,
                attachMetadataIdentityPolicy: await resolveReplacedMachineAttachIdentityPolicy({ recordedMachineId: attach.metadata.machineId,
                    currentMachineId: successor.id, credentials }) });
        }
        await client.activateDurableMutationDelivery();
        client.onUserMessage(input => { deliverToAgent({ localId: input.localId, text: input.content.text }); });
        deliverPending = async () => {
            const claim = () => client.materializeNextPendingMessageSafely({ deliveryTiming: 'after_foreground_ready' });
            expect(await claim()).toMatchObject({ type: 'materialized', localId });
            expect(deliverToAgent).toHaveBeenCalledExactlyOnceWith({ localId, text });
            await client.observeProviderInputSettlement({ kind: 'accepted', localId, userMessageSeq: null });
            expect(client.getCommittedUserMessageSeq(localId)).toBeGreaterThan(0);
            expect(await claim()).toEqual({ type: 'no_pending' });
        };
        if (!resumeFirst) {
            await deliverPending();
            await client.close();
        }
    }

    const spawn = vi.fn(async (method: string, request: unknown) => {
        if (method === RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE) return handlers.get(method)!(request);
        expect(request).toMatchObject({ type: 'resume-session', sessionId, directory,
            spawnNonce: expect.any(String), executionAuthorization: { requestId: resumeRequestId } });
        expect([RPC_METHODS.SPAWN_HAPPY_SESSION, RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE]).toContain(method);
        const pending = await db.sessionPendingMessage.findUnique({
            where: { sessionId_localId: { sessionId, localId } },
        });
        if (resumeFirst) expect(pending).toBeNull();
        else expect(pending).toMatchObject({ status: 'queued', localId });
        if (succeeds) {
            // The child process boundary uses the same attach and Home publisher transports as a runner.
            const spawnNonce = (request as { spawnNonce: string }).spawnNonce;
            await runReadyReplacement();
            readyNonce = spawnNonce;
            return { type: 'success', spawnNonce, sessionIdStatus: 'pending' };
        }
        return buildChildExitBeforeWebhookFailure({ pid: 123, code: 1, signal: null,
            failureCause: { phase: 'client_start', failureReason: 'unclassified_provider_error', code: historyCode },
        });
    });
    const installationId = successor.installationId!;
    const installation = { version: 1 as const, installationId, createdAt: Date.now(),
        publicKey: Buffer.from(successorKey.ed25519PublicKey).toString('base64url'),
        privateKey: Buffer.from(successorKey.secretKey).toString('base64url'),
    };
    const installed = vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue(installation);
    onTestFinished(() => installed.mockRestore());
    if (successorRecipient) {
        const { readMachineSecretGrantTestSeedForIdentity } = await import('../../../../../cli/src/deployments/secrets/machineSecretGrant.testkit');
        const seed = vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed')
            .mockImplementation(readMachineSecretGrantTestSeedForIdentity);
        onTestFinished(() => seed.mockRestore());
    }

    const { io: connectSocket } = await import('socket.io-client');
    const { signMachineInstallationProof } = await import('@happier-dev/protocol/machines/identity/installationProof');
    const { currentAccountStoredContentCompatibilitySocketAuth } = await import('../../../../../server/sources/app/api/testkit/accountStoredContentCompatibility');
    const { enqueueSessionPendingByMachineOnSocket } = await import('../../../../../cli/src/api/machine/enqueueSessionPendingByMachine');
    type MachinePendingEnqueueRequest = import('../../../../../cli/src/api/machine/enqueueSessionPendingByMachine').MachinePendingEnqueueRequest;
    type MachinePendingEnqueueOptions = import('../../../../../cli/src/api/machine/enqueueSessionPendingByMachine').MachinePendingEnqueueOptions;
    type MachineSocket = Parameters<typeof enqueueSessionPendingByMachineOnSocket>[0]['socket'];
    const { createMachineTerminalTokenForTests } = await import('../../../../../server/sources/testkit/machineTerminal.testkit');
    const socket = resumeFirst ? connectSocket(origin, { path: '/v1/updates', transports: ['websocket'], autoConnect: false,
        reconnection: false, auth: { token: await createMachineTerminalTokenForTests({ accountId: account.id, machineId: successor.id }),
            clientType: 'machine-scoped', machineId: successor.id, installationId,
            installationKeyFingerprint: computeMachineInstallationKeyFingerprintV1(successorKey.publicKey),
            installationProof: signMachineInstallationProof({ payload: { version: 1, machineId: successor.id,
                installationId, accountId: account.id }, privateKey: successorKey.secretKey }),
            ...currentAccountStoredContentCompatibilitySocketAuth } }) : null;
    if (socket) {
        const { RpcHandlerManager } = await import('../../../../../cli/src/api/rpc/RpcHandlerManager');
        const { authorizeMachineRpcRequest, verifyMachineRpcAdmissionCurrent } = await import('../../../../../cli/src/api/machine/machineRpcAuthorization');
        const { SOCKET_RPC_EVENTS } = await import('@happier-dev/protocol/socketRpc');
        const rpc = new RpcHandlerManager({
            scopePrefix: successor.id, localMachineId: successor.id, encryptionKey: secret, encryptionVariant: 'legacy',
            authorizeRequest: (request, source) => authorizeMachineRpcRequest(request, {
                machineId: successor.id, resolveHomeServerIdentityId: async () => homeId, resolveInstallationId: () => installationId,
                resolveCustodianAccountId: async () => account.id,
                verifyMachineAdmission: input => verifyMachineRpcAdmissionCurrent({ ...input, privateKey: successorKey.secretKey,
                    daemonToken, serverHttpBaseUrl: origin }),
            }, source),
        });
        // At the process boundary, launch the fixture runner and report the existing Session.
        rpc.registerHandler(RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE, async request => {
            expect(request).toMatchObject({ type: 'resume-session', sessionId, directory,
                executionAuthorization: { requestId: resumeRequestId } });
            expect(await db.sessionPendingMessage.count({ where: { sessionId } })).toBe(0);
            await runWithServerHttpBaseUrl(origin, runReadyReplacement);
            return { type: 'success', sessionId };
        });
        const typedSocket = socket as NonNullable<MachineSocket>;
        typedSocket.on(SOCKET_RPC_EVENTS.REQUEST, (request, acknowledge) => {
            void rpc.handleRequest(request, undefined, 'authenticated_home_socket').then(acknowledge);
        });
        socket.on('connect', () => rpc.onSocketConnect(socket));
        socket.on('disconnect', () => rpc.onSocketDisconnect());
        onTestFinished(() => { socket.disconnect(); });
        await new Promise<void>((resolve, reject) => {
            socket.once('connect', resolve);
            socket.once('connect_error', reject);
            socket.connect();
        });
        expect(await rpc.waitForRegisteredHandlers([RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE], { timeoutMs: 10_000 }))
            .toEqual({ status: 'ready' });
    }
    const machineAdmissions: Array<{ targetMachineId: string; authorizationMachineId: string | undefined; result: unknown }> = [];

    function unmounted<T>(name: string): T {
        const unavailable = () => { throw new Error(`Unexpected daemon capability: ${name}`); };
        return new Proxy(unavailable, { get: unavailable }) as T;
    }
    const resolveCurrentMachineExecutionOriginContext = async () => ({ machineId: successor.id, serverIdentityId: homeId });
    const isSessionCallerCurrent = async () => true;
    const executor = createDaemonExternalActionExecution({
        params: {
            machineId: successor.id, serverId, serverBaseUrl: origin, credentials,
            getApiMachineForSessions: () => new Proxy({
                getMachineEncryptionMode: () => mode,
                createFilesystemActionExecutor: () => undefined,
                invokeLocalMachineAction: spawn,
                enqueueSessionPendingByMachine: async (request: MachinePendingEnqueueRequest, options?: MachinePendingEnqueueOptions) => {
                    const result = await enqueueSessionPendingByMachineOnSocket({
                        socket: socket as MachineSocket, machineId: successor.id, readInstallation: () => installation, request, options,
                    });
                    machineAdmissions.push({ targetMachineId: request.targetMachineId,
                        authorizationMachineId: options?.callerInputAuthorization?.binding.machineId, result });
                    return result;
                },
                createWorkspaceFileReplaceActionExecutor: () => undefined,
                createWorkspaceFileReplacePreviewActionExecutor: () => undefined,
                createWorkspaceFileExecActionExecutor: () => undefined,
                createLanguageIntelligenceApplyActionExecutor: () => undefined,
                createMachineSkillActionExecutor: () => undefined,
            }, { get: (target, key) => key in target ? Reflect.get(target, key) : unmounted(`apiMachine.${String(key)}`) }) as never,
            resolveServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated', features: featurePayload }),
            resolveCurrentMachineExecutionOriginContext,
        },
        requiresPortableSessionSpawnServerIdentity: () => false,
        requesterAccountOperationContext: createRequesterAccountOperationContext({ machineId: successor.id, custodianAccountId: account.id, installationIdentity: installation }),
        acquireDaemonPluginRuntimeRegistryLease: unmounted('pluginRuntimeLease'),
        shutdownCancellationDomains: createDaemonShutdownCancellationDomains(),
        isSessionCallerCurrent,
        externalActionApprovalExecutionOriginCurrentness: createDaemonApprovalExecutionOriginCurrentnessFromCredentials({
            credentials, serverId, serverApiUrl: origin, machineId: successor.id, isSessionCallerCurrent,
        }),
        externalActionIngressOwner: undefined,
        externalActionContributedApprovalReplay: null,
        observeContributedPluginExecution: unmounted('pluginObservation'),
        relayDiscussionAgentPublication: unmounted('discussion'),
        externalActionInstallationIdentity: installation,
        ownerRemainder: unmounted('processRemainder'),
        isRuntimePublicationQuiescing: () => false,
        pluginRuntimeController: pluginReloadController,
        connectedAccountRequestAuthRegistry: unmounted('connectedAccounts'),
        requireConnectedAccountRequestAuthHttpPort: unmounted('connectedAccountHttp'),
        localServicesActionFeatureGate: unmounted('localServicesGate'),
        localServicesRuntimeActionRoutes: unmounted('localServicesRoutes'),
        localServicesRuntime: unmounted('localServices'),
        externalActionContributedInvoker: null,
        externalActionContributedDefinitionLister: null,
        externalActionTranscriptFollowLeaseRegistry: null,
    });
    const installedEncryption = projectInstalledAccountEncryption(credentials);
    registerExternalActionRpcHandler({ registerHandler: (method, handler) => { handlers.set(method, handler); } }, {
        machineId: successor.id, currentServerId: serverId, currentServerHttpBaseUrl: origin,
        resolveAccountId: async () => account.id, resolveInstallationId: () => installationId,
        resolveRestrictedMachineScope: () => undefined,
        externalActionMachineRequestPrivateKey: successorKey.secretKey,
        receivingCustody: { ...testAccountActionCustody, readInstalledAccountKeys: async () => credentials },
        resolveEncryption: async () => installedEncryption && { serverIdentityId: homeId, ...installedEncryption },
        resolveTarget: createDaemonExternalActionTargetResolver({ credentials }),
        executor: { execute: (actionId, input, context) => executor(credentials).execute(actionId, input, context) },
        prepareRequesterAccountContext: request => prepareInstalledRequesterAccountActionContext({
            ...request, purpose: request.purpose ?? { kind: 'external_action' },
            machineId: successor.id, serverId, serverHttpBaseUrl: origin, ownCredentials: credentials,
            resolveAuthenticatedOwnAccountId: async () => account.id,
            resolveCurrentMachineExecutionOriginContext,
            targetResolution: { resolveServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated', features: featurePayload }) },
            createExecutor: admitted => executor(admitted.credentials, undefined, undefined, undefined, undefined, undefined, admitted),
        }),
        verifyExecutionAuthorization: args => verifyExternalActionExecutionAuthorizationCurrent({ ...args,
            privateKey: successorKey.secretKey, installationId, serverHttpBaseUrl: origin }),
    });
    const scope = await captureLazyActionAccountContext(serverId);
    onTestFinished(() => scope.dispose());
    const load = () => runWithServerRequestAuthorityForServerAccountScope({ scope: scope.accountLifetime.scope, activeRequest: scope.request },
        authority => readMachineControlTargetForSessionAuthority({ authority, sessionId }));
    const publish = (replaced: boolean, replacementOnline = !resumeWaiting) => publishMachineInventoryForTest({ serverId, accountId: account.id }, [
        createMachineFixture({ id: former.id, active: false, ...(replaced ? { replacedByMachineId: successor.id } : {}) }),
        createMachineFixture({ id: successor.id, active: replacementOnline, activeAt: replacementOnline ? Date.now() : 0,
            ...(successorRecipient ? { storageMode: 'e2ee', metadata: { ...machineMetadata, installationKeyFingerprint: computeMachineInstallationKeyFingerprintV1(successorKey.publicKey),
                installationXWingKeyFingerprint: computeMachineInstallationKeyFingerprintV1(Buffer.from(successorRecipient.installationXWingPublicKey, 'base64url')) } } : {}) }),
    ]);
    await publish(false);
    const before = opened === 'before' ? (await load()).session : undefined;
    if (before) expect(before.replacementContinuation).toBeUndefined();
    await inTx(tx => applyMachineReplacement({ tx, accountId: account.id, oldMachineId: former.id,
        replacementMachineId: successor.id, reason: 'manual_repair', source: 'manual', actorUserId: account.id }));
    if (managed) await db.managedMachine.update({ where: { id: managed.id }, data: { enrolledMachineId: successor.id } });
    await publish(true);
    const current = (await load()).session;
    expect(current.replacementContinuation).toMatchObject({ status: 'resume', machineId: successor.id, installationId: successor.installationId });
    const session = { ...(before ?? current), serverId };
    storage.getState().applySessions([session]);
    const { sync } = await import('@/sync/sync');
    const { showSentMessage, settleSentMessageRow } = await import('@/components/sessions/composer/sentMessageCustody');
    const { readWaitingMessagesForNewSession } = await import('@/components/sessions/pending/waitingMessagesForNewSession');
    const { openNewSessionSourceContextNavigation } = await import('@/components/sessions/new/navigation/newSessionSourceContextNavigation');
    const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
    const { takeOutWaitingMessages } = await import('@/components/sessions/new/sourceContext/takeOutWaitingMessages');
    const sent = { lifetime: scope.accountLifetime, sessionId, localId };
    showSentMessage(sent, { text });
    const submit = (visibleSession = session) => submitAppSessionComposerMessage(createSyncBackedSubmitPort(), {
        sessionId, session: visibleSession, serverId, accountLifetime: scope.accountLifetime, text, localId,
        configuredMode: 'server_pending', sessionInactiveResumePolicy: 'online_only', callerSurface: 'session_composer',
        resumeCapabilityOptions: { accountSettings: storage.getState().settings },
    });
    const resume = async () => {
        const { createFrontDoorActionExecute } = await import('./frontDoorRuntimeActionExecutor');
        return createFrontDoorActionExecute()('session.open', { sessionId, serverId, intent: 'resume' }, {
            serverId, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, actionRequestId: resumeRequestId,
        });
    };
    if (resumeFirst) {
        const resumed = await resume();
        expect(resumed, JSON.stringify(resumed)).toMatchObject({ ok: true, result: { status: 'opened', sessionId } });
        const ready = (await load()).session;
        expect(ready.active).toBe(true);
        storage.getState().applySessions([{ ...ready, serverId }]);
        const sentAfterResume = await submit({ ...ready, serverId });
        const diagnostic = JSON.stringify({ former: former.id, successor: successor.id, machineAdmissions, forwards, sentAfterResume });
        expect(sentAfterResume, diagnostic).toMatchObject({ type: 'success', persistence: 'pending', localId });
        expect(machineAdmissions, diagnostic).toMatchObject([{ targetMachineId: successor.id, authorizationMachineId: successor.id }]);
        expect(forwards).toEqual([successor.id]);
        if (!deliverPending) throw new Error('The resumed runner never opened its input receiver');
        await deliverPending();
        expect(await db.sessionMessage.count({ where: { sessionId, localId } })).toBe(1);
        return;
    }
    const resumeFromPending = async () => {
        expect(await submit()).toMatchObject({ persistence: 'pending', localId });
        expect(forwards).toEqual([]);
        await sync.fetchPendingMessages(sessionId, scope.accountLifetime.scope, undefined, {
            invalidateSnapshot: true, accountLifetime: scope.accountLifetime,
        });
        expect(storage.getState().sessionPending[sessionId]?.messages).toMatchObject([{ localId, source: 'server_pending' }]);
        await db.machine.update({ where: { id: successor.id }, data: { active: true, lastActiveAt: new Date() } });
        await publish(true, true);
        return resume();
    };
    expect(await db.sessionPendingMessage.count({ where: { sessionId } })).toBe(0);
    const result = resumeWaiting ? await resumeFromPending() : await submit();
    expect(machineReadsDuringDispatch.filter(read => read.path.split('?')[0] === `/v1/machines/${former.id}`),
        JSON.stringify(result)).toEqual([]);
    expect(forwards, JSON.stringify(result)).toEqual([successor.id]);
    if (succeeds) {
        expect(result, JSON.stringify(result)).toMatchObject(resumeWaiting
            ? { ok: true, result: { status: 'opened', sessionId } }
            : { type: 'success', persistence: 'pending', localId });
        expect(spawn.mock.calls.map(([method]) => method)).toEqual([
            RPC_METHODS.SPAWN_HAPPY_SESSION, RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE,
        ]);
        expect(readReadySession.mock.calls.map(([nonce]) => nonce)).toEqual([readyNonce]);
        expect(deliverToAgent).toHaveBeenCalledExactlyOnceWith({ localId, text });
        expect(await db.sessionPendingMessage.count({ where: { sessionId } })).toBe(0);
        expect(await db.sessionMessage.count({ where: { sessionId, localId } })).toBe(1);
        return;
    }
    expect(result).toMatchObject({ type: 'wake_failed', persistence: 'pending', localId });
    expect(resolveResumeFailurePresentation(result, 'Resume failed')).toMatchObject({ recovery: 'continue_from_transcript' });
    expect(spawn).toHaveBeenCalledTimes(1);
    if (sendAgain) {
        expect(await submit()).toMatchObject({ type: 'wake_failed', persistence: 'pending', localId });
        expect(await db.sessionPendingMessage.findMany({ where: { sessionId }, select: { localId: true } }))
            .toEqual([{ localId }]);
        expect(await db.sessionMessage.count({ where: { sessionId, localId } })).toBe(0);
    }
    settleSentMessageRow(sent, true);
    // A reloaded App has no sending projection or in-memory waiting rows.
    if (opened === 'before') storage.getState().applyPendingMessages(sessionId, []);
    await sync.fetchPendingMessages(sessionId, scope.accountLifetime.scope, undefined, {
        invalidateSnapshot: true, accountLifetime: scope.accountLifetime,
    });
    const queue = storage.getState().sessionPending[sessionId];
    expect(queue?.messages.filter(row => row.localId === localId)).toMatchObject([{ source: 'server_pending', localId }]);
    const waiting = readWaitingMessagesForNewSession(queue, scope.accountLifetime.scope, undefined);
    expect(waiting.messages).toEqual([{ localId, text }]);
    const next = await openNewSessionSourceContextNavigation({
        sourceSessionId: sessionId, forkPoint: { type: 'latest' }, serverId, accountLifetime: scope.accountLifetime,
        continuation: true, waitingMessages: waiting, createDraftId: randomUUID, navigateToNewSession: () => {},
    });
    expect(next.kind).toBe('opened');
    if (next.kind !== 'opened') throw new Error('The App could not open the continuation draft');
    const draft = { scope: scope.accountLifetime.scope, draftId: next.draftId };
    expect(readNewSessionDraftFromRepository(draft)?.input).toBe(text);
    expect(await takeOutWaitingMessages(draft)).toBe(true);
    expect(readNewSessionDraftFromRepository(draft)).toMatchObject({
        input: text, continuedSession: { waiting: { messages: [{ localId, takenOut: true }] } },
    });
    expect(await db.sessionPendingMessage.count({ where: { sessionId, localId } })).toBe(0);
    expect(await db.sessionMessage.count({ where: { sessionId, localId } })).toBe(0);
    expect(storage.getState().sessionPending[sessionId]?.messages.some(row => row.localId === localId)).toBe(false);
}, 60_000);
