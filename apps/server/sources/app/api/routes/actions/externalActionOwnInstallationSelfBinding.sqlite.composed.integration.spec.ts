import { randomUUID } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { expect, it, onTestFinished } from 'vitest';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import {
    EXTERNAL_ACTION_OWN_INSTALLATION_SELF_BINDING_ACCEPT_V1,
    ExternalActionExecutionAuthorizationV1Schema,
    bindExternalActionExecutionAuthorizationHttpPathV1,
} from '@happier-dev/protocol/actions/externalActionApi';
import { sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { computeMachineOwnerEnvelopeFingerprintV1 } from '@happier-dev/protocol/machines/machineOwnerEnvelopeFingerprintV1';
import {
    readOwnMachineExecutorKeyPinV1,
    sealMachineInstallationKeySelfBindingV1,
} from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { auth } from '@/app/auth/auth';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createEnrolledE2eeFixtureAccount, sealResourceRecipientEnvelopeFixture } from '@/testkit/accountEncryption';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { startWorkflowApprovedOperationServer } from '@/testkit/workflowApprovedOperationServer.testkit';
import { decrypt, encrypt } from '../../../../../../cli/src/api/encryption';
import { buildSessionMetadataEnvelopeFields } from '../../../../../../cli/src/session/metadata/buildSessionMetadataEnvelopeCreateFields';

