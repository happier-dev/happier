import { randomBytes, randomUUID } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildSessionSpawnInitialInputLocalIdV1 } from '@happier-dev/protocol/sessions/messages/spawnedFirstTurn';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createMachineDataEncryptionKeyV1, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { deriveSessionCreationTagV1, PRESENT_USER_SESSION_CREATION_NAMESPACE } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { sealSessionRequesterBootstrapRpcRequestV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { installationRecipientFixture, installationXWingPublicKeyFixture, installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';

import { SESSION_LAUNCH_HEADER_V1 } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { MACHINE_PREPARED_BIRTH_PROJECTION_V1 } from '@happier-dev/protocol/machines/machineReadBatchV1';
import { MACHINE_ACCESS_CLASS_HTTP_HEADER_V1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { sealEncryptedDataKeyEnvelopeV1, signAccountContentKeyBindingV1 } from '@happier-dev/protocol';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { registerSessionCreateOrLoadRoute } from '@/app/api/routes/session/registerSessionCreateOrLoadRoute';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { accessKeysRoutes } from '@/app/api/routes/accessKeys/accessKeysRoutes';
import { sessionPendingRoutes } from '@/app/api/routes/session/pendingRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { createAccountSignInInTx, revokeAccountSignInInTx } from '@/app/auth/accountSignIns';
import { revokeMachineInTx } from '@/app/machines/machineMutations';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { materializeNextPendingMessage, resolveAcceptedPendingDelivery, settlePendingInputAdmission } from '@/app/session/pending/pendingMessageService';
import { accessPendingRequesterBootstrap } from '@/app/session/pending/pendingRequesterBootstrap';
import { restoreSessionTagRejoinInTx } from '@/app/session/create/restoreSessionTagRejoinInTx';
import { inTx } from '@/storage/inTx';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

describe('prepared first input through Session Pending', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-pending-prepared-first-',
            initAuth: true,
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' },
        });
        await getOrCreateServerIdentityId();
    }, 480_000);

    afterAll(async () => { if (harness) await harness.close(); });

    it.each([
        ['plain', 'withdraw'],
        ['e2ee', 'withdraw'],
        ['plain', 'publish'],
        ['e2ee', 'publish'],
        ['plain', 'remove computer'],
        ['plain', 'replace computer'],
        ['plain', 'switch encryption'],
        ['e2ee', 'switch encryption'],
        ['plain', 'sign out computer'],
    ] as const)(
        'retains the exact prepared first input when %s Accounts %s it', async (mode, action) => {
        const signer = tweetnacl.sign.keyPair();
        const accountContentKey = tweetnacl.box.keyPair().publicKey;
        const owner = await db.account.create({ data: { encryptionMode: mode, ...(mode === 'e2ee' ? {
            publicKey: Buffer.from(signer.publicKey).toString('hex'),
            contentPublicKey: Buffer.from(accountContentKey),
            contentPublicKeySig: Buffer.from(signAccountContentKeyBindingV1({
                accountSigningSecretKey: signer.secretKey, contentPublicKey: accountContentKey,
            })),
        } : {}) } });
        const signInId = action === 'sign out computer' ? await inTx(tx => createAccountSignInInTx(tx, {
            accountId: owner.id, kind: 'terminal',
        })) : null;
        const installation = installationKeyPairFixture();
        const installationId = randomUUID();
        const creationKey = randomUUID();
        const homeId = await getOrCreateServerIdentityId();
        const machine = await db.machine.create({ data: {
            id: randomUUID(), accountId: owner.id, signInId, installationId, installationMlDsa65PublicKey: new Uint8Array(installation.publicKey),
            installationXWingPublicKey: installationXWingPublicKeyFixture(installation.publicKey),
            active: false,
            metadata: mode === 'plain' ? encodePlainMachineStoredContent({ host: 'fixture', platform: 'linux',
                happyCliVersion: 'test', homeDir: '/home/fixture', happyHomeDir: '/home/fixture/.happier' })
                : encodeBase64(randomBytes(128), 'base64'),
            dataEncryptionKey: mode === 'plain' ? new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'))
                : new Uint8Array(createMachineDataEncryptionKeyV1({
                    contentRoot: tweetnacl.randomBytes(32), randomBytes: tweetnacl.randomBytes,
                }).dataEncryptionKey),
        } });
        const tag = deriveSessionCreationTagV1({
            callerCreationNamespace: PRESENT_USER_SESSION_CREATION_NAMESPACE, creationKey,
        });
        const token = await auth.createToken(owner.id, undefined, {
            signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
        });
        const localId = buildSessionSpawnInitialInputLocalIdV1({ sessionCreationTag: tag });
        const spawnInput = SessionSpawnNewInputV2Schema.parse({ creationKey,
            executionTarget: { serverId: homeId, machineId: machine.id }, directory: { kind: 'managed' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } });
        const content = mode === 'plain'
            ? { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Start with this exact turn.' } } } as const
            : { t: 'encrypted', c: encodeBase64(randomBytes(128), 'base64') } as const;
        const ownerMetadata = mode === 'plain' ? { t: 'plain', v: { v: 1 } } as const
            : { t: 'encrypted', c: 'oRoBAgMEBQYHCAkKCwwNDg8QERITFBUWFxh8aC0+8+YDECLScN6uQTItPyWVR7XbQA==' } as const;
        const dataEncryptionKey = mode === 'plain' ? null : encodeBase64(sealEncryptedDataKeyEnvelopeV1({
            suite: 'legacy', purpose: 'session', dataKey: tweetnacl.randomBytes(32),
            randomBytes: tweetnacl.randomBytes, recipientPublicKey: accountContentKey,
        }), 'base64');

        await withAuthenticatedTestApp(app => {
            registerSessionCreateOrLoadRoute(app);
            machinesRoutes(app);
            accessKeysRoutes(app);
            sessionPendingRoutes(app);
        }, async app => {
            const headers = { authorization: `Bearer ${token}`, 'x-happier-account-stored-content-protocol': '4' };
            const machineResponse = await app.inject({ method: 'POST', url: '/v1/machines/read-batch',
                headers: { ...headers, accept: MACHINE_PREPARED_BIRTH_PROJECTION_V1, [MACHINE_ACCESS_CLASS_HTTP_HEADER_V1]: '1' },
                payload: { machineIds: [machine.id] },
            });
            expect(machineResponse.statusCode, machineResponse.body).toBe(200);
            expect(machineResponse.json()).toMatchObject({ results: [{ machineId: machine.id, status: 'found',
                machine: { active: false, installationId },
            }] });
            const birth = () => app.inject({ method: 'POST', url: '/v1/sessions', headers: { ...headers, [SESSION_LAUNCH_HEADER_V1]: JSON.stringify({
                machineId: machine.id, installationId, preparedFirstMessage: true,
            }) }, payload: {
                tag, metadataLayoutVersion: 1, encryptionMode: mode,
                sharedMetadata: { ciphertext: content.t === 'plain' ? JSON.stringify({ v: 1 }) : content.c },
                ownerMetadata, dataEncryptionKey, agentState: null,
            } });
            const response = await birth();
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ created: true });
            const { session } = V2SessionByIdResponseSchema.parse(response.json());
            const bindingPath = `/v1/access-keys/${session.id}/${machine.id}`;
            const binding = await app.inject({ method: 'POST', url: bindingPath, headers, payload: { data: 'opaque' } });
            expect(binding.statusCode, binding.body).toBe(200);
            const { requesterBootstrap } = sealSessionRequesterBootstrapRpcRequestV1({ request: {
                kind: 'requester_session_bootstrap_v1', input: spawnInput,
                requesterBootstrap: { v: 1, disposition: 'ordinary_requester', credentials: { token },
                    sessionId: session.id, sessionCreationDisposition: 'created' },
            }, installationId, ...installationRecipientFixture(installation, installationId),
                randomBytes: length => new Uint8Array(randomBytes(length)) });
            const input = {
                v: 1, sessionId: session.id, localId, targetMachineId: machine.id,
                preparedFirstMessage: true, requesterBootstrap, content, requestedAction: { v: 1, kind: 'send_now' },
            };
            const enqueue = () => app.inject({ method: 'POST', url: `/v2/sessions/${session.id}/pending/template-onboarding`,
                headers, payload: { request: input } });
            const withdraw = () => app.inject({ method: 'POST', url: `/v2/sessions/${session.id}/pending/${localId}/withdraw`,
                headers, payload: {} });
            const readAdmission = () => app.inject({ method: 'GET',
                url: `/v2/sessions/${session.id}/pending?activationRequestId=${encodeURIComponent(localId)}`, headers });
            const beforeAdmission = await readAdmission();
            expect(beforeAdmission.statusCode, beforeAdmission.body).toBe(200);
            expect(beforeAdmission.json()).not.toHaveProperty('preparedFirstInput');
            expect(beforeAdmission.json()).not.toHaveProperty('preparedFirstWithdrawn');
            const first = await enqueue();
            expect(first.statusCode, first.body).toBe(200);
            expect(first.json()).toEqual({ v: 1, result: { status: 'accepted', localId }, waiting: { machineId: machine.id } });
            const rejoinedBirth = await birth();
            expect(rejoinedBirth.statusCode, rejoinedBirth.body).toBe(200);
            expect(rejoinedBirth.json()).toMatchObject({ created: false, session: { id: session.id } });
            expect((await enqueue()).json()).toEqual({
                v: 1, result: { status: 'alreadyAccepted', localId }, waiting: { machineId: machine.id },
            });
            const waiting = await readAdmission();
            expect(waiting.statusCode, waiting.body).toBe(200);
            expect(waiting.json()).toMatchObject({ preparedFirstInput: true, waiting: { machineId: machine.id }, pending: [{ localId }] });
            expect(waiting.json()).not.toHaveProperty('preparedFirstWithdrawn');
            const retained = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: session.id, localId } } });
            expect(retained).toMatchObject({ content, authorAccountId: owner.id, inputAdmissionReceipt: { admittedTarget: { machineId: machine.id } } });
            expect(retained.inputAdmissionReceipt).not.toHaveProperty('verifiedPresentUser');
            if (signInId) {
                expect(await inTx(tx => revokeAccountSignInInTx(tx, owner.id, signInId))).toBe(true);
                expect((await readAdmission()).json()).toMatchObject({
                    preparedFirstInput: true, waiting: { machineId: machine.id }, pending: [{ localId }],
                });
                expect((await readAdmission()).json()).not.toHaveProperty('preparedFirstResendRequired');
            }
            if (action === 'remove computer' || action === 'replace computer' || action === 'switch encryption') {
                if (action === 'remove computer') {
                    expect(await inTx(tx => revokeMachineInTx(tx, { accountId: owner.id, machineId: machine.id })))
                        .toMatchObject({ ok: true });
                } else if (action === 'replace computer') {
                    const successor = await db.machine.create({ data: {
                        id: randomUUID(), accountId: owner.id, installationId: randomUUID(),
                        metadata: machine.metadata, active: false,
                    } });
                    await db.machine.update({ where: { id: machine.id }, data: { replacedByMachineId: successor.id } });
                } else {
                    await db.account.update({ where: { id: owner.id }, data: {
                        encryptionMode: mode === 'plain' ? 'e2ee' : 'plain',
                        encryptionModeUpdatedAt: new Date(retained.createdAt.getTime() + 1),
                    } });
                }
                const terminal = await readAdmission();
                const reason = action === 'switch encryption' ? 'account_encryption_changed' : 'computer_unavailable';
                expect(terminal.statusCode, terminal.body).toBe(200);
                expect(terminal.json()).toEqual({ preparedFirstInput: true, preparedFirstResendRequired: reason, pending: [] });
                expect(await db.sessionPendingMessage.findUniqueOrThrow({ where: {
                    sessionId_localId: { sessionId: session.id, localId },
                } })).toMatchObject({ content, requesterBootstrap: null });
                expect(await db.session.findUniqueOrThrow({ where: { id: session.id } })).toMatchObject({
                    pendingCount: 0, pendingActivationRequestId: null,
                });
                expect(await accessPendingRequesterBootstrap({
                    custodianAccountId: owner.id, machineId: machine.id, installationId,
                    request: { v: 1, operation: 'list', sessionId: session.id },
                })).toEqual({ v: 1, ok: true, bootstraps: [] });
                const genericHistory = await app.inject({ method: 'GET',
                    url: `/v2/sessions/${session.id}/pending?includeDiscarded=1`, headers });
                expect(genericHistory.statusCode).toBe(200);
                expect(genericHistory.json()).toMatchObject({ pending: [] });
                const staleRestore = await app.inject({ method: 'POST',
                    url: `/v2/sessions/${session.id}/pending/${localId}/restore`, headers });
                expect(staleRestore.statusCode).toBe(409);
                expect(staleRestore.json()).toEqual({ error: 'delivery-settlement-conflict' });
                if (action === 'replace computer') {
                    await db.machine.update({ where: { id: machine.id }, data: { replacedByMachineId: null } });
                }
                expect((await readAdmission()).json()).toEqual(terminal.json());
            }
            if (action === 'publish') {
                await db.machine.update({ where: { id: machine.id }, data: { active: true } });
                const binding = { accountId: owner.id, sessionId: session.id, machineId: machine.id };
                const publisher = await createSessionPublisherPresence().registerPublisher({
                    socket: {}, binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 },
                });
                if (publisher.status !== 'registered') throw new Error(publisher.status);
                const publisherAuthority = { ...binding, committedFence: publisher.committedFence };
                const actor = { actorUserId: owner.id, sessionId: session.id, publisherAuthority };
                expect(await materializeNextPendingMessage({ ...actor, deliveryState: 'provider',
                    deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' }))
                    .toMatchObject({ ok: true, didMaterialize: true, message: { localId } });
                expect(await settlePendingInputAdmission({ ...actor, localId, decision: { kind: 'admit', finalContent: content } }))
                    .toMatchObject({ ok: true, result: { status: 'accepted', localId } });
                expect(await resolveAcceptedPendingDelivery({ ...actor, localId })).toMatchObject({ ok: true, didResolve: true });
                expect(await db.sessionPendingMessage.count({ where: { sessionId: session.id, localId } })).toBe(0);
                expect(await db.sessionMessage.count({ where: { sessionId: session.id, localId } })).toBe(1);
                const published = await readAdmission();
                expect(published.statusCode, published.body).toBe(200);
                expect(published.json()).toEqual({ preparedFirstInput: true, pending: [] });
                expect((await withdraw()).json()).toMatchObject({ ok: true, outcome: 'already_delivered' });
                return;
            }
            expect((await withdraw()).json()).toMatchObject({ ok: true, outcome: 'removed' });
            expect((await withdraw()).json()).toMatchObject({ ok: true, outcome: 'removed' });
            expect((await enqueue()).json()).toEqual({ v: 1, result: { status: 'rejected', code: 'session_input_cancelled' } });
            const terminalRead = await readAdmission();
            expect(terminalRead.statusCode, terminalRead.body).toBe(200);
            expect(terminalRead.json()).toEqual({ preparedFirstInput: true, preparedFirstWithdrawn: true, pending: [] });
            const archived = await db.session.findUniqueOrThrow({ where: { id: session.id } });
            expect(archived).toMatchObject({
                active: false, archivedAt: expect.any(Date), pendingActivationRequestId: null, pendingCount: 0,
            });
            const rejoined = await inTx(tx => restoreSessionTagRejoinInTx(tx, archived));
            expect(rejoined.session.archivedAt).toEqual(archived.archivedAt);
            expect(await db.sessionMessage.count({ where: { sessionId: session.id } })).toBe(0);
        }, { authentication: 'real' });
    });
});
