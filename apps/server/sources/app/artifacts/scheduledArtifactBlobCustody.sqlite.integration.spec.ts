import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { computeSha256HexDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { computeScheduledArtifactBindingTag, type ScheduledMediaWorkerRecipientTag } from '@happier-dev/protocol/artifacts/scheduledMediaKeyHandoff';
import { frameSessionDataKeyBundleV0 } from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import { sealAesGcmPayloadWebCrypto } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { encodeBase64 } from 'privacy-kit';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { completeArtifactBlobCandidateCustodyInTx, prepareArtifactBlobWrite } from './artifactBlobService';
import { admitScheduledArtifactBlobInTx, openScheduledArtifactKey, readAdmittedScheduledArtifactBlob } from './scheduledArtifactBlobCustody';
import { readConfiguredGrowthWorkerRecipientPublic, readConfiguredGrowthWorkerRecipientSecret } from '@/app/growth/growthWorkerRecipient';

let harness: LightSqliteHarness;
beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-scheduled-artifact-custody-',
    initEncrypt: true, initFiles: true }); }, 180_000);
afterAll(async () => { await harness?.close(); });
afterEach(() => vi.unstubAllEnvs());

it('admits a Plain Account Artifact without a worker key and refuses mode mismatches', async () => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain', ...createSignedAccountContentBinding() } });
    const artifactId = randomUUID();
    const blobId = randomUUID();
    const bytes = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
    const artifact = await db.artifact.create({ data: { id: artifactId, accountId: owner.id,
        header: Buffer.from(encodePlainArtifactStoredContent({ title: 'Plain image' }), 'base64'),
        body: Buffer.from(encodePlainArtifactStoredContent({ body: { blobId, mime: 'image/png',
            sizeBytes: bytes.length, sha256: 'a'.repeat(64) } }), 'base64'),
        bodyVersion: 3, currentBlobId: blobId,
        dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64') } });
    const prepared = await prepareArtifactBlobWrite({ accountId: owner.id, artifactId,
        blob: { blobId, content: { t: 'plain', v: encodeBase64(bytes) } } });
    await inTx(async tx => {
        await tx.artifactBlob.create({ data: prepared!.row });
        await completeArtifactBlobCandidateCustodyInTx(tx, prepared!);
    });
    const handoff = { custody: 'plain' as const, binding: { requesterAccountId: owner.id,
        teamId: null, scheduledPostId: randomUUID(), scheduledAt: 123456,
        artifactId, revision: artifact.bodyVersion, blobId, recipientKeyId: null, provider: 'instagram' } };
    const storedSizeBytes = Number(prepared!.row.storedSizeBytes);
    const limits = { maxStoredBytes: storedSizeBytes, maxPlaintextBytes: bytes.length };
    expect(await inTx(tx => admitScheduledArtifactBlobInTx(tx, handoff, limits)))
        .toEqual({ ok: true, ownerAccountId: owner.id, storedSizeBytes });
    expect(await readAdmittedScheduledArtifactBlob({ ownerAccountId: owner.id, artifactId, blobId,
        revision: 3, encryptionMode: 'plain' })).toEqual({ ok: true, plaintext: bytes });
    expect(await readAdmittedScheduledArtifactBlob({ ownerAccountId: owner.id, artifactId, blobId,
        revision: 3 })).toEqual({ ok: false, error: 'artifact_content_unavailable' });
    expect(await inTx(tx => admitScheduledArtifactBlobInTx(tx, handoff,
        { maxStoredBytes: storedSizeBytes, maxPlaintextBytes: bytes.length - 1 })))
        .toEqual({ ok: false, error: 'artifact_media_too_large' });
});

it('admits only an exact encrypted Artifact and opens its key for the bound worker occurrence', async () => {
    const ownerKeys = tweetnacl.box.keyPair();
    const workerKeys = tweetnacl.box.keyPair();
    const otherWorkerKeys = tweetnacl.box.keyPair();
    const seed = tweetnacl.randomBytes(32);
    const xWingWorker = await createXWingDraft11Recipient(seed);
    const dataKey = tweetnacl.randomBytes(32);
    vi.stubEnv('HAPPIER_GROWTH_WORKER_RECIPIENT_PUBLIC_KEY', encodeBase64(workerKeys.publicKey));
    vi.stubEnv('HAPPIER_GROWTH_WORKER_RECIPIENT_SECRET_KEY', encodeBase64(workerKeys.secretKey));
    if (xWingWorker) {
        vi.stubEnv('HAPPIER_GROWTH_WORKER_XWING_PUBLIC_KEY', encodeBase64(xWingWorker.publicKey));
        vi.stubEnv('HAPPIER_GROWTH_WORKER_XWING_SEED', encodeBase64(seed));
    }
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
    const binding = { requesterAccountId: owner.id, teamId: null as string | null, scheduledPostId: randomUUID(), scheduledAt: 123456,
        artifactId, revision: artifact.bodyVersion, blobId, recipientKeyId, provider: 'instagram' } as const;
    const legacyBinding = { ...binding, recipientKeyId: computeSha256HexDigest(workerKeys.publicKey) };
    const legacy = { binding: legacyBinding, bindingTag: computeScheduledArtifactBindingTag(dataKey, legacyBinding),
        keyEnvelope: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey,
            recipientPublicKey: workerKeys.publicKey, randomBytes: tweetnacl.randomBytes })) };
    const handoff = xWingWorker ? { binding, bindingTag: computeScheduledArtifactBindingTag(dataKey, binding),
        keyEnvelope: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'other', dataKey,
            recipientPublicKey: xWingWorker.publicKey, randomBytes: tweetnacl.randomBytes, kem: await loadXWingDraft11() })) } : legacy;
    const admit = (value: typeof handoff, maxStoredBytes = ciphertext.length, maxPlaintextBytes = plaintext.length) =>
        inTx(tx => admitScheduledArtifactBlobInTx(tx, value, { maxStoredBytes, maxPlaintextBytes }));

    expect(await admit(handoff)).toMatchObject({ ok: true, ownerAccountId: owner.id, storedSizeBytes: ciphertext.length });
    if (xWingWorker) {
        expect(await admit({ ...legacy, binding })).toEqual({ ok: false, error: 'artifact_content_unavailable' });
        vi.stubEnv('HAPPIER_GROWTH_WORKER_XWING_PUBLIC_KEY', undefined);
        expect(await admit(handoff)).toEqual({ ok: false, error: 'growth_worker_recipient_unavailable' });
        vi.stubEnv('HAPPIER_GROWTH_WORKER_XWING_PUBLIC_KEY', encodeBase64(xWingWorker.publicKey));
    }
    expect(await admit(handoff, ciphertext.length - 1)).toEqual({ ok: false, error: 'artifact_media_too_large' });
    expect(await admit(handoff, ciphertext.length, plaintext.length - 1))
        .toEqual({ ok: false, error: 'artifact_media_too_large' });
    expect(await admit({ ...handoff, binding: { ...binding, requesterAccountId: stranger.id } }))
        .toEqual({ ok: false, error: 'artifact_not_found' });
    const team = await db.team.create({ data: { name: 'Scheduled media Team' } });
    await db.teamMembership.create({ data: { teamId: team.id, accountId: stranger.id, role: 'member' } });
    const authorMembership = await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'member' } });
    const authorTeamHandoff = { ...handoff, binding: { ...binding, teamId: team.id } };
    expect(await admit(authorTeamHandoff)).toEqual({ ok: false, error: 'artifact_not_found' });

    const group = await db.teamGroup.create({ data: { teamId: team.id, name: JSON.stringify({ t: 'plain', v: 'Media' }) } });
    await db.teamGroupMembership.create({ data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: authorMembership.id } });
    const groupGrant = await db.artifactGrant.create({ data: { principalKind: 'group', artifactId, teamGroupId: group.id,
        accessLevel: 'view', createdByAccountId: owner.id } });
    expect(await admit(authorTeamHandoff)).toMatchObject({ ok: true, ownerAccountId: owner.id });
    await db.artifactGrant.delete({ where: { id: groupGrant.id } });
    await db.artifactGrant.create({ data: { principalKind: 'team', artifactId, teamId: team.id,
        accessLevel: 'view', createdByAccountId: owner.id } });
    expect(await admit(authorTeamHandoff)).toMatchObject({ ok: true, ownerAccountId: owner.id });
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

    const readWorkerRecipient = (tag: ScheduledMediaWorkerRecipientTag) => readConfiguredGrowthWorkerRecipientSecret(tag);
    expect(await openScheduledArtifactKey({ handoff, expectedBinding: binding, readWorkerRecipient })).toEqual(dataKey);
    expect(await openScheduledArtifactKey({ handoff: legacy, expectedBinding: legacyBinding, readWorkerRecipient })).toEqual(dataKey);
    const relabeledBinding = { ...binding, scheduledPostId: randomUUID() };
    expect(await openScheduledArtifactKey({ handoff: { ...handoff, binding: relabeledBinding },
        expectedBinding: relabeledBinding, readWorkerRecipient })).toBeNull();
    expect(await openScheduledArtifactKey({ handoff: { ...handoff, bindingTag: encodeBase64(new Uint8Array(32)) },
        expectedBinding: binding, readWorkerRecipient })).toBeNull();
    for (const changed of [
        { requesterAccountId: stranger.id }, { teamId: randomUUID() }, { scheduledPostId: randomUUID() },
        { scheduledAt: binding.scheduledAt + 1 }, { artifactId: randomUUID() }, { revision: binding.revision + 1 },
        { blobId: randomUUID() }, { recipientKeyId: 'another-worker' }, { provider: 'threads' as const },
    ]) expect(await openScheduledArtifactKey({ handoff, expectedBinding: { ...binding, ...changed }, readWorkerRecipient })).toBeNull();
    vi.stubEnv('HAPPIER_GROWTH_WORKER_RECIPIENT_SECRET_KEY', encodeBase64(otherWorkerKeys.secretKey));
    vi.stubEnv('HAPPIER_GROWTH_WORKER_XWING_SEED', encodeBase64(tweetnacl.randomBytes(32)));
    expect(await openScheduledArtifactKey({ handoff, expectedBinding: binding, readWorkerRecipient })).toBeNull();

    expect(await readAdmittedScheduledArtifactBlob({ ownerAccountId: owner.id, artifactId, blobId, revision: 3 }))
        .toEqual({ ok: true, ciphertext });
    expect(await readAdmittedScheduledArtifactBlob({ ownerAccountId: stranger.id, artifactId, blobId, revision: 3 }))
        .toEqual({ ok: false, error: 'artifact_not_found' });
    expect(await readAdmittedScheduledArtifactBlob({ ownerAccountId: owner.id, artifactId, blobId, revision: 4 }))
        .toEqual({ ok: false, error: 'artifact_content_unavailable' });
});