it('returns installationKeySelfBindingV1 on execution-authorization installationRecipient only when requester owns the computer', async () => {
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
    const machineRow = await db.machine.findUniqueOrThrow({ where: { id: machine.id } });
    if (!machineRow.installationId || !machineRow.installationMlDsa65PublicKey || !machineRow.installationXWingPublicKey) {
        throw new Error('Expected installation keys on machine row');
    }

    const ownerSecret = tweetnacl.randomBytes(32);
    const ownerContentRoot = deriveAccountContentRootV2(ownerSecret);
    const selfBindingB64 = sealMachineInstallationKeySelfBindingV1({
        contentRoot: ownerContentRoot,
        randomBytes: tweetnacl.randomBytes,
        target: {
            homeId: home.homeId,
            accountId: home.accountId,
            machineId: machine.id,
            installationId: machineRow.installationId,
            installationMlDsa65PublicKey: new Uint8Array(machineRow.installationMlDsa65PublicKey),
            installationXWingPublicKey: new Uint8Array(machineRow.installationXWingPublicKey),
        },
    });
    await db.machine.update({
        where: { id: machine.id },
        data: {
            lastActiveAt: new Date(),
            installationKeySelfBindingV1: Uint8Array.from(decodeBase64(selfBindingB64)),
            operationProtocolCapabilities: {
                externalActionExecutionAuthorization: { protocolVersions: [1] },
                requesterExecutionIsolation: { protocolVersions: [1] },
                sessionInputAdmission: { protocolVersions: [1, 2] },
            },
        },
    });

    const ownerToken = await auth.createToken(home.accountId, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
    const ownerAccount = await db.account.findUniqueOrThrow({ where: { id: home.accountId }, select: { accountScopedWriteV2At: true } });
    const ownerSessionKey = tweetnacl.randomBytes(32);
    const ownerSessionEnvelope = await sealResourceRecipientEnvelopeFixture(home.accountId, 'session', ownerSessionKey);
    const ownerSession = await db.session.create({
        data: {
            accountId: home.accountId,
            tag: randomUUID(),
            active: false,
            publisherGeneration: 1n,
            encryptionMode: 'e2ee',
            metadataLayoutVersion: 1,
            metadata: 'm',
            agentState: null,
            runtimeMachineTarget: {
                homeId: home.homeId,
                accountId: home.accountId,
                sessionId: 'placeholder',
                machineId: machine.id,
                installationId: machineRow.installationId,
            },
            dataKeyEnvelopes: {
                create: {
                    recipientAccountId: home.accountId,
                    encryptedDataKey: Uint8Array.from(decodeBase64(ownerSessionEnvelope.encryptedDataKey)),
                },
            },
        },
    });
    await db.session.update({
        where: { id: ownerSession.id },
        data: {
            runtimeMachineTarget: {
                homeId: home.homeId,
                accountId: home.accountId,
                sessionId: ownerSession.id,
                machineId: machine.id,
                installationId: machineRow.installationId,
            },
        },
    });

    await db.accessKey.create({
        data: {
            accountId: home.accountId,
            sessionId: ownerSession.id,
            machineId: machine.id,
            data: encodeBase64(encrypt(machine.contentKey, 'dataKey', Array.from(ownerSessionKey))),
        },
    });
    const mintPath = bindExternalActionExecutionAuthorizationHttpPathV1(SESSION_MESSAGE_SEND_ACTION_ID_V1);
    const ownerReqId = randomUUID();
    const ownerEnvelope = sealExternalActionRequestV2({
        binding: {
            serverIdentityId: home.homeId,
            accountId: home.accountId,
            authentication: { kind: 'account', tokenEpoch: 0 },
            actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
            requestId: ownerReqId,
            target: { kind: 'session', sessionId: ownerSession.id },
        },
        input: { sessionId: ownerSession.id, localId: randomUUID(), message: 'hello own' },
        material: { type: 'contentRoot', contentRoot: ownerContentRoot },
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: ownerAccount.accountScopedWriteV2At?.getTime() ?? null }),
        projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
        randomBytes: tweetnacl.randomBytes,
    });

    // Older clients without the opt-in Accept media offer must NOT receive installationKeySelfBindingV1
    // because pre-opt-in Apps parse ExternalActionInstallationRecipientV1Schema as z.strictObject.
    const olderOwnerMintRes = await fetch(`${home.baseUrl}${mintPath}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ v: 1, machineId: machine.id, envelope: ownerEnvelope }),
    });
    expect(olderOwnerMintRes.status).toBe(200);
    const olderOwnerAuth = ExternalActionExecutionAuthorizationV1Schema.parse(await olderOwnerMintRes.json());
    expect(olderOwnerAuth.installationRecipient).toBeDefined();
    expect(olderOwnerAuth.installationRecipient?.installationKeySelfBindingV1).toBeUndefined();

    // Newer clients opt in explicitly via Accept and receive the own-machine self-binding.
    const ownerMintRes = await fetch(`${home.baseUrl}${mintPath}`, {
        method: 'POST',
        headers: {
            authorization: `Bearer ${ownerToken}`,
            'content-type': 'application/json',
            accept: EXTERNAL_ACTION_OWN_INSTALLATION_SELF_BINDING_ACCEPT_V1,
        },
        body: JSON.stringify({ v: 1, machineId: machine.id, envelope: ownerEnvelope }),
    });
    expect(ownerMintRes.status).toBe(200);
    const ownerAuth = ExternalActionExecutionAuthorizationV1Schema.parse(await ownerMintRes.json());
    expect(ownerAuth.installationRecipient?.installationKeySelfBindingV1).toBe(selfBindingB64);

    // Verified with the exact owner contentRoot against the same answer's recipient keys.
    const verifiedPin = readOwnMachineExecutorKeyPinV1({
        homeId: home.homeId,
        accountId: home.accountId,
        contentRoot: ownerContentRoot,
        machine: { id: machine.id, ...ownerAuth.installationRecipient! },
    });
    expect(verifiedPin).not.toBeNull();
    expect(verifiedPin?.machineId).toBe(machine.id);

    // Now grant Full access to a guest and verify execution-authorization OMITS installationKeySelfBindingV1 for the guest!
    const guest = await createEnrolledE2eeFixtureAccount();
    await inTx(tx => makeShareEligibleForTest(home.accountId, guest.id, tx));
    const grantRes = await fetch(`${home.baseUrl}/v1/machines/${machine.id}/access`, {
        method: 'PUT',
        headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ principal: { kind: 'account', accountId: guest.id }, level: 'view', accessClass: 'full' }),
    });
    expect(grantRes.status).toBe(200);
    const guestToken = await auth.createToken(guest.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
    const guestAccount = await db.account.findUniqueOrThrow({ where: { id: guest.id }, select: { accountScopedWriteV2At: true } });
    const guestSessionKey = tweetnacl.randomBytes(32);
    const guestCreds = { token: guestToken, credentialProvenance: 'stored_session' as const, encryption: guest.cliEncryption };
    const storedGuest = buildSessionMetadataEnvelopeFields({
        credentials: guestCreds,
        accountEncryptionMode: 'e2ee',
        storedContentMode: 'e2ee',
        encryptionKey: guestSessionKey,
        encryptionVariant: 'dataKey',
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: guestAccount.accountScopedWriteV2At?.getTime() ?? null }),
        metadata: { machineId: machine.id, path: '/workspace', lifecycleState: 'running' },
        agentState: null,
    });
    const guestSessionEnvelope = await sealResourceRecipientEnvelopeFixture(guest.id, 'session', guestSessionKey);
    const guestSession = await db.session.create({
        data: {
            accountId: guest.id,
            tag: randomUUID(),
            active: false,
            publisherGeneration: 1n,
            encryptionMode: 'e2ee',
            metadataLayoutVersion: storedGuest.metadataLayoutVersion,
            metadata: storedGuest.sharedMetadata.ciphertext,
            ownerMetadata: JSON.stringify(storedGuest.ownerMetadata),
            agentState: storedGuest.agentState,
            dataKeyEnvelopes: {
                create: {
                    recipientAccountId: guest.id,
                    encryptedDataKey: Uint8Array.from(decodeBase64(guestSessionEnvelope.encryptedDataKey)),
                },
            },
        },
    });
    await db.session.update({
        where: { id: guestSession.id },
        data: {
            runtimeMachineTarget: {
                homeId: home.homeId,
                accountId: guest.id,
                sessionId: guestSession.id,
                machineId: machine.id,
                installationId: machineRow.installationId,
            },
        },
    });

    await db.accessKey.create({
        data: {
            accountId: guest.id,
            sessionId: guestSession.id,
            machineId: machine.id,
            data: encodeBase64(encrypt(guest.cliEncryption.machineKey, 'dataKey', Array.from(guestSessionKey))),
        },
    });
    const guestMachineEnvelope = await sealResourceRecipientEnvelopeFixture(guest.id, 'machine', machine.contentKey);
    await db.machineKeyEnvelope.upsert({
        where: { machineId_recipientAccountId: { machineId: machine.id, recipientAccountId: guest.id } },
        create: {
            machineId: machine.id,
            recipientAccountId: guest.id,
            recipientContentPublicKeyFingerprint: guestMachineEnvelope.recipientContentPublicKeyFingerprint,
            machineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(machineRow.dataEncryptionKey!),
            encryptedDataKey: Uint8Array.from(decodeBase64(guestMachineEnvelope.encryptedDataKey)),
        },
        update: {},
    });
    const guestReqId = randomUUID();
    const guestEnvelope = sealExternalActionRequestV2({
        binding: {
            serverIdentityId: home.homeId,
            accountId: guest.id,
            authentication: { kind: 'account', tokenEpoch: 0 },
            actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
            requestId: guestReqId,
            target: { kind: 'session', sessionId: guestSession.id },
        },
        input: { sessionId: guestSession.id, localId: randomUUID(), message: 'hello guest' },
        material: { type: 'dataKey', machineKey: tweetnacl.randomBytes(32) },
        writePolicy: 'invocation',
        projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
        randomBytes: tweetnacl.randomBytes,
    });
    // Guest must never receive installationKeySelfBindingV1 even if it sends the opt-in Accept header.
    const guestMintRes = await fetch(`${home.baseUrl}${mintPath}`, {
        method: 'POST',
        headers: {
            authorization: `Bearer ${guestToken}`,
            'content-type': 'application/json',
            accept: EXTERNAL_ACTION_OWN_INSTALLATION_SELF_BINDING_ACCEPT_V1,
        },
        body: JSON.stringify({ v: 1, machineId: machine.id, envelope: guestEnvelope }),
    });
    expect(guestMintRes.status).toBe(200);
    const guestAuth = ExternalActionExecutionAuthorizationV1Schema.parse(await guestMintRes.json());
    expect(guestAuth.installationRecipient).toBeDefined();
    expect(guestAuth.installationRecipient?.installationKeySelfBindingV1).toBeUndefined();
}, 90_000);
