import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { computeScheduledArtifactBindingTag } from '@happier-dev/protocol/artifacts/scheduledMediaKeyHandoff';
import { frameSessionDataKeyBundleV0 } from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import { sealAesGcmPayloadWebCrypto } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { encodeBase64 } from 'privacy-kit';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { completeArtifactBlobCandidateCustodyInTx, prepareArtifactBlobWrite } from './artifactBlobService';
import { admitScheduledArtifactBlobInTx, openScheduledArtifactKey, readAdmittedScheduledArtifactBlob } from './scheduledArtifactBlobCustody';
import { readConfiguredGrowthWorkerRecipientPublic } from '@/app/growth/growthWorkerRecipient';

let harness: LightSqliteHarness;
beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-scheduled-artifact-custody-',
    initEncrypt: true, initFiles: true }); }, 180_000);
afterAll(async () => { await harness?.close(); });

it('admits only an exact encrypted Artifact and opens its key for the bound worker occurrence', async () => {
    const ownerKeys = tweetnacl.box.keyPair();
    const workerKeys = tweetnacl.box.keyPair();
    const otherWorkerKeys = tweetnacl.box.keyPair();
    const dataKey = tweetnacl.randomBytes(32);
    process.env.HAPPIER_GROWTH_WORKER_RECIPIENT_PUBLIC_KEY = encodeBase64(workerKeys.publicKey);
    const recipientKeyId = readConfiguredGrowthWorkerRecipientPublic()!.recipientKeyId;
    const owner = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding(ownerKeys.publicKey) } });
    const stranger = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding() } });
    const artifactId = randomUUID();
    const blobId = randomUUID();
    const plaintext = Uint8Array.of(1, 2, 3, 4, 5);
    const ciphertext = frameSessionDataKeyBundleV0(await sealAesGcmPayloadWebCrypto(plaintext, dataKey));
    const artifact = await db.artifact.create({ data: { id: artifactId, accountId: owner.id,
        header: Uint8Array.of(2, 1), body: Uint8Array.of(2, 2), bodyVersion: 3,
        currentBlobId: blobId, dataEncryptionKey: sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey,
            recipientPublicKey: ownerKeys.publicKey, randomBytes: tweetnacl.randomBytes }) } });
    const prepared = await prepareArtifactBlobWrite({ accountId: owner.id, artifactId, blob: {
        blobId, content: { t: 'encrypted', c: encodeBase64(ciphertext) },
    } });
    await inTx(async tx => {
        await tx.artifactBlob.create({ data: prepared!.row });
        await completeArtifactBlobCandidateCustodyInTx(tx, prepared!);
    });
    const binding = { requesterAccountId: owner.id, teamId: null, scheduledPostId: randomUUID(), scheduledAt: 123456,
        artifactId, revision: artifact.bodyVersion, blobId, recipientKeyId, provider: 'instagram' } as const;
    const handoff = { binding, bindingTag: computeScheduledArtifactBindingTag(dataKey, binding),
        keyEnvelope: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey,
        recipientPublicKey: workerKeys.publicKey, randomBytes: tweetnacl.randomBytes })) };
    const admit = (value: typeof handoff, maxStoredBytes = ciphertext.length, maxPlaintextBytes = plaintext.length) =>
        inTx(tx => admitScheduledArtifactBlobInTx(tx, value, { maxStoredBytes, maxPlaintextBytes }));

    expect(await admit(handoff)).toMatchObject({ ok: true, ownerAccountId: owner.id, storedSizeBytes: ciphertext.length });
    expect(await admit(handoff, ciphertext.length - 1)).toEqual({ ok: false, error: 'artifact_media_too_large' });
    expect(await admit(handoff, ciphertext.length, plaintext.length - 1))
        .toEqual({ ok: false, error: 'artifact_media_too_large' });
    expect(await admit({ ...handoff, binding: { ...binding, requesterAccountId: stranger.id } }))
        .toEqual({ ok: false, error: 'artifact_not_found' });
    const team = await db.team.create({ data: { name: 'Scheduled media Team' } });
    await db.teamMembership.create({ data: { teamId: team.id, accountId: stranger.id, role: 'member' } });
    await db.artifactGrant.create({ data: { principalKind: 'team', artifactId, teamId: team.id,
        accessLevel: 'view', createdByAccountId: owner.id } });
    expect(await admit({ ...handoff, binding: { ...binding, requesterAccountId: stranger.id } }))
        .toEqual({ ok: false, error: 'artifact_not_found' });
    expect(await admit({ ...handoff, binding: { ...binding, requesterAccountId: stranger.id, teamId: team.id } }))
        .toMatchObject({ ok: true, ownerAccountId: owner.id });
    expect(await admit({ ...handoff, binding: { ...binding, teamId: randomUUID() } }))
        .toEqual({ ok: false, error: 'artifact_not_found' });
    await db.artifactGrant.create({ data: { principalKind: 'account', artifactId, accountId: stranger.id,
        accessLevel: 'view', createdByAccountId: owner.id } });
    expect(await admit({ ...handoff, binding: { ...binding, requesterAccountId: stranger.id } }))
        .toMatchObject({ ok: true, ownerAccountId: owner.id });
    expect(await admit({ ...handoff, binding: { ...binding, revision: binding.revision + 1 } }))
        .toEqual({ ok: false, error: 'artifact_content_unavailable' });
    expect(await admit({ ...handoff, binding: { ...binding, recipientKeyId: 'other-worker' } }))
        .toEqual({ ok: false, error: 'artifact_recipient_mismatch' });

    expect(openScheduledArtifactKey({ handoff, expectedBinding: binding,
        workerRecipientKeyId: binding.recipientKeyId, workerSecretKey: workerKeys.secretKey })).toEqual(dataKey);
    const relabeledBinding = { ...binding, scheduledPostId: randomUUID() };
    expect(openScheduledArtifactKey({ handoff: { ...handoff, binding: relabeledBinding },
        expectedBinding: relabeledBinding,
        workerRecipientKeyId: binding.recipientKeyId, workerSecretKey: workerKeys.secretKey })).toBeNull();
    expect(openScheduledArtifactKey({ handoff: { ...handoff, bindingTag: encodeBase64(new Uint8Array(32)) }, expectedBinding: binding,
        workerRecipientKeyId: binding.recipientKeyId, workerSecretKey: workerKeys.secretKey })).toBeNull();
    for (const changed of [
        { requesterAccountId: stranger.id }, { teamId: randomUUID() }, { scheduledPostId: randomUUID() },
        { scheduledAt: binding.scheduledAt + 1 }, { artifactId: randomUUID() }, { revision: binding.revision + 1 },
        { blobId: randomUUID() }, { recipientKeyId: 'another-worker' }, { provider: 'threads' as const },
    ]) expect(openScheduledArtifactKey({ handoff, expectedBinding: { ...binding, ...changed },
        workerRecipientKeyId: binding.recipientKeyId, workerSecretKey: workerKeys.secretKey })).toBeNull();
    expect(openScheduledArtifactKey({ handoff, expectedBinding: binding,
        workerRecipientKeyId: binding.recipientKeyId, workerSecretKey: otherWorkerKeys.secretKey })).toBeNull();

    expect(await readAdmittedScheduledArtifactBlob({ ownerAccountId: owner.id, artifactId, blobId, revision: 3 }))
        .toEqual({ ok: true, ciphertext });
    expect(await readAdmittedScheduledArtifactBlob({ ownerAccountId: stranger.id, artifactId, blobId, revision: 3 }))
        .toEqual({ ok: false, error: 'artifact_not_found' });
    expect(await readAdmittedScheduledArtifactBlob({ ownerAccountId: owner.id, artifactId, blobId, revision: 4 }))
        .toEqual({ ok: false, error: 'artifact_content_unavailable' });
    delete process.env.HAPPIER_GROWTH_WORKER_RECIPIENT_PUBLIC_KEY;
});
