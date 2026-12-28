import { randomUUID } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { expect, it, onTestFinished, vi } from 'vitest';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { computeMachineOwnerEnvelopeFingerprintV1 } from '@happier-dev/protocol/machines/machineOwnerEnvelopeFingerprintV1';
import { auth } from '@/app/auth/auth';
import { ensureOtherComputerSignInInTx, findOtherComputerSignInInTx } from '@/app/auth/accountSignIns';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createEnrolledE2eeFixtureAccount, sealResourceRecipientEnvelopeFixture } from '@/testkit/accountEncryption';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { startWorkflowApprovedOperationServer } from '@/testkit/workflowApprovedOperationServer.testkit';
import { runWithServerHttpBaseUrl } from '../../../../../../cli/src/api/client/serverHttpBaseUrl';
import { decrypt, encrypt } from '../../../../../../cli/src/api/encryption';
import { readPendingQueueV2DeliveryEntryByLocalIdFromServer } from '../../../../../../cli/src/api/session/pendingQueueV2Transport';
import { createCliActionExecutorFromCredentials } from '../../../../../../cli/src/session/actions/createCliActionExecutorFromCredentials';
import { buildSessionMetadataEnvelopeFields } from '../../../../../../cli/src/session/metadata/buildSessionMetadataEnvelopeCreateFields';

it('tells the guest how to start a queued CLI message after the computer is shared Full again', async () => {
    const home = await startWorkflowApprovedOperationServer({
        workflowSessions: true,
        requireE2ee: true,
        e2ee: {
            encodeMachine: (key, value) => encodeBase64(encrypt(key, 'dataKey', value)),
            decodeMachine: (key, value) => decrypt(key, 'dataKey', decodeBase64(value)),
            readInstallationXWingPublicKey: async keys => {
                const { installationXWingPublicKeyFixture } = await import('../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit');
                return installationXWingPublicKeyFixture(keys.publicKey);
            },
        },
    });
    onTestFinished(() => home.close());
    const machine = home.machines[0]!;
    if (!machine.contentKey) throw new Error('Expected an encrypted computer');
    await db.machine.update({ where: { id: machine.id }, data: {
        lastActiveAt: new Date(), operationProtocolCapabilities: {
            externalActionExecutionAuthorization: { protocolVersions: [1] },
            requesterExecutionIsolation: { protocolVersions: [1] },
            sessionInputAdmission: { protocolVersions: [1, 2] },
        },
    } });
    const guest = await createEnrolledE2eeFixtureAccount();
    await inTx(tx => makeShareEligibleForTest(home.accountId, guest.id, tx));
    const ownerToken = await auth.createToken(home.accountId, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
    const setAccess = async (accessClass: 'full' | 'restricted') => {
        const response = await fetch(`${home.baseUrl}/v1/machines/${machine.id}/access`, {
            method: 'PUT',
            headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
            body: JSON.stringify({ principal: { kind: 'account', accountId: guest.id }, level: 'view', accessClass }),
        });
        expect(await response.json()).toMatchObject({ kind: 'saved', grant: { accessClass } });
    };
    await setAccess('full');
    const signInId = await inTx(tx => ensureOtherComputerSignInInTx(tx, guest.id, machine.id));
    const token = await auth.createToken(guest.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
    const credentials = { token, credentialProvenance: 'stored_session' as const, encryption: guest.cliEncryption };
    const sessionKey = tweetnacl.randomBytes(32);
    const account = await db.account.findUniqueOrThrow({ where: { id: guest.id }, select: { accountScopedWriteV2At: true } });
    const stored = buildSessionMetadataEnvelopeFields({
        credentials, accountEncryptionMode: 'e2ee', storedContentMode: 'e2ee', encryptionKey: sessionKey, encryptionVariant: 'dataKey',
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: account.accountScopedWriteV2At?.getTime() ?? null }),
        metadata: { machineId: machine.id, path: '/workspace', lifecycleState: 'running' }, agentState: null,
    });
    const sessionEnvelope = await sealResourceRecipientEnvelopeFixture(guest.id, 'session', sessionKey);
    const { id: sessionId } = await db.session.create({ data: {
        accountId: guest.id, tag: randomUUID(), active: false, publisherGeneration: 1n, encryptionMode: 'e2ee',
        metadataLayoutVersion: stored.metadataLayoutVersion, metadata: stored.sharedMetadata.ciphertext,
        ownerMetadata: JSON.stringify(stored.ownerMetadata), agentState: stored.agentState,
        dataKeyEnvelopes: { create: { recipientAccountId: guest.id, encryptedDataKey: Uint8Array.from(decodeBase64(sessionEnvelope.encryptedDataKey)) } },
    } });
    await db.session.update({ where: { id: sessionId }, data: { runtimeMachineTarget: {
        homeId: home.homeId, accountId: guest.id, sessionId, machineId: machine.id, installationId: machine.installationId,
    } } });
    await db.accessKey.create({ data: { accountId: guest.id, sessionId, machineId: machine.id,
        data: encodeBase64(encrypt(guest.cliEncryption.machineKey, 'dataKey', Array.from(sessionKey))) } });
    expect(await inTx(tx => findOtherComputerSignInInTx(tx, guest.id, machine.id))).toBe(signInId);
    await setAccess('restricted');
    await vi.waitFor(async () => expect(await inTx(tx => findOtherComputerSignInInTx(tx, guest.id, machine.id))).toBeNull());
    await setAccess('full');

    // The owner's client has delivered the computer data key again. It has not signed the guest back into this Session.
    const machineEnvelope = await sealResourceRecipientEnvelopeFixture(guest.id, 'machine', machine.contentKey);
    const machineRow = await db.machine.findUniqueOrThrow({ where: { id: machine.id } });
    await db.machineKeyEnvelope.upsert({ where: { machineId_recipientAccountId: { machineId: machine.id, recipientAccountId: guest.id } },
        create: { machineId: machine.id, recipientAccountId: guest.id,
            recipientContentPublicKeyFingerprint: machineEnvelope.recipientContentPublicKeyFingerprint,
            machineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(machineRow.dataEncryptionKey!),
            encryptedDataKey: Uint8Array.from(decodeBase64(machineEnvelope.encryptedDataKey)) }, update: {} });
    const localId = randomUUID();
    home.setCostPhase('send');
    const cli = createCliActionExecutorFromCredentials({
        credentials, externalActionClient: true, serverId: home.homeId, serverIdentityId: home.homeId, serverApiUrl: home.baseUrl,
    });
    const sent = await cli.execute(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message: 'Continue the conversation', reply: 'none', localId },
        { surface: 'cli', authority: 'present_user' });
    home.setCostPhase('read-back');
    const pending = await runWithServerHttpBaseUrl(home.baseUrl, () => readPendingQueueV2DeliveryEntryByLocalIdFromServer({ token, sessionId, localId }));
    const activation = await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { active: true, pendingActivationStatus: true } });
    const requests = home.readRequestCosts().filter(row => row.phase === 'send');
    expect(sent, JSON.stringify({ sent, pending, activation, requests })).toMatchObject({ ok: true, result: { status: 'accepted', localId } });
    expect(pending).toMatchObject({ status: 'queued' });
    expect(sent, JSON.stringify({ sent, pending, activation, requests })).toMatchObject({
        result: { startFailure: { code: SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 } },
    });
}, 90_000);
